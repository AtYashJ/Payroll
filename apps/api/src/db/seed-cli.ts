import 'dotenv/config';
import { createPool } from './pool.js';
import { seedOrganization, type SeedHead } from './seed.js';

const url = process.env.MIGRATION_DATABASE_URL;
const org = process.env.SEED_ORG_NAME;
if (!url || !org || !process.env.SEED_HEAD_LOGIN || !process.env.SEED_HEAD_PASSWORD) {
  console.error('Set MIGRATION_DATABASE_URL, SEED_ORG_NAME, SEED_HEAD_LOGIN and SEED_HEAD_PASSWORD (see apps/api/.env.example)');
  process.exit(1);
}
const heads: SeedHead[] = [
  { name: process.env.SEED_HEAD_NAME ?? process.env.SEED_HEAD_LOGIN, loginId: process.env.SEED_HEAD_LOGIN, password: process.env.SEED_HEAD_PASSWORD },
];
if (process.env.SEED_HEAD2_LOGIN && process.env.SEED_HEAD2_PASSWORD) {
  heads.push({ name: process.env.SEED_HEAD2_NAME ?? process.env.SEED_HEAD2_LOGIN, loginId: process.env.SEED_HEAD2_LOGIN, password: process.env.SEED_HEAD2_PASSWORD });
}
const pool = createPool(url, 1);
try {
  const r = await seedOrganization(pool, org, heads);
  console.log(r.createdOrganization ? `Created organization "${org}".` : `Organization "${org}" already exists.`);
  if (r.createdHeads.length) console.log(`Created head manager(s): ${r.createdHeads.join(', ')} (they must change the password at first login).`);
  if (r.skippedHeads.length) console.log(`Already existed, left unchanged: ${r.skippedHeads.join(', ')}`);
} catch (err) {
  console.error((err as Error).message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
