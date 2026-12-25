import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadOperations, type Operation } from '../src/http/contract.js';
import { handlers } from '../src/http/routes.js';
import { buildWorld, hasDb, signIn, type Session, type World } from './helpers/world.js';

/**
 * Generated from docs/openapi.yaml, so every operation, including ones whose handler is not
 * built yet, is checked for: sign-in, role, CSRF, store isolation and the pending password change.
 * A new endpoint cannot slip into the contract without being covered here.
 */
const operations = loadOperations();
const nonPublic = operations.filter((o) => !o.isPublic);
const GUARD_404 = { code: 'NOT_FOUND', message: 'Not found' };
const ROLE_KEYS = { head_manager: 'head1', store_manager: 'mgrA', employee: 'empA' } as const;
type RoleName = keyof typeof ROLE_KEYS;
const ROLES = Object.keys(ROLE_KEYS) as RoleName[];

function exampleFor(schema: Record<string, any>): string {
  const ref = typeof schema.$ref === 'string' ? schema.$ref : '';
  if (ref.endsWith('/Period')) return '2026-11';
  if (ref.endsWith('/SettingsSection')) return 'attendance';
  if (Array.isArray(schema.enum)) return String(schema.enum[0]);
  if (schema.format === 'uuid') return randomUUID();
  if (schema.format === 'date') return '2026-11-02';
  return 'x';
}
function urlFor(op: Operation, storeId: string): string {
  let p = op.path.replace('{storeId}', storeId);
  for (const prm of op.params) if (prm.in === 'path' && prm.name !== 'storeId') p = p.replace(`{${prm.name}}`, exampleFor(prm.schema));
  return `/api/v1${p}`;
}

describe.skipIf(!hasDb)('every operation of the contract is guarded', () => {
  let w: World;
  let temp: Session;
  beforeAll(async () => {
    w = await buildWorld();
    temp = await signIn(w.app, w.login('emptemp'));
  });
  afterAll(async () => { await w.cleanup(); });

  const call = (s: Session | null, op: Operation, storeId: string, opts: { csrf?: boolean } = {}) => {
    const agent = s ? s.agent : request(w.app);
    let r = (agent as any)[op.method](urlFor(op, storeId));
    if (s && op.mutating && opts.csrf !== false) r = r.set('X-CSRF-Token', s.csrf);
    return op.mutating ? r.send({}) : r;
  };
  const sess = (role: RoleName) => w.sessions[ROLE_KEYS[role]] as Session;

  it('covers the whole contract (the count only changes when the contract does)', () => {
    expect(operations.length).toBe(76);
    expect(new Set(operations.map((o) => o.operationId)).size).toBe(76);
    for (const id of Object.keys(handlers)) expect(operations.map((o) => o.operationId)).toContain(id);
  });

  it.each(nonPublic.map((o) => [o.operationId, o] as const))('%s', async (_id, op) => {
    const problems: string[] = [];
    const note = (cond: boolean, msg: string) => { if (!cond) problems.push(msg); };

    // 1. nobody signed in -> 401
    const anon = await call(null, op, w.storeA);
    note(anon.status === 401 && anon.body.code === 'UNAUTHENTICATED', `anonymous got ${anon.status} ${anon.body.code}`);

    // 2. a role that is not in x-roles -> 403
    for (const role of ROLES.filter((r) => !op.roles.includes(r))) {
      const r = await call(sess(role), op, w.storeA);
      note(r.status === 403 && r.body.code === 'FORBIDDEN', `${role} (not allowed) got ${r.status} ${r.body.code}`);
    }

    // 3. an allowed role without the CSRF token -> 403 (changes only)
    const allowed = ROLES.filter((r) => op.roles.includes(r));
    if (op.mutating) {
      const r = await call(sess(allowed[0]!), op, w.storeA, { csrf: false });
      note(r.status === 403 && r.body.code === 'CSRF_INVALID', `${allowed[0]} without CSRF got ${r.status} ${r.body.code}`);
    }

    // 4. store isolation: the store in the path must be one the caller can reach -> otherwise 404 "Not found"
    if (op.hasStoreParam) {
      const attempts: [string, Session, string][] = [];
      if (allowed.includes('store_manager')) attempts.push(['store manager A -> store B', w.sessions.mgrA, w.storeB]);
      if (allowed.includes('employee')) attempts.push(['employee A -> store B', w.sessions.empA, w.storeB]);
      if (allowed.includes('head_manager')) {
        attempts.push(['head manager 1 -> other company store', w.sessions.head1, w.storeX]);
        attempts.push(['head manager 2 -> store A', w.sessions.head2, w.storeA]);
        attempts.push(['head manager -> unknown store', w.sessions.head1, randomUUID()]);
        attempts.push(['head manager -> not a store id', w.sessions.head1, 'not-a-uuid']);
      }
      for (const [label, s, storeId] of attempts) {
        const r = await call(s, op, storeId);
        note(r.status === 404 && r.body.code === GUARD_404.code && r.body.message === GUARD_404.message, `${label} got ${r.status} ${JSON.stringify(r.body)}`);
      }
    }

    // 5. an allowed role in its own store gets past every check (401/403/guard-404 would be wrong)
    if (op.operationId !== 'postAuthLogout') {
      for (const role of allowed) {
        const r = await call(sess(role), op, w.storeA);
        const guardStop = [401, 403].includes(r.status) || (r.status === 404 && r.body.message === GUARD_404.message);
        note(!guardStop, `${role} in its own store was stopped by the guard: ${r.status} ${JSON.stringify(r.body)}`);
        if (!handlers[op.operationId]) note(r.status === 501, `${role}: unbuilt operation should answer 501, got ${r.status}`);
      }
    }

    // 6. a person who must still change a temporary password can do nothing else
    const pending = ['getAuthMe', 'postAuthLogout', 'postAuthChangePassword'].includes(op.operationId);
    if (!pending) {
      const r = await call(temp, op, w.storeA);
      note(r.status === 403 && r.body.code === 'PASSWORD_CHANGE_REQUIRED', `pending-password user got ${r.status} ${r.body.code}`);
    }

    expect(problems, problems.join('\n')).toEqual([]);
  });

  it('login is the only public operation', () => {
    expect(operations.filter((o) => o.isPublic).map((o) => o.operationId)).toEqual(['postAuthLogin']);
  });
});
