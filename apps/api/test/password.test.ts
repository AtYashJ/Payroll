import { describe, expect, it } from 'vitest';
import { hashPassword, verifyPassword } from '../src/security/password.js';

describe('password hashing', () => {
  it('stores an argon2id hash, never the password', async () => {
    const h = await hashPassword('correct horse battery');
    expect(h).toMatch(/^\$argon2id\$/);
    expect(h).not.toContain('correct horse');
  });
  it('verifies the right password and rejects the wrong one', async () => {
    const h = await hashPassword('correct horse battery');
    expect(await verifyPassword(h, 'correct horse battery')).toBe(true);
    expect(await verifyPassword(h, 'wrong password!!')).toBe(false);
  });
  it('gives a different hash each time (random salt)', async () => {
    expect(await hashPassword('same password 1')).not.toBe(await hashPassword('same password 1'));
  });
  it('refuses short passwords', async () => {
    await expect(hashPassword('short')).rejects.toThrow(/at least 10/);
  });
  it('treats a garbage hash as a failed login, not a crash', async () => {
    expect(await verifyPassword('not-a-hash', 'whatever1234')).toBe(false);
  });
});
