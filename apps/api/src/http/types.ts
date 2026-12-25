import type { Request, Response } from 'express';
import type { Config } from '../config.js';
import type { Pool } from '../db/pool.js';

export interface Ctx {
  pool: Pool;
  config: Config;
  /** failed logins within this many seconds count towards the lock (900 = 15 minutes) */
  lockWindowSeconds: number;
  cookieSecure: boolean;
}
export type Handler = (req: Request, res: Response, ctx: Ctx) => Promise<void>;
