import { Inject, Injectable, OnModuleDestroy, Optional } from '@nestjs/common';
import { recordAudit } from '@thyron/audit-sdk';
import type { Logger } from '@thyron/observability';
import type { Pool } from 'pg';
import { LOGGER } from '../logger.provider';
import { METRICS, MetricsRegistry } from '../metrics/registry';

/** The control plane's partner-expiry login (migration 0032): a member of thyron_partner_expiry only. */
export const PARTNER_EXPIRY_POOL = Symbol('PARTNER_EXPIRY_POOL');
export const PARTNER_EXPIRY_SETTINGS = Symbol('PARTNER_EXPIRY_SETTINGS');
export interface PartnerExpirySettings {
  noticeDays: number;
  /** The region this process runs in (THYRON_REGION), recorded with each run; null in development. */
  region: string | null;
  /** No second run within this many seconds, whichever region asks (the database enforces it). */
  minSpacingSeconds: number;
}

export interface PartnerExpiryResult {
  certification_id: string; partner_id: string; engineer_id: string | null; scope: string; expires_on: string;
  outcome: 'expired' | 'expiring'; live_arrangements: number;
}

/**
 * ran: this process did the check; replica: its database is a replica; busy: another region is running it;
 * recent: another run is within the spacing; off: this process has no partner-expiry login.
 */
export type PartnerExpiryStatus = 'ran' | 'replica' | 'busy' | 'recent' | 'off';
export interface PartnerExpiryRun { status: PartnerExpiryStatus; run_id: string | null; results: PartnerExpiryResult[] }

export interface PartnerHealthRow { certifications_expiring: string | number; certifications_overdue: string | number; arrangements_with_gaps: string | number; last_run_at: Date | null }

/** Publishes the partner programme's health (THY-MON-26, THY-MON-27). Counts only: no partner, engineer or customer is named. */
export function recordPartnerHealth(registry: MetricsRegistry, r: PartnerHealthRow) {
  registry.gauge('thyron_partner_certifications_expiring', 'Partner certifications that expire within the notice period (PARTNER_EXPIRY_NOTICE_DAYS)').set(Number(r.certifications_expiring));
  registry.gauge('thyron_partner_certifications_overdue', 'Partner certifications past their expiry date that the check has not yet marked expired').set(Number(r.certifications_overdue));
  registry.gauge('thyron_partner_arrangements_cover_gaps', 'Live support arrangements whose partner no longer holds the certified cover they need').set(Number(r.arrangements_with_gaps));
  if (r.last_run_at) registry.gauge('thyron_partner_expiry_last_run_timestamp_seconds', 'When the partner-expiry check last ran, from any control-plane region (Unix time)')
    .set(Math.floor(r.last_run_at.getTime() / 1000));
}

/**
 * The partner certification expiry check (M15, migration 0030; moved to the
 * global control plane in M16, migration 0032). It runs on the control plane
 * with a login of its own (PARTNER_EXPIRY_DATABASE_URL, a member of
 * thyron_partner_expiry only), never with the workers' login, which a
 * control plane does not hold, and never on a data plane. Every
 * control-plane region schedules it; the database lets it run once: only on
 * the writer, one run at a time, at most once per spacing
 * (global.run_partner_expiry_check). Certifications past their date become
 * expired, and each one expiring within the notice period is announced once;
 * the database writes the registry log, the platform events and the run log,
 * this runner one platform audit record per run that changed anything.
 * A live support arrangement that loses its cover is flagged (`cover_gaps`,
 * THY-MON-27), never ended here: the commercial administrator decides.
 * Each round also publishes the programme's health counts.
 */
@Injectable()
export class PartnerExpiryRunner implements OnModuleDestroy {
  private timer: NodeJS.Timeout | null = null;
  private chain: Promise<unknown> = Promise.resolve();

  constructor(@Optional() @Inject(PARTNER_EXPIRY_POOL) private readonly pool: Pool | null,
              @Inject(PARTNER_EXPIRY_SETTINGS) private readonly settings: PartnerExpirySettings,
              @Inject(LOGGER) private readonly logger: Logger,
              @Optional() @Inject(METRICS) private readonly metrics: MetricsRegistry | null = null) {
    metrics?.counter('thyron_partner_expiry_checks_total', 'Rounds of the partner-expiry check, by outcome', { status: 'ran' });
    metrics?.counter('thyron_partner_expiry_failures_total', 'Rounds of the partner-expiry check that failed');
  }

  get enabled(): boolean { return this.pool != null; }

  start(intervalMs: number) {
    if (!this.enabled || this.timer) return;
    this.timer = setInterval(() => { void this.runOnce().catch((err) => this.logger.error({ err }, 'partner expiry check failed')); }, intervalMs);
    this.timer.unref();
  }

  /** The runner is the pool's only user: it closes it. */
  async onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.chain.catch(() => undefined);
    await this.pool?.end().catch(() => undefined);
  }

  /** One round of the check, serialised with any round in progress. */
  runOnce(): Promise<PartnerExpiryRun> {
    if (!this.enabled) return Promise.resolve({ status: 'off', run_id: null, results: [] });
    const next = this.chain.catch(() => undefined).then(() => this.round().catch((e: unknown) => {
      this.metrics?.counter('thyron_partner_expiry_failures_total', 'Rounds of the partner-expiry check that failed').inc();
      throw e;
    }));
    this.chain = next;
    return next;
  }

  private async round(): Promise<PartnerExpiryRun> {
    const c = await this.pool!.connect();
    try {
      await c.query('BEGIN');
      await c.query('SET LOCAL ROLE thyron_partner_expiry');
      await c.query(`SELECT set_config('app.tenant_id', '', true), set_config('app.actor_id', '', true), set_config('app.scope', '', true)`);
      const row = (await c.query<{ run_status: PartnerExpiryStatus; run_id: string | null; results: PartnerExpiryResult[] }>(
        'SELECT run_status, run_id::text AS run_id, results FROM global.run_partner_expiry_check($1, $2, $3)',
        [this.settings.noticeDays, this.settings.region, this.settings.minSpacingSeconds])).rows[0];
      const results = row.results ?? [];
      if (row.run_status === 'ran' && results.length > 0) {
        await recordAudit(c, { tenantId: null, actorType: 'service', actorId: null, action: 'global.partner.expiry_checked', objectType: 'partner_certification',
          objectId: null, outcome: 'success', details: { notice_days: this.settings.noticeDays, region: this.settings.region, run_id: row.run_id,
            expired: results.filter((r) => r.outcome === 'expired').map((r) => r.certification_id),
            expiring: results.filter((r) => r.outcome === 'expiring').map((r) => r.certification_id) } });
      }
      const health = (await c.query<PartnerHealthRow>('SELECT * FROM global.partner_programme_health($1)', [this.settings.noticeDays])).rows[0];
      await c.query('COMMIT');
      if (this.metrics) {
        recordPartnerHealth(this.metrics, health);
        this.metrics.counter('thyron_partner_expiry_checks_total', 'Rounds of the partner-expiry check, by outcome', { status: row.run_status }).inc();
      }
      const lapsed = results.filter((r) => r.outcome === 'expired' && r.live_arrangements > 0).length;
      if (results.length > 0) this.logger.info({ run_id: row.run_id, region: this.settings.region, expired: results.filter((r) => r.outcome === 'expired').length,
        expiring: results.filter((r) => r.outcome === 'expiring').length, expired_with_live_arrangements: lapsed }, 'partner certification expiry check');
      return { status: row.run_status, run_id: row.run_id, results };
    } catch (e) {
      await c.query('ROLLBACK').catch(() => undefined);
      throw e;
    } finally {
      c.release();
    }
  }
}
