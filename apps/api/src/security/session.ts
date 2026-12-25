import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Pool } from '../db/pool.js';
import { withStoreScope } from '../db/pool.js';

export const SESSION_COOKIE = 'paynest_session';
export const IDLE_MINUTES = 30;
export const ABSOLUTE_HOURS = 12;

export type Role = 'head_manager' | 'store_manager' | 'employee';

export interface AuthContext {
  sessionId: string;
  userId: string;
  role: Role;
  organizationId: string;
  storeId: string | null;
  displayName: string;
  employeeId: string | null;
  mustChangePassword: boolean;
  /** stores this caller may reach: every store of the organization for a head manager, otherwise their own */
  reachableStoreIds: string[];
}

export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

/** The browser holds the random token; only its SHA-256 hash is stored, so a leaked table cannot be replayed. */
export async function createSession(pool: Pool, userId: string, ip: string | undefined, userAgent: string | undefined) {
  const token = randomBytes(32).toString('base64url');
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO session (user_id, token_hash, expires_at, ip, user_agent)
     VALUES ($1, $2, now() + make_interval(hours => $3), $4, $5) RETURNING id`,
    [userId, hashToken(token), ABSOLUTE_HOURS, ip ?? null, userAgent?.slice(0, 300) ?? null],
  );
  return { token, sessionId: rows[0]!.id };
}

export async function lookupSession(pool: Pool, token: string): Promise<AuthContext | null> {
  const { rows } = await pool.query(
    `SELECT s.id AS session_id, u.id AS user_id, u.role, u.organization_id, u.store_id, u.display_name, u.must_change_password
       FROM session s JOIN user_account u ON u.id = s.user_id
      WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > now()
        AND s.last_seen_at > now() - make_interval(mins => $2) AND u.status = 'active'`,
    [hashToken(token), IDLE_MINUTES],
  );
  const r = rows[0];
  if (!r) return null;
  await pool.query("UPDATE session SET last_seen_at = now() WHERE id = $1 AND last_seen_at < now() - interval '1 minute'", [r.session_id]);

  let employeeId: string | null = null;
  let reachable: string[];
  if (r.role === 'head_manager') {
    reachable = (await pool.query<{ id: string }>('SELECT id FROM store WHERE organization_id = $1', [r.organization_id])).rows.map((x) => x.id);
  } else {
    reachable = [r.store_id];
    // the employee table is protected by row-level security, so look it up inside the user's own store scope
    employeeId = await withStoreScope(pool, [r.store_id], async (c) => (await c.query<{ id: string }>('SELECT id FROM employee WHERE user_id = $1', [r.user_id])).rows[0]?.id ?? null);
  }
  return {
    sessionId: r.session_id,
    userId: r.user_id,
    role: r.role,
    organizationId: r.organization_id,
    storeId: r.store_id,
    displayName: r.display_name,
    employeeId,
    mustChangePassword: r.must_change_password,
    reachableStoreIds: reachable,
  };
}

export async function revokeSession(pool: Pool, sessionId: string): Promise<void> {
  await pool.query('UPDATE session SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL', [sessionId]);
}

export async function revokeOtherSessions(pool: Pool, userId: string, keepSessionId: string): Promise<void> {
  await pool.query('UPDATE session SET revoked_at = now() WHERE user_id = $1 AND id <> $2 AND revoked_at IS NULL', [userId, keepSessionId]);
}

/** The CSRF token is derived from the session id with a server secret: nothing extra to store. */
export const csrfFor = (secret: string, sessionId: string) => createHmac('sha256', secret).update(sessionId).digest('base64url');

export function csrfMatches(secret: string, sessionId: string, supplied: string | undefined): boolean {
  if (!supplied) return false;
  const a = Buffer.from(csrfFor(secret, sessionId));
  const b = Buffer.from(supplied);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function readCookie(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return undefined;
}
