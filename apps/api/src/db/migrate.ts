import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { Pool } from './pool.js';

const FILE = /^\d{4}_[a-z0-9_]+\.sql$/;

export interface MigrationResult {
  applied: string[];
  alreadyApplied: string[];
}

/**
 * Applies db/migrations/*.sql in order, once each. The checksum of every applied file is
 * stored, and a changed file is refused: an applied migration is never edited. A mistake
 * is fixed with a new file (0003, 0004, ...).
 */
export async function migrate(pool: Pool, dir: string, options: { appDbPassword?: string } = {}): Promise<MigrationResult> {
  const files = (await readdir(dir)).filter((f) => FILE.test(f)).sort();
  const result: MigrationResult = { applied: [], alreadyApplied: [] };

  const client = await pool.connect();
  try {
    await client.query('SELECT pg_advisory_lock(727274)'); // one migrator at a time
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      filename   text PRIMARY KEY,
      checksum   text NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now())`);

    const done = new Map<string, string>(
      (await client.query<{ filename: string; checksum: string }>('SELECT filename, checksum FROM schema_migrations')).rows.map(
        (r) => [r.filename, r.checksum],
      ),
    );

    for (const file of files) {
      const sql = await readFile(path.join(dir, file), 'utf8');
      const checksum = createHash('sha256').update(sql).digest('hex');
      const known = done.get(file);
      if (known !== undefined) {
        if (known !== checksum) {
          throw new Error(`${file} was changed after it was applied. Never edit an applied migration; add a new one.`);
        }
        result.alreadyApplied.push(file);
        continue;
      }
      const ownTransaction = /^\s*BEGIN\s*;/im.test(sql);
      try {
        if (!ownTransaction) await client.query('BEGIN');
        await client.query(sql);
        if (!ownTransaction) await client.query('COMMIT');
      } catch (err) {
        if (!ownTransaction) await client.query('ROLLBACK').catch(() => undefined);
        throw new Error(`${file} failed: ${(err as Error).message}`);
      }
      await client.query('INSERT INTO schema_migrations (filename, checksum) VALUES ($1, $2)', [file, checksum]);
      result.applied.push(file);
    }

    if (options.appDbPassword) {
      // the schema creates the paynest_app role without a login; give it one
      const { rows } = await client.query<{ stmt: string }>("SELECT format('ALTER ROLE paynest_app LOGIN PASSWORD %L', $1::text) AS stmt", [
        options.appDbPassword,
      ]);
      await client.query(rows[0]!.stmt);
    }
  } finally {
    await client.query('SELECT pg_advisory_unlock(727274)').catch(() => undefined);
    client.release();
  }
  return result;
}
