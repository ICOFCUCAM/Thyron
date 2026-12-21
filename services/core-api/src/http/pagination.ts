import { Problems } from './problem';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(v: unknown): v is string {
  return typeof v === 'string' && UUID.test(v);
}

/** Keyset pagination on a uuid key: the cursor is opaque base64url of the last id. */
export function parsePage(query: Record<string, unknown>): { limit: number; after: string | null } {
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
    if (!isUuid(decoded)) errors.push({ field: '/cursor', message: 'is not a cursor this API issued' });
    else after = decoded;
  }
  if (errors.length) throw Problems.validation(errors);
  return { limit, after };
}

export function encodeCursor(id: string): string {
  return Buffer.from(id, 'utf8').toString('base64url');
}
