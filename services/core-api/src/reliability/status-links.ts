import { createHash, createHmac, randomUUID } from 'node:crypto';

/** The secrets of the status page, read from their own variables, server-side; never logged. */
export const STATUS_SECRETS = Symbol('STATUS_SECRETS');
export interface StatusSecrets { linkSecret: string | null; publishToken: string | null }

export const tokenHash = (token: string) => createHash('sha256').update(token, 'utf8').digest('hex');

/**
 * A subscription's link secret, derived from its id with the deployment's
 * key (STATUS_LINK_SECRET): the person receives it by e-mail, the database
 * keeps only its SHA-256, and the worker derives it again for every e-mail
 * (each carries its unsubscribe link). Rotating the key ends every
 * outstanding link; subscribers then subscribe again.
 */
export function statusLinkToken(secret: string, subscriptionId: string): string {
  return createHmac('sha256', secret).update(`thyron-status-link:${subscriptionId}`, 'utf8').digest('base64url');
}

export function newSubscription(secret: string): { id: string; token: string; sha256: string } {
  const id = randomUUID();
  const token = statusLinkToken(secret, id);
  return { id, token, sha256: tokenHash(token) };
}

/** The key must be long enough to be a key: at least 32 characters. */
export function readStatusSecrets(env: NodeJS.ProcessEnv): StatusSecrets {
  const link = env.STATUS_LINK_SECRET?.trim() || null;
  if (link !== null && link.length < 32) throw new Error('STATUS_LINK_SECRET: must be at least 32 characters');
  return { linkSecret: link, publishToken: env.STATUS_PUBLISH_TOKEN?.trim() || null };
}
