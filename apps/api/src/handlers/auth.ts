import { z } from 'zod';
import { ApiError } from '../errors.js';
import { withStoreScope, type Pool } from '../db/pool.js';
import { authOf } from '../http/guard.js';
import type { Handler } from '../http/types.js';
import { parseBody, unprocessable } from '../http/validate.js';
import { hashPassword, MIN_PASSWORD_LENGTH, verifyPassword } from '../security/password.js';
import {
  ABSOLUTE_HOURS,
  createSession,
  csrfFor,
  revokeOtherSessions,
  revokeSession,
  SESSION_COOKIE,
  type AuthContext,
} from '../security/session.js';

const MAX_FAILED = 5;
let dummyHash: Promise<string> | undefined;
/** verified against when the login ID does not exist, so response time does not reveal which IDs exist */
const getDummyHash = () => (dummyHash ??= hashPassword('not-a-real-password-for-timing'));

const loginBody = z.object({ loginId: z.string().trim().min(1).max(200), password: z.string().min(1).max(500) });
const changeBody = z.object({ currentPassword: z.string().min(1).max(500), newPassword: z.string().max(500) });

export async function buildMe(pool: Pool, auth: AuthContext, secret: string) {
  const stores =
    auth.role === 'head_manager'
      ? (await pool.query('SELECT id, name FROM store WHERE organization_id = $1 ORDER BY name', [auth.organizationId])).rows
      : (await pool.query('SELECT id, name FROM store WHERE id = $1', [auth.storeId])).rows;
  return {
    id: auth.userId,
    role: auth.role,
    name: auth.displayName,
    organizationId: auth.organizationId,
    storeId: auth.storeId,
    employeeId: auth.employeeId,
    mustChangePassword: auth.mustChangePassword,
    csrfToken: csrfFor(secret, auth.sessionId),
    stores,
  };
}

export const postAuthLogin: Handler = async (req, res, ctx) => {
  const { loginId, password } = parseBody(loginBody, req.body);
  const key = loginId.toLowerCase();

  // Lock after 5 failures inside the window. Counted per login ID in login_attempt, so an
  // unknown ID is locked in exactly the same way and nobody can tell which IDs exist.
  const failures = await ctx.pool.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM login_attempt
      WHERE login_id = $1 AND NOT succeeded
        AND attempted_at > now() - make_interval(secs => $2)
        AND attempted_at > COALESCE((SELECT max(attempted_at) FROM login_attempt WHERE login_id = $1 AND succeeded), '-infinity')`,
    [key, ctx.lockWindowSeconds],
  );
  if (failures.rows[0]!.n >= MAX_FAILED) {
    res.setHeader('Retry-After', String(ctx.lockWindowSeconds));
    throw new ApiError(429, 'TOO_MANY_ATTEMPTS', 'Too many failed attempts. Try again later.');
  }

  const user = (
    await ctx.pool.query(
      `SELECT id, password_hash, role, status, store_id, organization_id, display_name, must_change_password
         FROM user_account WHERE lower(login_id) = $1`,
      [key],
    )
  ).rows[0];
  const verified = await verifyPassword(user?.password_hash ?? (await getDummyHash()), password);
  const ok = Boolean(user && user.status === 'active' && verified);

  await ctx.pool.query('INSERT INTO login_attempt (login_id, succeeded, ip) VALUES ($1, $2, $3)', [key, ok, req.ip ?? null]);
  if (user) {
    await ctx.pool.query(
      ok
        ? 'UPDATE user_account SET failed_attempts = 0, locked_until = NULL WHERE id = $1'
        : `UPDATE user_account SET failed_attempts = failed_attempts + 1,
             locked_until = CASE WHEN failed_attempts + 1 >= ${MAX_FAILED} THEN now() + make_interval(secs => $2) END WHERE id = $1`,
      ok ? [user.id] : [user.id, ctx.lockWindowSeconds],
    );
  }
  if (!ok) throw new ApiError(401, 'INVALID_CREDENTIALS', 'Wrong login ID or password');

  const { token, sessionId } = await createSession(ctx.pool, user.id, req.ip, req.header('user-agent'));
  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: ctx.cookieSecure,
    path: '/',
    maxAge: ABSOLUTE_HOURS * 3600 * 1000,
  });
  const auth: AuthContext = {
    sessionId,
    userId: user.id,
    role: user.role,
    organizationId: user.organization_id,
    storeId: user.store_id,
    displayName: user.display_name,
    employeeId: null,
    mustChangePassword: user.must_change_password,
    reachableStoreIds: [],
  };
  if (user.role !== 'head_manager') {
    auth.employeeId = await withStoreScope(ctx.pool, [user.store_id], async (c) => (await c.query('SELECT id FROM employee WHERE user_id = $1', [user.id])).rows[0]?.id ?? null);
  }
  res.json(await buildMe(ctx.pool, auth, ctx.config.SESSION_SECRET));
};

export const postAuthLogout: Handler = async (_req, res, ctx) => {
  await revokeSession(ctx.pool, authOf(res).sessionId);
  res.clearCookie(SESSION_COOKIE, { path: '/' });
  res.status(204).end();
};

export const postAuthChangePassword: Handler = async (req, res, ctx) => {
  const auth = authOf(res);
  const { currentPassword, newPassword } = parseBody(changeBody, req.body);
  const row = (await ctx.pool.query('SELECT password_hash FROM user_account WHERE id = $1', [auth.userId])).rows[0];
  if (!(await verifyPassword(row.password_hash, currentPassword))) {
    throw unprocessable('CURRENT_PASSWORD_WRONG', 'The current password is not correct');
  }
  if (newPassword.length < MIN_PASSWORD_LENGTH) {
    throw unprocessable('PASSWORD_POLICY', `The new password must be at least ${MIN_PASSWORD_LENGTH} characters`);
  }
  if (newPassword === currentPassword) throw unprocessable('PASSWORD_POLICY', 'The new password must be different');

  await ctx.pool.query('UPDATE user_account SET password_hash = $2, must_change_password = false, failed_attempts = 0, locked_until = NULL WHERE id = $1', [
    auth.userId,
    await hashPassword(newPassword),
  ]);
  await revokeOtherSessions(ctx.pool, auth.userId, auth.sessionId);
  res.status(204).end();
};

export const getAuthMe: Handler = async (_req, res, ctx) => {
  res.json(await buildMe(ctx.pool, authOf(res), ctx.config.SESSION_SECRET));
};

/** Notices are derived from current state. No module produces any yet, so the list is empty for now. */
export const getMeNotices: Handler = async (_req, res) => {
  res.json([]);
};
