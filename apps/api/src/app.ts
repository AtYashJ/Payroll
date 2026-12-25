import { existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import express, { type ErrorRequestHandler, type Express, type Request, type Response } from 'express';
import helmet from 'helmet';
import { ApiError, notFound } from './errors.js';
import type { Pool } from './db/pool.js';

export const API_VERSION = '0.1.0';

export interface AppDeps {
  pool: Pick<Pool, 'query'>;
  /** folder with the built web app; served when it exists */
  webDistDir?: string;
}

export function createApp({ pool, webDistDir }: AppDeps): Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(helmet());
  app.use((req, res, next) => {
    const id = randomUUID();
    res.locals.requestId = id;
    res.setHeader('X-Request-Id', id);
    next();
  });
  app.use(express.json({ limit: '1mb' }));

  const api = express.Router();

  api.get('/health', async (_req: Request, res: Response) => {
    try {
      await pool.query('SELECT 1');
      res.json({ status: 'ok', db: 'up', version: API_VERSION });
    } catch {
      res.status(503).json({ status: 'degraded', db: 'down', version: API_VERSION });
    }
  });

  // any other /api/v1 path is unknown until its task is built
  api.use((_req, _res, next) => next(notFound('No such endpoint')));
  app.use('/api/v1', api);
  app.use('/api', (_req, _res, next) => next(notFound('No such endpoint')));

  // the built web app, same origin as the API (decision D20)
  if (webDistDir && existsSync(path.join(webDistDir, 'index.html'))) {
    app.use(express.static(webDistDir));
    app.get(/^(?!\/api\/).*/, (_req, res) => res.sendFile(path.join(webDistDir, 'index.html')));
  }

  const onError: ErrorRequestHandler = (err, _req, res, _next) => {
    if (err instanceof ApiError) {
      res.status(err.status).json(err.toBody());
      return;
    }
    if (err && typeof err === 'object' && (err as { type?: string }).type === 'entity.parse.failed') {
      res.status(400).json({ code: 'BAD_REQUEST', message: 'Malformed JSON' });
      return;
    }
    if (err && typeof err === 'object' && (err as { type?: string }).type === 'entity.too.large') {
      res.status(413).json({ code: 'PAYLOAD_TOO_LARGE', message: 'Request body too large' });
      return;
    }
    // never leak internals; the request id lets us find the log line
    console.error(`[${String(res.locals.requestId)}]`, err);
    res.status(500).json({ code: 'INTERNAL', message: 'Something went wrong', details: { requestId: res.locals.requestId } });
  };
  app.use(onError);
  return app;
}
