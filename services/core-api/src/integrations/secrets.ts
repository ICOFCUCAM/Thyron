import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * Bearer secrets THYRON hands out once (API keys, SCIM tokens, calendar
 * feed and share-link addresses, M21): 32 random bytes behind a short
 * prefix that tells people what a leaked string is. Only the SHA-256 is
 * stored (migrations 0054-0056); the database never sees the secret.
 */
export type SecretKind = 'api_key' | 'scim_token' | 'calendar_feed' | 'share_link';
const PREFIX: Record<SecretKind, string> = { api_key: 'thyk_', scim_token: 'thyscim_', calendar_feed: 'thycal_', share_link: 'thyshr_' };

export interface IssuedSecret {
  /** Shown once to the person who made it; never stored or logged. */
  secret: string;
  sha256: string;
  /** What lists show to tell secrets apart: the kind's prefix and six characters. */
  prefix: string;
}

export function issueSecret(kind: SecretKind): IssuedSecret {
  const body = randomBytes(32).toString('base64url');
  const secret = PREFIX[kind] + body;
  return { secret, sha256: secretHash(secret), prefix: PREFIX[kind] + body.slice(0, kind === 'scim_token' ? 4 : 6) };
}

export function secretHash(secret: string): string {
  return createHash('sha256').update(secret, 'utf8').digest('hex');
}

/** The secret's kind from its prefix, or null: lets a handler refuse the wrong kind of secret before any lookup. */
export function secretKind(secret: string): SecretKind | null {
  for (const [k, p] of Object.entries(PREFIX) as [SecretKind, string][]) {
    if (secret.startsWith(p) && /^[A-Za-z0-9_-]{43}$/.test(secret.slice(p.length))) return k;
  }
  return null;
}

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a); const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** The bearer credential of an Authorization header, or null. */
export function bearer(header: string | undefined): string | null {
  const m = /^Bearer ([A-Za-z0-9._~+/=-]{8,512})$/.exec(header ?? '');
  return m ? m[1]! : null;
}
