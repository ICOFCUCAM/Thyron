import { Inject, Injectable, OnModuleDestroy, Optional } from '@nestjs/common';
import { recordAudit } from '@thyron/audit-sdk';
import type { Logger } from '@thyron/observability';
import type { Pool, PoolClient } from 'pg';
import { WORKER_POOL } from '../../ai/runner';
import { setContext, type DbContext } from '../../db/db.service';
import { emitEvent } from '../../events/outbox';
import { LOGGER } from '../../logger.provider';
import { METRICS, type MetricsRegistry } from '../../metrics/registry';
import { EVIDENCE_STORE, recordStoredObject, type EvidenceStore } from '../evidence-store';
import { evaluateThreatRules } from '../threat-rules';
import { canonicalBytes, containsPersonalData, matchesQuery, summaryOf, type TaskQuery } from './document';
import { EgressFetcher, EgressMeter, type EgressPolicy } from './egress';
import { CollectorFailure, CollectorRefusal, type FailureCode, type RefusalCode } from './errors';
import { FeedCollector } from './feed';
import { PlatformApiCollector, SimulatedPlatformApi } from './platform-api';
import { HostRateLimiter } from './rate-limit';
import { RobotsCache } from './robots';
import type { Collector, CollectorType, DueSource } from './types';
import { WebPageCollector } from './web-page';

export const COLLECTOR_SETTINGS = Symbol('COLLECTOR_SETTINGS');
export const COLLECTORS = Symbol('COLLECTORS');

export interface CollectorSettings {
  /** COLLECTORS_ENABLED: off unless the deployment turns collection on. */
  enabled: boolean;
  policy: EgressPolicy;
  /** Sources claimed per round. */
  batch: number;
}

export type RunOutcome = 'collected' | 'not_modified' | 'refused' | 'failed';
export interface RunSummary {
  sourceId: string; tenantId: string; runId: string; outcome: RunOutcome; reason: RefusalCode | FailureCode | null;
  seen: number; created: number; duplicate: number; unmatched: number; alerts: number; requests: number; bytes: number;
}

/** The collector types this deployment runs. The platform adapter list is empty unless the simulated platform is configured (development and tests). */
export function defaultCollectors(simulatedPlatform: string | null): Collector[] {
  return [new FeedCollector(), new WebPageCollector(), new PlatformApiCollector(simulatedPlatform ? [new SimulatedPlatformApi(simulatedPlatform)] : [])];
}

const WORKER_ID = 'collector-worker';

interface TaskRow { task_id: string; module_code: string; query_definition: TaskQuery; targets_individuals: boolean }

/**
 * Public-information collection (specification 19 §2 step 4; migration
 * 0034). On the workers' login it claims due sources across tenants
 * (intelligence.claim_due_sources: enabled sources linked to an approved
 * registry entry of the tenant's national environment, whose workspace has
 * an active collection task), and for each, in that tenant's context:
 *
 *  1. runs the source's collector type, which fetches only through the
 *     egress-controlled fetcher (allow-lists, robots.txt, size, type and
 *     rate limits);
 *  2. keeps each item that matches one of the workspace's active tasks: its
 *     canonical document goes to the evidence store (purpose `collected`),
 *     and each matching task gets one observation per content hash
 *     (intelligence.record_collected_item: duplicates record nothing; the
 *     credibility is the registry's baseline; personal data is flagged;
 *     ALR-09 still applies and is announced);
 *  3. records the run (intelligence.record_collection_run), which spaces
 *     the next run by the entry's minimum interval and backs off after
 *     failures; audits it; announces refusals and failures; and counts it in
 *     the thyron_collector_* series (THY-MON-34, THY-MON-35).
 *
 * Items that match no task are dropped unread and unstored (data
 * minimisation). Collected text is never interpreted (I-014).
 */
@Injectable()
export class CollectorService implements OnModuleDestroy {
  private timer: NodeJS.Timeout | null = null;
  private draining = false;
  private chain: Promise<unknown> = Promise.resolve();
  private readonly abort = new AbortController();
  private readonly fetcher: EgressFetcher;
  private readonly limiter = new HostRateLimiter();
  private readonly robots: RobotsCache;
  private readonly byType: Map<CollectorType, Collector>;

  constructor(@Optional() @Inject(WORKER_POOL) private readonly pool: Pool | null,
              @Inject(COLLECTOR_SETTINGS) private readonly settings: CollectorSettings,
              @Inject(COLLECTORS) collectors: Collector[],
              @Inject(EVIDENCE_STORE) private readonly store: EvidenceStore,
              @Inject(METRICS) private readonly metrics: MetricsRegistry,
              @Inject(LOGGER) private readonly logger: Logger) {
    this.fetcher = new EgressFetcher(settings.policy);
    this.robots = new RobotsCache(this.fetcher);
    this.byType = new Map(collectors.map((c) => [c.type, c]));
  }

  get enabled(): boolean { return this.pool != null && this.settings.enabled; }

  start(intervalMs: number) {
    if (!this.enabled || this.timer) return;
    this.timer = setInterval(() => { void this.runDue().catch((err) => this.logger.error({ err }, 'collector worker failed')); }, intervalMs);
    this.timer.unref();
  }

  async onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.draining = true;
    this.abort.abort();
    await this.chain.catch(() => undefined);
  }

  /** One round: claims up to `max` due sources and runs each. */
  runDue(max = this.settings.batch): Promise<RunSummary[]> {
    if (!this.enabled) return Promise.resolve([]);
    const next = this.chain.catch(() => undefined).then(async () => {
      if (this.draining) return [];
      const due = await this.tx(null, async (c) => (await c.query('SELECT * FROM intelligence.claim_due_sources($1)', [max])).rows.map(toDue));
      const out: RunSummary[] = [];
      for (const s of due) {
        if (this.draining) break;
        out.push(await this.runSource(s));
      }
      return out;
    });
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

  private async runSource(s: DueSource): Promise<RunSummary> {
    const ctx: DbContext = { tenantId: s.tenantId, workspaceId: s.workspaceId, actorId: '', scope: 'workspace' };
    const started = new Date();
    const meter = new EgressMeter();
    const counts = { seen: 0, created: 0, duplicate: 0, unmatched: 0, alerts: 0 };
    let outcome: RunOutcome = 'collected';
    let reason: RefusalCode | FailureCode | null = null;
    let detail: string | null = null;
    let etag = s.etag;
    let lastModified = s.lastModified;
    try {
      const collector = this.byType.get(s.collectorType);
      if (!collector) throw new CollectorFailure('internal_error', `no ${s.collectorType} collector in this process`);
      const r = await collector.collect(s, { fetcher: this.fetcher, robots: this.robots, limiter: this.limiter, meter, signal: this.abort.signal });
      if (r.notModified) {
        outcome = 'not_modified';
      } else {
        const tasks = await this.tx(ctx, async (c) => (await c.query('SELECT * FROM intelligence.collecting_tasks($1)', [s.sourceId])).rows as TaskRow[]);
        for (const doc of r.documents) {
          counts.seen++;
          const matching = tasks.filter((t) => matchesQuery(doc, t.query_definition));
          if (matching.length === 0) { counts.unmatched++; continue; }
          let stored;
          try {
            stored = await this.store.put(s.tenantId, canonicalBytes(doc), { purpose: 'collected' });
          } catch (err) {
            this.logger.error({ err, source_id: s.sourceId }, 'collected content could not be stored');
            throw new CollectorFailure('storage_error', 'the evidence store refused the collected content');
          }
          const personal = containsPersonalData(doc);
          const observedAt = doc.publishedAt && Date.parse(doc.publishedAt) <= Date.now() ? new Date(doc.publishedAt) : new Date();
          const added = await this.tx(ctx, async (c) => {
            await recordStoredObject(c, s.tenantId, this.store.backend, 'collected', stored);
            let any = false;
            for (const t of matching) {
              const x = (await c.query('SELECT * FROM intelligence.record_collected_item($1, $2, $3, $4, $5, $6, $7, $8, $9)',
                [t.task_id, s.sourceId, observedAt, doc.language, stored.ref, stored.sha256, summaryOf(doc), s.credibilityBaseline, personal])).rows[0];
              if (x.duplicate) continue;
              any = true;
              for (const hit of await evaluateThreatRules(c, s.tenantId, s.workspaceId, x.observation_id, [doc.title, doc.text].filter(Boolean).join('\n'), WORKER_ID)) {
                if (hit.alertId) counts.alerts++;
              }
              if (x.alert_id) {
                counts.alerts++;
                const a = (await c.query('SELECT module_code, severity, generated_by FROM intelligence.alerts WHERE id = $1', [x.alert_id])).rows[0];
                await emitEvent(c, { tenantId: s.tenantId, workspaceId: s.workspaceId, eventType: 'intelligence.alert.raised', aggregateType: 'intelligence_alert',
                  aggregateId: x.alert_id, actorType: 'service', actorId: WORKER_ID,
                  payload: { alert_id: x.alert_id, module_code: a.module_code, severity: a.severity, generated_by: a.generated_by, rule_code: 'ALR-09' } });
              }
            }
            return any;
          });
          if (added) counts.created++; else counts.duplicate++;
        }
        etag = r.etag;
        lastModified = r.lastModified;
      }
    } catch (e) {
      if (e instanceof CollectorRefusal) {
        outcome = 'refused'; reason = e.code; detail = e.message;
      } else if (e instanceof CollectorFailure) {
        outcome = 'failed'; reason = e.code; detail = e.message;
      } else {
        outcome = 'failed'; reason = 'internal_error'; detail = 'the collector stopped on an unexpected error';
        this.logger.error({ err: e, source_id: s.sourceId }, 'collector failed');
      }
    }
    const runId = await this.tx(ctx, async (c) => {
      const id = (await c.query('SELECT intelligence.record_collection_run($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15) AS id',
        [s.sourceId, started, outcome, reason, meter.lastStatus, meter.bytes, meter.requests, counts.seen, counts.created, counts.duplicate, counts.unmatched,
          counts.alerts, detail, etag, lastModified])).rows[0].id as string;
      await recordAudit(c, { tenantId: s.tenantId, workspaceId: s.workspaceId, actorType: 'service', actorId: null, action: 'intelligence.collection.run',
        objectType: 'intelligence_source', objectId: s.sourceId, outcome: outcome === 'failed' ? 'failure' : outcome === 'refused' ? 'denied' : 'success',
        details: { run_id: id, public_source_id: s.publicSourceId, collector_type: s.collectorType, outcome, reason_code: reason, requests: meter.requests,
          bytes: meter.bytes, items_seen: counts.seen, items_new: counts.created, items_duplicate: counts.duplicate, items_unmatched: counts.unmatched } });
      if (outcome === 'refused' || outcome === 'failed') {
        await emitEvent(c, { tenantId: s.tenantId, workspaceId: s.workspaceId, eventType: `intelligence.collector.${outcome}`, aggregateType: 'intelligence_source',
          aggregateId: s.sourceId, actorType: 'service', actorId: WORKER_ID,
          payload: { source_id: s.sourceId, public_source_id: s.publicSourceId, run_id: id, collector_type: s.collectorType, reason_code: reason,
            http_status: meter.lastStatus } });
      }
      return id;
    });
    this.count(s, outcome, reason, counts, meter);
    if (outcome === 'refused' || outcome === 'failed') {
      this.logger.warn({ source_id: s.sourceId, tenant_id: s.tenantId, collector_type: s.collectorType, outcome, reason_code: reason, detail }, 'collection run did not collect');
    }
    return { sourceId: s.sourceId, tenantId: s.tenantId, runId, outcome, reason, ...counts, requests: meter.requests, bytes: meter.bytes };
  }

  /** Labels come from the registry (collector type, ISO country code) and fixed code lists, never from content. */
  private count(s: DueSource, outcome: RunOutcome, reason: string | null, n: { seen: number; created: number; duplicate: number; unmatched: number }, meter: EgressMeter) {
    const base = { collector_type: s.collectorType, national_environment: s.countryCode };
    const m = this.metrics;
    m.counter('thyron_collector_runs_total', 'Collection runs by collector type and outcome', { ...base, outcome }).inc();
    if (outcome === 'refused') m.counter('thyron_collector_refusals_total', 'Collection runs refused, by reason', { ...base, reason: reason! }).inc();
    if (outcome === 'failed') m.counter('thyron_collector_failures_total', 'Collection runs failed, by reason', { ...base, reason: reason! }).inc();
    for (const [result, v] of [['new', n.created], ['duplicate', n.duplicate], ['unmatched', n.unmatched]] as const) {
      m.counter('thyron_collector_items_total', 'Collected items by result (new observation, duplicate, matching no task)', { ...base, result }).inc(v);
    }
    m.counter('thyron_collector_bytes_total', 'Bytes received by collectors', base).inc(meter.bytes);
    if (outcome === 'collected' || outcome === 'not_modified') {
      m.gauge('thyron_collector_last_success_timestamp_seconds', 'When a run of this collector type last succeeded (Unix time)', base).set(Math.floor(Date.now() / 1000));
    }
  }
}

function toDue(r: Record<string, unknown>): DueSource {
  return {
    sourceId: r.source_id as string, tenantId: r.tenant_id as string, workspaceId: r.workspace_id as string, publicSourceId: r.public_source_id as string,
    countryCode: r.country_code as string, collectorType: r.collector_type as CollectorType, endpointUrl: r.endpoint_url as string,
    allowedHosts: r.allowed_hosts as string[], platformCode: (r.platform_code as string | null) ?? null, language: (r.language as string | null) ?? null,
    reliability: r.reliability as string, credibilityBaseline: Number(r.credibility_baseline), minIntervalSeconds: Number(r.min_interval_seconds),
    maxRequestsPerHour: Number(r.max_requests_per_hour), maxBytes: r.max_bytes == null ? null : Number(r.max_bytes),
    etag: (r.etag as string | null) ?? null, lastModified: (r.last_modified as string | null) ?? null,
  };
}
