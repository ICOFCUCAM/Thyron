import { Inject, Injectable, OnModuleDestroy, Optional } from '@nestjs/common';
import type { Logger } from '@thyron/observability';
import type { Pool, PoolClient } from 'pg';
import { WORKER_POOL } from '../ai/runner';
import { setContext, type DbContext } from '../db/db.service';
import { emitEvent } from '../events/outbox';
import { LOGGER } from '../logger.provider';
import { evaluateThreatRules } from './threat-rules';

export const MONITORING_SETTINGS = Symbol('MONITORING_SETTINGS');
export interface MonitoringSettings { runOnRequest: boolean; maintenanceIntervalMs: number }

const WORKER_ID = 'monitoring-worker';

/** What a collector found for an active collection task (specification 19 §2). Content stays in object storage; only its reference and hash are kept. */
export interface CollectedItem {
  taskId: string; sourceId: string; observedAt: Date; language: string | null; contentRef: string; sha256: string; summary: string | null;
  credibility: number | null; containsPersonalData: boolean;
  /** The item's own text, for the detection rules only; never stored (the content stays in object storage). */
  text?: string | null;
}
export interface MaintenanceResult {
  authorisations_expired: number; tasks_ended: number; observations_deleted: number; observations_anonymised: number; observations_held: number;
}

/**
 * The monitoring worker (ADR-0032). On the workers' thyron_worker login it
 * builds requested analytics reports, records what collectors find (and
 * raises ALR-09 when a person-level task passes its authorisation's volume
 * threshold), and runs the daily round: authorisations past their end
 * expire and pause their tasks, tasks past their end stop, and observations
 * past retention are deleted or anonymised unless a legal hold covers them.
 * Every step is a database function (migration 0020); this class only
 * schedules them and announces the results.
 */
@Injectable()
export class MonitoringRunner implements OnModuleDestroy {
  private timer: NodeJS.Timeout | null = null;
  /** Set at shutdown: no new work is taken. */
  private draining = false;
  private chain: Promise<unknown> = Promise.resolve();
  private lastMaintenance = 0;

  constructor(@Optional() @Inject(WORKER_POOL) private readonly pool: Pool | null,
              @Inject(MONITORING_SETTINGS) private readonly settings: MonitoringSettings,
              @Inject(LOGGER) private readonly logger: Logger) {}

  get enabled(): boolean { return this.pool != null; }

  nudge() {
    if (this.enabled && this.settings.runOnRequest) setImmediate(() => { void this.drain().catch((err) => this.logger.error({ err }, 'monitoring worker failed')); });
  }

  start(intervalMs: number) {
    if (!this.enabled || this.timer) return;
    this.timer = setInterval(() => {
      void this.drain().then(() => (Date.now() - this.lastMaintenance >= this.settings.maintenanceIntervalMs ? this.maintain() : null))
        .catch((err) => this.logger.error({ err }, 'monitoring worker failed'));
    }, intervalMs);
    this.timer.unref();
  }

  /** The pool belongs to the AI worker, which closes it. */
  async onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    // Scale-down protection (M15): the job in hand finishes; no new one is taken.
    this.draining = true;
    await this.chain.catch(() => undefined);
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.chain.catch(() => undefined).then(fn);
    this.chain = next;
    return next;
  }

  private async tx<T>(ctx: DbContext | null, fn: (c: PoolClient) => Promise<T>): Promise<T> {
    const c = await this.pool!.connect();
    try {
      await c.query('BEGIN');
      await c.query('SET LOCAL ROLE thyron_worker');
      if (ctx) await setContext(c, ctx);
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

  private event(c: PoolClient, tenantId: string, workspaceId: string, type: string, aggregateType: string, aggregateId: string, payload: Record<string, unknown>) {
    return emitEvent(c, { tenantId, workspaceId, eventType: type, aggregateType, aggregateId, actorType: 'service', actorId: WORKER_ID, payload });
  }

  /** Builds requested reports until none is left (or `max`). */
  drain(max = 20): Promise<number> {
    if (!this.enabled) return Promise.resolve(0);
    return this.serial(async () => {
      let n = 0;
      while (n < max && !this.draining && (await this.nextReport())) n++;
      return n;
    });
  }

  private async nextReport(): Promise<boolean> {
    return this.tx(null, async (c) => {
      const r = (await c.query('SELECT * FROM analytics.next_report()')).rows[0];
      if (!r) return false;
      await setContext(c, { tenantId: r.tenant_id, workspaceId: r.workspace_id, actorId: r.requested_by, scope: 'workspace' });
      const status = (await c.query('SELECT analytics.build_report($1) AS s', [r.report_id])).rows[0].s;
      await this.event(c, r.tenant_id, r.workspace_id, status === 'ready' ? 'analytics.report.ready' : 'analytics.report.failed', 'analytics_report', r.report_id,
        { report_id: r.report_id, status });
      return true;
    });
  }

  /** The daily round, across tenants. */
  maintain(): Promise<MaintenanceResult | null> {
    if (!this.enabled) return Promise.resolve(null);
    return this.serial(async () => {
      this.lastMaintenance = Date.now();
      const r = await this.tx(null, async (c) => (await c.query('SELECT intelligence.run_maintenance() AS r')).rows[0].r);
      for (const a of r.expired as { id: string; tenant_id: string; workspace_id: string; reference: string }[]) {
        await this.tx({ tenantId: a.tenant_id, workspaceId: a.workspace_id, actorId: '', scope: 'workspace' }, (c) =>
          this.event(c, a.tenant_id, a.workspace_id, 'intelligence.authorisation.expired', 'legal_authorisation', a.id, { authorisation_id: a.id, reference: a.reference }));
      }
      for (const t of r.ended as { id: string; tenant_id: string; workspace_id: string }[]) {
        await this.tx({ tenantId: t.tenant_id, workspaceId: t.workspace_id, actorId: '', scope: 'workspace' }, (c) =>
          this.event(c, t.tenant_id, t.workspace_id, 'intelligence.collection.stopped', 'collection_task', t.id,
            { collection_task_id: t.id, status: 'ended', reason: 'The task\'s period is over' }));
      }
      const { expired: _e, ended: _n, ...counts } = r;
      if (counts.observations_deleted || counts.observations_anonymised || counts.authorisations_expired) this.logger.info({ ...counts }, 'monitoring maintenance');
      return counts as MaintenanceResult;
    });
  }

  /** Records a collected item (called by the collectors); announces ALR-09 when it is raised. */
  ingest(tenantId: string, workspaceId: string, item: CollectedItem): Promise<{ observationId: string; alertId: string | null; threatAlertIds: string[] }> {
    if (!this.enabled) return Promise.reject(new Error('the monitoring worker has no database login'));
    return this.tx({ tenantId, workspaceId, actorId: '', scope: 'workspace' }, async (c) => {
      const r = (await c.query('SELECT * FROM intelligence.record_observation($1, $2, $3, $4, $5, $6, $7, $8, $9)',
        [item.taskId, item.sourceId, item.observedAt, item.language, item.contentRef, item.sha256, item.summary, item.credibility, item.containsPersonalData])).rows[0];
      if (r.alert_id) {
        const a = (await c.query('SELECT module_code, severity, generated_by FROM intelligence.alerts WHERE id = $1', [r.alert_id])).rows[0];
        await this.event(c, tenantId, workspaceId, 'intelligence.alert.raised', 'intelligence_alert', r.alert_id,
          { alert_id: r.alert_id, module_code: a.module_code, severity: a.severity, generated_by: a.generated_by, rule_code: 'ALR-09' });
      }
      const hits = await evaluateThreatRules(c, tenantId, workspaceId, r.observation_id, item.text ?? item.summary, WORKER_ID);
      return { observationId: r.observation_id, alertId: r.alert_id, threatAlertIds: hits.flatMap((h) => (h.alertId ? [h.alertId] : [])) };
    });
  }
}
