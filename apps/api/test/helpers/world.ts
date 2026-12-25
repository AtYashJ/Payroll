import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { Express } from 'express';
import { expect } from 'vitest';
import { createApp } from '../../src/app.js';
import { loadConfig } from '../../src/config.js';
import { createPool, type Pool } from '../../src/db/pool.js';
import { seedOrganization } from '../../src/db/seed.js';
import { hashPassword } from '../../src/security/password.js';

export const hasDb = Boolean(process.env.MIGRATION_DATABASE_URL && process.env.DATABASE_URL);
export const PASSWORD = 'a-good-long-password';

export type Agent = ReturnType<typeof request.agent>;
export interface Session {
  agent: Agent;
  csrf: string;
  me: any;
}

export async function signIn(app: Express, loginId: string, password = PASSWORD): Promise<Session> {
  const agent = request.agent(app);
  const res = await agent.post('/api/v1/auth/login').send({ loginId, password });
  expect(res.status, `login as ${loginId}: ${JSON.stringify(res.body)}`).toBe(200);
  return { agent, csrf: res.body.csrfToken, me: res.body };
}

/**
 * A small company world built through the real endpoints wherever they exist:
 *   organization 1: head manager, store A (manager + employee), store B (manager + employee), plus an employee who must still change the password
 *   organization 2: head manager, store X
 */
export async function buildWorld() {
  const tag = randomUUID().slice(0, 8);
  const owner = createPool(process.env.MIGRATION_DATABASE_URL!, 3);
  const appPool = createPool(process.env.DATABASE_URL!, 5);
  const config = loadConfig({ ...process.env, NODE_ENV: 'test' } as Record<string, string>);
  const app = createApp({ pool: appPool, config, lockWindowSeconds: 900, loginRateLimit: 100000 });
  const login = (n: string) => `${n}-${tag}`;

  const org1 = await seedOrganization(owner, `org1-${tag}`, [{ name: 'Head One', loginId: login('head1'), password: PASSWORD }]);
  const org2 = await seedOrganization(owner, `org2-${tag}`, [{ name: 'Head Two', loginId: login('head2'), password: PASSWORD }]);
  await owner.query('UPDATE user_account SET must_change_password = false WHERE organization_id = ANY($1)', [[org1.organizationId, org2.organizationId]]);

  const head1 = await signIn(app, login('head1'));
  const head2 = await signIn(app, login('head2'));

  const mkStore = async (s: Session, name: string) => {
    const r = await s.agent.post('/api/v1/stores').set('X-CSRF-Token', s.csrf).send({ name, timezone: 'Asia/Kolkata' });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return r.body.id as string;
  };
  const storeA = await mkStore(head1, `Store A ${tag}`);
  const storeB = await mkStore(head1, `Store B ${tag}`);
  const storeX = await mkStore(head2, `Store X ${tag}`);

  const mkManager = async (s: Session, storeId: string, n: string) => {
    const r = await s.agent.post(`/api/v1/stores/${storeId}/manager`).set('X-CSRF-Token', s.csrf).send({
      empCode: `M-${n}`, fullName: `Manager ${n}`, designation: 'Store Manager', joiningDate: '2026-01-01', weeklyOffDow: 0,
      loginId: login(`mgr${n}`), temporaryPassword: PASSWORD, monthlySalaryPaise: 5_000_000,
    });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
  };
  await mkManager(head1, storeA, 'a');
  await mkManager(head1, storeB, 'b');
  await mkManager(head2, storeX, 'x');
  await owner.query('UPDATE user_account SET must_change_password = false WHERE organization_id = ANY($1)', [[org1.organizationId, org2.organizationId]]);

  // employees: there is no endpoint for them yet (task 8), so they are inserted directly
  const hash = await hashPassword(PASSWORD);
  const mkEmployee = async (storeId: string, orgId: string, n: string, mustChange: boolean) => {
    const u = await owner.query<{ id: string }>(
      `INSERT INTO user_account (organization_id, store_id, role, login_id, password_hash, display_name, must_change_password)
       VALUES ($1, $2, 'employee', $3, $4, $5, $6) RETURNING id`,
      [orgId, storeId, login(`emp${n}`), hash, `Employee ${n}`, mustChange],
    );
    const e = await owner.query<{ id: string }>(
      `INSERT INTO employee (store_id, user_id, emp_code, full_name, designation, joining_date, weekly_off_dow)
       VALUES ($1, $2, $3, $4, 'Cashier', '2026-01-01', 0) RETURNING id`,
      [storeId, u.rows[0]!.id, `E-${n}`, `Employee ${n}`],
    );
    return { userId: u.rows[0]!.id, employeeId: e.rows[0]!.id };
  };
  const empA = await mkEmployee(storeA, org1.organizationId, 'a', false);
  const empB = await mkEmployee(storeB, org1.organizationId, 'b', false);
  const tempUser = await mkEmployee(storeA, org1.organizationId, 'temp', true);

  const sessions = {
    head1,
    head2,
    mgrA: await signIn(app, login('mgra')),
    mgrB: await signIn(app, login('mgrb')),
    empA: await signIn(app, login('empa')),
    empB: await signIn(app, login('empb')),
  };

  async function cleanup() {
    const orgs = [org1.organizationId, org2.organizationId];
    const stores = [storeA, storeB, storeX];
    await owner.query('DELETE FROM salary_structure WHERE store_id = ANY($1)', [stores]);
    await owner.query('DELETE FROM employee WHERE store_id = ANY($1)', [stores]);
    await owner.query('DELETE FROM user_account WHERE organization_id = ANY($1)', [orgs]);
    await owner.query('DELETE FROM store WHERE organization_id = ANY($1)', [orgs]);
    await owner.query('DELETE FROM organization WHERE id = ANY($1)', [orgs]);
    await owner.end();
    await appPool.end();
  }
  return { tag, app, owner: owner as Pool, appPool, config, login, org1, org2, storeA, storeB, storeX, empA, empB, tempUser, sessions, cleanup };
}
export type World = Awaited<ReturnType<typeof buildWorld>>;
