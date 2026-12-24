import { Inject, Injectable, OnModuleDestroy, Optional } from '@nestjs/common';
import type { Logger } from '@thyron/observability';
import type { Pool, PoolClient } from 'pg';
import { KEY_SERVICE, type KeyService } from '../keys/key-service';
import { LOGGER } from '../logger.provider';
import { METRICS, MetricsRegistry } from '../metrics/registry';
import { collectAndRecord } from './collectors';

/** The scheduled collectors' own login (CONTROL_EVIDENCE_DATABASE_URL): a member of thyron_platform_admin, on the control plane only. */
export const CONTROL_EVIDENCE_POOL = Symbol('CONTROL_EVIDENCE_POOL');
export const CONTROL_EVIDENCE_SETTINGS = Symbol('CONTROL_EVIDENCE_SETTINGS');
export interface ControlEvidenceSettings { artefactsDir: string | null }

export interface LatestEvidenceRow { mechanism: string; max_age_hours: number; collected_at: Date | null; status: string | null }

/**
 * Publishes the control-evidence series of infra/monitoring/rules/assurance.yaml
 * (THY-MON-63): the age of each mechanism's latest evidence and how old it
 * may be. A mechanism with no evidence at all has no age series and is
 * reported by thyron_control_evidence_never_collected.
 */
export function recordEvidenceMetrics(registry: MetricsRegistry, rows: LatestEvidenceRow[], now: Date) {
  registry.replaceGauge('thyron_control_evidence_age_seconds', 'Age of the latest control evidence per mechanism (seconds)',
    rows.filter((r) => r.collected_at).map((r) => ({ labels: { mechanism: r.mechanism }, value: Math.max(0, Math.round((now.getTime() - new Date(r.collected_at!).getTime()) / 1000)) })));
  registry.replaceGauge('thyron_control_evidence_max_age_seconds', 'How old a mechanism\'s latest control evidence may be before it is stale (seconds)',
    rows.map((r) => ({ labels: { mechanism: r.mechanism }, value: r.max_age_hours * 3600 })));
  registry.replaceGauge('thyron_control_evidence_never_collected', 'Mechanisms with no control evidence at all (1)',
    rows.filter((r) => !r.collected_at).map((r) => ({ labels: { mechanism: r.mechanism }, value: 1 })));
  registry.replaceGauge('thyron_control_evidence_status', 'Status of the latest control evidence per mechanism (1 for its status)',
    rows.filter((r) => r.status).map((r) => ({ labels: { mechanism: r.mechanism, status: r.status! }, value: 1 })));
}

export const LATEST_EVIDENCE_SQL = `SELECT m.code AS mechanism, m.max_age_hours, e.collected_at, e.status
  FROM global.control_mechanisms m
  LEFT JOIN LATERAL (SELECT x.collected_at, x.status FROM global.control_evidence x WHERE x.mechanism = m.code ORDER BY x.seq DESC LIMIT 1) e ON true
  ORDER BY m.code`;

/**
 * The scheduled control-evidence collection (M22, review item 206): every
 * CONTROL_EVIDENCE_INTERVAL_MS, on the control plane, with its own login.
 * Each round records one item per mechanism (missing where there is no
 * source) and publishes the staleness series.
 */
@Injectable()
export class ControlEvidenceRunner implements OnModuleDestroy {
  private timer: NodeJS.Timeout | null = null;
  private publisher: NodeJS.Timeout | null = null;
  private running: Promise<unknown> | null = null;

  constructor(@Optional() @Inject(CONTROL_EVIDENCE_POOL) private readonly pool: Pool | null,
              @Inject(CONTROL_EVIDENCE_SETTINGS) private readonly settings: ControlEvidenceSettings,
              @Inject(METRICS) private readonly metrics: MetricsRegistry,
              @Inject(LOGGER) private readonly logger: Logger,
              @Optional() @Inject(KEY_SERVICE) private readonly keyService: KeyService | null = null) {}

  get enabled() { return this.pool != null; }

  private async tx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
    const c = await this.pool!.connect();
    try {
      await c.query('BEGIN');
      await c.query('SET LOCAL ROLE thyron_platform_admin');
      await c.query(`SELECT set_config('app.actor_id', '', true)`);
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

  /** One round: collect, record, publish. */
  async runOnce(): Promise<number> {
    if (!this.pool) return 0;
    const rows = await this.tx((c) => collectAndRecord(c, { artefactsDir: this.settings.artefactsDir, keyService: this.keyService }));
    await this.publish();
    this.logger.info({ items: rows.length, statuses: rows.map((r) => `${r.mechanism}:${r.status}`) }, 'control evidence collected');
    return rows.length;
  }

  async publish() {
    if (!this.pool) return;
    const latest = await this.tx(async (c) => (await c.query(LATEST_EVIDENCE_SQL)).rows as LatestEvidenceRow[]);
    recordEvidenceMetrics(this.metrics, latest, new Date());
  }

  start(intervalMs: number) {
    if (!this.pool || this.timer) return;
    const tick = () => {
      if (this.running) return;
      this.running = this.runOnce().catch((err) => this.logger.error({ err }, 'control evidence collection failed')).finally(() => { this.running = null; });
    };
    tick();
    this.timer = setInterval(tick, intervalMs);
    this.timer.unref();
    // The age series must keep growing between rounds so a stopped collector is noticed.
    this.publisher = setInterval(() => { this.publish().catch(() => undefined); }, Math.min(intervalMs, 300_000));
    this.publisher.unref();
  }

  async onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    if (this.publisher) clearInterval(this.publisher);
    await this.running;
    await this.pool?.end();
  }
}
