import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

export type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';
const METHODS: Method[] = ['get', 'post', 'put', 'patch', 'delete'];

export interface ParamSpec {
  name: string;
  in: 'path' | 'query' | 'header';
  required: boolean;
  schema: Record<string, unknown>;
}

/** One operation of docs/openapi.yaml. The API contract is the single source of truth for routes and roles. */
export interface Operation {
  method: Method;
  /** as written in the contract, e.g. /stores/{storeId}/employees */
  path: string;
  /** as Express wants it, e.g. /stores/:storeId/employees */
  expressPath: string;
  operationId: string;
  roles: string[];
  isPublic: boolean;
  mutating: boolean;
  /** true when the path contains {storeId}: the caller must be able to reach that store */
  hasStoreParam: boolean;
  params: ParamSpec[];
}

export const DEFAULT_OPENAPI_PATH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../docs/openapi.yaml');

type Doc = { paths: Record<string, Record<string, any>>; components?: { parameters?: Record<string, any> } };

function resolveParam(doc: Doc, p: any): ParamSpec {
  const real = p.$ref ? doc.components!.parameters![String(p.$ref).split('/').pop()!] : p;
  return { name: real.name, in: real.in, required: Boolean(real.required), schema: real.schema ?? {} };
}

/** literal path segments sort before {parameters}, so /employees/import is matched before /employees/{id} */
function compareSpecificity(a: string, b: string): number {
  const sa = a.split('/');
  const sb = b.split('/');
  for (let i = 0; i < Math.min(sa.length, sb.length); i++) {
    const pa = sa[i]!.startsWith('{');
    const pb = sb[i]!.startsWith('{');
    if (pa !== pb) return pa ? 1 : -1;
  }
  return sa.length - sb.length || a.localeCompare(b);
}

export function loadOperations(file: string = DEFAULT_OPENAPI_PATH): Operation[] {
  const doc = parse(readFileSync(file, 'utf8')) as Doc;
  const ops: Operation[] = [];
  for (const [p, item] of Object.entries(doc.paths)) {
    for (const method of METHODS) {
      const o = item[method];
      if (!o) continue;
      if (!o.operationId) throw new Error(`${method.toUpperCase()} ${p} has no operationId`);
      if (!Array.isArray(o['x-roles']) || o['x-roles'].length === 0) throw new Error(`${o.operationId} has no x-roles`);
      const roles = o['x-roles'] as string[];
      const pathParams = [...item.parameters ?? [], ...(o.parameters ?? [])].map((x: any) => resolveParam(doc, x));
      ops.push({
        method,
        path: p,
        expressPath: p.replace(/\{(\w+)\}/g, ':$1'),
        operationId: o.operationId,
        roles,
        isPublic: roles.includes('public'),
        mutating: method !== 'get',
        hasStoreParam: p.includes('{storeId}'),
        params: pathParams,
      });
    }
  }
  const ids = new Set<string>();
  for (const o of ops) {
    if (ids.has(o.operationId)) throw new Error(`duplicate operationId ${o.operationId}`);
    ids.add(o.operationId);
  }
  return ops.sort((a, b) => compareSpecificity(a.path, b.path));
}
