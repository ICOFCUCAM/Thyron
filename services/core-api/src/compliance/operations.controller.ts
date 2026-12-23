import { createHash } from 'node:crypto';
import { Body, Controller, Get, HttpCode, Param, Post, Put, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { z } from 'zod';
import { CurrentPrincipal, Roles } from '../auth/decorators';
import type { Principal } from '../auth/principal';
import { DbService, type DbContext } from '../db/db.service';
import { envelope } from '../http/envelope';
import { isUuid, pageOf, parsePage } from '../http/pagination';
import { Problems } from '../http/problem';
import { parseBody } from '../http/validation';
import { auditCustomer } from '../organisation/customer-actions';

const ctxOf = (p: Principal): DbContext => ({ tenantId: p.tenantId, workspaceId: p.workspaceId, actorId: p.userId, scope: p.scope });
const OFFICER = ['compliance_officer'];
const READERS = ['compliance_officer', 'auditor'];
const GRANT_READERS = ['tenant_owner', 'compliance_officer', 'auditor'];

const Subject = z.strictObject({
  email: z.email().max(320).optional(), user_id: z.guid().optional(), name: z.string().trim().min(3).max(200).optional(),
}).refine((b) => b.email !== undefined || b.user_id !== undefined || b.name !== undefined, 'name the subject by e-mail address, user id or name');
const ExportSubject = z.strictObject({ email: z.email().max(320).optional(), user_id: z.guid().optional() })
  .refine((b) => b.email !== undefined || b.user_id !== undefined, 'name the subject by e-mail address or user id');
const Erasure = z.strictObject({ user_id: z.guid(), confirm: z.literal(true) });
const Resolution = z.strictObject({ resolution: z.string().trim().min(5).max(2000) });
const Suspension = z.strictObject({ suspended: z.boolean(), reason: z.string().trim().min(5).max(500) });

function uuidParam(field: string, v: string) {
  if (!isUuid(v)) throw Problems.validation([{ field, message: 'must be a UUID' }]);
  return v;
}

/**
 * The compliance officer's operations on data subject requests and
 * retention (specification 22 §4–§5, migration 0038), the customer's view of
 * THYRON staff access to its tenant (NFR-SE-09) and the tenant-wide
 * publishing kill switch. The searches, the export and the erasure are the
 * database's functions; each step is recorded on the request
 * (compliance.dsr_actions) and in the audit chain. The subject's identifiers
 * are never written to the audit log: only counts and record ids.
 */
@Controller('api/v1')
export class ComplianceOperationsController {
  constructor(private readonly db: DbService) {}

  // ---------------------------------------------------------------- data subject requests
  /** Where the subject's data is, by data class (22 §5 step 3). Requires a verified request in progress. */
  @Post('compliance/data-subject-requests/:requestId/subject-search')
  @HttpCode(200)
  @Roles(...OFFICER)
  async locate(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('requestId') id: string, @Body() body: unknown) {
    uuidParam('requestId', id);
    const b = parseBody(Subject, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const rows = (await c.query<{ data_class: string; table_name: string; records: string; ids: string[] }>(
        'SELECT data_class, table_name, records, ids FROM compliance.locate_subject($1, $2, $3, $4)', [id, b.email ?? null, b.user_id ?? null, b.name ?? null])).rows
        .map((r) => ({ data_class: r.data_class, table_name: r.table_name, records: Number(r.records), ids: r.ids }));
      const users = rows.find((r) => r.table_name === 'identity.users')?.ids ?? [];
      const summary = { by: { email: b.email !== undefined, user_id: b.user_id !== undefined, name: b.name !== undefined },
        classes: Object.fromEntries(rows.map((r) => [r.table_name, r.records])), user_ids: users };
      const action = (await c.query('SELECT compliance.record_dsr_action($1, $2, $3) AS id', [id, 'located', JSON.stringify(summary)])).rows[0].id;
      await auditCustomer(c, req, p, { action: 'compliance.dsr.subject_located', objectType: 'data_subject_request', objectId: id, details: summary });
      return { request_id: id, action_id: action, user_ids: users, results: rows };
    }));
  }

  /** The subject's records as JSON Lines, for an access or portability request (22 §5). */
  @Post('compliance/data-subject-requests/:requestId/subject-export')
  @HttpCode(200)
  @Roles(...OFFICER)
  async exportSubject(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('requestId') id: string, @Body() body: unknown) {
    uuidParam('requestId', id);
    const b = parseBody(ExportSubject, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const rows = (await c.query<{ table_name: string; record: Record<string, unknown> }>('SELECT table_name, record FROM compliance.subject_records($1, $2, $3)',
        [id, b.email ?? null, b.user_id ?? null])).rows;
      const body = rows.map((r) => JSON.stringify({ table: r.table_name, record: r.record })).join('\n') + (rows.length ? '\n' : '');
      const counts: Record<string, number> = {};
      for (const r of rows) counts[r.table_name] = (counts[r.table_name] ?? 0) + 1;
      const sha256 = createHash('sha256').update(body, 'utf8').digest('hex');
      await c.query('SELECT compliance.record_dsr_action($1, $2, $3)', [id, 'exported', JSON.stringify({ records: rows.length, tables: counts, sha256 })]);
      await auditCustomer(c, req, p, { action: 'compliance.dsr.subject_exported', objectType: 'data_subject_request', objectId: id,
        details: { records: rows.length, tables: counts, sha256 } });
      return { request_id: id, format: 'jsonl', records: rows.length, sha256, body };
    }));
  }

  /** The erasure job for one person (22 §5 step 5). Accountability records keep the pseudonymous id. */
  @Post('compliance/data-subject-requests/:requestId/erasure')
  @HttpCode(200)
  @Roles(...OFFICER)
  async erase(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('requestId') id: string, @Body() body: unknown) {
    uuidParam('requestId', id);
    const b = parseBody(Erasure, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const r = (await c.query('SELECT compliance.erase_subject($1, $2) AS r', [id, b.user_id])).rows[0].r;
      await auditCustomer(c, req, p, { action: 'compliance.dsr.subject_erased', objectType: 'data_subject_request', objectId: id, details: r,
        event: { type: 'compliance.dsr.subject_erased', aggregateId: id, payload: { data_subject_request_id: id, identity_anonymised: r.identity_anonymised } } });
      return { request_id: id, ...r };
    }));
  }

  @Get('compliance/data-subject-requests/:requestId/actions')
  @Roles(...READERS)
  async actions(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('requestId') id: string) {
    uuidParam('requestId', id);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      // Another tenant's request (or none) is not found, never an empty list (S-001).
      if ((await c.query('SELECT 1 FROM compliance.data_subject_requests WHERE id = $1', [id])).rowCount === 0) throw Problems.notFound();
      return (await c.query(
        'SELECT a.id, a.action, a.performed_by, a.performed_at, a.summary FROM compliance.dsr_actions a WHERE a.request_id = $1 ORDER BY a.performed_at, a.id', [id])).rows;
    }));
  }

  // ---------------------------------------------------------------- retention
  /** What each nightly round did, per data class. */
  @Get('compliance/retention-runs')
  @Roles(...READERS)
  async runs(@Req() req: Request, @CurrentPrincipal() p: Principal, @Query() q: Record<string, unknown>) {
    const { limit, after } = parsePage(q);
    const rows = await this.db.withContext(ctxOf(p), async (c) => (await c.query(
      `SELECT r.id, r.run_id, r.data_class, r.retention_days, r.policy_id, r.action, r.eligible::int, r.deleted::int, r.anonymised::int, r.held::int, r.ran_at
         FROM compliance.retention_runs r
        WHERE ($1::uuid IS NULL OR (r.ran_at, r.id) < (SELECT x.ran_at, x.id FROM compliance.retention_runs x WHERE x.id = $1::uuid))
        ORDER BY r.ran_at DESC, r.id DESC LIMIT $2`, [after, limit + 1])).rows);
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.id);
    return envelope(req, page, { nextCursor });
  }

  /** Classes past their period that 22 §4 deletes only after review. */
  @Get('compliance/retention-reviews')
  @Roles(...READERS)
  async reviews(@Req() req: Request, @CurrentPrincipal() p: Principal, @Query() q: Record<string, unknown>) {
    const open = q.open === undefined ? null : q.open === 'true' ? true : q.open === 'false' ? false : (() => { throw Problems.validation([{ field: '/open', message: 'must be true or false' }]); })();
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => (await c.query(
      `SELECT v.id, v.data_class, to_char(v.cutoff, 'YYYY-MM-DD') AS cutoff, v.eligible::int, v.held::int, v.raised_at, v.updated_at, v.status, v.resolved_by,
              v.resolved_at, v.resolution FROM compliance.retention_reviews v WHERE ($1::boolean IS NULL OR (v.status = 'open') = $1)
        ORDER BY v.status, v.raised_at DESC LIMIT 200`, [open])).rows));
  }

  @Post('compliance/retention-reviews/:reviewId/resolution')
  @HttpCode(200)
  @Roles(...OFFICER)
  async resolveReview(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('reviewId') id: string, @Body() body: unknown) {
    uuidParam('reviewId', id);
    const b = parseBody(Resolution, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      await c.query('SELECT compliance.resolve_retention_review($1, $2)', [id, b.resolution]);
      const v = (await c.query(`SELECT v.id, v.data_class, to_char(v.cutoff, 'YYYY-MM-DD') AS cutoff, v.eligible::int, v.held::int, v.raised_at, v.updated_at, v.status,
          v.resolved_by, v.resolved_at, v.resolution FROM compliance.retention_reviews v WHERE v.id = $1`, [id])).rows[0];
      await auditCustomer(c, req, p, { action: 'compliance.retention.review_resolved', objectType: 'retention_review', objectId: id,
        details: { data_class: v.data_class, eligible: v.eligible, resolution: b.resolution } });
      return v;
    }));
  }

  // ---------------------------------------------------------------- THYRON staff access to this tenant
  @Get('compliance/staff-access-grants')
  @Roles(...GRANT_READERS)
  async staffAccess(@Req() req: Request, @CurrentPrincipal() p: Principal) {
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => (await c.query(
      `SELECT g.id, g.scopes, g.reason, g.duration_minutes, g.requested_at, g.decided_at, g.decision_reason, g.starts_at, g.expires_at, g.revoked_at, g.revoke_reason,
              CASE WHEN g.status = 'approved' AND now() >= g.expires_at THEN 'expired'
                   WHEN g.status = 'requested' AND g.requested_at < now() - interval '24 hours' THEN 'lapsed' ELSE g.status END AS status
         FROM compliance.staff_access_grants g ORDER BY g.requested_at DESC LIMIT 200`)).rows));
  }

  // ---------------------------------------------------------------- the tenant-wide publishing kill switch
  @Get('publishing/suspension')
  async publishingSuspension(@Req() req: Request, @CurrentPrincipal() p: Principal) {
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => (await c.query(
      `SELECT publishing_suspended AS suspended, publishing_suspended_reason AS reason, publishing_suspended_at AS suspended_at,
              publishing_suspended_by_staff AS by_staff FROM organisation.tenants WHERE id = $1`, [p.tenantId])).rows[0]
      ?? { suspended: false, reason: null, suspended_at: null, by_staff: false }));
  }

  /** The tenant owner stops, or resumes, all publishing for the customer at once; queued jobs wait (19 §7). */
  @Put('publishing/suspension')
  @Roles('tenant_owner')
  async setPublishingSuspension(@Req() req: Request, @CurrentPrincipal() p: Principal, @Body() body: unknown) {
    const b = parseBody(Suspension, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      await c.query('SELECT organisation.set_publishing_suspension($1, $2)', [b.suspended, b.reason]);
      await auditCustomer(c, req, p, { action: b.suspended ? 'publishing.tenant_suspended' : 'publishing.tenant_resumed', objectType: 'tenant', objectId: p.tenantId,
        details: { reason: b.reason } });
      return (await c.query(`SELECT publishing_suspended AS suspended, publishing_suspended_reason AS reason, publishing_suspended_at AS suspended_at,
              publishing_suspended_by_staff AS by_staff FROM organisation.tenants WHERE id = $1`, [p.tenantId])).rows[0];
    }));
  }
}
