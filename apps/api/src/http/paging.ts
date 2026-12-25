import type { Request } from 'express';
import { badRequest } from '../errors.js';

export interface PageParams {
  limit: number;
  offset: number;
}

/** limit (1..200, default 50) and an opaque cursor. Fine for lists of hundreds, not millions. */
export function pageParams(req: Request): PageParams {
  const raw = req.query.limit;
  const limit = raw === undefined ? 50 : Number(raw);
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw badRequest('limit must be 1 to 200');
  let offset = 0;
  if (typeof req.query.cursor === 'string' && req.query.cursor) {
    try {
      offset = Number(JSON.parse(Buffer.from(req.query.cursor, 'base64url').toString('utf8')).o);
    } catch {
      throw badRequest('cursor is not valid');
    }
    if (!Number.isInteger(offset) || offset < 0) throw badRequest('cursor is not valid');
  }
  return { limit, offset };
}

/** pass limit + 1 rows; returns the page and the cursor for the next one */
export function toPage<T>(rows: T[], { limit, offset }: PageParams): { items: T[]; nextCursor: string | null } {
  const items = rows.slice(0, limit);
  const nextCursor = rows.length > limit ? Buffer.from(JSON.stringify({ o: offset + limit })).toString('base64url') : null;
  return { items, nextCursor };
}
