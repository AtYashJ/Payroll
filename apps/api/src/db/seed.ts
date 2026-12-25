import { hashPassword } from '../security/password.js';
import type { Pool } from './pool.js';
import { withTransaction } from './pool.js';

export interface SeedHead {
  name: string;
  loginId: string;
  password: string;
}
export interface SeedResult {
  organizationId: string;
  createdOrganization: boolean;
  createdHeads: string[];
  skippedHeads: string[];
}

/**
 * Creates the organization and its head managers. There is no admin screen in version 1,
 * so this is how a company is set up. Safe to run again: existing records are left alone.
 */
export async function seedOrganization(pool: Pool, orgName: string, heads: SeedHead[]): Promise<SeedResult> {
  if (!orgName.trim()) throw new Error('organization name is required');
  if (heads.length < 1 || heads.length > 2) throw new Error('an organization has one or two head managers');
  const hashes = await Promise.all(heads.map((h) => hashPassword(h.password)));

  return withTransaction(pool, async (c) => {
    const existing = await c.query<{ id: string }>('SELECT id FROM organization WHERE name = $1 ORDER BY created_at LIMIT 1', [orgName]);
    let organizationId = existing.rows[0]?.id;
    const createdOrganization = organizationId === undefined;
    if (organizationId === undefined) {
      organizationId = (await c.query<{ id: string }>('INSERT INTO organization (name) VALUES ($1) RETURNING id', [orgName])).rows[0]!.id;
    }
    const createdHeads: string[] = [];
    const skippedHeads: string[] = [];
    for (const [i, h] of heads.entries()) {
      const exists = await c.query('SELECT 1 FROM user_account WHERE lower(login_id) = lower($1)', [h.loginId]);
      if (exists.rowCount) {
        skippedHeads.push(h.loginId);
        continue;
      }
      await c.query(
        `INSERT INTO user_account (organization_id, role, login_id, password_hash, display_name, must_change_password)
         VALUES ($1, 'head_manager', $2, $3, $4, true)`,
        [organizationId, h.loginId, hashes[i], h.name],
      );
      createdHeads.push(h.loginId);
    }
    return { organizationId, createdOrganization, createdHeads, skippedHeads };
  });
}
