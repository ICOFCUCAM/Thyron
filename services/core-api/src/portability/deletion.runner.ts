import { Inject, Injectable, OnModuleDestroy, Optional } from '@nestjs/common';
import { recordAudit } from '@thyron/audit-sdk';
import type { Logger } from '@thyron/observability';
import type { Pool, PoolClient } from 'pg';
import { WORKER_POOL } from '../ai/runner';
import { setContext } from '../db/db.service';
import { EVIDENCE_STORE, type EvidenceStore } from '../intelligence/evidence-store';
import { LOGGER } from '../logger.provider';

export const TENANT_DELETION_SETTINGS = Symbol('TENANT_DELETION_SETTINGS');
export interface TenantDeletionSettings { batchSize: number }

const WORKER_ID = 'data-deletion-worker';

export interface DeletionOutcome {
  deletionId: string; tenantId: string; status: 'blocked' | 'executed' | 'failed';
  blockingHolds?: { id: string }[]; deletedRows?: number; batches?: number; reason?: string;
}

/**
 * The deletion worker (specification 22 §9; NFR-PO-04; ADR-0035). On the
 * workers' thyron_worker login it takes due deletions one at a time
 * (compliance.next_tenant_deletion, which refuses while a legal hold is in
 * force and records the tables, row counts and stored objects before
 * anything is deleted), then:
 *   1. asks the evidence store about every object of the customer
 *      (compliance.record_deletion_object): an object under object lock
 *      cannot be deleted before its retention ends, and is listed with its
 *      date; one whose retention has ended awaits the bucket's lifecycle
 *      rule (the API never deletes from the store);
 *   2. deletes the customer's rows in bounded batches, table by table, each
 *      batch its own transaction (compliance.delete_tenant_batch);
 *   3. checks what remains and records the execution
 *      (compliance.finish_tenant_deletion), in the customer's audit chain
 *      and as a platform event.
 * A legal hold placed while it runs stops it (blocked, with the holds) until
 * the hold is released; it then resumes where it stopped. The key step and
 * the certificate are THYRON staff's (TenantDeletionsController).
 */
@Injectable()
export class TenantDeletionRunner implements OnModuleDestroy {
  private timer: NodeJS.Timeout | null = null;
  /** Set at shutdown: no new work is taken. */
  private draining = false;
  private chain: Promise<unknown> = Promise.resolve();

  constructor(@Optional() @Inject(WORKER_POOL) private readonly pool: Pool | null,
              @Inject(EVIDENCE_STORE) private readonly store: EvidenceStore,
              @Inject(TENANT_DELETION_SETTINGS) private readonly settings: TenantDeletionSettings,
              @Inject(LOGGER) private readonly logger: Logger) {}

  get enabled(): boolean { return this.pool != null; }

  start(intervalMs: number) {
    if (!this.enabled || this.timer) return;
    this.timer = setInterval(() => { void this.drain().catch((err) => this.logger.error({ err }, 'deletion worker failed')); }, intervalMs);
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

  /** Runs due deletions until none is left (or `max`). */
  drain(max = 3): Promise<DeletionOutcome[]> {
    if (!this.enabled) return Promise.resolve([]);
    const next = this.chain.catch(() => undefined).then(async () => {
      const out: DeletionOutcome[] = [];
      while (out.length < max && !this.draining) {
        const r = await this.runOne();
        if (!r) break;
        out.push(r);
        if (r.status === 'failed') break;
      }
      return out;
    });
    this.chain = next;
    return next;
  }

  private async tx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
    const c = await this.pool!.connect();
    try {
      await c.query('BEGIN');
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

  /** In the customer's audit chain (retained after deletion); the worker's own context is cleared again after. */
  private async audit(c: PoolClient, tenantId: string, deletionId: string, action: string, details: Record<string, unknown>) {
    await setContext(c, { tenantId, workspaceId: null, actorId: '', scope: 'tenant' });
    await recordAudit(c, { tenantId, actorType: 'service', actorId: null, action, objectType: 'tenant_deletion', objectId: deletionId, outcome: 'success', details });
    await c.query(`SELECT set_config('app.tenant_id', '', true), set_config('app.scope', '', true)`);
  }

  private announce(c: PoolClient, deletionId: string, tenantId: string, type: string, payload: Record<string, unknown>) {
    return c.query('SELECT compliance.announce_tenant_deletion($1, $2, $3, $4, $5)', [deletionId, tenantId, type, JSON.stringify(payload), WORKER_ID]);
  }

  private async block(deletionId: string, tenantId: string, holds: { id: string }[]): Promise<DeletionOutcome> {
    return this.tx(async (c) => {
      await this.audit(c, tenantId, deletionId, 'compliance.tenant_deletion.blocked', { legal_holds: holds.map((h) => h.id) });
      await this.announce(c, deletionId, tenantId, 'compliance.tenant_deletion.blocked', { legal_holds: holds.map((h) => h.id) });
      this.logger.info({ deletion_id: deletionId, tenant_id: tenantId, legal_holds: holds.length }, 'tenant deletion blocked by legal holds');
      return { deletionId, tenantId, status: 'blocked' as const, blockingHolds: holds };
    });
  }

  private async runOne(): Promise<DeletionOutcome | null> {
    const job = await this.tx(async (c) => {
      const r = (await c.query('SELECT * FROM compliance.next_tenant_deletion($1)', [WORKER_ID])).rows[0] as
        { deletion_id: string; tenant_id: string; outcome: 'blocked' | 'started' | 'resumed'; blocking_holds: { id: string }[] } | undefined;
      if (r?.outcome === 'started') {
        await this.audit(c, r.tenant_id, r.deletion_id, 'compliance.tenant_deletion.started', { worker: WORKER_ID });
        await this.announce(c, r.deletion_id, r.tenant_id, 'compliance.tenant_deletion.started', {});
      }
      return r;
    });
    if (!job) return null;
    if (job.outcome === 'blocked') return this.block(job.deletion_id, job.tenant_id, job.blocking_holds);
    const { deletion_id: id, tenant_id: tenant } = job;
    try {
      // 1. What the store holds for each object.
      const objects = await this.tx(async (c) => (await c.query('SELECT * FROM compliance.deletion_objects_to_check($1, $2)', [id, tenant])).rows as
        { ref: string; sha256: string; purpose: string; version_id: string | null }[]);
      for (const o of objects) {
        const state = await this.store.head(tenant, o.ref, { versionId: o.version_id ?? undefined });
        await this.tx((c) => c.query('SELECT compliance.record_deletion_object($1, $2, $3, $4, $5, $6, $7, $8)',
          [id, tenant, o.ref, state !== null, state?.versionId ?? null, state?.size ?? null, state?.retainUntil ?? null, state?.legalHold ?? false]));
      }
      // 2. The rows, in bounded batches.
      let batches = 0;
      let deleted = 0;
      for (;;) {
        const b = await this.tx(async (c) => (await c.query('SELECT * FROM compliance.delete_tenant_batch($1, $2, $3)', [id, tenant, this.settings.batchSize])).rows[0] as
          { table_name: string; deleted: string; table_done: boolean } | undefined);
        if (!b) break;
        batches += 1;
        deleted += Number(b.deleted);
      }
      // 3. What remains, checked and recorded.
      await this.tx(async (c) => {
        await this.audit(c, tenant, id, 'compliance.tenant_deletion.executed', { deleted_rows: deleted, batches, objects: objects.length });
        const at = (await c.query('SELECT compliance.finish_tenant_deletion($1, $2) AS at', [id, tenant])).rows[0].at as Date;
        await this.announce(c, id, tenant, 'compliance.tenant_deletion.executed', { executed_at: new Date(at).toISOString(), deleted_rows: deleted,
          objects: objects.length });
      });
      this.logger.info({ deletion_id: id, tenant_id: tenant, deleted_rows: deleted, batches }, 'tenant deletion executed');
      return { deletionId: id, tenantId: tenant, status: 'executed', deletedRows: deleted, batches };
    } catch (err) {
      if ((err as { hint?: string }).hint === 'compliance.legal_hold_in_force') {
        const holds = await this.tx(async (c) => (await c.query('SELECT compliance.block_tenant_deletion($1, $2) AS h', [id, tenant])).rows[0].h as { id: string }[]);
        if (holds.length > 0) return this.block(id, tenant, holds);
      }
      // The details stay in the log; the deletion stays executing and is resumed at the next round.
      this.logger.error({ err, deletion_id: id }, 'tenant deletion failed');
      return { deletionId: id, tenantId: tenant, status: 'failed', reason: 'The deletion could not be completed; it is resumed at the next round' };
    }
  }
}
