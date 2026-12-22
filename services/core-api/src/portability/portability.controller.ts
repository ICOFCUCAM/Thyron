import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { z } from 'zod';
import { CurrentPrincipal, Roles } from '../auth/decorators';
import type { Principal } from '../auth/principal';
import { DbService, type DbContext } from '../db/db.service';
import { envelope } from '../http/envelope';
import { isUuid, pageOf, parsePage } from '../http/pagination';
import { ApiProblem, Problems } from '../http/problem';
import { parseBody } from '../http/validation';
import { EVIDENCE_SETTINGS, EVIDENCE_STORE, readObject, type EvidenceSettings, type EvidenceStore } from '../intelligence/evidence-store';
import { auditCustomer } from '../organisation/customer-actions';
import type { DataExportManifest } from './data-export';
import { DataExportRunner } from './export.runner';
import { REGISTRATION, REGISTRATION_CHANGE } from './registrations.controller';

const IDEMPOTENCY_KEY = /^[A-Za-z0-9._:-]{8,128}$/;
const DataExportCreate = z.strictObject({
  termination_related: z.boolean().default(false), exit_case_id: z.guid().optional(),
  scope: z.string().trim().min(1).max(40).default('full'), format: z.enum(['jsonl+files', 'csv+files', 'sql_dump']).default('jsonl+files'),
});
const FILE_NAME = /^(tables\/[a-z_]+\.[a-z][a-z0-9_]*\.jsonl|files\/evidence\/[0-9a-f-]{36})$/;

const EXPORT = `x.id, x.requested_by, x.termination_related, x.exit_case_id, x.scope, x.format, x.status, x.requested_at, x.due_at, x.started_at, x.delivered_at,
  x.failed_at, x.failure_reason, x.manifest_sha256, x.table_count, x.file_count, x.row_count::text AS row_count, x.total_bytes::text AS total_bytes,
  x.confirmed_at, x.confirmed_by, x.deletion_due_at, (x.status NOT IN ('delivered', 'failed') AND now() > x.due_at) AS overdue`;

const OWNER = ['tenant_owner'];
const EXPORT_READERS = ['tenant_owner', 'compliance_officer'];
const REGISTRATION_READERS = ['tenant_owner', 'contract_manager', 'licence_admin', 'compliance_officer'];

const tenantWide = (p: Principal): DbContext => ({ tenantId: p.tenantId, workspaceId: p.workspaceId, actorId: p.userId, scope: 'tenant' });
function uuidParam(field: string, v: string) {
  if (!isUuid(v)) throw Problems.validation([{ field, message: 'must be a UUID' }]);
  return v;
}
const numbers = (r: Record<string, any>): Record<string, any> => ({ ...r, row_count: r.row_count === null ? null : Number(r.row_count), total_bytes: r.total_bytes === null ? null : Number(r.total_bytes) });

/**
 * Data portability and exit (specification 22 §9; NFR-PO-01..04; C-010)
 * and the customer's view of where its deployment keeps data (C-009). The
 * tenant owner asks for a full export of the customer's data, at any time or
 * on termination (bound to the exit compliance case); the export worker
 * produces it in open formats with a hashed manifest; the owner downloads
 * the files and confirms receipt, which starts the 30-day deletion clock of
 * an exit. Who may do what, one export at a time, the due date and what an
 * export holds are the database's (migration 0023).
 */
@Controller('api/v1')
export class PortabilityController {
  constructor(private readonly db: DbService, private readonly runner: DataExportRunner,
              @Inject(EVIDENCE_STORE) private readonly store: EvidenceStore,
              @Inject(EVIDENCE_SETTINGS) private readonly settings: EvidenceSettings) {}

  // ---------------------------------------------------------------- deployment registrations (read only)
  @Get('commercial/deployment-registrations')
  @Roles(...REGISTRATION_READERS)
  async registrations(@Req() req: Request, @CurrentPrincipal() p: Principal, @Query() q: Record<string, unknown>) {
    const { limit, after } = parsePage(q);
    const rows = await this.db.withContext(tenantWide(p), async (c) => (await c.query(
      `SELECT ${REGISTRATION} FROM commercial.deployment_registrations r WHERE ($1::uuid IS NULL OR r.id > $1::uuid) ORDER BY r.id LIMIT $2`, [after, limit + 1])).rows);
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.id);
    return envelope(req, page, { nextCursor });
  }

  @Get('commercial/deployment-registrations/:registrationId/changes')
  @Roles(...REGISTRATION_READERS)
  async registrationChanges(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('registrationId') id: string, @Query() q: Record<string, unknown>) {
    uuidParam('registrationId', id);
    const { limit, after } = parsePage(q, 'int');
    const rows = await this.db.withContext(tenantWide(p), async (c) => {
      if (!(await c.query('SELECT 1 FROM commercial.deployment_registrations WHERE id = $1', [id])).rowCount) throw Problems.notFound();
      return (await c.query(`SELECT ${REGISTRATION_CHANGE} FROM commercial.deployment_registration_changes x
        WHERE x.registration_id = $1 AND ($2::bigint IS NULL OR x.id > $2::bigint) ORDER BY x.id LIMIT $3`, [id, after, limit + 1])).rows;
    });
    const { page, nextCursor } = pageOf(rows, limit, (r) => String(r.id));
    return envelope(req, page, { nextCursor });
  }

  // ---------------------------------------------------------------- data exports
  /**
   * Asks for a full export of the customer's data. A retried request with
   * the same Idempotency-Key returns the same export. Emits
   * `compliance.data_export.requested`.
   */
  @Post('compliance/data-exports')
  @HttpCode(202)
  @Roles(...OWNER)
  async request(@Req() req: Request, @CurrentPrincipal() p: Principal, @Body() body: unknown) {
    const key = req.header('idempotency-key');
    if (!key || !IDEMPOTENCY_KEY.test(key)) throw Problems.validation([{ field: 'Idempotency-Key', message: 'is required: 8 to 128 letters, digits or . _ : -' }]);
    const b = parseBody(DataExportCreate, body);
    const out = await this.db.withContext(tenantWide(p), async (c) => {
      const existing = (await c.query(`SELECT ${EXPORT} FROM commercial.data_export_requests x WHERE x.idempotency_key = $1`, [key])).rows[0];
      if (existing) {
        if (existing.termination_related === b.termination_related && existing.exit_case_id === (b.exit_case_id ?? null) && existing.format === b.format && existing.scope === b.scope) {
          return { row: existing, replayed: true };
        }
        throw new ApiProblem(409, 'request.idempotency_conflict', 'The Idempotency-Key was used for a different request');
      }
      const id = (await c.query(`INSERT INTO commercial.data_export_requests (tenant_id, requested_by, termination_related, exit_case_id, scope, format, idempotency_key)
        VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`, [p.tenantId, p.userId, b.termination_related, b.exit_case_id ?? null, b.scope, b.format, key])).rows[0].id;
      const row = (await c.query(`SELECT ${EXPORT} FROM commercial.data_export_requests x WHERE x.id = $1`, [id])).rows[0];
      await auditCustomer(c, req, p, { action: 'compliance.data_export.requested', objectType: 'data_export', objectId: id,
        details: { termination_related: row.termination_related, exit_case_id: row.exit_case_id, due_at: row.due_at },
        event: { type: 'compliance.data_export.requested', aggregateId: id, payload: { export_id: id, termination_related: row.termination_related,
          exit_case_id: row.exit_case_id, format: row.format, requested_at: row.requested_at, due_at: row.due_at } } });
      return { row, replayed: false };
    });
    if (!out.replayed) this.runner.nudge();
    return envelope(req, numbers(out.row));
  }

  @Get('compliance/data-exports')
  @Roles(...EXPORT_READERS)
  async exports(@Req() req: Request, @CurrentPrincipal() p: Principal, @Query() q: Record<string, unknown>) {
    const { limit, after } = parsePage(q);
    const rows = await this.db.withContext(tenantWide(p), async (c) => (await c.query(
      `SELECT ${EXPORT} FROM commercial.data_export_requests x WHERE ($1::uuid IS NULL OR x.id > $1::uuid) ORDER BY x.id LIMIT $2`, [after, limit + 1])).rows);
    const { page, nextCursor } = pageOf(rows.map(numbers), limit, (r) => r.id);
    return envelope(req, page, { nextCursor });
  }

  /** The export's status and, once delivered, its manifest: every file with its hash and size, what was left out and why. */
  @Get('compliance/data-exports/:exportId')
  @Roles(...EXPORT_READERS)
  async export(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('exportId') id: string) {
    uuidParam('exportId', id);
    const row = await this.db.withContext(tenantWide(p), async (c) => (await c.query(`SELECT ${EXPORT}, x.manifest FROM commercial.data_export_requests x WHERE x.id = $1`, [id])).rows[0]);
    if (!row) throw Problems.notFound();
    return envelope(req, numbers(row));
  }

  /**
   * One file of a delivered export, re-read from the write-once store and
   * checked against the manifest's hash before it is returned. Each download
   * is audited.
   */
  @Get('compliance/data-exports/:exportId/file')
  @Roles(...OWNER)
  async file(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('exportId') id: string, @Query() q: Record<string, unknown>) {
    uuidParam('exportId', id);
    const name = q.name === undefined ? '' : String(q.name);
    if (!FILE_NAME.test(name)) throw Problems.validation([{ field: '/name', message: 'must name a file of the export\'s manifest' }]);
    return this.db.withContext(tenantWide(p), async (c) => {
      const x = (await c.query('SELECT status, manifest FROM commercial.data_export_requests WHERE id = $1', [id])).rows[0];
      if (!x) throw Problems.notFound();
      if (x.status !== 'delivered') throw new ApiProblem(409, 'compliance.export_not_delivered', 'The export has not been delivered');
      const m = x.manifest as DataExportManifest;
      const entry = [...m.tables.map((t) => ({ ...t, kind: 'table' })), ...m.files].find((f) => f.file === name);
      if (!entry) throw Problems.notFound();
      if (entry.bytes > this.settings.exportMaxBytes) throw new ApiProblem(413, 'compliance.export_file_too_large', 'The file is too large to return in one response');
      const { bytes, sha256: got } = await readObject(this.store, p.tenantId, entry.ref);
      if (!bytes || got !== entry.sha256) throw new ApiProblem(409, 'compliance.export_integrity_failure', 'The stored file no longer matches the manifest');
      await auditCustomer(c, req, p, { action: 'compliance.data_export.downloaded', objectType: 'data_export', objectId: id, details: { file: name, sha256: entry.sha256 } });
      return envelope(req, { export_id: id, name, kind: entry.kind, bytes: bytes.length, sha256: entry.sha256, content_base64: bytes.toString('base64') });
    });
  }

  /**
   * The owner confirms receipt of a delivered export. For an export on
   * termination this starts the 30-day deletion period (NFR-PO-04). Emits
   * `compliance.data_export.confirmed`.
   */
  @Post('compliance/data-exports/:exportId/confirmation')
  @HttpCode(200)
  @Roles(...OWNER)
  async confirm(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('exportId') id: string) {
    uuidParam('exportId', id);
    const row = await this.db.withContext(tenantWide(p), async (c) => {
      const r = await c.query('UPDATE commercial.data_export_requests SET confirmed_at = now() WHERE id = $1', [id]);
      if (r.rowCount === 0) throw Problems.notFound();
      const x = (await c.query(`SELECT ${EXPORT} FROM commercial.data_export_requests x WHERE x.id = $1`, [id])).rows[0];
      await auditCustomer(c, req, p, { action: 'compliance.data_export.confirmed', objectType: 'data_export', objectId: id,
        details: { manifest_sha256: x.manifest_sha256, deletion_due_at: x.deletion_due_at },
        event: { type: 'compliance.data_export.confirmed', aggregateId: id, payload: { export_id: id, manifest_sha256: x.manifest_sha256, confirmed_at: x.confirmed_at,
          termination_related: x.termination_related, deletion_due_at: x.deletion_due_at } } });
      return x;
    });
    return envelope(req, numbers(row));
  }
}
