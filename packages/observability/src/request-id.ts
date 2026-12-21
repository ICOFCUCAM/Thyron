import { randomUUID } from 'node:crypto';

/** Header carrying the request id in both directions. */
export const REQUEST_ID_HEADER = 'x-request-id';

const SAFE = /^[A-Za-z0-9._:-]{8,128}$/;

/**
 * Accept a caller's request id only if it is a plain token of sane length;
 * otherwise assign a new one. This keeps log injection and oversized values out.
 */
export function normaliseRequestId(incoming: unknown): string {
  const v = Array.isArray(incoming) ? incoming[0] : incoming;
  if (typeof v === 'string' && SAFE.test(v)) return v;
  return `req_${randomUUID().replace(/-/g, '')}`;
}
