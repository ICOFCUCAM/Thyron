import type { z } from 'zod';
import { Problems } from './problem';

/** Validates a request body; errors point at fields with JSON Pointers. Unknown fields are refused. */
export function parseBody<S extends z.ZodType>(schema: S, body: unknown): z.infer<S> {
  const r = schema.safeParse(body ?? {});
  if (!r.success) {
    throw Problems.validation(r.error.issues.map((i) => ({
      field: '/' + i.path.map((p) => String(p).replace(/~/g, '~0').replace(/\//g, '~1')).join('/'),
      message: i.message,
      code: i.code,
    })));
  }
  return r.data;
}
