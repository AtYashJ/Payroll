import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPool } from './pool.js';
import { migrate } from './migrate.js';

const url = process.env.MIGRATION_DATABASE_URL;
if (!url) {
  console.error('MIGRATION_DATABASE_URL is not set (see apps/api/.env.example)');
  process.exit(1);
}
const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../db/migrations');
const pool = createPool(url, 1);
try {
  const r = await migrate(pool, dir, { appDbPassword: process.env.APP_DB_PASSWORD });
  console.log(r.applied.length ? `Applied: ${r.applied.join(', ')}` : 'Database is up to date.');
  if (r.alreadyApplied.length) console.log(`Already applied: ${r.alreadyApplied.join(', ')}`);
} catch (err) {
  console.error((err as Error).message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
