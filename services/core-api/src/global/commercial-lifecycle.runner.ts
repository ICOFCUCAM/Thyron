import { Inject, Injectable, OnModuleDestroy, Optional } from '@nestjs/common';
import { recordAudit } from '@thyron/audit-sdk';
import type { Logger } from '@thyron/observability';
import type { Pool } from 'pg';
import { LOGGER } from '../logger.provider';
import { METRICS, MetricsRegistry } from '../metrics/registry';

/** The control plane's contract-lifecycle login (migration 0035): a member of thyron_commercial_lifecycle only. */
export const COMMERCIAL_LIFECYCLE_POOL = Symbol('COMMERCIAL_LIFECYCLE_POOL');
export const COMMERCIAL_LIFECYCLE_SETTINGS = Symbol('COMMERCIAL_LIFECYCLE_SETTINGS');
export interface CommercialLifecycleSettings {
  /** The region this process runs in (THYRON_REGION), recorded with each run; null in development. */
  region: string | null;
  /** No second run within this many seconds, whichever region asks (the database enforces it). */
  minSpacingSeconds: number;
}

export interface LifecycleResults {
  amendments_applied?: number; maintenance_lapsed?: number; maintenance_renewed?: number; alerts_opened?: number; alerts_closed?: number;
}
/**
 * ran: this process did the check; replica: its database is a replica; busy: another region is running it;
 * recent: another run is within the spacing; off: this process has no lifecycle login.
 */
export type LifecycleStatus = 'ran' | 'replica' | 'busy' | 'recent' | 'off';
export interface LifecycleRun { status: LifecycleStatus; run_id: string | null; results: LifecycleResults }

export interface LicenceSnapshotRow {
  licence_id: string; licence_model: string; standing: string; national_environment: string; term_end: Date | string | null; grace_end: Date | string | null;
  maintenance_standing: string; maintenance_end: Date | string | null; open_alerts: number; last_run_at: Date | null;
}

/** Midnight UTC of a date column, in Unix seconds. */
function dayStart(d: Date | string): number {
  const s = typeof d === 'string' ? d : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  return Math.floor(Date.parse(`${s.slice(0, 10)}T00:00:00Z`) / 1000);
}

/**
 * Publishes the licence series of infra/monitoring/rules/commercial.yaml
 * (THY-MON-15 to 17, 40, 41) and METRICS.md: identifiers, standings and
 * dates only, never a customer's name. Each series set is replaced whole, so
 * a licence that ends or is terminated disappears.
 */
export function recordLicenceMetrics(registry: MetricsRegistry, rows: LicenceSnapshotRow[], lastRun: Date | null) {
  const base = (r: LicenceSnapshotRow) => ({ licence_id: r.licence_id, national_environment: r.national_environment });
  registry.replaceGauge('thyron_licence_standing', 'Standing of each active licence (commercial.licence_standing), 1 for its standing',
    rows.map((r) => ({ labels: { ...base(r), standing: r.standing, licence_model: r.licence_model }, value: 1 })));
  registry.replaceGauge('thyron_licence_term_end_timestamp_seconds', 'End of each subscription\'s term (Unix time, start of the day; perpetual licences have none)',
    rows.filter((r) => r.term_end).map((r) => ({ labels: base(r), value: dayStart(r.term_end!) })));
  registry.replaceGauge('thyron_licence_grace_end_timestamp_seconds', 'End of each subscription\'s 30-day grace period (Unix time, start of the day)',
    rows.filter((r) => r.grace_end).map((r) => ({ labels: base(r), value: dayStart(r.grace_end!) })));
  registry.replaceGauge('thyron_licence_maintenance_end_timestamp_seconds', 'End of each perpetual licence\'s latest maintenance period (Unix time, start of the day)',
    rows.filter((r) => r.licence_model === 'perpetual' && r.maintenance_end)
      .map((r) => ({ labels: { ...base(r), maintenance_standing: r.maintenance_standing }, value: dayStart(r.maintenance_end!) })));
  registry.replaceGauge('thyron_licence_renewal_alerts_open', 'Renewal alerts not yet renewed or lapsed, per licence (C-011)',
    rows.filter((r) => Number(r.open_alerts) > 0).map((r) => ({ labels: base(r), value: Number(r.open_alerts) })));
  if (lastRun) registry.gauge('thyron_commercial_lifecycle_last_run_timestamp_seconds', 'When the contract-lifecycle check last ran, from any control-plane region (Unix time)')
    .set(Math.floor(lastRun.getTime() / 1000));
}

/**
 * The scheduled contract-lifecycle check (M18, migration 0035; specification
 * 11 §4.2, §9.4, C-008, C-011). It runs on the global control plane with a
 * login of its own (COMMERCIAL_LIFECYCLE_DATABASE_URL, a member of
 * thyron_commercial_lifecycle only), never on a data plane. Every
 * control-plane region schedules it; the database lets it run once: only on
 * the writer, one run at a time, at most once per spacing
 * (commercial.run_lifecycle_check). Each run applies approved amendments
 * whose effective date has come, marks ended maintenance periods lapsed or
 * renewed, raises a renewal alert at each contracted notice window of a
 * subscription's term or a perpetual licence's maintenance, and closes
 * alerts as renewed or lapsed. The database writes the changes, the run log
 * and the platform events; this runner writes one platform audit record per
 * run that changed something, and publishes the licence metrics.
 */
@Injectable()
export class CommercialLifecycleRunner implements OnModuleDestroy {
  private timer: NodeJS.Timeout | null = null;
  private chain: Promise<unknown> = Promise.resolve();

  constructor(@Optional() @Inject(COMMERCIAL_LIFECYCLE_POOL) private readonly pool: Pool | null,
              @Inject(COMMERCIAL_LIFECYCLE_SETTINGS) private readonly settings: CommercialLifecycleSettings,
              @Inject(LOGGER) private readonly logger: Logger,
              @Optional() @Inject(METRICS) private readonly metrics: MetricsRegistry | null = null) {
    metrics?.counter('thyron_commercial_lifecycle_checks_total', 'Rounds of the contract-lifecycle check, by outcome', { status: 'ran' });
    metrics?.counter('thyron_commercial_lifecycle_failures_total', 'Rounds of the contract-lifecycle check that failed');
  }

  get enabled(): boolean { return this.pool != null; }

  start(intervalMs: number) {
    if (!this.enabled || this.timer) return;
    this.timer = setInterval(() => { void this.runOnce().catch((err) => this.logger.error({ err }, 'contract lifecycle check failed')); }, intervalMs);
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
  runOnce(): Promise<LifecycleRun> {
    if (!this.enabled) return Promise.resolve({ status: 'off', run_id: null, results: {} });
    const next = this.chain.catch(() => undefined).then(() => this.round().catch((e: unknown) => {
      this.metrics?.counter('thyron_commercial_lifecycle_failures_total', 'Rounds of the contract-lifecycle check that failed').inc();
      throw e;
    }));
    this.chain = next;
    return next;
  }

  private async round(): Promise<LifecycleRun> {
    const c = await this.pool!.connect();
    try {
      await c.query('BEGIN');
      await c.query('SET LOCAL ROLE thyron_commercial_lifecycle');
      await c.query(`SELECT set_config('app.tenant_id', '', true), set_config('app.actor_id', '', true), set_config('app.scope', '', true)`);
      const row = (await c.query<{ run_status: LifecycleStatus; run_id: string | null; results: LifecycleResults }>(
        'SELECT run_status, run_id::text AS run_id, results FROM commercial.run_lifecycle_check($1, $2)', [this.settings.region, this.settings.minSpacingSeconds])).rows[0];
      const results = row.results ?? {};
      const changed = Object.values(results).some((n) => Number(n) > 0);
      if (row.run_status === 'ran' && changed) {
        await recordAudit(c, { tenantId: null, actorType: 'service', actorId: null, action: 'commercial.lifecycle.checked', objectType: 'contract',
          objectId: null, outcome: 'success', details: { region: this.settings.region, run_id: row.run_id, ...results } });
      }
      const snapshot = (await c.query<LicenceSnapshotRow>('SELECT * FROM commercial.lifecycle_snapshot()')).rows;
      const lastRun = (await c.query<{ at: Date | null }>('SELECT commercial.lifecycle_last_run() AS at')).rows[0].at;
      await c.query('COMMIT');
      if (this.metrics) {
        recordLicenceMetrics(this.metrics, snapshot, lastRun);
        this.metrics.counter('thyron_commercial_lifecycle_checks_total', 'Rounds of the contract-lifecycle check, by outcome', { status: row.run_status }).inc();
      }
      if (changed) this.logger.info({ run_id: row.run_id, region: this.settings.region, ...results }, 'contract lifecycle check');
      return { status: row.run_status, run_id: row.run_id, results };
    } catch (e) {
      await c.query('ROLLBACK').catch(() => undefined);
      throw e;
    } finally {
      c.release();
    }
  }
}
