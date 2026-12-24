import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, Req } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Request } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { CREDENTIAL_VAULT, type CredentialVault } from '../accounts/vault';
import { CurrentPrincipal, Roles } from '../auth/decorators';
import type { Principal } from '../auth/principal';
import { APP_CONFIG, type AppConfig } from '../config/config';
import { DbService, type DbContext } from '../db/db.service';
import { envelope } from '../http/envelope';
import { isUuid } from '../http/pagination';
import { ApiProblem, Problems } from '../http/problem';
import { parseBody } from '../http/validation';
import { auditCustomer } from '../organisation/customer-actions';
import { CASE_WEBHOOK_EVENTS, newWebhookSecret } from './case-webhooks';
import { captureUrlProblem } from './web-capture';

const text = (min: number, max: number) => z.string().trim().min(min).max(max);
const CaptureCreate = z.strictObject({ url: z.string().max(2000), reason: text(5, 2000) });
const LicenceCreate = z.strictObject({
  licensor: text(2, 200), licence_reference: text(3, 300), licence_terms: text(5, 4000),
  permitted_uses: z.array(z.enum(['monitoring', 'case_evidence', 'briefing', 'redistribution'])).min(1).max(4).refine((a) => new Set(a).size === a.length, 'must not repeat a use'),
  valid_from: z.iso.date(), valid_until: z.iso.date().optional(), document_ref: text(3, 1000).optional(),
}).refine((b) => !b.valid_until || b.valid_until >= b.valid_from, { path: ['valid_until'], message: 'must not be before valid_from' });
const Revocation = z.strictObject({ reason: text(5, 2000) });
const EndpointCreate = z.strictObject({
  workspace_id: z.guid(), name: text(3, 200), system_kind: z.enum(['siem', 'case_management', 'other']), url: z.string().max(2000),
  event_types: z.array(z.enum(CASE_WEBHOOK_EVENTS)).min(1).max(10).refine((a) => new Set(a).size === a.length, 'must not repeat an event type'),
});
const EndpointChange = z.strictObject({
  name: text(3, 200).optional(), event_types: z.array(z.enum(CASE_WEBHOOK_EVENTS)).min(1).max(10).optional(),
  status: z.enum(['active', 'paused', 'retired']).optional(), reason: text(5, 2000).optional(),
}).refine((b) => Object.keys(b).some((k) => k !== 'reason'), 'names a change');

const CAPTURE = `w.id, w.case_id, w.url, w.reason, w.public_source_id, w.legal_rule, w.status, w.attempts, w.reason_code, w.detail, w.http_status, w.final_url,
  w.captured_at, w.warc_evidence_id, w.screenshot_evidence_id, w.requested_by, w.created_at, w.finished_at`;
const LICENCE = `l.id, l.workspace_id, l.source_id, l.licensor, l.licence_reference, l.licence_terms, l.permitted_uses, l.valid_from::text AS valid_from,
  l.valid_until::text AS valid_until, l.document_ref, l.status, l.recorded_by, l.recorded_at, l.revoked_by, l.revoked_at, l.revoke_reason`;
const ENDPOINT = 'e.id, e.workspace_id, e.name, e.system_kind, e.url, e.event_types, e.status, e.status_reason, e.created_by, e.created_at, e.updated_at';
const DELIVERY = 'd.id, d.endpoint_id, d.event_id, d.event_type, d.status, d.attempts, d.next_attempt_at, d.last_status_code, d.last_error, d.delivered_at, d.created_at';

const CASE_ROLES = ['case_investigator', 'evidence_custodian', 'analyst', 'incident_coordinator'];
const ADMINS = ['client_admin', 'tenant_owner'];

const ctxOf = (p: Principal): DbContext => ({ tenantId: p.tenantId, workspaceId: p.workspaceId, actorId: p.userId, scope: p.scope });
function uuidParam(field: string, v: string) {
  if (!isUuid(v)) throw Problems.validation([{ field, message: 'must be a UUID' }]);
  return v;
}
async function one(c: PoolClient, sql: string, ...args: unknown[]) {
  const r = (await c.query(sql, args)).rows[0];
  if (!r) throw Problems.notFound();
  return r;
}

/**
 * Forensic web capture requests, licences of licensed and partner feeds,
 * and signed case-event webhooks to customers' systems (M21, review items
 * 138, 148 and 149; migration 0046).
 *
 * Web capture is an open owner decision (D-43): it is off unless the
 * country's approved evidence legal pack sets `forensic_web_capture` to
 * `{"permitted": true}` (national.jurisdiction_profiles, through the M3
 * country-rules workflow), and the capture itself runs only in the capture
 * worker's own process, which the deployment switches on with
 * WEB_CAPTURE_ENABLED. The API only queues requests; it never fetches a page.
 */
@Controller('api/v1/intelligence')
export class CaseIntegrationsController {
  constructor(private readonly db: DbService, @Inject(CREDENTIAL_VAULT) private readonly vault: CredentialVault,
              @Inject(APP_CONFIG) private readonly cfg: AppConfig) {}

  // ---------------------------------------------------------------- forensic web capture
  /** Whether this customer's country permits web capture, and the rule that says so (the switch the UI shows). */
  @Get('web-capture-policy')
  @Roles(...CASE_ROLES)
  async capturePolicy(@Req() req: Request, @CurrentPrincipal() p: Principal) {
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const r = (await c.query('SELECT intelligence.web_capture_rule($1) AS rule, intelligence.web_capture_permitted($1) AS permitted', [p.tenantId])).rows[0];
      return { permitted: r.permitted === true, rule: r.rule ?? null, worker_enabled: this.cfg.WEB_CAPTURE_ENABLED };
    }));
  }

  @Post('cases/:caseId/web-captures')
  @Roles('evidence_custodian')
  async requestCapture(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('caseId') caseId: string, @Body() body: unknown) {
    uuidParam('caseId', caseId);
    const b = parseBody(CaptureCreate, body);
    // The early SSRF check (the worker checks again, after DNS and on every redirect).
    const problem = captureUrlProblem(b.url, this.cfg.COLLECTOR_ALLOW_HTTP);
    if (problem) throw new ApiProblem(422, 'intelligence.capture_url_refused', 'This address cannot be captured', `the address ${problem}`);
    const url = new URL(b.url).toString();
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const cs = await one(c, 'SELECT id, workspace_id FROM intelligence.cases WHERE id = $1', caseId);
      const id = (await c.query(`INSERT INTO intelligence.web_captures (tenant_id, workspace_id, case_id, url, reason, legal_rule, requested_by)
        VALUES ($1, $2, $3, $4, $5, '{}', $6) RETURNING id`, [p.tenantId, cs.workspace_id, caseId, url, b.reason, p.userId])).rows[0].id;
      await auditCustomer(c, req, p, { action: 'intelligence.web_capture.requested', objectType: 'web_capture', objectId: id, workspaceId: cs.workspace_id,
        details: { case_id: caseId, host: new URL(url).hostname, reason: b.reason } });
      return one(c, `SELECT ${CAPTURE} FROM intelligence.web_captures w WHERE w.id = $1`, id);
    }));
  }

  @Get('cases/:caseId/web-captures')
  @Roles(...CASE_ROLES, 'auditor')
  async captures(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('caseId') caseId: string) {
    uuidParam('caseId', caseId);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      await one(c, 'SELECT id FROM intelligence.cases WHERE id = $1', caseId);
      return (await c.query(`SELECT ${CAPTURE} FROM intelligence.web_captures w WHERE w.case_id = $1 ORDER BY w.created_at DESC, w.id LIMIT 500`, [caseId])).rows;
    }));
  }

  @Get('web-captures/:captureId')
  @Roles(...CASE_ROLES, 'auditor')
  async capture(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('captureId') id: string) {
    uuidParam('captureId', id);
    return envelope(req, await this.db.withContext(ctxOf(p), (c) => one(c, `SELECT ${CAPTURE} FROM intelligence.web_captures w WHERE w.id = $1`, id)));
  }

  // ---------------------------------------------------------------- feed licences
  /** Records the licence of a licensed or partner feed; collection from such a feed is enabled only while a licence is active. */
  @Post('sources/:sourceId/feed-licences')
  @Roles(...ADMINS)
  async recordLicence(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('sourceId') sourceId: string, @Body() body: unknown) {
    uuidParam('sourceId', sourceId);
    const b = parseBody(LicenceCreate, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const s = await one(c, 'SELECT id, workspace_id, source_type FROM intelligence.sources WHERE id = $1', sourceId);
      const id = (await c.query(`INSERT INTO intelligence.feed_licences (tenant_id, workspace_id, source_id, licensor, licence_reference, licence_terms, permitted_uses,
          valid_from, valid_until, document_ref, recorded_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id`,
        [p.tenantId, s.workspace_id, sourceId, b.licensor, b.licence_reference, b.licence_terms, b.permitted_uses, b.valid_from, b.valid_until ?? null,
         b.document_ref ?? null, p.userId])).rows[0].id;
      await auditCustomer(c, req, p, { action: 'intelligence.feed_licence.recorded', objectType: 'feed_licence', objectId: id, workspaceId: s.workspace_id,
        details: { source_id: sourceId, licensor: b.licensor, licence_reference: b.licence_reference, permitted_uses: b.permitted_uses, valid_until: b.valid_until ?? null } });
      return one(c, `SELECT ${LICENCE} FROM intelligence.feed_licences l WHERE l.id = $1`, id);
    }));
  }

  @Get('sources/:sourceId/feed-licences')
  @Roles(...ADMINS, 'case_investigator', 'analyst', 'compliance_officer')
  async licences(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('sourceId') sourceId: string) {
    uuidParam('sourceId', sourceId);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      await one(c, 'SELECT id FROM intelligence.sources WHERE id = $1', sourceId);
      return (await c.query(`SELECT ${LICENCE} FROM intelligence.feed_licences l WHERE l.source_id = $1 ORDER BY l.recorded_at DESC, l.id`, [sourceId])).rows;
    }));
  }

  /** Revokes a licence; collection from the feed stops with it (migration 0046). */
  @Post('feed-licences/:licenceId/revocation')
  @HttpCode(200)
  @Roles(...ADMINS)
  async revokeLicence(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('licenceId') id: string, @Body() body: unknown) {
    uuidParam('licenceId', id);
    const b = parseBody(Revocation, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const l = await one(c, `SELECT ${LICENCE} FROM intelligence.feed_licences l WHERE l.id = $1`, id);
      await c.query(`UPDATE intelligence.feed_licences SET status = 'revoked', revoke_reason = $2 WHERE id = $1`, [id, b.reason]);
      await auditCustomer(c, req, p, { action: 'intelligence.feed_licence.revoked', objectType: 'feed_licence', objectId: id, workspaceId: l.workspace_id,
        details: { source_id: l.source_id, reason: b.reason } });
      return one(c, `SELECT ${LICENCE} FROM intelligence.feed_licences l WHERE l.id = $1`, id);
    }));
  }

  // ---------------------------------------------------------------- case webhooks
  /**
   * Registers an endpoint of the customer's own system. The signing secret
   * is made here, kept in the credential vault and returned once, in this
   * answer only; the database holds its vault reference.
   */
  @Post('case-webhook-endpoints')
  @Roles(...ADMINS)
  async createEndpoint(@Req() req: Request, @CurrentPrincipal() p: Principal, @Body() body: unknown) {
    const b = parseBody(EndpointCreate, body);
    let u: URL;
    try {
      u = new URL(b.url);
    } catch {
      throw Problems.validation([{ field: '/url', message: 'is not a URL' }]);
    }
    if (u.protocol !== 'https:' || u.username || u.password || u.hash) throw Problems.validation([{ field: '/url', message: 'must be an https address without credentials' }]);
    const host = u.hostname.replace(/^\[|\]$/g, '');
    if (captureUrlProblem(u.toString(), false) !== null && !this.cfg.CASE_WEBHOOKS_ALLOW_INSECURE) {
      throw Problems.validation([{ field: '/url', message: `must name a public host (${host} is not)` }]);
    }
    const id = randomUUID();
    const secret = newWebhookSecret();
    const ref = await this.vault.put(`case-webhooks/${p.tenantId}/${id}`, { secret }, { tenantId: p.tenantId });
    try {
      return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
        await c.query(`INSERT INTO intelligence.case_webhook_endpoints (id, tenant_id, workspace_id, name, system_kind, url, secret_ref, event_types, created_by)
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`, [id, p.tenantId, b.workspace_id, b.name, b.system_kind, u.toString(), ref, b.event_types, p.userId]);
        await auditCustomer(c, req, p, { action: 'intelligence.case_webhook.created', objectType: 'case_webhook_endpoint', objectId: id, workspaceId: b.workspace_id,
          details: { name: b.name, system_kind: b.system_kind, host, event_types: b.event_types } });
        return { ...(await one(c, `SELECT ${ENDPOINT} FROM intelligence.case_webhook_endpoints e WHERE e.id = $1`, id)), signing_secret: secret,
          signing: { scheme: 'standard-webhooks/v1', headers: ['webhook-id', 'webhook-timestamp', 'webhook-signature'],
            signature: 'v1,base64(HMAC-SHA256(secret without its whsec_ prefix, base64-decoded; "<webhook-id>.<webhook-timestamp>.<body>"))' } };
      }));
    } catch (e) {
      await this.vault.destroy(ref).catch(() => undefined);
      throw e;
    }
  }

  @Get('case-webhook-endpoints')
  @Roles(...ADMINS, 'auditor')
  async endpoints(@Req() req: Request, @CurrentPrincipal() p: Principal) {
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => (await c.query(
      `SELECT ${ENDPOINT} FROM intelligence.case_webhook_endpoints e ORDER BY e.created_at, e.id LIMIT 200`)).rows));
  }

  @Patch('case-webhook-endpoints/:endpointId')
  @Roles(...ADMINS)
  async changeEndpoint(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('endpointId') id: string, @Body() body: unknown) {
    uuidParam('endpointId', id);
    const b = parseBody(EndpointChange, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const before = await one(c, `SELECT ${ENDPOINT}, e.secret_ref FROM intelligence.case_webhook_endpoints e WHERE e.id = $1`, id);
      await c.query(`UPDATE intelligence.case_webhook_endpoints SET name = COALESCE($2, name), event_types = COALESCE($3, event_types), status = COALESCE($4, status),
        status_reason = COALESCE($5, status_reason) WHERE id = $1`, [id, b.name ?? null, b.event_types ?? null, b.status ?? null, b.reason ?? null]);
      await auditCustomer(c, req, p, { action: 'intelligence.case_webhook.changed', objectType: 'case_webhook_endpoint', objectId: id, workspaceId: before.workspace_id,
        details: { changed: Object.keys(b), from_status: before.status, to_status: b.status ?? before.status } });
      // A retired endpoint's secret is destroyed: it never signs again.
      if (b.status === 'retired') await this.vault.destroy(before.secret_ref).catch(() => undefined);
      return one(c, `SELECT ${ENDPOINT} FROM intelligence.case_webhook_endpoints e WHERE e.id = $1`, id);
    }));
  }

  @Get('case-webhook-endpoints/:endpointId/deliveries')
  @Roles(...ADMINS, 'auditor')
  async deliveries(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('endpointId') id: string) {
    uuidParam('endpointId', id);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      await one(c, 'SELECT id FROM intelligence.case_webhook_endpoints WHERE id = $1', id);
      return (await c.query(`SELECT ${DELIVERY} FROM intelligence.case_webhook_deliveries d WHERE d.endpoint_id = $1 ORDER BY d.created_at DESC, d.id LIMIT 200`, [id])).rows;
    }));
  }
}
