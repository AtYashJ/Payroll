import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { createPool } from '../src/db/pool.js';

const okPool = { query: async () => ({ rows: [], rowCount: 0 }) } as never;
const downPool = { query: async () => { throw new Error('connection refused'); } } as never;

describe('API shell', () => {
  it('health is ok when the database answers', async () => {
    const res = await request(createApp({ pool: okPool })).get('/api/v1/health');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'ok', db: 'up' });
  });
  it('health reports 503 when the database is down', async () => {
    const res = await request(createApp({ pool: downPool })).get('/api/v1/health');
    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({ status: 'degraded', db: 'down' });
  });
  it('unknown endpoints return the standard error body', async () => {
    const res = await request(createApp({ pool: okPool })).get('/api/v1/nothing-here');
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ code: 'NOT_FOUND', message: 'No such endpoint' });
  });
  it('malformed JSON returns 400 with the standard error body', async () => {
    const res = await request(createApp({ pool: okPool })).post('/api/v1/health').set('Content-Type', 'application/json').send('{bad');
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('BAD_REQUEST');
  });
  it('sends a request id and hides the framework header', async () => {
    const res = await request(createApp({ pool: okPool })).get('/api/v1/health');
    expect(res.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(res.headers['x-content-type-options']).toBe('nosniff'); // helmet
  });
});

describe.skipIf(!process.env.DATABASE_URL)('API shell with the real database', () => {
  it('health is ok against PostgreSQL', async () => {
    const pool = createPool(process.env.DATABASE_URL!, 2);
    try {
      const res = await request(createApp({ pool })).get('/api/v1/health');
      expect(res.status).toBe(200);
    } finally {
      await pool.end();
    }
  });
});
