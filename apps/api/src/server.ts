import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { createPool } from './db/pool.js';

const config = loadConfig();
const pool = createPool(config.DATABASE_URL);
const here = path.dirname(fileURLToPath(import.meta.url));
const webDistDir = config.WEB_DIST_DIR ?? path.resolve(here, '../../web/dist');

const server = createApp({ pool, webDistDir, config }).listen(config.PORT, () => {
  console.log(`PayNest API listening on http://localhost:${config.PORT}  (health: /api/v1/health)`);
});

const stop = () => {
  server.close(() => void pool.end().then(() => process.exit(0)));
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
