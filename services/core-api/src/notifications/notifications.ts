import type { Logger } from '@thyron/observability';
import type { Pool, PoolClient } from 'pg';
import type { EventSubscriber, RelayedEvent } from '../events/relay';

/** The e-mail adapter, if the deployment configured one (AppDeps.emailAdapter). None is built in: no provider is assumed. */
export const EMAIL_ADAPTER = Symbol('EMAIL_ADAPTER');

/**
 * One notice to send by e-mail. The text is the adapter's to write, in the
 * reader's language and the deployment's templates: THYRON gives the kind,
 * its parameters (identifiers, codes, dates; never content) and the path of
 * the screen that shows it.
 */
export interface EmailNotice {
  deliveryId: string;
  tenantId: string;
  to: string;
  kind: string;
  severity: 'info' | 'warning' | 'critical';
  subjectType: string;
  subjectId: string;
  params: Record<string, unknown>;
  createdAt: Date;
  /** The client-portal path that shows the notice (relative; the adapter adds the deployment's address). */
  path: string;
}

/** What the provider answered for an accepted e-mail: its own id of the message, when it gave one. */
export interface EmailSendResult { providerMessageId?: string | null }

/**
 * How a hand-over failed, for the queue (migration 0041): `retry` (a network
 * error or a fault at the provider: counted, retried with back-off),
 * `deferred` (the provider asked to wait: not counted, tried again after
 * retryAfterSeconds) or `rejected` (refused for good: given up at once). Any
 * other error an adapter throws is a `retry`. The message is recorded as the
 * reason: it names the provider's answer, never the key or the message body.
 */
export class EmailSendError extends Error {
  constructor(message: string, readonly outcome: 'retry' | 'deferred' | 'rejected', readonly retryAfterSeconds: number | null = null) {
    super(message);
    this.name = 'EmailSendError';
  }
}

/** Delivery statuses a provider may report (notifications.email_deliveries.delivery_status). */
export type EmailDeliveryStatus = 'sent' | 'delivered' | 'delayed' | 'uncertain' | 'bounced' | 'complained' | 'failed' | 'suppressed' | 'canceled';

/** One verified report from the provider about a message. status null: an event THYRON does not track (acknowledged, not recorded). */
export interface EmailDeliveryEvent {
  eventId: string;
  deliveryId: string | null;
  providerMessageId: string | null;
  status: EmailDeliveryStatus | null;
  occurredAt: Date | null;
  detail: string | null;
}

/** Why a webhook request was refused (all are answered alike, 401; the reason goes to the metrics only). */
export class EmailEventRejected extends Error {
  constructor(readonly reason: 'missing' | 'malformed' | 'expired' | 'signature') {
    super(`delivery report refused: ${reason}`);
    this.name = 'EmailEventRejected';
  }
}

/** The receiving half of an adapter: checks a webhook request exactly as the provider signs it, and reads the report. */
export interface EmailEventReceiver {
  verify(headers: Record<string, string | string[] | undefined>, rawBody: Buffer, now?: Date): EmailDeliveryEvent;
}

export interface EmailAdapter {
  readonly name: string;
  send(notice: EmailNotice): Promise<void | EmailSendResult>;
  /** Present when the provider reports delivery by signed webhooks and the deployment configured the secret. */
  readonly events?: EmailEventReceiver | null;
}

/** Kept in memory: development and tests only. */
export class MemoryEmailAdapter implements EmailAdapter {
  readonly name = 'memory';
  readonly sent: EmailNotice[] = [];
  failNext = 0;
  async send(n: EmailNotice) {
    if (this.failNext > 0) { this.failNext--; throw new Error('adapter refused'); }
    this.sent.push(n);
  }
}

/** Where a notice of each subject type is shown in the client portal. */
export function noticePath(subjectType: string, subjectId: string, params: Record<string, unknown>): string {
  switch (subjectType) {
    case 'publishing_job': return `/publishing?job=${subjectId}`;
    case 'content_asset': return `/content/${typeof params.asset_id === 'string' ? params.asset_id : subjectId}`;
    case 'incident': return `/incidents/${subjectId}`;
    case 'legal_authorisation': return '/intelligence/authorisations';
    case 'staff_access_grant': return '/compliance?tab=staff-access';
    case 'tenant': return '/settings';
    // Case collaboration (M21): the case's own page, at the right tab. A notice never names the case's content.
    case 'case_note': return typeof params.case_id === 'string' ? `/intelligence/cases/${params.case_id}?tab=notes` : '/intelligence/cases';
    case 'case_task': return typeof params.case_id === 'string' ? `/intelligence/cases/${params.case_id}?tab=tasks` : '/intelligence/cases';
    default: return '/notifications';
  }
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

/**
 * The notifications service (specification 05 §3.2), fed by the outbox
 * relay. The rules (notifications.rules, migration 0038) say which events
 * notify whom; the database resolves the people from the event's own records
 * and their preferences (notifications.fan_out). Each event is handled once
 * (events.processed_events, consumer `notifications`), in the same
 * transaction as its notices. E-mail deliveries are queued only when an
 * e-mail adapter is configured.
 */
export class NotificationsSubscriber implements EventSubscriber {
  readonly name = 'notifications';
  private eventTypes: Set<string> | null = null;
  private loadedAt = 0;

  constructor(private readonly pool: Pool, private readonly emailEnabled: boolean, private readonly logger: Logger) {}

  /** Event types with a rule (refreshed every five minutes); every type until the first load. */
  accepts(eventType: string): boolean {
    if (Date.now() - this.loadedAt > 300_000) void this.refresh();
    return this.eventTypes === null || this.eventTypes.has(eventType);
  }

  async refresh() {
    this.loadedAt = Date.now();
    try {
      const rows = await workerTx(this.pool, async (c) => (await c.query<{ event_type: string }>('SELECT DISTINCT event_type FROM notifications.rules')).rows);
      this.eventTypes = new Set(rows.map((r) => r.event_type));
    } catch (err) {
      this.loadedAt = 0;
      this.logger.warn({ err }, 'notification rules could not be loaded');
    }
  }

  async deliver(e: RelayedEvent): Promise<void> {
    if (e.tenantId === null) return;   // staff notices are written by the database functions themselves
    await workerTx(this.pool, async (c) => {
      const first = await c.query(`INSERT INTO events.processed_events (consumer, event_id) VALUES ('notifications', $1) ON CONFLICT DO NOTHING RETURNING 1`, [e.id]);
      if (first.rowCount === 0) return;
      await c.query('SELECT notifications.fan_out($1, $2)', [e.id, this.emailEnabled]);
    });
  }
}

interface EmailRow { delivery_id: string; tenant_id: string; email: string; kind: string; severity: EmailNotice['severity']; subject_type: string; subject_id: string;
  params: Record<string, unknown>; created_at: Date }

/**
 * Sends due e-mails through the adapter and records each outcome (migration
 * 0041: sent, retried at most five times, deferred when the provider asks
 * to wait, or rejected for good). Returns the counts and the queue's health.
 */
export async function dispatchEmails(pool: Pool, adapter: EmailAdapter, limit: number, logger: Logger):
  Promise<{ sent: number; failed: number; pending: number; failed24h: number; undelivered24h: number }> {
  const due = await workerTx(pool, async (c) => (await c.query<EmailRow>('SELECT * FROM notifications.claim_emails($1)', [limit])).rows);
  let sent = 0; let failed = 0;
  for (const r of due) {
    let outcome: 'sent' | 'retry' | 'deferred' | 'rejected' = 'sent';
    let error: string | null = null; let retryAfter: number | null = null; let providerId: string | null = null;
    try {
      const res = await adapter.send({ deliveryId: r.delivery_id, tenantId: r.tenant_id, to: r.email, kind: r.kind, severity: r.severity, subjectType: r.subject_type,
        subjectId: r.subject_id, params: r.params ?? {}, createdAt: r.created_at, path: noticePath(r.subject_type, r.subject_id, r.params ?? {}) });
      providerId = (res && res.providerMessageId) || null;
      sent++;
    } catch (err) {
      failed++;
      outcome = err instanceof EmailSendError ? err.outcome : 'retry';
      retryAfter = err instanceof EmailSendError ? err.retryAfterSeconds : null;
      error = err instanceof Error ? err.message.slice(0, 1000) : 'failed';
      logger.warn({ delivery_id: r.delivery_id, kind: r.kind, adapter: adapter.name, outcome }, 'notification e-mail failed');
    }
    await workerTx(pool, (c) => c.query('SELECT notifications.record_email_attempt($1, $2, $3, $4, $5, $6)',
      [r.delivery_id, outcome, error, retryAfter, adapter.name, providerId]));
  }
  const h = await workerTx(pool, async (c) => (await c.query<{ pending: string; failed_24h: string; undelivered_24h: string }>('SELECT * FROM notifications.email_health()')).rows[0]!);
  return { sent, failed, pending: Number(h.pending), failed24h: Number(h.failed_24h), undelivered24h: Number(h.undelivered_24h) };
}

/**
 * Records one verified delivery report on the queued e-mail it names
 * (migration 0041): `recorded`, `duplicate` (this provider event was
 * already received: a retry or a replay), `stale` (older than what is
 * recorded), `unknown` (no such e-mail of this provider) or `ignored` (an
 * event THYRON does not track).
 */
export async function recordEmailEvent(pool: Pool, provider: string, e: EmailDeliveryEvent): Promise<string> {
  if (e.status === null || e.deliveryId === null) return 'ignored';
  return workerTx(pool, async (c) => (await c.query<{ r: string }>('SELECT notifications.record_email_event($1, $2, $3, $4, $5, $6, $7) AS r',
    [provider, e.eventId, e.deliveryId, e.providerMessageId, e.status, e.occurredAt, e.detail])).rows[0]!.r);
}
