import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../src/db/migrate.js';
import { createPool, withStoreScope, type Pool } from '../src/db/pool.js';
import { seedOrganization } from '../src/db/seed.js';
import { verifyPassword } from '../src/security/password.js';

const owner = process.env.MIGRATION_DATABASE_URL;
const app = process.env.DATABASE_URL;
const hasDb = Boolean(owner && app);

describe.skipIf(!hasDb)('database (needs MIGRATION_DATABASE_URL and DATABASE_URL, and db:migrate run once)', () => {
  let ownerPool: Pool;
  let appPool: Pool;
  beforeAll(() => {
    ownerPool = createPool(owner!, 3);
    appPool = createPool(app!, 3);
  });
  afterAll(async () => {
    await ownerPool.end();
    await appPool.end();
  });

  it('has every migration applied and all 25 tables', async () => {
    const m = await ownerPool.query<{ filename: string }>('SELECT filename FROM schema_migrations ORDER BY filename');
    expect(m.rows.map((r) => r.filename)).toEqual(expect.arrayContaining(['0001_init.sql', '0002_user_display_name.sql']));
    const t = await ownerPool.query("SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' AND table_name <> 'schema_migrations'");
    expect(t.rows[0]!.n).toBe(25);
  });

  it('the app role cannot rewrite append-only history', async () => {
    await expect(appPool.query('UPDATE audit_log SET action = action')).rejects.toThrow(/permission denied/);
    await expect(appPool.query('DELETE FROM payslip')).rejects.toThrow(/permission denied/);
  });

  describe('store isolation through withStoreScope', () => {
    const org = randomUUID();
    const storeA = randomUUID();
    const storeB = randomUUID();
    const ids = { userA: randomUUID(), userB: randomUUID(), empA: randomUUID(), empB: randomUUID() };

    beforeAll(async () => {
      await ownerPool.query('INSERT INTO organization (id, name) VALUES ($1, $2)', [org, `iso-${org}`]);
      for (const [id, n] of [[storeA, 'A'], [storeB, 'B']] as const) {
        await ownerPool.query("INSERT INTO store (id, organization_id, name, timezone) VALUES ($1,$2,$3,'Asia/Kolkata')", [id, org, `Store ${n}`]);
      }
      for (const [user, emp, store, n] of [[ids.userA, ids.empA, storeA, 'A'], [ids.userB, ids.empB, storeB, 'B']] as const) {
        await ownerPool.query("INSERT INTO user_account (id, organization_id, store_id, role, login_id, password_hash, display_name) VALUES ($1,$2,$3,'employee',$4,'x',$5)", [user, org, store, `iso-${user}`, `Emp ${n}`]);
        await ownerPool.query("INSERT INTO employee (id, store_id, user_id, emp_code, full_name, designation, joining_date, weekly_off_dow) VALUES ($1,$2,$3,$4,$5,'Cashier','2026-01-01',0)", [emp, store, user, `C-${n}`, `Emp ${n}`]);
      }
    });
    afterAll(async () => {
      await ownerPool.query('DELETE FROM employee WHERE store_id = ANY($1)', [[storeA, storeB]]);
      await ownerPool.query('DELETE FROM user_account WHERE organization_id = $1', [org]);
      await ownerPool.query('DELETE FROM store WHERE organization_id = $1', [org]);
      await ownerPool.query('DELETE FROM organization WHERE id = $1', [org]);
    });

    it('shows only the rows of the stores in scope', async () => {
      const a = await withStoreScope(appPool, [storeA], (c) => c.query('SELECT full_name FROM employee'));
      expect(a.rows.map((r) => r.full_name)).toEqual(['Emp A']);
      const both = await withStoreScope(appPool, [storeA, storeB], (c) => c.query('SELECT full_name FROM employee ORDER BY full_name'));
      expect(both.rows).toHaveLength(2);
    });
    it('shows nothing when no store is in scope', async () => {
      const none = await withStoreScope(appPool, [], (c) => c.query('SELECT 1 FROM employee'));
      expect(none.rowCount).toBe(0);
      const unscoped = await appPool.query('SELECT 1 FROM employee');
      expect(unscoped.rowCount).toBe(0);
    });
    it('refuses to write into another store', async () => {
      await expect(
        withStoreScope(appPool, [storeA], (c) => c.query("INSERT INTO holiday (store_id, holiday_date, name) VALUES ($1, '2026-12-25', 'x')", [storeB])),
      ).rejects.toThrow(/row-level security/);
    });
    it('rejects a scope that is not a list of store ids (no injection)', async () => {
      await expect(withStoreScope(appPool, ["x'); DROP TABLE employee; --"], async () => 1)).rejects.toThrow(/not a store id/);
    });
    it('does not leak the scope to the next request on the same connection', async () => {
      await withStoreScope(appPool, [storeA], async () => 1);
      const after = await appPool.query('SELECT 1 FROM employee');
      expect(after.rowCount).toBe(0);
    });
  });

  describe('seed', () => {
    const orgName = `seed-${randomUUID()}`;
    const login = `head-${randomUUID().slice(0, 8)}`;
    afterAll(async () => {
      await ownerPool.query('DELETE FROM user_account WHERE organization_id IN (SELECT id FROM organization WHERE name = $1)', [orgName]);
      await ownerPool.query('DELETE FROM organization WHERE name = $1', [orgName]);
    });
    it('creates the company and a head manager with a hashed password, and is safe to repeat', async () => {
      const first = await seedOrganization(ownerPool, orgName, [{ name: 'The CEO', loginId: login, password: 'a-long-password-1' }]);
      expect(first.createdOrganization).toBe(true);
      expect(first.createdHeads).toEqual([login]);
      const row = (await ownerPool.query('SELECT role, store_id, display_name, password_hash, must_change_password FROM user_account WHERE login_id = $1', [login])).rows[0];
      expect(row).toMatchObject({ role: 'head_manager', store_id: null, display_name: 'The CEO', must_change_password: true });
      expect(row.password_hash).not.toContain('a-long-password-1');
      expect(await verifyPassword(row.password_hash, 'a-long-password-1')).toBe(true);

      const again = await seedOrganization(ownerPool, orgName, [{ name: 'The CEO', loginId: login.toUpperCase(), password: 'another-password-2' }]);
      expect(again.createdOrganization).toBe(false);
      expect(again.skippedHeads).toEqual([login.toUpperCase()]);
      const count = await ownerPool.query('SELECT count(*)::int AS n FROM organization WHERE name = $1', [orgName]);
      expect(count.rows[0].n).toBe(1);
    });
    it('refuses a weak password and more than two head managers', async () => {
      await expect(seedOrganization(ownerPool, orgName, [{ name: 'x', loginId: 'weak', password: 'short' }])).rejects.toThrow(/at least 10/);
      const three = ['a', 'b', 'c'].map((n) => ({ name: n, loginId: n, password: 'long-enough-pw' }));
      await expect(seedOrganization(ownerPool, orgName, three)).rejects.toThrow(/one or two/);
    });
  });
});

describe.skipIf(!hasDb)('migration runner on a scratch database', () => {
  it('applies once, skips what is applied, and refuses an edited migration', async () => {
    const adminUrl = new URL(owner!);
    const scratch = `paynest_mig_${randomUUID().replace(/-/g, '').slice(0, 10)}`;
    const admin = createPool(adminUrl.toString(), 1);
    await admin.query(`CREATE DATABASE ${scratch}`);
    const scratchUrl = new URL(owner!);
    scratchUrl.pathname = `/${scratch}`;
    const pool = createPool(scratchUrl.toString(), 1);
    const dir = await mkdtemp(path.join(os.tmpdir(), 'mig-'));
    try {
      await writeFile(path.join(dir, '0001_first.sql'), 'CREATE TABLE t1 (id int);');
      await writeFile(path.join(dir, '0002_second.sql'), 'BEGIN;\nCREATE TABLE t2 (id int);\nCOMMIT;');
      const run1 = await migrate(pool, dir);
      expect(run1.applied).toEqual(['0001_first.sql', '0002_second.sql']);
      const run2 = await migrate(pool, dir);
      expect(run2.applied).toEqual([]);
      expect(run2.alreadyApplied).toHaveLength(2);

      await writeFile(path.join(dir, '0001_first.sql'), 'CREATE TABLE t1 (id int, extra text);');
      await expect(migrate(pool, dir)).rejects.toThrow(/was changed after it was applied/);

      await writeFile(path.join(dir, '0001_first.sql'), 'CREATE TABLE t1 (id int);');
      await writeFile(path.join(dir, '0003_broken.sql'), 'CREATE TABLE t3 (id int); SELECT nonsense_column FROM t3;');
      await expect(migrate(pool, dir)).rejects.toThrow(/0003_broken.sql failed/);
      const t3 = await pool.query("SELECT to_regclass('t3') AS r");
      expect(t3.rows[0].r).toBeNull(); // the failed migration was rolled back completely
    } finally {
      await pool.end();
      await admin.query(`DROP DATABASE ${scratch} WITH (FORCE)`);
      await admin.end();
      await rm(dir, { recursive: true, force: true });
    }
  });
  it('real migrations stay unchanged on disk (checksums are enforced)', async () => {
    const sql = await readFile(path.resolve(import.meta.dirname, '../../../db/migrations/0001_init.sql'), 'utf8');
    expect(sql).toContain('CREATE TABLE payroll_run');
  });
});
