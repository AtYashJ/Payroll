import type { Request, RequestHandler, Response } from 'express';
import { ApiError } from '../errors.js';
import type { Pool } from '../db/pool.js';
import { csrfMatches, lookupSession, readCookie, SESSION_COOKIE, type AuthContext } from '../security/session.js';
import type { Operation } from './contract.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** the only operations a person may call while they still have to change their temporary password */
const ALLOWED_BEFORE_PASSWORD_CHANGE = new Set(['getAuthMe', 'postAuthLogout', 'postAuthChangePassword']);

export const NOT_FOUND_GUARD_MESSAGE = 'Not found';

export function authOf(res: Response): AuthContext {
  return res.locals.auth as AuthContext;
}

/**
 * The same checks, in the same order, in front of EVERY operation of the contract:
 *   1. signed in (401)            2. password change pending (403)
 *   3. role listed in x-roles (403)   4. CSRF token on changes (403)
 *   5. the store in the path is one this person can reach, otherwise 404 (never 403:
 *      the existence of another store's data is not revealed).
 * Because this is generated from the contract, a new endpoint cannot be forgotten.
 */
export function guard(op: Operation, deps: { pool: Pool; sessionSecret: string }): RequestHandler {
  return async (req: Request, res: Response, next) => {
    try {
      if (!op.isPublic) {
        const token = readCookie(req.headers.cookie, SESSION_COOKIE);
        const auth = token ? await lookupSession(deps.pool, token) : null;
        if (!auth) throw new ApiError(401, 'UNAUTHENTICATED', 'Sign in to continue');
        res.locals.auth = auth;

        if (auth.mustChangePassword && !ALLOWED_BEFORE_PASSWORD_CHANGE.has(op.operationId)) {
          throw new ApiError(403, 'PASSWORD_CHANGE_REQUIRED', 'Change your temporary password first');
        }
        if (!op.roles.includes(auth.role)) throw new ApiError(403, 'FORBIDDEN', 'Your role cannot do this');
        if (op.mutating && !csrfMatches(deps.sessionSecret, auth.sessionId, req.header('x-csrf-token'))) {
          throw new ApiError(403, 'CSRF_INVALID', 'Missing or wrong CSRF token');
        }
        if (op.hasStoreParam) {
          const storeId = req.params.storeId;
          if (typeof storeId !== 'string' || !UUID.test(storeId) || !auth.reachableStoreIds.includes(storeId.toLowerCase())) {
            throw new ApiError(404, 'NOT_FOUND', NOT_FOUND_GUARD_MESSAGE);
          }
        }
      }
      next();
    } catch (err) {
      next(err);
    }
  };
}
