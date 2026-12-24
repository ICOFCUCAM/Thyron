import { Inject, Injectable, OnModuleDestroy, Optional } from '@nestjs/common';
import type { Logger } from '@thyron/observability';
import type { Pool, PoolClient } from 'pg';
import { WORKER_POOL } from '../ai/runner';
import { CREDENTIAL_VAULT, type CredentialVault } from '../accounts/vault';
import { LOGGER } from '../logger.provider';
import { METRICS, MetricsRegistry } from '../metrics/registry';
import { OutboundRefused, SafeHttpsTransport, type OutboundTransport } from './outbound';
import { WebPushSender, type PushOutcome } from './webpush';
import { WebhookDispatcher } from './webhooks';

export const PUSH_SENDER = Symbol('PUSH_SENDER');
export const WEBHOOK_TRANSPORT = Symbol('WEBHOOK_TRANSPORT');
export const INTEGRATIONS_SETTINGS = Symbol('INTEGRATIONS_SETTINGS');
export interface IntegrationsSettings { intervalMs: number; batch: number }

/**
 * The push sender from the deployment's own variables (generated at
 * deployment, never committed; the private key only here, server-side).
 * Without the key pair no push is sent, whatever the countries' switches say.
 */
export function pushSenderFromEnv(env: NodeJS.ProcessEnv, transport: OutboundTransport = new SafeHttpsTransport(undefined, 'THYRON-Push/1')): WebPushSender | null {
  const pub = env.WEB_PUSH_VAPID_PUBLIC_KEY; const priv = env.WEB_PUSH_VAPID_PRIVATE_KEY; const subject = env.WEB_PUSH_VAPID_SUBJECT;
  if (!pub && !priv && !subject) return null;
  if (!pub || !priv || !subject) throw new Error('invalid configuration: WEB_PUSH_VAPID_PUBLIC_KEY, WEB_PUSH_VAPID_PRIVATE_KEY and WEB_PUSH_VAPID_SUBJECT go together');
  return new WebPushSender({ publicKey: pub, privateKey: priv, subject }, transport);
}

/**
 * The integrations' queues, on the workers' login: Web Push (the device
 * gets only "something needs your attention" and the notice's id),
 * signed webhook deliveries with back-off, the guest-access expiry round,
 * and the queue gauges behind THY-MON-58.
 */
@Injectable()
export class IntegrationsRunner implements OnModuleDestroy {
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<unknown> = Promise.resolve();
  private readonly dispatcher: WebhookDispatcher | null;

  constructor(@Optional() @Inject(WORKER_POOL) private readonly pool: Pool | null,
              @Inject(INTEGRATIONS_SETTINGS) private readonly settings: IntegrationsSettings,
              @Inject(LOGGER) private readonly logger: Logger,
              @Inject(CREDENTIAL_VAULT) vault: CredentialVault,
              @Inject(WEBHOOK_TRANSPORT) transport: OutboundTransport,
              @Optional() @Inject(PUSH_SENDER) private readonly push: WebPushSender | null = null,
              @Optional() @Inject(METRICS) private readonly metrics: MetricsRegistry | null = null) {
    this.dispatcher = pool ? new WebhookDispatcher(pool, vault, transport, logger) : null;
  }

  get enabled(): boolean { return this.pool != null; }
  get pushEnabled(): boolean { return this.push != null; }

  start() {
    if (!this.enabled || this.timer) return;
    this.timer = setInterval(() => { this.running = this.running.then(() => this.runOnce()).catch((err) => this.logger.error({ err }, 'integrations round failed')); },
      this.settings.intervalMs);
    this.timer.unref();
  }

  async onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.running.catch(() => undefined);
  }

  private async tx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
    const c = await this.pool!.connect();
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

  async runOnce() {
    if (!this.enabled) return { pushes: {}, webhooks: {}, guests_expired: 0 };
    const pushes = await this.sendPushes();
    const webhooks = await this.dispatcher!.runOnce(this.settings.batch);
    const guests = await this.tx(async (c) => Number((await c.query('SELECT intelligence.expire_guest_access() AS n')).rows[0].n));
    await this.sampleHealth();
    for (const [k, v] of Object.entries(webhooks)) if (v) this.metrics?.counter('thyron_webhook_attempts_total', 'Webhook delivery attempts by outcome', { outcome: k }).inc(v);
    return { pushes, webhooks, guests_expired: guests };
  }

  async sendPushes(): Promise<Partial<Record<PushOutcome, number>>> {
    const out: Partial<Record<PushOutcome, number>> = {};
    if (!this.push) return out;
    const due = await this.tx(async (c) => (await c.query<{ delivery_id: string; notification_id: string; endpoint: string; p256dh: string; auth_secret: string }>(
      'SELECT * FROM notifications.claim_pushes($1)', [this.settings.batch])).rows);
    for (const d of due) {
      let outcome: PushOutcome; let error: string | null = null;
      try {
        outcome = await this.push.send({ endpoint: d.endpoint, p256dh: d.p256dh, auth: d.auth_secret }, d.notification_id, true);
      } catch (err) {
        outcome = err instanceof OutboundRefused ? 'rejected' : 'retry';
        error = err instanceof Error ? err.message.slice(0, 200) : 'network error';
      }
      await this.tx((c) => c.query('SELECT notifications.record_push_attempt($1, $2, $3)', [d.delivery_id, outcome, error]));
      out[outcome] = (out[outcome] ?? 0) + 1;
      this.metrics?.counter('thyron_push_attempts_total', 'Web Push attempts by outcome', { outcome }).inc();
    }
    return out;
  }

  async sampleHealth() {
    if (!this.metrics) return;
    const [w, p] = await this.tx(async (c) => [(await c.query('SELECT * FROM events.webhook_health()')).rows[0], (await c.query('SELECT * FROM notifications.push_health()')).rows[0]]);
    this.metrics.gauge('thyron_webhook_deliveries_due', 'Webhook deliveries due and not yet delivered (THY-MON-58)').set(Number(w.pending_due));
    this.metrics.gauge('thyron_webhook_oldest_due_seconds', 'Age of the oldest due webhook delivery (THY-MON-58)').set(Number(w.oldest_due_seconds));
    this.metrics.gauge('thyron_webhook_failed_24h', 'Webhook deliveries given up in the last 24 hours').set(Number(w.failed_24h));
    this.metrics.gauge('thyron_push_pending', 'Web Push deliveries waiting').set(Number(p.pending));
  }
}
