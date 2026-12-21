import { Problems } from './problem';

/** Keyset pagination on a uuid key: the cursor is opaque base64url of the last key. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(v: unknown): v is string {
  return typeof v === 'string' && UUID.test(v);
}

/** Keyset pagination. `key` says what the cursor holds: a uuid (default), a short code, a positive integer or a BCP 47 language tag. */
export function parsePage(query: Record<string, unknown>, key: 'uuid' | 'code' | 'int' | 'lang' = 'uuid'): { limit: number; after: string | null } {
  const errors = [];
  let limit = 50;
  if (query.limit !== undefined) {
    const n = Number(query.limit);
    if (!Number.isInteger(n) || n < 1 || n > 200) errors.push({ field: '/limit', message: 'must be an integer from 1 to 200' });
    else limit = n;
  }
  let after: string | null = null;
  if (query.cursor !== undefined) {
    const decoded = typeof query.cursor === 'string' ? Buffer.from(query.cursor, 'base64url').toString('utf8') : '';
    const valid = key === 'uuid' ? isUuid(decoded) : key === 'int' ? /^[1-9][0-9]{0,8}$/.test(decoded) : key === 'lang' ? /^[a-z]{2,3}(-[A-Za-z0-9]{2,8}){0,4}$/.test(decoded) : /^[a-z][a-z0-9_]{0,63}$/.test(decoded);
    if (!valid) errors.push({ field: '/cursor', message: 'is not a cursor this API issued' });
    else after = decoded;
  }
  if (errors.length) throw Problems.validation(errors);
  return { limit, after };
}

export function encodeCursor(id: string): string {
  return Buffer.from(id, 'utf8').toString('base64url');
}

/** Fetches limit + 1 rows, returns a page and the cursor for the next one. */
export function pageOf<T>(rows: T[], limit: number, keyOf: (r: T) => string): { page: T[]; nextCursor: string | null } {
  const page = rows.slice(0, limit);
  return { page, nextCursor: rows.length > limit ? encodeCursor(keyOf(page[page.length - 1]!)) : null };
}
