import { Body, Controller, Get, Param, Post, Put, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { Credential, CurrentPrincipal, Roles } from '../auth/decorators';
import type { Principal } from '../auth/principal';
import { DbService, setContext } from '../db/db.service';
import { envelope } from '../http/envelope';
import { Problems } from '../http/problem';
import { parseBody } from '../http/validation';
import { auditCustomer, newInvitationToken } from '../organisation/customer-actions';
import { ctxOf, one, personWatermark, publicBase, uuidParam } from './common';
import { issueSecret, secretHash, secretKind } from './secrets';
import { recordWatermark, watermarkJson, watermarkLine, type Watermark } from './watermark';

const reason = z.string().trim().min(5).max(2000);
const Limits = z.strictObject({
  guest_access_enabled: z.boolean(), guest_max_days: z.number().int().min(1).max(90).nullable(),
  share_links_enabled: z.boolean(), share_link_max_days: z.number().int().min(1).max(90).nullable(),
}).refine((b) => !b.guest_access_enabled || b.guest_max_days !== null, 'switching guests on names the longest period')
  .refine((b) => !b.share_links_enabled || b.share_link_max_days !== null, 'switching share links on names the longest period');
const ShareCreate = z.strictObject({ asset_id: z.guid(), recipient_label: z.string().trim().min(2).max(200), days: z.number().int().min(1).max(90) });
const GuestRequest = z.strictObject({ email: z.email().max(320), name: z.string().trim().min(2).max(200), purpose: z.string().trim().min(10).max(2000),
  days: z.number().int().min(1).max(90) });
const Decision = z.strictObject({ approve: z.boolean(), note: reason });
const Reason = z.strictObject({ reason });

const LINK = `s.id, s.workspace_id, s.asset_id, s.version_id, s.recipient_label, s.created_by, s.created_at, s.expires_at, s.revoked_at, s.revoked_by,
  s.revoke_reason, s.view_count, s.last_viewed_at, (s.revoked_at IS NULL AND s.expires_at > now()) AS live`;
const GRANT = `g.id, g.workspace_id, g.case_id, g.guest_email, g.guest_name, g.purpose, g.days, g.status, g.requested_by, g.requested_at, g.decided_by,
  g.decided_at, g.decision_note, g.expires_at, g.user_id, g.activated_at, g.revoked_by, g.revoked_at, g.revoke_reason`;

/**
 * External access (M21, D-43): the customer's own limits, briefing share
 * links (review item 197) and guest access for external counsel on one case
 * (item 198). Everything here is off until the country's configuration
 * switches it on (`briefing_links`, `guest_access`) and the tenant owner
 * sets limits; the database enforces both, the two-person rule for guests
 * and every expiry (migration 0054). Documents handed outside are
 * watermarked with who received them and when, and the watermark recorded.
 */
@Controller('api/v1')
export class ExternalAccessController {
  constructor(private readonly db: DbService) {}

  @Get('organisation/external-access')
  @Roles('tenant_owner', 'compliance_officer')
  async limits(@Req() req: Request, @CurrentPrincipal() p: Principal) {
    return envelope(req, await this.db.withContext({ ...ctxOf(p), scope: 'tenant' }, async (c) => {
      const s = (await c.query(`SELECT guest_access_enabled, guest_max_days, share_links_enabled, share_link_max_days, updated_by, updated_at
        FROM organisation.external_access_settings WHERE tenant_id = $1`, [p.tenantId])).rows[0];
      const sw = (await c.query(`SELECT national.feature_switch($1, 'guest_access') AS guest, national.feature_switch($1, 'briefing_links') AS links`, [p.tenantId])).rows[0];
      return { ...(s ?? { guest_access_enabled: false, guest_max_days: null, share_links_enabled: false, share_link_max_days: null, updated_by: null, updated_at: null }),
        country_allows_guests: sw.guest, country_allows_share_links: sw.links };
    }));
  }

  @Put('organisation/external-access')
  @Roles('tenant_owner')
  async setLimits(@Req() req: Request, @CurrentPrincipal() p: Principal, @Body() body: unknown) {
    const b = parseBody(Limits, body);
    await this.db.withContext({ ...ctxOf(p), scope: 'tenant' }, async (c) => {
      await c.query(`INSERT INTO organisation.external_access_settings (tenant_id, guest_access_enabled, guest_max_days, share_links_enabled, share_link_max_days)
        VALUES ($1, $2, $3, $4, $5) ON CONFLICT (tenant_id) DO UPDATE SET guest_access_enabled = EXCLUDED.guest_access_enabled, guest_max_days = EXCLUDED.guest_max_days,
        share_links_enabled = EXCLUDED.share_links_enabled, share_link_max_days = EXCLUDED.share_link_max_days`,
        [p.tenantId, b.guest_access_enabled, b.guest_max_days, b.share_links_enabled, b.share_link_max_days]);
      await auditCustomer(c, req, p, { action: 'organisation.external_access.changed', objectType: 'tenant', objectId: p.tenantId, details: b });
    });
    return this.limits(req, p);
  }

  // ---------------------------------------------------------------- briefing share links
  @Post('content/share-links')
  @Roles('editorial_manager', 'client_admin', 'tenant_owner')
  async share(@Req() req: Request, @CurrentPrincipal() p: Principal, @Body() body: unknown) {
    const b = parseBody(ShareCreate, body);
    const s = issueSecret('share_link');
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const v = await one<{ id: string; workspace_id: string }>(c, `SELECT v.id, v.workspace_id FROM content.versions v WHERE v.asset_id = $1
        ORDER BY v.version_number DESC LIMIT 1`, b.asset_id);
      const id = (await c.query(`INSERT INTO content.share_links (tenant_id, workspace_id, asset_id, version_id, token_sha256, recipient_label, expires_at)
        VALUES ($1, $2, $3, $4, $5, $6, now() + make_interval(days => $7)) RETURNING id`, [p.tenantId, v.workspace_id, b.asset_id, v.id, s.sha256, b.recipient_label, b.days])).rows[0].id;
      await auditCustomer(c, req, p, { action: 'content.share_link.created', objectType: 'share_link', objectId: id, workspaceId: v.workspace_id,
        details: { asset_id: b.asset_id, version_id: v.id, recipient_label: b.recipient_label, days: b.days } });
      return { ...(await one(c, `SELECT ${LINK} FROM content.share_links s WHERE s.id = $1`, id)), url: `${publicBase(req)}/shared/${s.secret}` };
    }));
  }

  @Get('content/share-links')
  @Roles('editorial_manager', 'client_admin', 'tenant_owner', 'compliance_officer', 'auditor')
  async links(@Req() req: Request, @CurrentPrincipal() p: Principal, @Query('asset_id') asset?: string) {
    if (asset !== undefined) uuidParam('asset_id', asset);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => (await c.query(`SELECT ${LINK} FROM content.share_links s
      WHERE ($1::uuid IS NULL OR s.asset_id = $1) ORDER BY s.created_at DESC LIMIT 200`, [asset ?? null])).rows));
  }

  @Post('content/share-links/:linkId/revoke')
  @Roles('editorial_manager', 'client_admin', 'tenant_owner')
  async revokeLink(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('linkId') id: string, @Body() body: unknown) {
    uuidParam('linkId', id);
    const b = parseBody(Reason, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const r = await one<{ workspace_id: string }>(c, 'UPDATE content.share_links SET revoked_at = now(), revoke_reason = $2 WHERE id = $1 RETURNING workspace_id', id, b.reason);
      await auditCustomer(c, req, p, { action: 'content.share_link.revoked', objectType: 'share_link', objectId: id, workspaceId: r.workspace_id, details: { reason: b.reason } });
      return one(c, `SELECT ${LINK} FROM content.share_links s WHERE s.id = $1`, id);
    }));
  }

  /** What a recipient opens: read-only, watermarked with who it was shared with and when; nothing once revoked or expired. */
  @Get('shared/briefings/:token')
  @Credential('share_link')
  async viewShared(@Req() req: Request, @Param('token') token: string) {
    if (secretKind(token) !== 'share_link') throw Problems.notFound();
    return envelope(req, await this.db.transaction(async (c) => {
      const l = (await c.query('SELECT * FROM content.view_share_link($1)', [secretHash(token)])).rows[0];
      if (!l) throw Problems.notFound();
      await setContext(c, { tenantId: l.tenant_id, workspaceId: l.workspace_id, actorId: '', scope: 'workspace' });
      const w: Watermark = { recipientKind: 'share_link', recipientId: l.link_id, recipientLabel: l.recipient_label, at: new Date() };
      const doc = watermarkJson({ title: l.title, body: l.body, language: l.language, disclosure_label: l.disclosure_label, shared_by: l.shared_by,
        expires_at: l.expires_at }, w);
      await recordWatermark(c, { tenantId: l.tenant_id, workspaceId: l.workspace_id, w, objectType: 'content_version', objectId: l.version_id, format: 'json',
        content: JSON.stringify(doc) });
      return doc;
    }));
  }

  // ---------------------------------------------------------------- guest access for external counsel
  @Post('intelligence/cases/:caseId/guests')
  @Roles('case_investigator')
  async requestGuest(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('caseId') id: string, @Body() body: unknown) {
    uuidParam('caseId', id);
    const b = parseBody(GuestRequest, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const gid = (await c.query('SELECT intelligence.request_guest_access($1, $2, $3, $4, $5) AS id', [id, b.email, b.name, b.purpose, b.days])).rows[0].id;
      const g = await one<{ workspace_id: string }>(c, `SELECT ${GRANT} FROM intelligence.case_guest_grants g WHERE g.id = $1`, gid);
      await auditCustomer(c, req, p, { action: 'intelligence.guest_access.requested', objectType: 'case', objectId: id, workspaceId: g.workspace_id,
        details: { grant_id: gid, days: b.days } });
      return g;
    }));
  }

  @Get('intelligence/cases/:caseId/guests')
  @Roles('case_investigator', 'evidence_custodian', 'compliance_officer', 'tenant_owner', 'auditor')
  async caseGuests(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('caseId') id: string) {
    uuidParam('caseId', id);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => (await one(c, 'SELECT id FROM intelligence.cases WHERE id = $1', id),
      await c.query(`SELECT ${GRANT} FROM intelligence.case_guest_grants g
      WHERE g.case_id = $1 ORDER BY g.requested_at DESC LIMIT 100`, [id])).rows));
  }

  @Get('intelligence/guest-requests')
  @Roles('tenant_owner', 'compliance_officer')
  async guestRequests(@Req() req: Request, @CurrentPrincipal() p: Principal, @Query('status') status?: string) {
    return envelope(req, await this.db.withContext({ ...ctxOf(p), scope: 'tenant' }, async (c) => (await c.query(`SELECT ${GRANT}, c.case_number
      FROM intelligence.case_guest_grants g JOIN intelligence.cases c ON c.id = g.case_id
      WHERE ($1::text IS NULL OR g.status = $1) ORDER BY g.requested_at DESC LIMIT 200`, [status ?? null])).rows));
  }

  /** The decision; an approval returns the guest's invitation link once. */
  @Post('intelligence/guest-grants/:grantId/decision')
  @Roles('tenant_owner', 'compliance_officer')
  async decide(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('grantId') id: string, @Body() body: unknown) {
    uuidParam('grantId', id);
    const b = parseBody(Decision, body);
    const inv = newInvitationToken();
    return envelope(req, await this.db.withContext({ ...ctxOf(p), scope: 'tenant' }, async (c) => {
      const invitation = (await c.query('SELECT intelligence.decide_guest_access($1, $2, $3, $4) AS id', [id, b.approve, b.note, inv.sha256])).rows[0].id as string | null;
      const g = await one<{ workspace_id: string; case_id: string }>(c, `SELECT ${GRANT} FROM intelligence.case_guest_grants g WHERE g.id = $1`, id);
      await auditCustomer(c, req, p, { action: b.approve ? 'intelligence.guest_access.approved' : 'intelligence.guest_access.refused', objectType: 'case',
        objectId: g.case_id, workspaceId: g.workspace_id, details: { grant_id: id, note: b.note } });
      return { ...g, invitation_token: invitation ? inv.token : null, invitation_id: invitation };
    }));
  }

  @Post('intelligence/guest-grants/:grantId/revoke')
  @Roles('case_investigator', 'tenant_owner', 'compliance_officer')
  async revokeGuest(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('grantId') id: string, @Body() body: unknown) {
    uuidParam('grantId', id);
    const b = parseBody(Reason, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      await c.query('SELECT intelligence.revoke_guest_access($1, $2)', [id, b.reason]);
      const g = await one<{ workspace_id: string; case_id: string }>(c, `SELECT ${GRANT} FROM intelligence.case_guest_grants g WHERE g.id = $1`, id);
      await auditCustomer(c, req, p, { action: 'intelligence.guest_access.revoked', objectType: 'case', objectId: g.case_id, workspaceId: g.workspace_id,
        details: { grant_id: id, reason: b.reason } });
      return g;
    }));
  }

  // ---------------------------------------------------------------- what the guest sees
  @Get('guest/cases')
  @Roles('external_counsel')
  async guestCases(@Req() req: Request, @CurrentPrincipal() p: Principal) {
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => (await c.query(`SELECT c.id, c.case_number, c.title, c.case_type, c.status,
      g.expires_at AS access_until, g.purpose FROM intelligence.case_guest_grants g JOIN intelligence.cases c ON c.id = g.case_id
      WHERE g.user_id = $1 AND g.status = 'active' AND g.expires_at > now() AND security.has_case_access(c.id) ORDER BY g.expires_at`, [p.userId])).rows));
  }

  private async guestCase(c: import('pg').PoolClient, p: Principal, id: string) {
    const head = await one<Record<string, unknown> & { workspace_id: string }>(c, `SELECT c.id, c.workspace_id, c.case_number, c.title, c.case_type, c.status, c.opened_at,
      g.expires_at AS access_until FROM intelligence.cases c JOIN intelligence.case_guest_grants g ON g.case_id = c.id AND g.user_id = $2 AND g.status = 'active'
      WHERE c.id = $1 AND security.has_case_access(c.id)`, id, p.userId);
    const findings = (await c.query(`SELECT f.id, f.statement, f.confidence, f.reviewed_at FROM intelligence.findings f
      WHERE f.case_id = $1 AND f.status = 'released' ORDER BY f.reviewed_at, f.id LIMIT 500`, [id])).rows;
    return { ...head, findings };
  }

  @Get('guest/cases/:caseId')
  @Roles('external_counsel')
  async guestCaseView(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('caseId') id: string) {
    uuidParam('caseId', id);
    return envelope(req, await this.db.withContext(ctxOf(p), (c) => this.guestCase(c, p, id)));
  }

  /** A watermarked download of what the guest may read; every download audited. */
  @Get('guest/cases/:caseId/download')
  @Roles('external_counsel')
  async guestDownload(@Req() req: Request, @Res() res: Response, @CurrentPrincipal() p: Principal, @Param('caseId') id: string) {
    uuidParam('caseId', id);
    const w = personWatermark(p, true);
    const content = await this.db.withContext(ctxOf(p), async (c) => {
      const doc = await this.guestCase(c, p, id);
      const content = JSON.stringify(watermarkJson(doc, w), null, 2);
      const sha = await recordWatermark(c, { tenantId: p.tenantId, workspaceId: doc.workspace_id, w, objectType: 'case', objectId: id, format: 'json', content });
      await auditCustomer(c, req, p, { action: 'intelligence.guest_access.downloaded', objectType: 'case', objectId: id, workspaceId: doc.workspace_id, details: { sha256: sha } });
      return content;
    });
    res.setHeader('content-type', 'application/json');
    res.setHeader('content-disposition', `attachment; filename="case-${id}.json"`);
    res.setHeader('x-thyron-watermark', watermarkLine(w));
    res.send(content);
  }
}
