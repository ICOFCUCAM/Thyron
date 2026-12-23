import { Inject, Injectable, OnModuleDestroy, Optional } from '@nestjs/common';
import { recordAudit } from '@thyron/audit-sdk';
import type { Logger } from '@thyron/observability';
import type { Pool, PoolClient } from 'pg';
import { WORKER_POOL } from '../ai/runner';
import { setContext } from '../db/db.service';
import { emitEvent } from '../events/outbox';
import { EVIDENCE_STORE, readObject, recordStoredObject, type EvidenceStore, type StoredObject } from '../intelligence/evidence-store';
import { LOGGER } from '../logger.provider';
import { buildManifest, entryOf, evidenceFile, jsonLines, manifestText, tableFile, type Exclusion, type FileEntry, type HoldEntry,
  type SkippedFile, type TableEntry } from './data-export';

export const DATA_EXPORT_SETTINGS = Symbol('DATA_EXPORT_SETTINGS');
export interface DataExportSettings { runOnRequest: boolean; pageSize: number }

const WORKER_ID = 'data-export-worker';

interface Claimed { export_id: string; tenant_id: string; requested_by: string; termination_related: boolean; exit_case_id: string | null; requested_at: Date }
export interface ExportOutcome { exportId: string; tenantId: string; status: 'delivered' | 'failed'; manifestSha256?: string; reason?: string }

/** A failure the export cannot recover from by retrying the same snapshot (the reason is recorded on the export). */
class ExportFailure extends Error {}

/**
 * The data export worker (specification 22 §9; NFR-PO-01..03; C-010). On
 * the workers' thyron_worker login it takes requested exports one at a time
 * (compliance.next_data_export) and, in one REPEATABLE READ transaction, so
 * that every table is read from the same snapshot:
 *   1. reads each table of compliance.export_tables() through
 *      compliance.export_rows, which returns only the requesting tenant's
 *      rows and leaves credential columns out, into one JSON Lines file each;
 *   2. adds the original of every evidence item still held, re-hashed
 *      against its registration (a mismatch fails the export);
 *   3. stores each file and the canonical manifest in the write-once store;
 *   4. records the delivery (compliance.deliver_data_export checks the
 *      manifest's hash and its row counts against the same snapshot, and
 *      appends an `exported` custody event per evidence item), audits it and
 *      emits `compliance.data_export.delivered`.
 * A failure is recorded with its reason and emits
 * `compliance.data_export.failed`. Nothing of another tenant is ever read:
 * the database functions take the tenant from the export, not from here.
 */
@Injectable()
export class DataExportRunner implements OnModuleDestroy {
  private timer: NodeJS.Timeout | null = null;
  /** Set at shutdown: no new work is taken. */
  private draining = false;
  private chain: Promise<unknown> = Promise.resolve();

  constructor(@Optional() @Inject(WORKER_POOL) private readonly pool: Pool | null,
              @Inject(EVIDENCE_STORE) private readonly store: EvidenceStore,
              @Inject(DATA_EXPORT_SETTINGS) private readonly settings: DataExportSettings,
              @Inject(LOGGER) private readonly logger: Logger) {}

  get enabled(): boolean { return this.pool != null; }

  nudge() {
    if (this.enabled && this.settings.runOnRequest) setImmediate(() => { void this.drain().catch((err) => this.logger.error({ err }, 'data export worker failed')); });
  }

  start(intervalMs: number) {
    if (!this.enabled || this.timer) return;
    this.timer = setInterval(() => { void this.drain().catch((err) => this.logger.error({ err }, 'data export worker failed')); }, intervalMs);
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

  /** Produces requested exports until none is left (or `max`). */
  drain(max = 5): Promise<ExportOutcome[]> {
    if (!this.enabled) return Promise.resolve([]);
    const next = this.chain.catch(() => undefined).then(async () => {
      const out: ExportOutcome[] = [];
      while (out.length < max && !this.draining) {
        const r = await this.runOne();
        if (!r) break;
        out.push(r);
      }
      return out;
    });
    this.chain = next;
    return next;
  }

  private async tx<T>(fn: (c: PoolClient) => Promise<T>, isolation = 'READ COMMITTED'): Promise<T> {
    const c = await this.pool!.connect();
    try {
      await c.query(`BEGIN ISOLATION LEVEL ${isolation}`);
      await c.query('SET LOCAL ROLE thyron_worker');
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

  private async runOne(): Promise<ExportOutcome | null> {
    const job = await this.tx(async (c) => (await c.query('SELECT * FROM compliance.next_data_export()')).rows[0] as Claimed | undefined);
    if (!job) return null;
    try {
      const manifestSha256 = await this.tx((c) => this.produce(c, job), 'REPEATABLE READ');
      this.logger.info({ export_id: job.export_id, tenant_id: job.tenant_id }, 'data export delivered');
      return { exportId: job.export_id, tenantId: job.tenant_id, status: 'delivered', manifestSha256 };
    } catch (err) {
      const reason = err instanceof ExportFailure ? err.message : 'The export could not be produced; the platform team has been alerted';
      if (!(err instanceof ExportFailure)) this.logger.error({ err, export_id: job.export_id }, 'data export failed');
      await this.tx(async (c) => {
        await c.query('SELECT compliance.fail_data_export($1, $2)', [job.export_id, reason]);
        await setContext(c, { tenantId: job.tenant_id, workspaceId: null, actorId: '', scope: 'tenant' });
        await recordAudit(c, { tenantId: job.tenant_id, actorType: 'service', actorId: null, action: 'compliance.data_export.failed', objectType: 'data_export',
          objectId: job.export_id, outcome: 'failure', details: { reason } });
        await this.event(c, job, 'compliance.data_export.failed', { export_id: job.export_id, reason, termination_related: job.termination_related });
      });
      return { exportId: job.export_id, tenantId: job.tenant_id, status: 'failed', reason };
    }
  }

  private event(c: PoolClient, job: Claimed, type: string, payload: Record<string, unknown>) {
    return emitEvent(c, { tenantId: job.tenant_id, eventType: type, aggregateType: 'data_export', aggregateId: job.export_id, actorType: 'service', actorId: WORKER_ID, payload });
  }

  /** Reads every row of one table of the export, in key order. */
  private async rows(c: PoolClient, exportId: string, table: string): Promise<string[]> {
    const out: string[] = [];
    let after: string | null = null;
    for (;;) {
      const page: { row_json: string; row_key: string }[] = (await c.query('SELECT row_json, row_key FROM compliance.export_rows($1, $2, $3, $4)', [exportId, table, after, this.settings.pageSize])).rows;
      for (const r of page) out.push(r.row_json);
      if (page.length < this.settings.pageSize) return out;
      after = page[page.length - 1].row_key;
    }
  }

  private async produce(c: PoolClient, job: Claimed): Promise<string> {
    const tenant = job.tenant_id;
    const tableList = (await c.query('SELECT table_name, excluded_columns FROM compliance.export_tables()')).rows as { table_name: string; excluded_columns: string[] }[];
    const exclusions = (await c.query('SELECT table_name AS "table", column_name AS "column", reason FROM compliance.export_exclusions')).rows as Exclusion[];
    const tables: TableEntry[] = [];
    const written: { purpose: 'evidence' | 'export'; o: StoredObject }[] = [];
    const put = async (bytes: Buffer, purpose: 'evidence' | 'export' = 'export') => {
      const o = await this.store.put(tenant, bytes, { purpose });
      written.push({ purpose, o });
      return o;
    };
    const parsed: Record<string, Record<string, any>[]> = {};
    for (const t of tableList) {
      const rows = await this.rows(c, job.export_id, t.table_name);
      if (['intelligence.evidence_items', 'intelligence.custody_events', 'compliance.legal_holds'].includes(t.table_name)) parsed[t.table_name] = rows.map((r) => JSON.parse(r));
      const bytes = jsonLines(rows);
      const stored = await put(bytes);
      tables.push({ table: t.table_name, file: tableFile(t.table_name), rows: rows.length, ...entryOf(bytes, stored.ref), excluded_columns: t.excluded_columns });
    }

    // The originals of evidence still held; a disposed item has no original left to export.
    const lastAction = new Map<string, { seq: number; action: string }>();
    for (const e of parsed['intelligence.custody_events'] ?? []) {
      const prev = lastAction.get(e.evidence_id);
      if (!prev || Number(e.seq) > prev.seq) lastAction.set(e.evidence_id, { seq: Number(e.seq), action: e.action });
    }
    const files: FileEntry[] = [];
    const skipped: SkippedFile[] = [];
    for (const it of parsed['intelligence.evidence_items'] ?? []) {
      if (lastAction.get(it.id)?.action === 'disposed') { skipped.push({ evidence_id: it.id, reason: 'disposed under its retention rule; the record and its custody log are exported' }); continue; }
      const { bytes, sha256: got } = await readObject(this.store, tenant, it.storage_ref, it.storage_version_id);
      if (!bytes || got !== it.sha256) {
        throw new ExportFailure(`Evidence ${it.evidence_number} does not match its registered hash; nothing was delivered. Report it to the evidence custodian.`);
      }
      // The export names the original itself: the same bytes are the same object, kept under the evidence retention.
      const stored = await put(bytes, 'evidence');
      files.push({ kind: 'evidence', evidence_id: it.id, evidence_number: it.evidence_number, file: evidenceFile(it.id), ...entryOf(bytes, stored.ref) });
    }
    const holds: HoldEntry[] = (parsed['compliance.legal_holds'] ?? []).filter((h) => h.released_at === null)
      .map((h) => ({ id: h.id, scope: h.scope, reason: h.reason, placed_at: h.placed_at }));

    const manifest = buildManifest({ exportId: job.export_id, tenantId: tenant, requestedBy: job.requested_by, requestedAt: new Date(job.requested_at).toISOString(),
      producedAt: new Date().toISOString(), terminationRelated: job.termination_related, exitCaseId: job.exit_case_id, tables, files, exclusions,
      skippedFiles: skipped, legalHolds: holds });
    const text = manifestText(manifest);
    const stored = await put(Buffer.from(text, 'utf8'));
    const hash = (await c.query('SELECT compliance.deliver_data_export($1, $2, $3) AS h', [job.export_id, text, stored.ref])).rows[0].h as string;

    await setContext(c, { tenantId: tenant, workspaceId: null, actorId: '', scope: 'tenant' });
    for (const w of written) await recordStoredObject(c, tenant, this.store.backend, w.purpose, w.o);
    const d = (await c.query('SELECT delivered_at, row_count::text AS row_count FROM commercial.data_export_requests WHERE id = $1', [job.export_id])).rows[0];
    const summary = { manifest_sha256: hash, table_count: manifest.totals.tables, file_count: manifest.totals.files, row_count: manifest.totals.rows, total_bytes: manifest.totals.bytes };
    await recordAudit(c, { tenantId: tenant, actorType: 'service', actorId: null, action: 'compliance.data_export.delivered', objectType: 'data_export',
      objectId: job.export_id, outcome: 'success', details: { ...summary, termination_related: job.termination_related, legal_holds: holds.length } });
    await this.event(c, job, 'compliance.data_export.delivered', { export_id: job.export_id, ...summary, delivered_at: d.delivered_at,
      termination_related: job.termination_related, exit_case_id: job.exit_case_id });
    return hash;
  }
}
