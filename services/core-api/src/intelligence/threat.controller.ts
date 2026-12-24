import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query, Req } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import type { Request } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { CurrentPrincipal, Roles } from '../auth/decorators';
import type { Principal } from '../auth/principal';
import { DbService, type DbContext } from '../db/db.service';
import { envelope } from '../http/envelope';
import { isUuid, pageOf, parsePage } from '../http/pagination';
import { ApiProblem, Problems } from '../http/problem';
import { parseBody } from '../http/validation';
import { auditCustomer } from '../organisation/customer-actions';
import { personWatermark } from '../integrations/common';
import { recordWatermark, watermarkLine } from '../integrations/watermark';

export const INDICATOR_TYPES = ['disinformation_narrative', 'impersonation', 'coordinated_inauthentic_behaviour', 'phishing_domain', 'malicious_url',
  'threat_to_staff', 'threat_to_facility', 'public_safety', 'cyber', 'other'] as const;
const SEVERITIES = ['info', 'low', 'medium', 'high', 'critical'] as const;
const text = (min: number, max: number) => z.string().trim().min(min).max(max);

const RuleCreate = z.strictObject({
  workspace_id: z.guid(), rule_code: z.string().regex(/^[A-Z]{3}-[0-9]{2}$/, 'three capital letters, a hyphen and two digits'), name: text(3, 200),
  indicator_type: z.enum(INDICATOR_TYPES), match_kind: z.enum(['keywords', 'pattern']),
  keywords: z.array(text(1, 200)).min(1).max(50).optional(), pattern: z.string().min(1).max(200).optional(),
  max_credibility: z.number().int().min(1).max(6).optional(), min_sightings: z.number().int().min(1).max(100_000).default(1),
  window_minutes: z.number().int().min(5).max(43_200).default(1440), confidence: z.number().int().min(0).max(100), severity: z.enum(SEVERITIES),
}).refine((b) => (b.match_kind === 'keywords') === (b.keywords !== undefined), { path: ['keywords'], message: 'a keyword rule lists its keywords, and only it' })
  .refine((b) => (b.match_kind === 'pattern') === (b.pattern !== undefined), { path: ['pattern'], message: 'a pattern rule gives its pattern, and only it' });
const Reason = z.strictObject({ reason: text(5, 2000) });
const IndicatorCreate = z.strictObject({
  workspace_id: z.guid(), indicator_type: z.enum(INDICATOR_TYPES), value: text(1, 500), confidence: z.number().int().min(0).max(100),
  description: text(1, 2000).optional(),
});
const IndicatorUpdate = z.strictObject({
  status: z.enum(['active', 'expired', 'false_positive']).optional(), confidence: z.number().int().min(0).max(100).optional(),
  description: text(1, 2000).optional(), reason: text(5, 2000).optional(),
}).refine((b) => Object.keys(b).some((k) => k !== 'reason'), 'names a change')
  .refine((b) => b.status === undefined || b.reason !== undefined, { path: ['reason'], message: 'a status change gives its reason' });

const RULE = `r.id, r.workspace_id, r.rule_code, r.name, r.indicator_type, r.match_kind, r.keywords, r.pattern, r.max_credibility, r.min_sightings,
  r.window_minutes, r.confidence, r.severity, r.status, r.created_by, r.created_at, r.activated_by, r.activated_at, r.retired_by, r.retired_at, r.retire_reason`;
const INDICATOR = `i.id, i.workspace_id, i.indicator_type, i.value, i.confidence, i.first_seen, i.last_seen, i.status, i.origin, i.rule_id, i.sightings,
  i.description, i.created_by, i.status_reason, i.status_changed_by, i.status_changed_at, i.updated_at,
  (SELECT count(*)::int FROM intelligence.alerts a WHERE a.indicator_id = i.id AND a.status IN ('open', 'acknowledged')) AS open_alerts`;

/** Who reads the threat board: the monitoring and incident roles, the administrators who keep the rules, and oversight. */
export const READERS = ['analyst', 'incident_coordinator', 'case_investigator', 'client_admin', 'tenant_owner', 'compliance_officer', 'auditor'];
const RULE_WRITERS = ['analyst', 'client_admin', 'tenant_owner'];
export const INDICATOR_WRITERS = ['analyst', 'incident_coordinator'];

/** TLP 1.0 marking definitions of STIX 2.1 (OASIS, section 7.2.1.4). */
export const TLP = {
  white: 'marking-definition--613f2e26-407d-48c7-9eca-b8e91df99dc9',
  green: 'marking-definition--34098fce-860f-48ae-8e50-ebd3cc5e41da',
  amber: 'marking-definition--f88d31f6-486f-44da-b317-01333bde0b82',
  red: 'marking-definition--5e57c739-391a-4eb3-b6be-7d15ca92d5ed',
} as const;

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

const DOMAIN = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{1,62}$/;
/** Domains and URLs are kept in lower case (host part), so one domain is one indicator. */
export function normaliseValue(type: string, value: string): string {
  const v = value.trim();
  if (type === 'phishing_domain') return v.toLowerCase().replace(/\.$/, '');
  if (type === 'malicious_url') {
    try {
      const u = new URL(v);
      return `${u.protocol}//${u.host.toLowerCase()}${u.pathname}${u.search}`;
    } catch { return v; }
  }
  return v;
}

const quote = (s: string) => `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
/**
 * The STIX 2.1 pattern of an indicator whose value is an observable: a
 * domain name, a URL or an IP address. Narratives, impersonations and
 * threats are text, not observables, and are not exported.
 */
export function stixPattern(type: string, value: string): string | null {
  const v = value.trim();
  const ip = isIP(v);
  if (ip === 4) return `[ipv4-addr:value = ${quote(v)}]`;
  if (ip === 6) return `[ipv6-addr:value = ${quote(v)}]`;
  if (/^https?:\/\//i.test(v)) {
    try { new URL(v); return `[url:value = ${quote(v)}]`; } catch { return null; }
  }
  if (type !== 'malicious_url' && DOMAIN.test(v.toLowerCase())) return `[domain-name:value = ${quote(v.toLowerCase())}]`;
  return null;
}

const STIX_TYPES: Record<string, string[]> = {
  phishing_domain: ['malicious-activity'], malicious_url: ['malicious-activity'], cyber: ['malicious-activity'], impersonation: ['attribution'],
};
const iso = (d: unknown) => new Date(d as string).toISOString();

/**
 * Minimum digital threat detection (specification 19 §3; migration 0037).
 * Rules are data: analysts and the workspace's administrators draft and
 * activate them, and retire them with a reason; the monitoring worker
 * evaluates each new observation of a topic-level task against the active
 * rules and keeps the indicators and their sightings. Analysts add
 * indicators by hand, change their status (a false positive stays one),
 * and export the observable ones as a STIX 2.1 bundle under a TLP marking
 * they choose. Every rule is the database's; this layer validates, audits
 * and emits events.
 */
@Controller('api/v1/intelligence')
export class ThreatController {
  constructor(private readonly db: DbService) {}

  // ---------------------------------------------------------------- rules
  @Post('threat-rules')
  @Roles(...RULE_WRITERS)
  async createRule(@Req() req: Request, @CurrentPrincipal() p: Principal, @Body() body: unknown) {
    const b = parseBody(RuleCreate, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const id = (await c.query(`INSERT INTO intelligence.threat_rules (tenant_id, workspace_id, rule_code, name, indicator_type, match_kind, keywords, pattern,
          max_credibility, min_sightings, window_minutes, confidence, severity) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING id`,
        [p.tenantId, b.workspace_id, b.rule_code, b.name, b.indicator_type, b.match_kind, b.keywords ?? null, b.pattern ?? null, b.max_credibility ?? null,
         b.min_sightings, b.window_minutes, b.confidence, b.severity])).rows[0].id;
      await auditCustomer(c, req, p, { action: 'intelligence.threat_rule.drafted', objectType: 'threat_rule', objectId: id, workspaceId: b.workspace_id,
        details: { rule_code: b.rule_code, indicator_type: b.indicator_type, match_kind: b.match_kind, min_sightings: b.min_sightings,
          window_minutes: b.window_minutes, max_credibility: b.max_credibility ?? null, severity: b.severity } });
      return one(c, `SELECT ${RULE} FROM intelligence.threat_rules r WHERE r.id = $1`, id);
    }));
  }

  @Get('threat-rules')
  @Roles(...READERS)
  async rules(@Req() req: Request, @CurrentPrincipal() p: Principal, @Query() q: Record<string, unknown>) {
    const { limit, after } = parsePage(q);
    const status = q.status === undefined ? null : String(q.status);
    if (status !== null && !['draft', 'active', 'retired'].includes(status)) throw Problems.validation([{ field: '/status', message: 'is not a status' }]);
    const rows = await this.db.withContext(ctxOf(p), async (c) => (await c.query(
      `SELECT ${RULE} FROM intelligence.threat_rules r WHERE ($1::uuid IS NULL OR r.id > $1::uuid) AND ($2::text IS NULL OR r.status = $2)
        ORDER BY r.id LIMIT $3`, [after, status, limit + 1])).rows);
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.id);
    return envelope(req, page, { nextCursor });
  }

  @Post('threat-rules/:ruleId/activation')
  @HttpCode(200)
  @Roles(...RULE_WRITERS)
  async activateRule(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('ruleId') id: string) {
    uuidParam('ruleId', id);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const cur = await one(c, `SELECT ${RULE} FROM intelligence.threat_rules r WHERE r.id = $1`, id);
      if (cur.status !== 'draft') throw new ApiProblem(409, 'intelligence.invalid_transition', 'Only a draft rule is activated', `it is ${cur.status}`);
      await c.query(`UPDATE intelligence.threat_rules SET status = 'active' WHERE id = $1`, [id]);
      await auditCustomer(c, req, p, { action: 'intelligence.threat_rule.activated', objectType: 'threat_rule', objectId: id, workspaceId: cur.workspace_id,
        details: { rule_code: cur.rule_code },
        event: { type: 'intelligence.threat_rule.activated', aggregateId: id, payload: { rule_id: id, rule_code: cur.rule_code, indicator_type: cur.indicator_type,
          severity: cur.severity } } });
      return one(c, `SELECT ${RULE} FROM intelligence.threat_rules r WHERE r.id = $1`, id);
    }));
  }

  @Post('threat-rules/:ruleId/retirement')
  @HttpCode(200)
  @Roles(...RULE_WRITERS)
  async retireRule(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('ruleId') id: string, @Body() body: unknown) {
    uuidParam('ruleId', id);
    const b = parseBody(Reason, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const cur = await one(c, `SELECT ${RULE} FROM intelligence.threat_rules r WHERE r.id = $1`, id);
      if (cur.status === 'retired') throw new ApiProblem(409, 'intelligence.invalid_transition', 'The rule is already retired');
      await c.query(`UPDATE intelligence.threat_rules SET status = 'retired', retire_reason = $2 WHERE id = $1`, [id, b.reason]);
      await auditCustomer(c, req, p, { action: 'intelligence.threat_rule.retired', objectType: 'threat_rule', objectId: id, workspaceId: cur.workspace_id,
        details: { rule_code: cur.rule_code, from: cur.status, reason: b.reason },
        event: { type: 'intelligence.threat_rule.retired', aggregateId: id, payload: { rule_id: id, rule_code: cur.rule_code, reason: b.reason } } });
      return one(c, `SELECT ${RULE} FROM intelligence.threat_rules r WHERE r.id = $1`, id);
    }));
  }

  // ---------------------------------------------------------------- indicators
  @Post('threat-indicators')
  @Roles(...INDICATOR_WRITERS)
  async addIndicator(@Req() req: Request, @CurrentPrincipal() p: Principal, @Body() body: unknown) {
    const b = parseBody(IndicatorCreate, body);
    const value = normaliseValue(b.indicator_type, b.value);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const id = (await c.query(`INSERT INTO intelligence.threat_indicators (tenant_id, workspace_id, indicator_type, value, confidence, description)
        VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`, [p.tenantId, b.workspace_id, b.indicator_type, value, b.confidence, b.description ?? null])).rows[0].id;
      await auditCustomer(c, req, p, { action: 'intelligence.threat_indicator.added', objectType: 'threat_indicator', objectId: id, workspaceId: b.workspace_id,
        details: { indicator_type: b.indicator_type, confidence: b.confidence },
        event: { type: 'intelligence.threat_indicator.added', aggregateId: id, payload: { indicator_id: id, indicator_type: b.indicator_type, origin: 'analyst' } } });
      return one(c, `SELECT ${INDICATOR} FROM intelligence.threat_indicators i WHERE i.id = $1`, id);
    }));
  }

  @Get('threat-indicators')
  @Roles(...READERS)
  async indicators(@Req() req: Request, @CurrentPrincipal() p: Principal, @Query() q: Record<string, unknown>) {
    const { limit, after } = parsePage(q);
    const status = q.status === undefined ? null : String(q.status);
    const type = q.indicator_type === undefined ? null : String(q.indicator_type);
    const errors = [];
    if (status !== null && !['active', 'expired', 'false_positive'].includes(status)) errors.push({ field: '/status', message: 'is not a status' });
    if (type !== null && !(INDICATOR_TYPES as readonly string[]).includes(type)) errors.push({ field: '/indicator_type', message: 'is not an indicator type' });
    if (errors.length) throw Problems.validation(errors);
    const rows = await this.db.withContext(ctxOf(p), async (c) => (await c.query(
      `SELECT ${INDICATOR} FROM intelligence.threat_indicators i WHERE ($1::uuid IS NULL OR i.id > $1::uuid) AND ($2::text IS NULL OR i.status = $2)
          AND ($3::text IS NULL OR i.indicator_type = $3) ORDER BY i.id LIMIT $4`, [after, status, type, limit + 1])).rows);
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.id);
    return envelope(req, page, { nextCursor });
  }

  /**
   * The observable indicators of the workspace as a STIX 2.1 bundle, under
   * the TLP marking the person chooses: active indicators only, false
   * positives never. Sharing the file is the customer's decision under its
   * own sharing rules; the export is audited.
   */
  @Get('threat-indicators/stix')
  @Roles(...INDICATOR_WRITERS)
  async stix(@Req() req: Request, @CurrentPrincipal() p: Principal, @Query() q: Record<string, unknown>) {
    const tlp = String(q.tlp ?? '');
    if (!(tlp in TLP)) throw Problems.validation([{ field: '/tlp', message: 'choose the TLP marking: white, green, amber or red' }]);
    const marking = TLP[tlp as keyof typeof TLP];
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      if (!p.workspaceId) throw Problems.validation([{ field: 'X-Workspace-Id', message: 'export the indicators of one workspace' }]);
      const ws = await one(c, 'SELECT w.id, w.name, w.created_at FROM organisation.workspaces w WHERE w.id = $1', p.workspaceId);
      const rows = (await c.query(`SELECT ${INDICATOR} FROM intelligence.threat_indicators i WHERE i.workspace_id = $1 AND i.status = 'active'
        ORDER BY i.first_seen, i.id LIMIT 10000`, [ws.id])).rows;
      const identity = { type: 'identity', spec_version: '2.1', id: `identity--${ws.id}`, created: iso(ws.created_at), modified: iso(ws.created_at),
        name: ws.name, identity_class: 'organization' };
      const indicators: Record<string, unknown>[] = [];
      let skipped = 0;
      for (const r of rows) {
        const pattern = stixPattern(r.indicator_type, r.value);
        if (!pattern) { skipped++; continue; }
        indicators.push({
          type: 'indicator', spec_version: '2.1', id: `indicator--${r.id}`, created: iso(r.first_seen), modified: iso(r.updated_at), created_by_ref: identity.id,
          name: `${r.indicator_type}: ${r.value}`.slice(0, 250), ...(r.description ? { description: r.description } : {}),
          indicator_types: STIX_TYPES[r.indicator_type] ?? ['anomalous-activity'], pattern, pattern_type: 'stix', valid_from: iso(r.first_seen),
          confidence: r.confidence, labels: [r.indicator_type], object_marking_refs: [marking],
        });
      }
      // Watermarked with who exported it and when (M21; a custom x_ property, allowed by STIX 2.1), and the watermark recorded.
      const w = personWatermark(p);
      const bundle = { type: 'bundle', id: `bundle--${randomUUID()}`, objects: [identity, ...indicators], x_thyron_watermark: watermarkLine(w) };
      const sha256 = await recordWatermark(c, { tenantId: p.tenantId, workspaceId: ws.id, w, objectType: 'threat_indicators', objectId: null, format: 'stix',
        content: JSON.stringify(bundle) });
      await auditCustomer(c, req, p, { action: 'intelligence.threat_indicators.exported', objectType: 'threat_indicator', objectId: null, workspaceId: ws.id,
        details: { format: 'stix-2.1', tlp, exported: indicators.length, not_observable: skipped, sha256 } });
      return { format: 'stix-2.1', tlp, exported: indicators.length, not_observable: skipped, bundle };
    }));
  }

  @Get('threat-indicators/:indicatorId')
  @Roles(...READERS)
  async indicator(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('indicatorId') id: string) {
    uuidParam('indicatorId', id);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const i = await one(c, `SELECT ${INDICATOR} FROM intelligence.threat_indicators i WHERE i.id = $1`, id);
      const sightings = (await c.query(`SELECT s.id, s.rule_id, r.rule_code, s.observation_id, s.seen_at FROM intelligence.indicator_sightings s
        JOIN intelligence.threat_rules r ON r.id = s.rule_id WHERE s.indicator_id = $1 ORDER BY s.seen_at DESC, s.id LIMIT 50`, [id])).rows;
      const alerts = (await c.query(`SELECT a.id, a.severity, a.title, a.status, a.created_at, a.escalated_incident_id, a.escalated_case_id
        FROM intelligence.alerts a WHERE a.indicator_id = $1 ORDER BY a.created_at DESC, a.id LIMIT 50`, [id])).rows;
      return { ...i, recent_sightings: sightings, alerts };
    }));
  }

  @Patch('threat-indicators/:indicatorId')
  @Roles(...INDICATOR_WRITERS)
  async updateIndicator(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('indicatorId') id: string, @Body() body: unknown) {
    uuidParam('indicatorId', id);
    const b = parseBody(IndicatorUpdate, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const cur = await one(c, `SELECT ${INDICATOR} FROM intelligence.threat_indicators i WHERE i.id = $1`, id);
      const changing = b.status !== undefined && b.status !== cur.status;
      await c.query(`UPDATE intelligence.threat_indicators SET status = COALESCE($2, status), confidence = COALESCE($3, confidence),
          description = COALESCE($4, description), status_reason = CASE WHEN $5 THEN $6 ELSE status_reason END WHERE id = $1`,
        [id, b.status ?? null, b.confidence ?? null, b.description ?? null, changing, b.reason ?? null]);
      await auditCustomer(c, req, p, { action: 'intelligence.threat_indicator.updated', objectType: 'threat_indicator', objectId: id, workspaceId: cur.workspace_id,
        details: { from: cur.status, to: b.status ?? cur.status, confidence: b.confidence ?? null, reason: b.reason ?? null },
        event: changing ? { type: 'intelligence.threat_indicator.status_changed', aggregateId: id, payload: { indicator_id: id, from: cur.status, to: b.status } }
          : undefined });
      return one(c, `SELECT ${INDICATOR} FROM intelligence.threat_indicators i WHERE i.id = $1`, id);
    }));
  }
}
