import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import { request as httpsRequest } from 'node:https';
import { request as httpRequest } from 'node:http';
import { isIP, type LookupFunction } from 'node:net';
import { Inject, Injectable, Optional, type OnModuleDestroy } from '@nestjs/common';
import type { Logger } from '@thyron/observability';
import type { Pool, PoolClient } from 'pg';
import { CREDENTIAL_VAULT, type CredentialVault } from '../accounts/vault';
import { WORKER_POOL } from '../ai/runner';
import type { EventSubscriber, RelayedEvent } from '../events/relay';
import { LOGGER } from '../logger.provider';
import { METRICS, type MetricsRegistry } from '../metrics/registry';
import { isBlockedAddress } from './collectors/egress';

/**
 * Exports of case events to the customer's own systems (SIEM, case
 * management) through signed webhooks (M21, review item 149; migration
 * 0046). One signing scheme, the Standard Webhooks one:
 *
 *   webhook-id: <delivery id>          webhook-timestamp: <unix seconds>
 *   webhook-signature: v1,<base64 HMAC-SHA256(secret, "<id>.<timestamp>.<body>")>
 *
 * with a per-endpoint secret `whsec_<base64 of 32 random bytes>` kept in the
 * credential vault (the database holds its vault reference only). Payloads
 * carry identifiers, codes, counts and hashes, never case content
 * (intelligence.webhook_safe_payload).
 *
 * Delivery sits behind the small `WebhookSender` interface, so the general
 * outbound webhooks of workstream E can replace the transport without
 * changing the queue or the signing. Off unless the deployment sets
 * CASE_WEBHOOKS_ENABLED.
 */

export const WEBHOOK_SECRET_PREFIX = 'whsec_';

export function newWebhookSecret(): string {
  return `${WEBHOOK_SECRET_PREFIX}${randomBytes(32).toString('base64')}`;
}

function keyOf(secret: string): Buffer {
  if (!secret.startsWith(WEBHOOK_SECRET_PREFIX)) throw new Error('not a webhook secret');
  return Buffer.from(secret.slice(WEBHOOK_SECRET_PREFIX.length), 'base64');
}

/** The signature header value for a message. */
export function signWebhook(secret: string, id: string, timestamp: number, body: string): string {
  return `v1,${createHmac('sha256', keyOf(secret)).update(`${id}.${timestamp}.${body}`).digest('base64')}`;
}

/** What a receiver checks: one of the v1 signatures matches and the timestamp is within the tolerance (default five minutes). */
export function verifyWebhook(secret: string, headers: { id: string; timestamp: string; signature: string }, body: string,
                              nowSeconds = Math.floor(Date.now() / 1000), toleranceSeconds = 300): boolean {
  const ts = Number(headers.timestamp);
  if (!Number.isSafeInteger(ts) || Math.abs(nowSeconds - ts) > toleranceSeconds) return false;
  const expected = Buffer.from(signWebhook(secret, headers.id, ts, body).slice(3), 'base64');
  return headers.signature.split(' ').some((s) => {
    const [v, sig] = s.split(',');
    if (v !== 'v1' || !sig) return false;
    const got = Buffer.from(sig, 'base64');
    return got.length === expected.length && timingSafeEqual(got, expected);
  });
}

export interface WebhookMessage {
  deliveryId: string;
  url: string;
  eventType: string;
  body: string;
  headers: Record<string, string>;
}
export interface WebhookResult { status: number | null; error: string | null; retryAfterSeconds: number | null }

/** The transport. The built-in one is HttpsWebhookSender; tests and workstream E's outbound webhooks may supply another. */
export interface WebhookSender {
  send(m: WebhookMessage): Promise<WebhookResult>;
}

export interface WebhookEgress {
  timeoutMs: number;
  /** Development and tests only (refused in production): plain http and private addresses. */
  allowInsecure: boolean;
  userAgent: string;
}

/**
 * POST over https to a public address only: the host is resolved and every
 * answer checked (no loopback, private, link-local or reserved address), the
 * connection is pinned to the checked address, redirects are not followed,
 * no credentials or cookies are sent and the answer is not read beyond 4 KiB.
 */
export class HttpsWebhookSender implements WebhookSender {
  constructor(private readonly egress: WebhookEgress,
              private readonly resolve: (host: string) => Promise<LookupAddress[]> = defaultResolve) {}

  async send(m: WebhookMessage): Promise<WebhookResult> {
    let u: URL;
    try {
      u = new URL(m.url);
    } catch {
      return { status: null, error: 'invalid_url', retryAfterSeconds: null };
    }
    if (u.protocol !== 'https:' && !(this.egress.allowInsecure && u.protocol === 'http:')) return { status: null, error: 'scheme_not_allowed', retryAfterSeconds: null };
    if (u.username || u.password) return { status: null, error: 'credentials_in_url', retryAfterSeconds: null };
    const host = u.hostname.replace(/^\[|\]$/g, '');
    let addresses: LookupAddress[];
    try {
      addresses = isIP(host) ? [{ address: host, family: isIP(host) }] : await this.resolve(host);
    } catch {
      return { status: null, error: 'dns_failed', retryAfterSeconds: null };
    }
    if (addresses.length === 0) return { status: null, error: 'dns_failed', retryAfterSeconds: null };
    if (!this.egress.allowInsecure && addresses.some((a) => isBlockedAddress(a.address))) return { status: null, error: 'private_address', retryAfterSeconds: null };
    const address = addresses[0]!;
    const pinned: LookupFunction = (_h, opts, cb) => {
      if ((opts as { all?: boolean }).all) (cb as unknown as (e: null, a: LookupAddress[]) => void)(null, [address]);
      else cb(null, address.address, address.family);
    };
    const send = u.protocol === 'https:' ? httpsRequest : httpRequest;
    return new Promise((resolve) => {
      const req = send(u, { method: 'POST', lookup: pinned, agent: false, timeout: this.egress.timeoutMs,
        headers: { ...m.headers, 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(m.body)), 'User-Agent': this.egress.userAgent } }, (res) => {
        let read = 0;
        res.on('data', (c: Buffer) => { read += c.length; if (read > 4096) res.destroy(); });
        res.on('close', () => {
          const status = res.statusCode ?? null;
          const ra = Number(res.headers['retry-after']);
          resolve({ status: status !== null && status >= 300 && status < 400 ? null : status,
            error: status !== null && status >= 300 && status < 400 ? 'redirect_not_followed' : null,
            retryAfterSeconds: Number.isFinite(ra) && ra >= 0 ? Math.min(ra, 86400) : null });
        });
        res.resume();
      });
      req.on('timeout', () => req.destroy(new Error('timeout')));
      req.on('error', (e) => resolve({ status: null, error: e.message === 'timeout' ? 'timeout' : 'network_error', retryAfterSeconds: null }));
      req.end(m.body);
    });
  }
}

function defaultResolve(host: string): Promise<LookupAddress[]> {
  return new Promise((resolve, reject) => dnsLookup(host, { all: true, verbatim: true }, (err, a) => (err ? reject(err) : resolve(a))));
}

/** The event types an endpoint may receive (the database's vocabulary, migration 0046). */
export const CASE_WEBHOOK_EVENTS = ['intelligence.case.opened', 'intelligence.case.status_changed', 'intelligence.finding.released', 'intelligence.finding.withdrawn',
  'intelligence.evidence.registered', 'intelligence.evidence.integrity_failed', 'intelligence.case.exported', 'intelligence.web_capture.finished'] as const;

async function workerTx<T>(pool: Pool, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query('SET LOCAL ROLE thyron_worker');
    await c.query(`SELECT set_config('app.tenant_id', '', true), set_config('app.workspace_id', '', true), set_config('app.actor_id', '', true), set_config('app.scope', '', true)`);
    const out = await fn(c);
    await c.query('COMMIT');
    return out;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    c.release();
  }
}

/** Queues deliveries for the endpoints that want an event (fed by the outbox relay). */
export class CaseWebhookSubscriber implements EventSubscriber {
  readonly name = 'case_webhooks';
  constructor(private readonly pool: Pool) {}
  accepts(eventType: string): boolean { return (CASE_WEBHOOK_EVENTS as readonly string[]).includes(eventType); }
  async deliver(e: RelayedEvent): Promise<void> {
    if (e.tenantId === null || e.workspaceId === null) return;
    await workerTx(this.pool, (c) => c.query('SELECT intelligence.enqueue_case_webhooks($1)', [e.id]));
  }
}

interface Claimed { delivery_id: string; tenant_id: string; endpoint_id: string; url: string; secret_ref: string; event_id: string; event_type: string;
  payload: Record<string, unknown>; attempts: number }

/** Sends due deliveries, signed, and records each attempt. Returns the outcomes. */
export async function dispatchCaseWebhooks(pool: Pool, vault: CredentialVault, sender: WebhookSender, logger: Logger, metrics: MetricsRegistry | null,
                                           batch = 20, now: () => number = Date.now): Promise<Record<string, number>> {
  const rows = await workerTx(pool, async (c) => (await c.query<Claimed>('SELECT * FROM intelligence.claim_case_webhooks($1)', [batch])).rows);
  const counts: Record<string, number> = {};
  for (const r of rows) {
    let result: WebhookResult;
    const secret = await vault.get(r.secret_ref).catch(() => null);
    if (!secret?.secret) {
      result = { status: null, error: 'secret_missing', retryAfterSeconds: null };
    } else {
      const ts = Math.floor(now() / 1000);
      const body = JSON.stringify(r.payload);
      result = await sender.send({ deliveryId: r.delivery_id, url: r.url, eventType: r.event_type, body,
        headers: { 'webhook-id': r.delivery_id, 'webhook-timestamp': String(ts), 'webhook-signature': signWebhook(secret.secret, r.delivery_id, ts, body) } })
        .catch(() => ({ status: null, error: 'send_failed', retryAfterSeconds: null }));
    }
    const outcome = await workerTx(pool, async (c) => (await c.query<{ o: string }>('SELECT intelligence.record_case_webhook_attempt($1, $2, $3, $4) AS o',
      [r.delivery_id, result.status, result.error, result.retryAfterSeconds])).rows[0]!.o);
    counts[outcome] = (counts[outcome] ?? 0) + 1;
    metrics?.counter('thyron_case_webhook_deliveries_total', 'Case-event webhook delivery attempts to customers\' systems, by outcome', { outcome }).inc();
    if (outcome !== 'delivered') logger.warn({ delivery_id: r.delivery_id, endpoint_id: r.endpoint_id, status: result.status, error: result.error, outcome }, 'case webhook not delivered');
  }
  return counts;
}

// ------------------------------------------------------------------ the dispatcher worker
export const CASE_WEBHOOK_SETTINGS = Symbol('CASE_WEBHOOK_SETTINGS');
export const CASE_WEBHOOK_SENDER = Symbol('CASE_WEBHOOK_SENDER');
export interface CaseWebhookSettings { enabled: boolean; batch: number }

/** Sends due case webhooks on an interval, on the workers' login, where CASE_WEBHOOKS_ENABLED. */
@Injectable()
export class CaseWebhookRunner implements OnModuleDestroy {
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<unknown> = Promise.resolve();

  constructor(@Optional() @Inject(WORKER_POOL) private readonly pool: Pool | null,
              @Inject(CASE_WEBHOOK_SETTINGS) private readonly settings: CaseWebhookSettings,
              @Inject(CASE_WEBHOOK_SENDER) private readonly sender: WebhookSender,
              @Inject(CREDENTIAL_VAULT) private readonly vault: CredentialVault,
              @Inject(METRICS) private readonly metrics: MetricsRegistry,
              @Inject(LOGGER) private readonly logger: Logger) {}

  get enabled(): boolean { return this.pool != null && this.settings.enabled; }

  start(intervalMs: number) {
    if (!this.enabled || this.timer) return;
    this.timer = setInterval(() => { void this.runOnce().catch((err) => this.logger.error({ err }, 'case webhook dispatch failed')); }, intervalMs);
    this.timer.unref();
  }

  runOnce(): Promise<Record<string, number>> {
    if (!this.enabled) return Promise.resolve({});
    const next = this.running.catch(() => undefined).then(() => dispatchCaseWebhooks(this.pool!, this.vault, this.sender, this.logger, this.metrics, this.settings.batch));
    this.running = next;
    return next;
  }

  async onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.running.catch(() => undefined);
  }
}
