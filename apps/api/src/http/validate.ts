import type { ZodType } from 'zod';
import { ApiError } from '../errors.js';

/** Parse a request body with a schema; failures become a 400 listing every problem. */
export function parseBody<T>(schema: ZodType<T>, body: unknown): T {
  const r = schema.safeParse(body ?? {});
  if (!r.success) {
    throw new ApiError(400, 'BAD_REQUEST', 'The request body is not valid', {
      issues: r.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message })),
    });
  }
  return r.data;
}

export const unprocessable = (code: string, message: string, details?: Record<string, unknown>) => new ApiError(422, code, message, details);
export const conflict = (code: string, message: string, details?: Record<string, unknown>) => new ApiError(409, code, message, details);
