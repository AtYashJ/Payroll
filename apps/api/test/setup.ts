import 'dotenv/config';

// a fixed secret for tests; real deployments must set their own
process.env.SESSION_SECRET ??= 'test-session-secret-that-is-at-least-32-characters';

if (!process.env.DATABASE_URL || !process.env.MIGRATION_DATABASE_URL) {
  console.warn(
    '\n  [paynest] DATABASE_URL / MIGRATION_DATABASE_URL are not set: the database tests are SKIPPED.\n' +
      '  Copy .env.example to .env, create the database, run "npm run db:migrate", then run the tests again.\n',
  );
}
