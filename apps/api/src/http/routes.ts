import express, { type RequestHandler, type Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import * as auth from '../handlers/auth.js';
import * as stores from '../handlers/stores.js';
import { ApiError } from '../errors.js';
import type { Operation } from './contract.js';
import { guard } from './guard.js';
import type { Ctx, Handler } from './types.js';

/** Handlers by operationId. An operation with no entry answers 501 until its task is built. */
export const handlers: Record<string, Handler> = {
  postAuthLogin: auth.postAuthLogin,
  postAuthLogout: auth.postAuthLogout,
  postAuthChangePassword: auth.postAuthChangePassword,
  getAuthMe: auth.getAuthMe,
  getMeNotices: auth.getMeNotices,
  getStores: stores.getStores,
  postStores: stores.postStores,
  getStoresByStoreId: stores.getStoresByStoreId,
  patchStoresByStoreId: stores.patchStoresByStoreId,
  postStoresByStoreIdManager: stores.postStoresByStoreIdManager,
  postHeadManagers: stores.postHeadManagers,
};

const notImplemented = (op: Operation): Handler => async (_req, res) => {
  res.status(501).json({ code: 'NOT_IMPLEMENTED', message: `${op.operationId} is in the contract but not built yet` });
};

export function createContractRouter(ctx: Ctx, operations: Operation[], options: { loginRateLimit: number }): Router {
  const known = new Set(operations.map((o) => o.operationId));
  for (const id of Object.keys(handlers)) {
    if (!known.has(id)) throw new Error(`handler "${id}" matches no operation in docs/openapi.yaml`);
  }

  const loginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: options.loginRateLimit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    handler: (_req, res) => {
      res.status(429).json({ code: 'TOO_MANY_ATTEMPTS', message: 'Too many attempts. Try again later.' });
    },
  });

  const router = express.Router();
  for (const op of operations) {
    const run: Handler = handlers[op.operationId] ?? notImplemented(op);
    const stack: RequestHandler[] = [];
    if (op.operationId === 'postAuthLogin') stack.push(loginLimiter);
    stack.push(guard(op, { pool: ctx.pool, sessionSecret: ctx.config.SESSION_SECRET }));
    stack.push(async (req, res, next) => {
      try {
        await run(req, res, ctx);
      } catch (err) {
        next(err instanceof Error ? err : new ApiError(500, 'INTERNAL', 'Something went wrong'));
      }
    });
    router[op.method](op.expressPath, ...stack);
  }
  return router;
}
