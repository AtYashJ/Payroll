import { z } from 'zod';

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  MIGRATION_DATABASE_URL: z.string().min(1).optional(),
  APP_DB_PASSWORD: z.string().min(1).optional(),
  /** secret used to derive the CSRF token of each session; at least 32 characters */
  SESSION_SECRET: z.string().min(32, 'SESSION_SECRET must be at least 32 characters'),
  /** send the session cookie only over HTTPS. On by default in production. */
  COOKIE_SECURE: z.enum(['true', 'false']).optional(),
  /** location of the API contract; defaults to docs/openapi.yaml in the repository */
  OPENAPI_PATH: z.string().min(1).optional(),
  /** folder with the built web app; served by the API when it exists (production) */
  WEB_DIST_DIR: z.string().min(1).optional(),
});

export type Config = z.infer<typeof schema>;

/** Reads and validates settings. Throws one readable message listing every problem. */
export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `  - ${i.path.join('.') || 'config'}: ${i.message}`);
    throw new Error(`Invalid configuration:\n${lines.join('\n')}`);
  }
  return parsed.data;
}
