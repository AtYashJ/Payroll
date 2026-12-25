import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { hashPassword } from '../src/security/password.js';
import { buildWorld, hasDb, PASSWORD, signIn, type World } from './helpers/world.js';

describe.skipIf(!hasDb)('authentication', () => {
  let w: World;
  beforeAll(async () => { w = await buildWorld(); });
  afterAll(async () => { await w.cleanup(); });

  /** a throwaway user in store A so tests that change passwords or lock accounts do not disturb the shared sessions */
  async function mkUser(prefix: string, mustChange = false) {
    const loginId = `${prefix}-${randomUUID().slice(0, 8)}`;
    await w.owner.query(
      `INSERT INTO user_account (organization_id, store_id, role, login_id, password_hash, display_name, must_change_password)
       VALUES ($1, $2, 'employee', $3, $4, $5, $6)`,
      [w.org1.organizationId, w.storeA, loginId, await hashPassword(PASSWORD), `User ${prefix}`, mustChange],
    );
    return loginId;
  }
  const post = (path: string, body: object) => request(w.app).post(`/api/v1${path}`).send(body);

  describe('login', () => {
    it('returns the profile and a CSRF token, and sets a protected cookie', async () => {
      const id = await mkUser('login');
      const res = await post('/auth/login', { loginId: id, password: PASSWORD });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ role: 'employee', name: 'User login', storeId: w.storeA, mustChangePassword: false });
      expect(res.body.csrfToken).toMatch(/^[A-Za-z0-9_-]{20,}$/);
      expect(res.body.stores).toEqual([expect.objectContaining({ id: w.storeA })]);
      const cookie = String(res.headers['set-cookie']);
      expect(cookie).toMatch(/paynest_session=/);
      expect(cookie).toMatch(/HttpOnly/i);
      expect(cookie).toMatch(/SameSite=Lax/i);
      expect(cookie).toMatch(/Path=\//);
    });
    it('stores only a hash of the session token', async () => {
      const id = await mkUser('hash');
      const res = await post('/auth/login', { loginId: id, password: PASSWORD });
      const token = /paynest_session=([^;]+)/.exec(String(res.headers['set-cookie']))![1]!;
      const raw = await w.owner.query('SELECT 1 FROM session WHERE token_hash = $1', [decodeURIComponent(token)]);
      expect(raw.rowCount).toBe(0);
    });
    it('login ID is not case sensitive', async () => {
      const id = await mkUser('case');
      expect((await post('/auth/login', { loginId: id.toUpperCase(), password: PASSWORD })).status).toBe(200);
    });
    it('a wrong password and an unknown ID look exactly the same', async () => {
      const id = await mkUser('same');
      const wrong = await post('/auth/login', { loginId: id, password: 'not the password' });
      const unknown = await post('/auth/login', { loginId: `nobody-${randomUUID()}`, password: PASSWORD });
      expect(wrong.status).toBe(401);
      expect(unknown.status).toBe(401);
      expect(wrong.body).toEqual(unknown.body);
      expect(wrong.body.code).toBe('INVALID_CREDENTIALS');
    });
    it('rejects an empty or malformed request', async () => {
      expect((await post('/auth/login', {})).status).toBe(400);
      expect((await post('/auth/login', { loginId: 'x', password: 123 })).status).toBe(400);
    });
    it('an inactive account cannot sign in', async () => {
      const id = await mkUser('inactive');
      await w.owner.query("UPDATE user_account SET status = 'inactive' WHERE login_id = $1", [id]);
      expect((await post('/auth/login', { loginId: id, password: PASSWORD })).status).toBe(401);
    });
  });

  describe('lock after repeated failures', () => {
    const short = () => createApp({ pool: w.appPool, config: w.config, lockWindowSeconds: 2, loginRateLimit: 100000 });
    const attempt = (app: ReturnType<typeof short>, loginId: string, password: string) =>
      request(app).post('/api/v1/auth/login').send({ loginId, password });

    it('locks after 5 failures, then unlocks when the window passes', async () => {
      const app = short();
      const id = await mkUser('lock');
      for (let i = 0; i < 5; i++) expect((await attempt(app, id, 'wrong-password')).status).toBe(401);
      const locked = await attempt(app, id, PASSWORD); // even the right password is refused while locked
      expect(locked.status).toBe(429);
      expect(locked.body.code).toBe('TOO_MANY_ATTEMPTS');
      expect(locked.headers['retry-after']).toBe('2');
      await new Promise((r) => setTimeout(r, 2300));
      expect((await attempt(app, id, PASSWORD)).status).toBe(200);
    });
    it('an unknown ID is locked in the same way, so IDs cannot be discovered', async () => {
      const app = short();
      const ghost = `ghost-${randomUUID()}`;
      for (let i = 0; i < 5; i++) expect((await attempt(app, ghost, 'x')).status).toBe(401);
      expect((await attempt(app, ghost, 'x')).status).toBe(429);
    });
    it('a successful login resets the count', async () => {
      const app = short();
      const id = await mkUser('reset');
      for (let i = 0; i < 4; i++) await attempt(app, id, 'wrong-password');
      expect((await attempt(app, id, PASSWORD)).status).toBe(200);
      for (let i = 0; i < 4; i++) expect((await attempt(app, id, 'wrong-password')).status).toBe(401);
    });
    it('also limits attempts per IP address', async () => {
      const app = createApp({ pool: w.appPool, config: w.config, loginRateLimit: 3 });
      const codes: number[] = [];
      for (let i = 0; i < 5; i++) codes.push((await attempt(app as never, `x-${i}`, 'y')).status);
      expect(codes.slice(0, 3)).toEqual([401, 401, 401]);
      expect(codes.slice(3)).toEqual([429, 429]);
    });
  });

  describe('session', () => {
    it('logout ends the session, even if the cookie is replayed', async () => {
      const id = await mkUser('logout');
      const s = await signIn(w.app, id);
      const cookie = String((await post('/auth/login', { loginId: id, password: PASSWORD })).headers['set-cookie']).split(';')[0]!;
      expect((await s.agent.get('/api/v1/auth/me')).status).toBe(200);
      expect((await s.agent.post('/api/v1/auth/logout').set('X-CSRF-Token', s.csrf)).status).toBe(204);
      expect((await s.agent.get('/api/v1/auth/me')).status).toBe(401);
      // the second login's cookie still works (separate session), proving logout only ended its own
      expect((await request(w.app).get('/api/v1/auth/me').set('Cookie', cookie)).status).toBe(200);
    });
    it('a tampered or made-up cookie is refused', async () => {
      const res = await request(w.app).get('/api/v1/auth/me').set('Cookie', 'paynest_session=not-a-real-token');
      expect(res.status).toBe(401);
      expect(res.body.code).toBe('UNAUTHENTICATED');
    });
    it('expires after 30 minutes idle', async () => {
      const s = await signIn(w.app, await mkUser('idle'));
      await w.owner.query("UPDATE session SET last_seen_at = now() - interval '31 minutes' WHERE user_id = $1", [s.me.id]);
      expect((await s.agent.get('/api/v1/auth/me')).status).toBe(401);
    });
    it('expires 12 hours after sign-in, however active', async () => {
      const s = await signIn(w.app, await mkUser('abs'));
      await w.owner.query("UPDATE session SET expires_at = now() - interval '1 second' WHERE user_id = $1", [s.me.id]);
      expect((await s.agent.get('/api/v1/auth/me')).status).toBe(401);
    });
    it('stops working the moment the account is deactivated', async () => {
      const s = await signIn(w.app, await mkUser('deact'));
      await w.owner.query("UPDATE user_account SET status = 'inactive' WHERE id = $1", [s.me.id]);
      expect((await s.agent.get('/api/v1/auth/me')).status).toBe(401);
    });
  });

  describe('CSRF protection', () => {
    it('refuses a change without the token, or with a wrong one', async () => {
      const s = await signIn(w.app, await mkUser('csrf'));
      const none = await s.agent.post('/api/v1/auth/logout');
      expect(none.status).toBe(403);
      expect(none.body.code).toBe('CSRF_INVALID');
      expect((await s.agent.post('/api/v1/auth/logout').set('X-CSRF-Token', 'wrong')).status).toBe(403);
      expect((await s.agent.post('/api/v1/auth/logout').set('X-CSRF-Token', s.csrf)).status).toBe(204);
    });
    it('a token from another session does not work', async () => {
      const a = await signIn(w.app, await mkUser('csrfa'));
      const b = await signIn(w.app, await mkUser('csrfb'));
      expect((await a.agent.post('/api/v1/auth/logout').set('X-CSRF-Token', b.csrf)).status).toBe(403);
    });
    it('reading needs no token', async () => {
      const s = await signIn(w.app, await mkUser('csrfget'));
      expect((await s.agent.get('/api/v1/auth/me')).status).toBe(200);
    });
  });

  describe('changing the password', () => {
    const change = (s: Awaited<ReturnType<typeof signIn>>, body: object) =>
      s.agent.post('/api/v1/auth/change-password').set('X-CSRF-Token', s.csrf).send(body);

    it('checks the current password and the new one', async () => {
      const s = await signIn(w.app, await mkUser('pw1'));
      expect((await change(s, { currentPassword: 'wrong-current', newPassword: 'a-new-long-password' })).body.code).toBe('CURRENT_PASSWORD_WRONG');
      const short = await change(s, { currentPassword: PASSWORD, newPassword: 'short' });
      expect([short.status, short.body.code]).toEqual([422, 'PASSWORD_POLICY']);
      expect((await change(s, { currentPassword: PASSWORD, newPassword: PASSWORD })).body.code).toBe('PASSWORD_POLICY');
    });
    it('switches to the new password and signs out every other session', async () => {
      const id = await mkUser('pw2');
      const first = await signIn(w.app, id);
      const second = await signIn(w.app, id);
      expect((await change(first, { currentPassword: PASSWORD, newPassword: 'brand-new-password-1' })).status).toBe(204);
      expect((await first.agent.get('/api/v1/auth/me')).status).toBe(200); // the session that changed it stays
      expect((await second.agent.get('/api/v1/auth/me')).status).toBe(401); // every other one is ended
      expect((await post('/auth/login', { loginId: id, password: PASSWORD })).status).toBe(401);
      expect((await post('/auth/login', { loginId: id, password: 'brand-new-password-1' })).status).toBe(200);
    });
    it('a temporary password must be changed before anything else works', async () => {
      const s = await signIn(w.app, await mkUser('temp', true));
      expect(s.me.mustChangePassword).toBe(true);
      const blocked = await s.agent.get(`/api/v1/stores/${w.storeA}`);
      expect([blocked.status, blocked.body.code]).toEqual([403, 'PASSWORD_CHANGE_REQUIRED']);
      expect((await s.agent.get('/api/v1/auth/me')).status).toBe(200);
      expect((await change(s, { currentPassword: PASSWORD, newPassword: 'my-own-new-password' })).status).toBe(204);
      expect((await s.agent.get(`/api/v1/stores/${w.storeA}`)).status).toBe(200);
      expect((await s.agent.get('/api/v1/auth/me')).body.mustChangePassword).toBe(false);
    });
  });

  describe('profile', () => {
    it('a head manager reaches every store of the company, a store manager only their own', async () => {
      const head = (await w.sessions.head1.agent.get('/api/v1/auth/me')).body;
      expect(head.stores.map((s: any) => s.id).sort()).toEqual([w.storeA, w.storeB].sort());
      expect(head.storeId).toBeNull();
      const mgr = (await w.sessions.mgrA.agent.get('/api/v1/auth/me')).body;
      expect(mgr.stores.map((s: any) => s.id)).toEqual([w.storeA]);
      expect(mgr.employeeId).toEqual(expect.any(String)); // a store manager is also a paid employee
    });
    it('notices are empty until a module produces some', async () => {
      const res = await w.sessions.empA.agent.get('/api/v1/me/notices');
      expect([res.status, res.body]).toEqual([200, []]);
    });
  });
});
