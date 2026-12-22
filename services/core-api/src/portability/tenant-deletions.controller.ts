import { Body, Controller, Get, HttpCode, Param, Post, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { CurrentIdentity, CurrentStaff, SignedIn, Staff } from '../auth/decorators';
import type { StaffPrincipal } from '../auth/staff';
import { DbService } from '../db/db.service';
import { StaffDbService } from '../db/staff-db.service';
import { auditStaff } from '../global/staff-actions';
import { envelope } from '../http/envelope';
import { isUuid, pageOf, parsePage } from '../http/pagination';
import { Problems } from '../http/problem';
import { parseBody } from '../http/validation';
import { canonicalJson } from '../intelligence/case-export';
import { sha256 } from '../intelligence/evidence-store';

export const CERTIFICATE_FORMAT = 'thyron.deletion-certificate/1';
const STATUSES = ['scheduled', 'blocked', 'executing', 'executed', 'completed'] as const;
const reason = z.string().trim().min(5).max(500);
const instant = z.iso.datetime({ offset: true });

const Schedule = z.strictObject({ export_id: z.guid(), execute_after: instant.optional(), contract_reference: z.string().trim().min(2).max(200).optional(), reason });
const KeyStep = z.strictObject({
  outcome: z.enum(['scheduled_for_destruction', 'destroyed', 'not_applicable']),
  key_id: z.string().trim().min(1).max(2048).optional(), destroy_at: instant.optional(),
  /** What the person who performed the step with the key service did, and its evidence (a request id, a ticket, the second officer). */
  evidence: z.string().trim().min(5).max(2000),
});

const DELETION = `d.id, d.tenant_id, d.export_id, d.export_manifest_sha256, d.export_confirmed_at, d.status, d.deletion_due_at, d.execute_after, d.contract_reference, d.schedule_reason, d.scheduled_by, d.scheduled_at,
  d.blocked_at, d.blocking_holds, d.started_at, d.executed_at, d.executed_by, d.holds_at_execution, d.key_outcome, d.key_id, d.key_destroy_at, d.key_evidence,
  d.key_recorded_by, d.key_recorded_at, d.certificate_sha256, d.completed_by, d.completed_at`;
const TABLES = `t.table_name, t.disposition, t.reason, t.ord, t.rows_before::text AS rows_before, t.rows_after::text AS rows_after,
  t.deleted_rows::text AS deleted_rows, t.anonymised_rows::text AS anonymised_rows, t.done`;
const OBJECTS = 'o.ref, o.sha256, o.purpose, o.evidence_id, o.version_id, o.state, o.size_bytes::text AS size_bytes, o.retain_until, o.checked_at';

function uuidParam(field: string, v: string) {
  if (!isUuid(v)) throw Problems.validation([{ field, message: 'must be a UUID' }]);
  return v;
}
const iso = (v: Date | string | null | undefined) => (v === null || v === undefined ? null : new Date(v).toISOString());
const int = (v: string | number | null | undefined) => (v === null || v === undefined ? null : Number(v));

async function deletion(c: PoolClient, id: string) {
  const d = (await c.query(`SELECT ${DELETION} FROM compliance.tenant_deletions d WHERE d.id = $1`, [id])).rows[0];
  if (!d) throw Problems.notFound();
  return d;
}

/**
 * Deletion of a customer's data after exit, for THYRON staff (specification
 * 22 §9; NFR-PO-04; ADR-0035). A super administrator schedules it once the
 * exit export was confirmed (it runs when the 30-day clock ends, or later
 * with the contract that says so; never while a legal hold is in force);
 * the deletion worker executes it; a super administrator then records the
 * cryptographic-erasure step that a person performed with the key service,
 * and issues the certificate. Staff see table names, row counts, object
 * hashes and dates, never customer content. Signing the certificate is an
 * offline step (`thyron-release certificate sign`), not an API.
 */
@Controller('api/v1')
export class TenantDeletionsController {
  constructor(private readonly staff: StaffDbService, private readonly db: DbService) {}

  @Post('global/tenants/:tenantId/deletion')
  @Staff('platform_super_admin')
  async schedule(@Req() req: Request, @Res({ passthrough: true }) res: Response, @CurrentStaff() s: StaffPrincipal, @Param('tenantId') tenantId: string,
                 @Body() body: unknown) {
    uuidParam('tenantId', tenantId);
    const b = parseBody(Schedule, body);
    const out = await this.staff.tx(s, async (c) => {
      if (!(await c.query('SELECT 1 FROM organisation.tenants WHERE id = $1', [tenantId])).rowCount) throw Problems.notFound();
      const id = (await c.query('SELECT compliance.schedule_tenant_deletion($1, $2, $3, $4, $5) AS id',
        [tenantId, b.export_id, b.execute_after ?? null, b.contract_reference ?? null, b.reason])).rows[0].id as string;
      const d = await deletion(c, id);
      await auditStaff(c, req, s, { action: 'compliance.tenant_deletion.scheduled', objectType: 'tenant_deletion', objectId: id, reason: b.reason,
        details: { tenant_id: tenantId, export_id: b.export_id, execute_after: iso(d.execute_after), contract_reference: d.contract_reference },
        event: { type: 'compliance.tenant_deletion.scheduled', aggregateId: id, payload: { deletion_id: id, tenant_id: tenantId, export_id: b.export_id,
          deletion_due_at: iso(d.deletion_due_at), execute_after: iso(d.execute_after) } } });
      return d;
    });
    res.status(201).setHeader('Location', `/api/v1/global/tenant-deletions/${out.id}`);
    return envelope(req, out);
  }

  @Get('global/tenant-deletions')
  @Staff('platform_super_admin', 'platform_operator')
  async list(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Query() q: Record<string, unknown>) {
    const { limit, after } = parsePage(q);
    const status = q.status === undefined ? null : String(q.status);
    if (status !== null && !(STATUSES as readonly string[]).includes(status)) throw Problems.validation([{ field: '/status', message: 'is not a deletion status' }]);
    const rows = await this.staff.tx(s, async (c) => (await c.query(
      `SELECT ${DELETION} FROM compliance.tenant_deletions d WHERE ($1::uuid IS NULL OR d.id > $1::uuid) AND ($2::text IS NULL OR d.status = $2) ORDER BY d.id LIMIT $3`,
      [after, status, limit + 1])).rows);
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.id);
    return envelope(req, page, { nextCursor });
  }

  /** The deletion with every table (its rule and row counts) and every stored object (its state in the store). */
  @Get('global/tenant-deletions/:deletionId')
  @Staff('platform_super_admin', 'platform_operator')
  async get(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('deletionId') id: string) {
    uuidParam('deletionId', id);
    return envelope(req, await this.staff.tx(s, async (c) => ({
      ...(await deletion(c, id)),
      tables: (await c.query(`SELECT ${TABLES} FROM compliance.tenant_deletion_tables t WHERE t.deletion_id = $1 ORDER BY t.ord`, [id])).rows,
      objects: (await c.query(`SELECT ${OBJECTS} FROM compliance.tenant_deletion_objects o WHERE o.deletion_id = $1 ORDER BY o.ref`, [id])).rows,
    })));
  }

  /**
   * Records the cryptographic-erasure step (22 §7): destroying (or
   * scheduling the destruction of) the customer's data key is done by a
   * person with the key service, under its own dual control; this records
   * what they did and its evidence. The platform cannot verify it.
   */
  @Post('global/tenant-deletions/:deletionId/key-destruction')
  @HttpCode(200)
  @Staff('platform_super_admin')
  async keyStep(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('deletionId') id: string, @Body() body: unknown) {
    uuidParam('deletionId', id);
    const b = parseBody(KeyStep, body);
    return envelope(req, await this.staff.tx(s, async (c) => {
      const before = await deletion(c, id);
      await c.query('SELECT compliance.record_key_destruction($1, $2, $3, $4, $5)', [id, b.outcome, b.key_id ?? null, b.destroy_at ?? null, b.evidence]);
      const d = await deletion(c, id);
      await auditStaff(c, req, s, { action: 'compliance.tenant_deletion.key_destruction_recorded', objectType: 'tenant_deletion', objectId: id,
        details: { tenant_id: before.tenant_id, outcome: b.outcome, key_id: d.key_id, destroy_at: iso(d.key_destroy_at) },
        event: { type: 'compliance.tenant_deletion.key_destruction_recorded', aggregateId: id, payload: { deletion_id: id, tenant_id: before.tenant_id,
          outcome: b.outcome, destroy_at: iso(d.key_destroy_at) } } });
      return d;
    }));
  }

  /**
   * Issues the deletion certificate: canonical JSON (keys sorted, no
   * whitespace, integers only) built from what the database recorded, which
   * the database checks again before it stores the certificate with its
   * SHA-256. The text returned is exactly the text hashed; staff sign it
   * offline with the release signer.
   */
  @Post('global/tenant-deletions/:deletionId/certificate')
  @Staff('platform_super_admin')
  async issue(@Req() req: Request, @Res({ passthrough: true }) res: Response, @CurrentStaff() s: StaffPrincipal, @Param('deletionId') id: string) {
    uuidParam('deletionId', id);
    const out = await this.staff.tx(s, async (c) => {
      const d = await deletion(c, id);
      const tables = (await c.query(`SELECT ${TABLES} FROM compliance.tenant_deletion_tables t WHERE t.deletion_id = $1 ORDER BY t.ord`, [id])).rows;
      const objects = (await c.query(`SELECT ${OBJECTS} FROM compliance.tenant_deletion_objects o WHERE o.deletion_id = $1 ORDER BY o.ref`, [id])).rows;
      const tenant = (await c.query('SELECT id, legal_name, status FROM organisation.tenants WHERE id = $1', [d.tenant_id])).rows[0];
      const issuedAt = new Date().toISOString();
      const certificate = {
        format: CERTIFICATE_FORMAT, deletion_id: d.id, tenant_id: d.tenant_id, tenant: { legal_name: tenant.legal_name, status: tenant.status },
        export: { export_id: d.export_id, manifest_sha256: d.export_manifest_sha256, confirmed_at: iso(d.export_confirmed_at), deletion_due_at: iso(d.deletion_due_at) },
        schedule: { execute_after: iso(d.execute_after), contract_reference: d.contract_reference, reason: d.schedule_reason, scheduled_by: d.scheduled_by,
          scheduled_at: iso(d.scheduled_at) },
        execution: { started_at: iso(d.started_at), executed_at: iso(d.executed_at), executed_by: d.executed_by },
        legal_holds: d.holds_at_execution,
        tables: tables.map((t) => ({ table: t.table_name, disposition: t.disposition, reason: t.reason, rows_before: int(t.rows_before), rows_after: int(t.rows_after),
          deleted_rows: int(t.deleted_rows), anonymised_rows: int(t.anonymised_rows) })),
        objects: objects.map((o) => ({ ref: o.ref, sha256: o.sha256, purpose: o.purpose, evidence_id: o.evidence_id, version_id: o.version_id, state: o.state,
          size_bytes: int(o.size_bytes), retain_until: iso(o.retain_until) })),
        key_destruction: { outcome: d.key_outcome, key_id: d.key_id, destroy_at: iso(d.key_destroy_at), evidence: d.key_evidence, recorded_by: d.key_recorded_by,
          recorded_at: iso(d.key_recorded_at) },
        issued_by: s.operatorId, issued_at: issuedAt,
        notes: [
          'Rows: counted per table of the customer before and after deletion; "retain" and "partial" tables keep the rows their rule names, with its reason.',
          'Objects under object lock (state retained_under_object_lock) cannot be deleted before retain_until; they are deleted by the bucket lifecycle when it ends.',
          'Hashing: SHA-256 of this canonical JSON (keys sorted, no whitespace, UTF-8).',
        ],
      };
      const text = canonicalJson(certificate);
      const hash = (await c.query('SELECT compliance.issue_deletion_certificate($1, $2) AS h', [id, text])).rows[0].h as string;
      await auditStaff(c, req, s, { action: 'compliance.tenant_deletion.completed', objectType: 'tenant_deletion', objectId: id,
        details: { tenant_id: d.tenant_id, certificate_sha256: hash, tables: tables.length, objects: objects.length },
        event: { type: 'compliance.tenant_deletion.completed', aggregateId: id, payload: { deletion_id: id, tenant_id: d.tenant_id, certificate_sha256: hash,
          completed_at: issuedAt } } });
      return { deletion_id: id, certificate, certificate_sha256: hash, text };
    });
    res.status(201).setHeader('Location', `/api/v1/global/tenant-deletions/${id}/certificate`);
    return envelope(req, out);
  }

  @Get('global/tenant-deletions/:deletionId/certificate')
  @Staff('platform_super_admin', 'platform_operator')
  async certificate(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('deletionId') id: string) {
    uuidParam('deletionId', id);
    return envelope(req, await this.staff.tx(s, async (c) => {
      const d = (await c.query('SELECT certificate, certificate_sha256 FROM compliance.tenant_deletions WHERE id = $1', [id])).rows[0];
      if (!d?.certificate) throw Problems.notFound();
      return { deletion_id: id, certificate: d.certificate, certificate_sha256: d.certificate_sha256, text: canonicalJson(d.certificate) };
    }));
  }

  /**
   * The deletion certificates of customers the signed-in person owned when
   * their deletion started, for as long as the customer's tombstone
   * remains. Nobody else, and no other customer, sees them.
   */
  @Get('compliance/deletion-certificates')
  @SignedIn()
  async mine(@Req() req: Request, @CurrentIdentity() who: NonNullable<Request['identity']>) {
    const rows = await this.db.transaction(async (c) => (await c.query(
      'SELECT deletion_id, tenant_id, certificate, certificate_sha256, completed_at FROM compliance.deletion_certificates_for($1) ORDER BY completed_at, deletion_id',
      [who.subject])).rows);
    return envelope(req, rows.map((r) => {
      const text = canonicalJson(r.certificate);
      return { ...r, text, text_sha256_matches: sha256(Buffer.from(text, 'utf8')) === r.certificate_sha256 };
    }));
  }
}
