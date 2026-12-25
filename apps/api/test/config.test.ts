import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';

describe('config', () => {
  it('reads valid settings and applies the port default', () => {
    const c = loadConfig({ DATABASE_URL: 'postgres://u:p@localhost:5432/db', SESSION_SECRET: 'x'.repeat(32) });
    expect(c.PORT).toBe(3000);
    expect(c.NODE_ENV).toBe('development');
  });
  it('lists every problem in one message', () => {
    expect(() => loadConfig({ PORT: '99999' })).toThrow(/DATABASE_URL[\s\S]*PORT|PORT[\s\S]*DATABASE_URL/);
  });
  it('rejects an unknown environment name', () => {
    expect(() => loadConfig({ DATABASE_URL: 'x', SESSION_SECRET: 'x'.repeat(32), NODE_ENV: 'staging' })).toThrow(/NODE_ENV/);
  });
  it('refuses a short session secret', () => {
    expect(() => loadConfig({ DATABASE_URL: 'x', SESSION_SECRET: 'short' })).toThrow(/SESSION_SECRET/);
  });
});
