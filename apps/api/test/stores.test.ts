import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { verifyPassword } from '../src/security/password.js';
import { buildWorld, hasDb, PASSWORD, signIn, type Session, type World } from './helpers/world.js';

describe.skipIf(!hasDb)('stores and managers', () => {
  let w: World;
  beforeAll(async () => { w = await buildWorld(); });
  afterAll(async () => { await w.cleanup(); });

  const send = (s: Session, method: 'post' | 'patch', path: string, body: object) =>
    s.agent[method](`/api/v1${path}`).set('X-CSRF-Token', s.csrf).send(body);

  describe('create and read', () => {
    it('validates a new store', async () => {
      const bad = await send(w.sessions.head1, 'post', '/stores', { name: '', timezone: 'Mars/Phobos' });
      expect(bad.status).toBe(400);
      expect(bad.body.code).toBe('BAD_REQUEST');
      expect(bad.body.details.issues.map((i: any) => i.field).sort()).toEqual(['name', 'timezone']);
    });
    it('lists only the stores of the caller\'s company, with the store manager', async () => {
      const res = await w.sessions.head1.agent.get('/api/v1/stores');
      expect(res.status).toBe(200);
      const ids = res.body.items.map((s: any) => s.id);
      expect(ids).toEqual(expect.arrayContaining([w.storeA, w.storeB]));
      expect(ids).not.toContain(w.storeX);
      expect(res.body.items.find((s: any) => s.id === w.storeA).storeManagerId).toEqual(expect.any(String));
    });
    it('pages through the list with an opaque cursor', async () => {
      const p1 = await w.sessions.head1.agent.get('/api/v1/stores?limit=1');
      expect(p1.body.items).toHaveLength(1);
      expect(p1.body.nextCursor).toEqual(expect.any(String));
      const p2 = await w.sessions.head1.agent.get(`/api/v1/stores?limit=1&cursor=${p1.body.nextCursor}`);
      expect(p2.body.items[0].id).not.toBe(p1.body.items[0].id);
      expect((await w.sessions.head1.agent.get('/api/v1/stores?limit=0')).status).toBe(400);
      expect((await w.sessions.head1.agent.get('/api/v1/stores?cursor=garbage')).status).toBe(400);
    });
    it('a store manager and an employee can read their own store only', async () => {
      expect((await w.sessions.mgrA.agent.get(`/api/v1/stores/${w.storeA}`)).status).toBe(200);
      expect((await w.sessions.empA.agent.get(`/api/v1/stores/${w.storeA}`)).status).toBe(200);
      expect((await w.sessions.mgrA.agent.get(`/api/v1/stores/${w.storeB}`)).status).toBe(404);
      expect((await w.sessions.head1.agent.get(`/api/v1/stores/${w.storeX}`)).status).toBe(404);
    });
    it('only head managers list stores or create them', async () => {
      expect((await w.sessions.mgrA.agent.get('/api/v1/stores')).status).toBe(403);
      expect((await send(w.sessions.mgrA, 'post', '/stores', { name: 'Sneaky', timezone: 'Asia/Kolkata' })).status).toBe(403);
    });
  });

  describe('update', () => {
    it('a head manager can rename and deactivate; nothing to change is refused', async () => {
      const made = await send(w.sessions.head1, 'post', '/stores', { name: 'Temp store', timezone: 'Asia/Kolkata', address: '1 Main Road' });
      expect(made.status).toBe(201);
      const id = made.body.id;
      const patched = await send(w.sessions.head1, 'patch', `/stores/${id}`, { name: 'Renamed', status: 'inactive' });
      expect(patched.status).toBe(200);
      expect(patched.body).toMatchObject({ name: 'Renamed', status: 'inactive', address: '1 Main Road', storeManagerId: null });
      expect((await send(w.sessions.head1, 'patch', `/stores/${id}`, {})).status).toBe(400);
      expect((await send(w.sessions.head1, 'patch', `/stores/${id}`, { timezone: 'nope' })).status).toBe(400);
    });
    it('a store manager cannot change the store, and another company cannot see it', async () => {
      expect((await send(w.sessions.mgrA, 'patch', `/stores/${w.storeA}`, { name: 'x' })).status).toBe(403);
      expect((await send(w.sessions.head2, 'patch', `/stores/${w.storeA}`, { name: 'x' })).status).toBe(404);
    });
  });

  describe('store manager', () => {
    const body = (over: object = {}) => ({
      empCode: 'M-new', fullName: 'New Manager', designation: 'Store Manager', joiningDate: '2026-03-15', weeklyOffDow: 1,
      loginId: `newmgr-${w.tag}`, temporaryPassword: 'a-temporary-password', monthlySalaryPaise: 4_550_075, ...over,
    });
    it('creates the account, employee record and first salary together', async () => {
      const store = (await send(w.sessions.head1, 'post', '/stores', { name: 'Fresh store', timezone: 'Asia/Kolkata' })).body.id;
      const res = await send(w.sessions.head1, 'post', `/stores/${store}/manager`, body());
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ storeId: store, fullName: 'New Manager', joiningDate: '2026-03-15', weeklyOffDow: 1, status: 'active', currentMonthlySalaryPaise: 4_550_075 });

      const acct = (await w.owner.query('SELECT role, store_id, display_name, must_change_password, password_hash FROM user_account WHERE id = $1', [res.body.userId])).rows[0];
      expect(acct).toMatchObject({ role: 'store_manager', store_id: store, display_name: 'New Manager', must_change_password: true });
      expect(acct.password_hash).not.toContain('a-temporary-password');
      expect(await verifyPassword(acct.password_hash, 'a-temporary-password')).toBe(true);

      const sal = (await w.owner.query('SELECT monthly_salary::text AS s, effective_from::text AS f, set_by FROM salary_structure WHERE employee_id = $1', [res.body.id])).rows[0];
      expect(sal).toMatchObject({ s: '45500.75', f: '2026-03-01' }); // starts on the first of the joining month
      expect(sal.set_by).toBeTruthy();

      const listed = (await w.sessions.head1.agent.get(`/api/v1/stores/${store}`)).body;
      expect(listed.storeManagerId).toBe(res.body.id);
      await w.owner.query('DELETE FROM salary_structure WHERE store_id = $1', [store]);
      await w.owner.query('DELETE FROM employee WHERE store_id = $1', [store]);
      await w.owner.query('DELETE FROM user_account WHERE store_id = $1', [store]);
    });
    it('a store has exactly one active store manager, and login IDs are unique', async () => {
      const dup = await send(w.sessions.head1, 'post', `/stores/${w.storeA}/manager`, body({ loginId: `other-${w.tag}`, empCode: 'M-other' }));
      expect([dup.status, dup.body.code]).toEqual([409, 'STORE_MANAGER_EXISTS']);
      const store = (await send(w.sessions.head1, 'post', '/stores', { name: 'Login clash store', timezone: 'Asia/Kolkata' })).body.id;
      const clash = await send(w.sessions.head1, 'post', `/stores/${store}/manager`, body({ loginId: w.login('MGRA'), empCode: 'M-clash' }));
      expect([clash.status, clash.body.code]).toEqual([409, 'LOGIN_TAKEN']);
      const none = await w.owner.query('SELECT 1 FROM employee WHERE store_id = $1', [store]);
      expect(none.rowCount).toBe(0); // the failed attempt left nothing half-created
    });
    it('rejects bad input without creating anything', async () => {
      const store = (await send(w.sessions.head1, 'post', '/stores', { name: 'Validation store', timezone: 'Asia/Kolkata' })).body.id;
      expect((await send(w.sessions.head1, 'post', `/stores/${store}/manager`, body({ monthlySalaryPaise: 0 }))).status).toBe(400);
      expect((await send(w.sessions.head1, 'post', `/stores/${store}/manager`, body({ monthlySalaryPaise: 100.5 }))).status).toBe(400);
      expect((await send(w.sessions.head1, 'post', `/stores/${store}/manager`, body({ temporaryPassword: 'short' }))).status).toBe(400);
      expect((await send(w.sessions.head1, 'post', `/stores/${store}/manager`, body({ joiningDate: '2026-13-45' }))).status).toBe(400);
      const notFirst = await send(w.sessions.head1, 'post', `/stores/${store}/manager`, body({ salaryEffectiveFrom: '2026-03-15' }));
      expect([notFirst.status, notFirst.body.code]).toEqual([422, 'NOT_FIRST_OF_MONTH']);
      expect((await w.owner.query('SELECT 1 FROM user_account WHERE store_id = $1', [store])).rowCount).toBe(0);
    });
    it('only a head manager of the same company may do it', async () => {
      expect((await send(w.sessions.mgrA, 'post', `/stores/${w.storeA}/manager`, body())).status).toBe(403);
      expect((await send(w.sessions.head2, 'post', `/stores/${w.storeA}/manager`, body())).status).toBe(404);
    });
  });

  describe('head managers', () => {
    it('allows a second head manager but not a third, and not a duplicate login', async () => {
      const second = await send(w.sessions.head1, 'post', '/head-managers', { name: 'Second Head', loginId: `second-${w.tag}`, temporaryPassword: 'a-temporary-password' });
      expect(second.status).toBe(201);
      const newHead = await signIn(w.app, `second-${w.tag}`, 'a-temporary-password');
      expect(newHead.me).toMatchObject({ role: 'head_manager', mustChangePassword: true, name: 'Second Head' });
      const third = await send(w.sessions.head1, 'post', '/head-managers', { name: 'Third', loginId: `third-${w.tag}`, temporaryPassword: 'a-temporary-password' });
      expect([third.status, third.body.code]).toEqual([422, 'HEAD_MANAGER_LIMIT']);
      const dup = await send(w.sessions.head2, 'post', '/head-managers', { name: 'Dup', loginId: `second-${w.tag}`, temporaryPassword: 'a-temporary-password' });
      expect([dup.status, dup.body.code]).toEqual([409, 'LOGIN_TAKEN']);
    });
    it('store managers cannot create head managers', async () => {
      expect((await send(w.sessions.mgrA, 'post', '/head-managers', { name: 'x', loginId: 'abc', temporaryPassword: 'a-temporary-password' })).status).toBe(403);
    });
  });
});
