import { createHmac, randomBytes } from 'node:crypto';
import type { Logger } from '@thyron/observability';
import type { Pool, PoolClient } from 'pg';
import type { CredentialVault } from '../accounts/vault';
import type { EventSubscriber, RelayedEvent } from '../events/relay';
import { OutboundRefused, type OutboundTransport } from './outbound';

/**
 * Signed outbound webhooks (M21; review item 194). The general mechanism:
 * any tenant event in the outbox can be delivered to the customer's own
 * endpoints, so other features (workstream B's exports, for one) only emit
 * events. Signatures follow Standard Webhooks, the scheme THYRON verifies
 * on FlyttMail's inbound reports (M19, notifications/flyttmail.ts):
 * `webhook-id`, `webhook-timestamp` and `webhook-signature: v1,<base64
 * HMAC-SHA256 of "<id>.<timestamp>.<body>">` with the base64 part of a
 * `whsec_` secret. During a rotation both secrets sign (two entries).
 */
export function newWebhookSecret(): string {
  return `whsec_${randomBytes(32).toString('base64')}`;
}

function keyOf(secret: string): Buffer {
  if (!/^whsec_[A-Za-z0-9+/]+={0,2}$/.test(secret)) throw new Error('not a webhook signing secret');
  return Buffer.from(secret.slice('whsec_'.length), 'base64');
}

export function signWebhook(secrets: string[], id: string, timestamp: number, body: string): string {
  return secrets.map((s) => `v1,${createHmac('sha256', keyOf(s)).update(`${id}.${timestamp}.${body}`).digest('base64')}`).join(' ');
}

/** For receivers and tests: true when one of the signatures matches and the timestamp is within five minutes. */
export function verifyWebhook(secret: string, headers: Record<string, string>, body: string, now = Date.now()): boolean {
  const id = headers['webhook-id']; const ts = Number(headers['webhook-timestamp']); const sig = headers['webhook-signature'];
  if (!id || !Number.isInteger(ts) || !sig || Math.abs(now / 1000 - ts) > 300) return false;
  const expected = signWebhook([secret], id, ts, body);
  return sig.split(' ').includes(expected);
}

export interface ClaimedDelivery {
  delivery_id: string; tenant_id: string; endpoint_id: string; url: string; secret_ref: string; previous_secret_ref: string | null; attempt: number;
  event_id: string; event_type: string; occurred_at: Date; workspace_id: string | null; aggregate_type: string; aggregate_id: string; payload: Record<string, unknown>;
}

/** The body sent: the Standard Webhooks shape {type, timestamp, data}. */
export function webhookBody(d: ClaimedDelivery): string {
  return JSON.stringify({ type: d.event_type, timestamp: new Date(d.occurred_at).toISOString(),
    data: { event_id: d.event_id, workspace_id: d.workspace_id, aggregate_type: d.aggregate_type, aggregate_id: d.aggregate_id, payload: d.payload } });
}

export type AttemptOutcome = 'delivered' | 'retry' | 'failed' | 'refused';
export function classify(status: number): AttemptOutcome {
  if (status >= 200 && status < 300) return 'delivered';
  if (status === 0 || status === 408 || status === 429 || status >= 500) return 'retry';
  return 'failed';
}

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

/** Sends due deliveries: one signed POST each, its outcome logged (events.record_webhook_attempt). */
export class WebhookDispatcher {
  constructor(private readonly pool: Pool, private readonly vault: CredentialVault, private readonly transport: OutboundTransport, private readonly logger: Logger) {}

  async runOnce(limit = 20): Promise<Record<AttemptOutcome, number>> {
    const counts: Record<AttemptOutcome, number> = { delivered: 0, retry: 0, failed: 0, refused: 0 };
    const due = await workerTx(this.pool, async (c) => (await c.query<ClaimedDelivery>('SELECT * FROM events.claim_webhook_deliveries($1)', [limit])).rows);
    for (const d of due) {
      let outcome: AttemptOutcome; let status: number | null = null; let duration: number | null = null; let error: string | null = null; let retryAfter: number | null = null;
      try {
        const secrets = [(await this.vault.get(d.secret_ref))?.secret, d.previous_secret_ref ? (await this.vault.get(d.previous_secret_ref))?.secret : undefined]
          .filter((s): s is string => typeof s === 'string');
        if (secrets.length === 0) throw new Error('the signing secret is missing from the vault');
        const body = webhookBody(d);
        const ts = Math.floor(Date.now() / 1000);
        const r = await this.transport.post({ url: d.url, body, timeoutMs: 10_000, headers: {
          'content-type': 'application/json', 'webhook-id': d.delivery_id, 'webhook-timestamp': String(ts), 'webhook-signature': signWebhook(secrets, d.delivery_id, ts, body),
        } });
        status = r.status; duration = r.durationMs; retryAfter = r.retryAfterSeconds;
        outcome = classify(r.status);
        if (outcome !== 'delivered') error = `HTTP ${r.status}`;
      } catch (err) {
        if (err instanceof OutboundRefused) { outcome = err.reason === 'private_address' ? 'refused' : 'failed'; error = err.message; }
        else { outcome = 'retry'; error = err instanceof Error ? err.message.slice(0, 200) : 'network error'; }
      }
      await workerTx(this.pool, (c) => c.query('SELECT events.record_webhook_attempt($1, $2, $3, $4, $5, $6)', [d.delivery_id, outcome, status, duration, error, retryAfter]));
      counts[outcome] += 1;
      if (outcome !== 'delivered') this.logger.warn({ delivery_id: d.delivery_id, endpoint_id: d.endpoint_id, outcome, status }, 'webhook delivery not accepted');
    }
    return counts;
  }
}

/**
 * The relay's subscriber for tenant events: queues their webhook
 * deliveries and runs the governed automation rules they match (each
 * once per event; the database records and audits every run).
 */
export class WebhooksSubscriber implements EventSubscriber {
  readonly name = 'webhooks';
  constructor(private readonly pool: Pool) {}
  accepts(): boolean { return true; }
  async deliver(e: RelayedEvent): Promise<void> {
    if (e.tenantId === null) return;
    await workerTx(this.pool, async (c) => {
      const first = await c.query(`INSERT INTO events.processed_events (consumer, event_id) VALUES ('webhooks', $1) ON CONFLICT DO NOTHING RETURNING 1`, [e.id]);
      if (first.rowCount === 0) return;
      await c.query('SELECT events.enqueue_webhooks($1)', [e.id]);
      await c.query('SELECT organisation.run_automations($1)', [e.id]);
    });
  }
}
