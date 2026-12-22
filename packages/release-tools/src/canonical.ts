import { createHash } from 'node:crypto';

/**
 * Canonical JSON, with the same rules as the court-export manifest
 * (services/core-api/src/intelligence/case-export.ts, ADR-0033): object keys
 * sorted at every level, no whitespace, UTF-8, integers only, and keys whose
 * value is undefined left out. Copied rather than imported so that this
 * package has no dependency on the API.
 */
export function canonicalJson(v: unknown): string {
  if (v === null || typeof v !== 'object') {
    if (typeof v === 'number' && !Number.isSafeInteger(v)) throw new CanonicalError('canonical JSON holds integers only');
    if (typeof v === 'bigint' || typeof v === 'function' || typeof v === 'symbol') throw new CanonicalError(`canonical JSON cannot hold a ${typeof v}`);
    return JSON.stringify(v ?? null);
  }
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(',')}}`;
}

export class CanonicalError extends Error {}

export const sha256Hex = (data: Buffer | string): string => createHash('sha256').update(data).digest('hex');

/** SHA-256 of the canonical JSON of a value. */
export const canonicalHash = (v: unknown): string => sha256Hex(Buffer.from(canonicalJson(v), 'utf8'));

/**
 * Parses JSON and checks that the text is exactly its own canonical form, so
 * that what is signed and what is read can never differ (no duplicate keys,
 * no reordering, no lossy numbers). Returns an error message instead of
 * throwing.
 */
export function parseCanonical(text: string): { value: unknown } | { error: string } {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { error: 'not valid JSON' };
  }
  let canon: string;
  try {
    canon = canonicalJson(value);
  } catch (e) {
    return { error: (e as Error).message };
  }
  const trimmed = text.endsWith('\n') ? text.slice(0, -1) : text;
  if (canon !== trimmed) return { error: 'not in canonical form (keys sorted, no whitespace, integers only)' };
  return { value };
}

/** JSON.parse that returns undefined instead of throwing. */
export function tryParseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

export const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** An ISO 8601 UTC timestamp such as 2026-12-22T10:00:00Z or 2026-12-22T10:00:00.000Z. */
export const isTimestamp = (v: unknown): v is string =>
  typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$/.test(v) && !Number.isNaN(Date.parse(v));

/** A calendar date YYYY-MM-DD that exists. */
export function isDate(v: unknown): v is string {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}
