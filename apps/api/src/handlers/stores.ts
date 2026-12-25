import { z } from 'zod';
import { notFound, ApiError } from '../errors.js';
import { withStoreScope, withTransaction, type Pool } from '../db/pool.js';
import { authOf } from '../http/guard.js';
import { pageParams, toPage } from '../http/paging.js';
import type { Handler } from '../http/types.js';
import { conflict, parseBody, unprocessable } from '../http/validate.js';
import { hashPassword } from '../security/password.js';

const isTimezone = (tz: string) => {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};
const timezone = z.string().min(1).max(64).refine(isTimezone, 'not a known time zone, for example Asia/Kolkata');
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'use YYYY-MM-DD').refine((d) => !Number.isNaN(Date.parse(d)), 'not a real date');

const storeCreate = z.object({ name: z.string().trim().min(1).max(200), address: z.string().max(500).optional(), timezone });
const storeUpdate = z
  .object({ name: z.string().trim().min(1).max(200), address: z.string().max(500), timezone, status: z.enum(['active', 'inactive']) })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'send at least one field to change');
const accountCreate = z.object({
  name: z.string().trim().min(1).max(200),
  loginId: z.string().trim().min(3).max(100),
  temporaryPassword: z.string().min(10).max(500),
});
const employeeCreate = z.object({
  empCode: z.string().trim().min(1).max(50),
  fullName: z.string().trim().min(1).max(200),
  phone: z.string().max(30).optional(),
  designation: z.string().trim().min(1).max(100),
  joiningDate: isoDate,
  weeklyOffDow: z.number().int().min(0).max(6),
  loginId: z.string().trim().min(3).max(100),
  temporaryPassword: z.string().min(10).max(500),
  monthlySalaryPaise: z.number().int().min(1).max(10_000_000_000),
  salaryEffectiveFrom: isoDate.optional(),
});

type StoreRow = { id: string; organization_id: string; name: string; address: string | null; timezone: string; status: string };
const storeView = (r: StoreRow, storeManagerId: string | null) => ({
  id: r.id,
  organizationId: r.organization_id,
  name: r.name,
  address: r.address,
  timezone: r.timezone,
  status: r.status,
  storeManagerId,
});

/** employee id of the active store manager of each given store (the employee table needs a store scope) */
async function storeManagers(pool: Pool, storeIds: string[]): Promise<Map<string, string>> {
  if (storeIds.length === 0) return new Map();
  const rows = await withStoreScope(
    pool,
    storeIds,
    async (c) =>
      (
        await c.query<{ store_id: string; id: string }>(
          `SELECT e.store_id, e.id FROM employee e JOIN user_account u ON u.id = e.user_id
            WHERE u.role = 'store_manager' AND u.status = 'active'`,
        )
      ).rows,
  );
  return new Map(rows.map((r) => [r.store_id, r.id]));
}

async function loadStore(pool: Pool, storeId: string, organizationId: string) {
  const r = (await pool.query<StoreRow>('SELECT id, organization_id, name, address, timezone, status FROM store WHERE id = $1 AND organization_id = $2', [storeId, organizationId])).rows[0];
  if (!r) throw notFound('Store not found');
  return storeView(r, (await storeManagers(pool, [r.id])).get(r.id) ?? null);
}

export const getStores: Handler = async (req, res, ctx) => {
  const auth = authOf(res);
  const page = pageParams(req);
  const rows = (
    await ctx.pool.query<StoreRow>(
      'SELECT id, organization_id, name, address, timezone, status FROM store WHERE organization_id = $1 ORDER BY name, id LIMIT $2 OFFSET $3',
      [auth.organizationId, page.limit + 1, page.offset],
    )
  ).rows;
  const managers = await storeManagers(ctx.pool, rows.map((r) => r.id));
  const out = toPage(rows, page);
  res.json({ items: out.items.map((r) => storeView(r, managers.get(r.id) ?? null)), nextCursor: out.nextCursor });
};

export const postStores: Handler = async (req, res, ctx) => {
  const auth = authOf(res);
  const b = parseBody(storeCreate, req.body);
  const r = (
    await ctx.pool.query<StoreRow>(
      `INSERT INTO store (organization_id, name, address, timezone) VALUES ($1, $2, $3, $4)
       RETURNING id, organization_id, name, address, timezone, status`,
      [auth.organizationId, b.name, b.address ?? null, b.timezone],
    )
  ).rows[0]!;
  res.status(201).json(storeView(r, null));
};

export const getStoresByStoreId: Handler = async (req, res, ctx) => {
  res.json(await loadStore(ctx.pool, String(req.params.storeId), authOf(res).organizationId));
};

export const patchStoresByStoreId: Handler = async (req, res, ctx) => {
  const auth = authOf(res);
  const b = parseBody(storeUpdate, req.body);
  const sets: string[] = [];
  const vals: unknown[] = [req.params.storeId, auth.organizationId];
  for (const [k, v] of Object.entries(b)) {
    vals.push(v);
    sets.push(`${k} = $${vals.length}`);
  }
  const done = await ctx.pool.query(`UPDATE store SET ${sets.join(', ')} WHERE id = $1 AND organization_id = $2`, vals);
  if (!done.rowCount) throw notFound('Store not found');
  res.json(await loadStore(ctx.pool, String(req.params.storeId), auth.organizationId));
};

const UNIQUE_MESSAGES: Record<string, [string, string]> = {
  user_account_login_uq: ['LOGIN_TAKEN', 'That login ID is already used'],
  one_active_store_manager_uq: ['STORE_MANAGER_EXISTS', 'This store already has an active store manager'],
  employee_store_id_emp_code_key: ['EMP_CODE_TAKEN', 'That employee code is already used in this store'],
};
function mapUniqueViolation(err: unknown): never {
  const e = err as { code?: string; constraint?: string };
  if (e.code === '23505' && e.constraint && UNIQUE_MESSAGES[e.constraint]) {
    const [code, message] = UNIQUE_MESSAGES[e.constraint]!;
    throw conflict(code, message);
  }
  throw err;
}

export const postHeadManagers: Handler = async (req, res, ctx) => {
  const auth = authOf(res);
  const b = parseBody(accountCreate, req.body);
  const count = await ctx.pool.query<{ n: number }>("SELECT count(*)::int AS n FROM user_account WHERE organization_id = $1 AND role = 'head_manager' AND status = 'active'", [auth.organizationId]);
  if (count.rows[0]!.n >= 2) throw unprocessable('HEAD_MANAGER_LIMIT', 'An organization has at most two head managers');
  try {
    const r = await ctx.pool.query<{ id: string }>(
      `INSERT INTO user_account (organization_id, role, login_id, password_hash, display_name, must_change_password)
       VALUES ($1, 'head_manager', $2, $3, $4, true) RETURNING id`,
      [auth.organizationId, b.loginId, await hashPassword(b.temporaryPassword), b.name],
    );
    res.status(201).json({ id: r.rows[0]!.id });
  } catch (err) {
    mapUniqueViolation(err);
  }
};

/** a store manager is also a paid employee: account, employee record and first salary are created together */
export const postStoresByStoreIdManager: Handler = async (req, res, ctx) => {
  const auth = authOf(res);
  const storeId = String(req.params.storeId);
  const b = parseBody(employeeCreate, req.body);
  const effectiveFrom = b.salaryEffectiveFrom ?? `${b.joiningDate.slice(0, 7)}-01`;
  if (!effectiveFrom.endsWith('-01')) throw unprocessable('NOT_FIRST_OF_MONTH', 'A salary starts on the first day of a month');
  await loadStore(ctx.pool, storeId, auth.organizationId); // 404 if the store is not in this organization
  const hash = await hashPassword(b.temporaryPassword);

  try {
    const emp = await withStoreScope(ctx.pool, [storeId], async (c) => {
      const u = await c.query<{ id: string }>(
        `INSERT INTO user_account (organization_id, store_id, role, login_id, password_hash, display_name, must_change_password)
         VALUES ($1, $2, 'store_manager', $3, $4, $5, true) RETURNING id`,
        [auth.organizationId, storeId, b.loginId, hash, b.fullName],
      );
      const userId = u.rows[0]!.id;
      const e = await c.query(
        `INSERT INTO employee (store_id, user_id, emp_code, full_name, phone, designation, joining_date, weekly_off_dow)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         RETURNING id, user_id, store_id, emp_code, full_name, phone, designation, joining_date, exit_date, weekly_off_dow, status`,
        [storeId, userId, b.empCode, b.fullName, b.phone ?? null, b.designation, b.joiningDate, b.weeklyOffDow],
      );
      await c.query(
        'INSERT INTO salary_structure (store_id, employee_id, monthly_salary, effective_from, set_by) VALUES ($1, $2, $3, $4, $5)',
        [storeId, e.rows[0].id, (b.monthlySalaryPaise / 100).toFixed(2), effectiveFrom, auth.userId],
      );
      return e.rows[0];
    });
    res.status(201).json({
      id: emp.id,
      userId: emp.user_id,
      storeId: emp.store_id,
      empCode: emp.emp_code,
      fullName: emp.full_name,
      phone: emp.phone,
      designation: emp.designation,
      joiningDate: emp.joining_date,
      exitDate: emp.exit_date,
      weeklyOffDow: emp.weekly_off_dow,
      status: emp.status,
      currentMonthlySalaryPaise: b.monthlySalaryPaise,
    });
  } catch (err) {
    if (err instanceof ApiError) throw err;
    mapUniqueViolation(err);
  }
};
