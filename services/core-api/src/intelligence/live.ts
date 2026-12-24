import { Controller, Get, Inject, Injectable, OnModuleDestroy, Optional, Query, Req, Res } from '@nestjs/common';
import type { Logger } from '@thyron/observability';
import type { Request, Response } from 'express';
import type { Pool, PoolClient } from 'pg';
import { Client } from 'pg';
import { CurrentPrincipal, Roles } from '../auth/decorators';
import type { Principal } from '../auth/principal';
import { DbService, PG_POOL, type DbContext } from '../db/db.service';
import type { EventSubscriber, RelayedEvent } from '../events/relay';
import { Problems } from '../http/problem';
import { LOGGER } from '../logger.provider';
import { METRICS, type MetricsRegistry } from '../metrics/registry';

export const LIVE_SETTINGS = Symbol('LIVE_SETTINGS');
export interface LiveSettings {
  /** How often an open stream looks for changes when no notification wakes it (also the fallback behind a pooler without LISTEN). */
  pollMs: number;
  /** A comment line this often keeps proxies from closing a quiet stream. */
  heartbeatMs: number;
  /** A stream ends after this long; the client reconnects from its last change. */
  maxSeconds: number;
}

/** Which roles read each kind, exactly as the list endpoints allow (GET /intelligence/alerts, /observations, /incidents, /cases). */
export const LIVE_KINDS: Record<string, { roles: string[]; table: string }> = {
  alert: { roles: ['analyst', 'case_investigator', 'incident_coordinator'], table: 'intelligence.alerts' },
  observation: { roles: ['analyst', 'case_investigator', 'compliance_officer'], table: 'intelligence.observations' },
  incident: { roles: ['incident_coordinator', 'analyst', 'auditor', 'case_investigator'], table: 'intelligence.incidents' },
  case: { roles: ['case_investigator', 'evidence_custodian', 'analyst', 'incident_coordinator'], table: 'intelligence.cases' },
};
export const LIVE_READERS = [...new Set(Object.values(LIVE_KINDS).flatMap((k) => k.roles))];

/** The kinds a principal may follow: those whose list it may read. */
export function liveKindsFor(roles: readonly string[]): string[] {
  return Object.entries(LIVE_KINDS).filter(([, k]) => k.roles.some((r) => roles.includes(r))).map(([kind]) => kind);
}

/** One server-sent event: identifiers and the change only. The client refetches through the normal endpoints. */
export function sseFrame(seq: number, data: { kind: string; change: string; id: string }): string {
  return `id: ${seq}\nevent: change\ndata: ${JSON.stringify({ seq, ...data })}\n\n`;
}

/**
 * The relay's subscriber for live changes (outbox `intelligence.live.changed`,
 * raised by the database triggers of migration 0042): records each change in
 * intelligence.live_changes, which every API replica reads and which wakes
 * them all (NOTIFY thyron_live). Idempotent by the event's id.
 */
export class LiveChangeSubscriber implements EventSubscriber {
  readonly name = 'live_changes';
  constructor(private readonly pool: Pool, private readonly metrics: MetricsRegistry | null) {}
  accepts(eventType: string): boolean { return eventType === 'intelligence.live.changed'; }

  async deliver(e: RelayedEvent): Promise<void> {
    if (!e.tenantId || !e.workspaceId) return;
    const p = e.payload as { kind?: string; change?: string; object_id?: string };
    if (!p.kind || !p.change || !p.object_id || !LIVE_KINDS[p.kind]) return;
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      await c.query('SET LOCAL ROLE thyron_worker');
      await c.query(`SELECT set_config('app.tenant_id', $1, true), set_config('app.workspace_id', $2, true), set_config('app.actor_id', '', true),
        set_config('app.scope', 'workspace', true)`, [e.tenantId, e.workspaceId]);
      await c.query('SELECT intelligence.record_live_change($1, $2, $3, $4, $5)', [e.id, e.workspaceId, p.kind, p.change, p.object_id]);
      await c.query('COMMIT');
    } catch (err) {
      await c.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      c.release();
    }
    this.metrics?.histogram('thyron_live_stream_delivery_lag_seconds', 'From a change to its delivery to the live streams (THY-MON-50)',
      [0.5, 1, 2, 5, 10, 30, 60, 300]).observe(Math.max(0, (Date.now() - new Date(e.occurredAt).getTime()) / 1000));
  }
}

/**
 * Wakes this replica's open streams when a change is recorded: one LISTEN
 * connection per process, opened with the first stream. Where LISTEN is not
 * available (a transaction pooler) the streams still poll.
 */
@Injectable()
export class LiveHub implements OnModuleDestroy {
  private client: Client | null = null;
  private connecting: Promise<void> | null = null;
  private readonly listeners = new Map<string, Set<() => void>>();
  private closed = false;
  private retryMs = 1000;

  constructor(@Inject(PG_POOL) private readonly pool: Pool, @Inject(LOGGER) private readonly logger: Logger) {}

  subscribe(tenantId: string, wake: () => void): () => void {
    let set = this.listeners.get(tenantId);
    if (!set) { set = new Set(); this.listeners.set(tenantId, set); }
    set.add(wake);
    void this.ensure();
    return () => {
      set!.delete(wake);
      if (set!.size === 0) this.listeners.delete(tenantId);
    };
  }

  get size(): number { let n = 0; for (const s of this.listeners.values()) n += s.size; return n; }

  private ensure(): Promise<void> {
    if (this.client || this.closed) return Promise.resolve();
    this.connecting ??= (async () => {
      const opts = (this.pool as unknown as { options?: Record<string, unknown> }).options ?? {};
      const c = new Client({ ...opts, application_name: 'thyron-live-hub' } as never);
      c.on('notification', (n) => {
        if (n.channel !== 'thyron_live' || !n.payload) return;
        for (const wake of this.listeners.get(n.payload) ?? []) wake();
      });
      c.on('error', (err) => {
        this.logger.warn({ err }, 'live hub connection lost; streams poll until it is back');
        this.client = null;
        c.end().catch(() => undefined);
        if (!this.closed) setTimeout(() => { void this.ensure(); }, this.retryMs).unref();
        this.retryMs = Math.min(this.retryMs * 2, 60_000);
      });
      try {
        await c.connect();
        await c.query('LISTEN thyron_live');
        this.client = c;
        this.retryMs = 1000;
        if (this.closed) await c.end();
      } catch (err) {
        this.logger.warn({ err }, 'live hub could not LISTEN; streams poll');
        await c.end().catch(() => undefined);
      }
    })().finally(() => { this.connecting = null; });
    return this.connecting;
  }

  async onModuleDestroy() {
    this.closed = true;
    this.listeners.clear();
    await this.connecting?.catch(() => undefined);
    await this.client?.end().catch(() => undefined);
    this.client = null;
  }
}

const ctxOf = (p: Principal): DbContext => ({ tenantId: p.tenantId, workspaceId: p.workspaceId, actorId: p.userId, scope: p.scope });

/** Reads the changes after `after` the principal may see, each re-checked against its record under the reader's own rights (RLS, need to know). */
export async function visibleChanges(c: PoolClient, kinds: string[], after: number, limit = 200) {
  const rows = (await c.query<{ seq: string; kind: string; change: string; object_id: string }>(
    `SELECT seq, kind, change, object_id FROM intelligence.live_changes WHERE seq > $1 AND kind = ANY ($2) ORDER BY seq LIMIT $3`, [after, kinds, limit])).rows;
  const last = rows.length ? Number(rows[rows.length - 1]!.seq) : after;
  const more = rows.length === limit;
  const visible = new Set<string>();
  for (const kind of new Set(rows.map((r) => r.kind))) {
    const ids = [...new Set(rows.filter((r) => r.kind === kind).map((r) => r.object_id))];
    for (const r of (await c.query(`SELECT id::text FROM ${LIVE_KINDS[kind]!.table} WHERE id = ANY ($1::uuid[])`, [ids])).rows) visible.add(`${kind}:${r.id}`);
  }
  return { last, more, changes: rows.filter((r) => visible.has(`${r.kind}:${r.object_id}`)).map((r) => ({ seq: Number(r.seq), kind: r.kind, change: r.change, id: r.object_id })) };
}

/**
 * Live updates (M21 workstream A): a server-sent event stream of what changed
 * in the workspace's alerts, observations, incidents and cases. Each event
 * names the kind, the change and the record's id, and only for records the
 * reader may list (the same roles, then a read of the record under the
 * reader's own rights). It runs from the outbox, through the database, so
 * it works across replicas; `after` resumes after the last change seen.
 */
@Controller('api/v1/intelligence')
export class LiveController {
  constructor(private readonly db: DbService, private readonly hub: LiveHub,
              @Optional() @Inject(LIVE_SETTINGS) private readonly settings: LiveSettings | null,
              @Optional() @Inject(METRICS) private readonly metrics: MetricsRegistry | null) {}

  @Get('stream')
  @Roles(...LIVE_READERS)
  async stream(@Req() req: Request, @Res() res: Response, @CurrentPrincipal() p: Principal, @Query() q: Record<string, unknown>) {
    const s = this.settings ?? { pollMs: 5000, heartbeatMs: 15000, maxSeconds: 600 };
    let after: number | null = null;
    // A reconnecting EventSource sends the last id it received as Last-Event-ID; `after` is for clients that read the stream themselves.
    const resume = q.after !== undefined ? q.after : req.header('last-event-id');
    if (resume !== undefined) {
      const n = Number(resume);
      if (!Number.isSafeInteger(n) || n < 0) throw Problems.validation([{ field: '/after', message: 'must be a whole number of 0 or more' }]);
      after = n;
    }
    const kinds = liveKindsFor(p.roles);
    const wanted = q.kinds === undefined ? kinds : String(q.kinds).split(',').map((k) => k.trim()).filter(Boolean);
    if (wanted.some((k) => !LIVE_KINDS[k])) throw Problems.validation([{ field: '/kinds', message: 'lists alert, observation, incident or case' }]);
    const use = wanted.filter((k) => kinds.includes(k));
    let cursor = after ?? Number((await this.db.withContext(ctxOf(p), async (c) =>
      (await c.query('SELECT COALESCE(max(seq), 0) AS m FROM intelligence.live_changes')).rows[0].m)));

    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.setHeader('X-Request-Id', String(req.requestId ?? ''));
    res.flushHeaders?.();
    res.write(`retry: 3000\n: kinds ${use.join(',')}\n\n`);
    const open = this.metrics?.gauge('thyron_live_streams_open', 'Open live streams on this process');
    open?.set((open.get() ?? 0) + 1);

    let ended = false;
    let busy = false;
    let again = false;
    const pump = async () => {
      if (ended || use.length === 0) return;
      if (busy) { again = true; return; }
      busy = true;
      try {
        do {
          again = false;
          const r = await this.db.withContext(ctxOf(p), (c) => visibleChanges(c, use, cursor));
          for (const ch of r.changes) res.write(sseFrame(ch.seq, { kind: ch.kind, change: ch.change, id: ch.id }));
          cursor = Math.max(cursor, r.last);
          if (r.more) again = true;
        } while (again && !ended);
      } catch {
        finish();
      } finally {
        busy = false;
      }
    };
    const unsubscribe = this.hub.subscribe(p.tenantId, () => { void pump(); });
    const poll = setInterval(() => { void pump(); }, s.pollMs);
    const beat = setInterval(() => { if (!ended) res.write(': keep-alive\n\n'); }, s.heartbeatMs);
    const limit = setTimeout(() => finish(), s.maxSeconds * 1000);
    poll.unref(); beat.unref(); limit.unref();
    function finish() {
      if (ended) return;
      ended = true;
      clearInterval(poll); clearInterval(beat); clearTimeout(limit);
      unsubscribe();
      open?.set(Math.max(0, (open.get() ?? 1) - 1));
      res.end();
    }
    req.on('close', finish);
    await pump();
  }
}
