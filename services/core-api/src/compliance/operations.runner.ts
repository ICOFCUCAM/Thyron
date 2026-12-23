import { Inject, Injectable, OnModuleDestroy, Optional } from '@nestjs/common';
import { recordAudit } from '@thyron/audit-sdk';
import type { Logger } from '@thyron/observability';
import type { Pool, PoolClient } from 'pg';
import { WORKER_POOL } from '../ai/runner';
import { setContext } from '../db/db.service';
import { LOGGER } from '../logger.provider';
import { METRICS, MetricsRegistry } from '../metrics/registry';
import { dispatchEmails, EMAIL_ADAPTER, type EmailAdapter } from '../notifications/notifications';

export const OPERATIONS_SETTINGS = Symbol('OPERATIONS_SETTINGS');
export interface OperationsSettings {
  /** How often the authorisation expiry check runs (19 §8 rule 4: warnings 30 and 7 days ahead). */
  expiryIntervalMs: number;
  /** How often the retention round runs (NFR-PR-04: daily). */
  retentionIntervalMs: number;
  /** Most rows one class may change per tenant in one retention round. */
  retentionBatch: number;
  /** How often due e-mails are sent, when an adapter is configured. */
  emailIntervalMs: number;
}

export interface RetentionSummary { tenant_id: string; run_id: string; classes: Record<string, { action: string; eligible: number; deleted: number; anonymised: number; held: number }> }

/**
 * The scheduled platform-operations jobs, on the workers' login:
 *  - the legal authorisation expiry check (intelligence.check_authorisation_expiry),
 *    whose events the relay turns into notices for the people responsible;
 *  - the retention round for every data class (compliance.run_retention,
 *    NFR-PR-04), never touching what a legal hold covers; each customer whose
 *    data it changed gets one audit record of the round;
 *  - the e-mail queue, when an e-mail adapter is configured.
 * Each job is serialised with itself; several workers may run them (the
 * database functions are safe to run concurrently: the expiry notices and
 * the retention changes are idempotent).
 */
@Injectable()
export class OperationsRunner implements OnModuleDestroy {
  private timers: NodeJS.Timeout[] = [];
  private chains = new Map<string, Promise<unknown>>();

  constructor(@Optional() @Inject(WORKER_POOL) private readonly pool: Pool | null,
              @Inject(OPERATIONS_SETTINGS) private readonly settings: OperationsSettings,
              @Inject(LOGGER) private readonly logger: Logger,
              @Optional() @Inject(EMAIL_ADAPTER) private readonly email: EmailAdapter | null = null,
              @Optional() @Inject(METRICS) private readonly metrics: MetricsRegistry | null = null) {}

  get enabled(): boolean { return this.pool != null; }
  get emailEnabled(): boolean { return this.email != null; }

  start() {
    if (!this.enabled || this.timers.length > 0) return;
    const every = (ms: number, name: string, job: () => Promise<unknown>) => {
      const t = setInterval(() => { void this.serial(name, job).catch((err) => this.fail(name, err)); }, ms);
      t.unref();
      this.timers.push(t);
    };
    every(this.settings.expiryIntervalMs, 'authorisation_expiry', () => this.checkExpiry());
    every(this.settings.retentionIntervalMs, 'retention', () => this.runRetention());
    if (this.email) every(this.settings.emailIntervalMs, 'email', () => this.sendEmails());
    // The first expiry check and retention round soon after start, not a full interval later.
    const first = setTimeout(() => {
      void this.serial('authorisation_expiry', () => this.checkExpiry()).catch((err) => this.fail('authorisation_expiry', err));
    }, 5000);
    first.unref();
    this.timers.push(first);
  }

  async onModuleDestroy() {
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
    await Promise.all([...this.chains.values()].map((p) => p.catch(() => undefined)));
  }

  private fail(name: string, err: unknown) {
    this.metrics?.counter('thyron_scheduled_job_failures_total', 'Scheduled platform-operations jobs that failed', { job: name }).inc();
    this.logger.error({ err, job: name }, 'scheduled job failed');
  }

  private serial<T>(name: string, job: () => Promise<T>): Promise<T> {
    const next = (this.chains.get(name) ?? Promise.resolve()).catch(() => undefined).then(job);
    this.chains.set(name, next);
    return next;
  }

  private ran(job: string) {
    this.metrics?.gauge('thyron_scheduled_job_last_success_timestamp_seconds', 'When a scheduled platform-operations job last completed (THY-MON-46)', { job })
      .set(Math.floor(Date.now() / 1000));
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

  /** One expiry check: the authorisations announced (30 or 7 days ahead). */
  checkExpiry(): Promise<{ authorisation_id: string; tenant_id: string; threshold_days: number; days_remaining: number }[]> {
    if (!this.enabled) return Promise.resolve([]);
    return this.serial('authorisation_expiry_run', async () => {
      const out = await this.tx(async (c) => (await c.query('SELECT intelligence.check_authorisation_expiry() AS r')).rows[0].r ?? []);
      this.ran('authorisation_expiry');
      if (out.length > 0) this.logger.info({ announced: out.length }, 'legal authorisation expiry warnings');
      return out;
    });
  }

  /** One retention round across tenants, with one audit record per tenant it changed. */
  runRetention(): Promise<RetentionSummary[]> {
    if (!this.enabled) return Promise.resolve([]);
    return this.serial('retention_run', async () => {
      const out = await this.tx(async (c) => {
        const summaries: RetentionSummary[] = (await c.query('SELECT compliance.run_retention($1) AS r', [this.settings.retentionBatch])).rows[0].r ?? [];
        for (const s of summaries) {
          if (Object.keys(s.classes).length === 0) continue;
          await setContext(c, { tenantId: s.tenant_id, workspaceId: null, actorId: '', scope: 'tenant' });
          await recordAudit(c, { tenantId: s.tenant_id, actorType: 'service', actorId: null, action: 'compliance.retention.applied', objectType: 'retention_run',
            objectId: s.run_id, outcome: 'success', details: { classes: s.classes } });
          await c.query(`SELECT set_config('app.tenant_id', '', true), set_config('app.scope', '', true)`);
        }
        return summaries;
      });
      this.ran('retention');
      const changed = out.filter((s) => Object.keys(s.classes).length > 0).length;
      this.logger.info({ tenants: out.length, tenants_changed: changed }, 'retention round');
      return out;
    });
  }

  /** Sends due e-mails, if an adapter is configured. */
  sendEmails() {
    if (!this.enabled || !this.email) return Promise.resolve({ sent: 0, failed: 0, pending: 0, failed24h: 0, undelivered24h: 0 });
    return this.serial('email_run', async () => {
      const r = await dispatchEmails(this.pool!, this.email!, 50, this.logger);
      this.ran('email');
      if (this.metrics) {
        this.metrics.counter('thyron_notification_emails_total', 'Notification e-mails handed to the adapter, by outcome', { outcome: 'sent' }).inc(r.sent);
        this.metrics.counter('thyron_notification_emails_total', 'Notification e-mails handed to the adapter, by outcome', { outcome: 'failed' }).inc(r.failed);
        this.metrics.gauge('thyron_notification_emails_pending', 'Notification e-mails waiting to be sent').set(r.pending);
        this.metrics.gauge('thyron_notification_emails_failed_24h', 'Notification e-mails given up (five failed attempts, or refused by the provider) in the last 24 hours (THY-MON-45)').set(r.failed24h);
        this.metrics.gauge('thyron_notification_emails_undelivered_24h', 'Notification e-mails the provider reported bounced, failed, suppressed or canceled in the last 24 hours').set(r.undelivered24h);
      }
      return r;
    });
  }
}
