import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { CurrentPrincipal, Roles } from '../auth/decorators';
import type { Principal } from '../auth/principal';
import { APP_CONFIG, type AppConfig } from '../config/config';
import { DbService } from '../db/db.service';
import { envelope } from '../http/envelope';
import { ApiProblem, Problems } from '../http/problem';
import { parseBody } from '../http/validation';
import { ctxOf, one, personWatermark, uuidParam } from '../integrations/common';
import { recordWatermark, watermarkCsv } from '../integrations/watermark';
import { METRICS, type MetricsRegistry } from '../metrics/registry';
import { auditCustomer } from '../organisation/customer-actions';
import { buildExport, verifyExport, type SegmentRow } from './audit-export';
import { CATALOGUE_LANGUAGES, explainProblem } from './problem-catalogue';
import { REPORT_CODES, REPORT_LANGUAGES, reportCsv, reportHtml, reportRows, type ReportCode, type ReportLanguage } from './reports';

const READERS = ['compliance_officer', 'auditor'];
const REPORT_READERS = ['tenant_owner', 'compliance_officer', 'auditor'];
const TRIAGE = ['analyst', 'case_investigator', 'incident_coordinator'];
const USE_CASES = ['coordinated_activity', 'forensic_web_capture', 'individual_watchlists', 'guest_access'] as const;

const ReviewCreate = z.strictObject({
  use_case: z.enum(USE_CASES), purpose: z.string().trim().min(20).max(4000), safeguards: z.string().trim().min(20).max(4000),
  reviewers: z.array(z.guid()).min(1).max(7), valid_until: z.iso.date().optional(),
});
const ReviewDecision = z.strictObject({ decision: z.enum(['approve', 'reject']), comment: z.string().trim().min(5).max(2000), conditions: z.string().trim().min(5).max(2000).optional() });
const Reason = z.strictObject({ reason: z.string().trim().min(5).max(2000) });

/** The records that carry "stored in …" (M22, review item 205) and the table each lives in. */
const RESIDENT: Record<string, { table: string; files: boolean }> = {
  case: { table: 'intelligence.cases', files: false },
  evidence: { table: 'intelligence.evidence_items', files: true },
  content_version: { table: 'content.versions', files: false },
  observation: { table: 'intelligence.observations', files: true },
};

/** Built-in alert rules (specification 23 §3.2; migrations 0020, 0044): what each one means. */
const BUILT_IN_RULES: Record<string, { name: string; what: string }> = {
  'ALR-09': { name: 'Collection volume above the authorisation threshold', what: 'A collection task gathered more items in a day than its legal authorisation\'s threshold (specification 21 THR-083).' },
  'WCH-01': { name: 'Watchlist match', what: 'A new observation matched an entry of one of the workspace\'s watchlists.' },
  'SAV-01': { name: 'Saved search match', what: 'A new observation matched a saved search that was given an alert severity.' },
};

/**
 * The customer trust centre (M22 workstream A): where each record is stored
 * (205), compliance reports (210), explainability (211), the
 * customer-verifiable audit chain (212), transparency reports (213), the
 * ethics review of sensitive use cases (214) and the plain-language policy
 * summaries (215). Everything is read in the caller's own context; row-level
 * security decides what is in it.
 */
@Controller('api/v1')
export class TrustController {
  constructor(private readonly db: DbService, @Inject(APP_CONFIG) private readonly cfg: AppConfig, @Inject(METRICS) private readonly metrics: MetricsRegistry) {}

  // ---------------------------------------------------------------- 205 data residency per record
  /** Where the tenant's records are stored, from its national environment's data region and deployment; never assumed. */
  @Get('residency')
  async residency(@Req() req: Request, @CurrentPrincipal() p: Principal, @Query() q: Record<string, unknown>) {
    const type = q.record_type === undefined ? null : String(q.record_type);
    if (type !== null && !RESIDENT[type]) throw Problems.validation([{ field: '/record_type', message: `one of ${Object.keys(RESIDENT).join(', ')}` }]);
    if ((type === null) !== (q.record_id === undefined)) throw Problems.validation([{ field: '/record_id', message: 'record_type and record_id go together' }]);
    const id = type ? uuidParam('/record_id', String(q.record_id)) : null;
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      if (type && id) await one(c, `SELECT 1 FROM ${RESIDENT[type]!.table} WHERE id = $1`, id);
      const r = (await c.query<{ region: string | null; environment: string | null; deployment: string | null; mode: string | null }>(
        `SELECT e.data_region AS region, e.name AS environment, d.code AS deployment, d.deployment_mode AS mode
           FROM organisation.tenants t JOIN national.environments e ON e.id = t.national_environment_id
           LEFT JOIN global.deployments d ON d.id = e.deployment_id WHERE t.id = $1`, [p.tenantId])).rows[0];
      const files = type && RESIDENT[type]!.files
        ? { store: this.cfg.EVIDENCE_STORE, region: this.cfg.EVIDENCE_STORE === 's3' ? this.cfg.EVIDENCE_S3_REGION ?? null : this.cfg.THYRON_REGION ?? null }
        : null;
      return { record_type: type, record_id: id, placed: !!r?.region, region: r?.region ?? null, national_environment: r?.environment ?? null,
        deployment: r?.deployment ?? null, deployment_mode: r?.mode ?? null, files, served_from_region: this.cfg.THYRON_REGION ?? null };
    }));
  }

  // ---------------------------------------------------------------- 210 compliance reports
  @Get('compliance/reports/:reportCode')
  @Roles(...REPORT_READERS)
  async report(@Req() req: Request, @Res() res: Response, @CurrentPrincipal() p: Principal, @Param('reportCode') code: string, @Query() q: Record<string, unknown>) {
    if (!(REPORT_CODES as readonly string[]).includes(code)) throw Problems.notFound();
    const format = q.format;
    if (format !== 'csv' && format !== 'html') throw Problems.validation([{ field: '/format', message: 'csv or html' }]);
    const language = q.language;
    if (format === 'html' && !(REPORT_LANGUAGES as readonly unknown[]).includes(language)) {
      throw Problems.validation([{ field: '/language', message: `the printable report's language: ${REPORT_LANGUAGES.join(', ')}` }]);
    }
    const w = personWatermark(p);
    const content = await this.db.withContext(ctxOf(p), async (c) => {
      const { columns, rows } = await reportRows(c, code as ReportCode);
      const tenant = (await c.query<{ legal_name: string }>('SELECT legal_name FROM organisation.tenants WHERE id = $1', [p.tenantId])).rows[0]?.legal_name ?? '';
      const out = format === 'csv' ? watermarkCsv(reportCsv(columns, rows), w)
        : reportHtml(code as ReportCode, language as ReportLanguage, columns, rows, { tenant, at: w.at, preparedFor: w.recipientLabel });
      const sha = await recordWatermark(c, { tenantId: p.tenantId, workspaceId: null, w, objectType: 'compliance_report', objectId: null, format, content: out });
      await auditCustomer(c, req, p, { action: 'compliance.report.exported', objectType: 'compliance_report', objectId: null,
        details: { report: code, format, rows: rows.length, sha256: sha } });
      return out;
    });
    res.setHeader('content-type', format === 'csv' ? 'text/csv; charset=utf-8' : 'text/html; charset=utf-8');
    res.setHeader('content-disposition', `${format === 'csv' ? 'attachment' : 'inline'}; filename="${code}.${format}"`);
    res.setHeader('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'");
    res.send(content);
  }

  // ---------------------------------------------------------------- 212 the customer-verifiable audit chain
  @Get('compliance/audit-chain/export')
  @Roles(...READERS)
  async exportChain(@Req() req: Request, @CurrentPrincipal() p: Principal, @Query() q: Record<string, unknown>) {
    const int = (k: string) => {
      const v = q[k];
      if (v === undefined) return null;
      if (typeof v !== 'string' || !/^[1-9][0-9]{0,15}$/.test(v)) throw Problems.validation([{ field: `/${k}`, message: 'a sequence number from 1' }]);
      return Number(v);
    };
    try {
      const doc = await this.db.withContext(ctxOf(p), async (c) => {
        const head = (await c.query<{ last_seq: string | null; last_hash: string | null }>('SELECT last_seq::text, last_hash FROM compliance.audit_chain_head()')).rows[0]!;
        const last = head.last_seq === null ? 0 : Number(head.last_seq);
        const to = int('to_seq') ?? Math.max(last, 1);
        const from = int('from_seq') ?? Math.max(1, to - 9999);
        if (to < from || to - from >= 50000) throw Problems.validation([{ field: '/to_seq', message: 'at most 50000 events from from_seq' }]);
        const rows = (await c.query<SegmentRow>('SELECT * FROM compliance.export_audit_segment($1, $2)', [from, to])).rows;
        const x = buildExport(p.tenantId, from, to, rows, { last_seq: head.last_seq === null ? null : last, last_hash: head.last_hash }, new Date());
        const problems = verifyExport(x);
        this.metrics.counter('thyron_audit_chain_exports_total', 'Customer audit-chain exports, by the server\'s own check of the export (M22, THY-MON-61)',
          { result: problems.length === 0 ? 'intact' : 'broken' }).inc();
        await auditCustomer(c, req, p, { action: 'compliance.audit_chain.exported', objectType: 'audit_log', objectId: null,
          details: { from_seq: from, to_seq: x.segment.to_seq, events: x.events.length, export_sha256: x.export_sha256, intact: problems.length === 0 },
          event: problems.length === 0 ? undefined : { type: 'compliance.audit_chain.broken', aggregateId: p.tenantId,
            payload: { chain_id: p.tenantId, found_by: 'export', problems: problems.slice(0, 5), verified_at: new Date().toISOString() } } });
        return x;
      });
      return envelope(req, doc);
    } catch (e) {
      if (!(e instanceof ApiProblem)) this.metrics.counter('thyron_audit_chain_exports_total', 'Customer audit-chain exports, by the server\'s own check of the export (M22, THY-MON-61)', { result: 'error' }).inc();
      throw e;
    }
  }

  // ---------------------------------------------------------------- 211 explainability
  @Get('intelligence/alerts/:alertId/explanation')
  @Roles(...TRIAGE)
  async explainAlert(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('alertId') id: string) {
    uuidParam('alertId', id);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const a = await one<{ id: string; rule_code: string | null; generated_by: string; severity: string; title: string; created_at: Date; observation_id: string | null;
        indicator_id: string | null; collection_task_id: string | null; dedup_key: string | null }>(c,
        `SELECT l.id, l.rule_code, l.generated_by, l.severity, l.title, l.created_at, l.observation_id, l.indicator_id, l.collection_task_id, l.dedup_key
           FROM intelligence.alerts l WHERE l.id = $1`, id);
      let rule: Record<string, unknown> | null = null;
      const matched: { kind: string; value: string | null; hidden?: boolean }[] = [];
      if (a.indicator_id) {
        // The rule through the indicator it raised, never by code alone: a code is reused across workspaces, and RLS limits both rows to the reader's.
        const r = (await c.query(`SELECT r.rule_code, r.name, r.indicator_type, r.match_kind, r.keywords, r.pattern, r.min_sightings, r.window_minutes, r.severity,
                                         r.status, ti.value AS indicator_value
                                    FROM intelligence.threat_indicators ti LEFT JOIN intelligence.threat_rules r ON r.id = ti.rule_id WHERE ti.id = $1`, [a.indicator_id])).rows[0];
        if (r) {
          if (r.rule_code) rule = { kind: 'detection_rule', code: r.rule_code, name: r.name, match_kind: r.match_kind, keywords: r.keywords, pattern: r.pattern,
            threshold: { sightings: r.min_sightings, window_minutes: r.window_minutes }, severity: r.severity, status: r.status, indicator_type: r.indicator_type };
          matched.push({ kind: 'indicator', value: r.indicator_value });
        }
      } else if (a.rule_code && BUILT_IN_RULES[a.rule_code]) {
        rule = { kind: 'built_in', code: a.rule_code, ...BUILT_IN_RULES[a.rule_code] };
        if (a.rule_code === 'WCH-01' && a.observation_id) {
          const investigator = (await c.query<{ ok: boolean }>(`SELECT identity.actor_holds_role($1, $2, ARRAY['case_investigator']) AS ok`, [p.tenantId, p.workspaceId])).rows[0]!.ok;
          for (const h of (await c.query<{ entry_type: string; value: string; watchlist: string }>(
            `SELECT e.entry_type, e.value, w.name AS watchlist FROM intelligence.watchlist_hits h JOIN intelligence.watchlist_entries e ON e.id = h.entry_id
               JOIN intelligence.watchlists w ON w.id = h.watchlist_id WHERE h.observation_id = $1 AND (h.alert_id IS NULL OR h.alert_id = $2) LIMIT 20`,
            [a.observation_id, a.id])).rows) {
            // A private individual's name is shown only to a case investigator (the role that may watch individuals).
            const hidden = h.entry_type === 'individual' && !investigator;
            matched.push({ kind: `watchlist:${h.entry_type}`, value: hidden ? null : h.value, ...(hidden ? { hidden: true } : {}) });
          }
        } else if (a.rule_code === 'SAV-01' && a.dedup_key?.startsWith('saved-search:')) {
          const s = (await c.query<{ name: string; query: string }>('SELECT name, query FROM intelligence.saved_searches WHERE id::text = $1',
            [a.dedup_key.slice('saved-search:'.length)])).rows[0];
          matched.push({ kind: 'saved_search', value: s ? `${s.name}: ${s.query}` : null, ...(s ? {} : { hidden: true }) });
        }
      } else if (a.rule_code) {
        rule = { kind: 'rule', code: a.rule_code };
      }
      const source = a.observation_id ? (await c.query(
        `SELECT s.name, s.source_type, s.reliability, o.observed_at, o.credibility, t.purpose AS collection_purpose
           FROM intelligence.observations o JOIN intelligence.sources s ON s.id = o.source_id
           LEFT JOIN intelligence.collection_tasks t ON t.id = o.collection_task_id WHERE o.id = $1`, [a.observation_id])).rows[0] ?? null : null;
      return { alert_id: a.id, generated_by: a.generated_by, severity: a.severity, title: a.title, created_at: a.created_at, rule, matched, source };
    }));
  }

  /** "Why was this refused?": the catalogue's reading of a problem code, in every language the applications support. */
  @Get('explanations/problem')
  explainProblem(@Req() req: Request, @Query('code') code: unknown) {
    if (typeof code !== 'string' || !/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/.test(code) || code.length > 100) {
      throw Problems.validation([{ field: '/code', message: 'a problem code such as auth.role_required' }]);
    }
    return envelope(req, { ...explainProblem(code), languages: CATALOGUE_LANGUAGES });
  }

  // ---------------------------------------------------------------- 214 ethics review
  @Get('compliance/ethics-reviews')
  async ethicsReviews(@Req() req: Request, @CurrentPrincipal() p: Principal) {
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const settings = (await c.query<{ s: Record<string, unknown> }>('SELECT compliance.ethics_review_settings($1) AS s', [p.tenantId])).rows[0]!.s;
      const reviews = (await c.query(
        `SELECT r.id, r.use_case, r.purpose, r.safeguards, r.reviewers, r.requested_by, ru.display_name AS requested_by_name, r.requested_at, r.valid_until, r.status,
                r.conditions, r.decided_at, r.withdrawn_at, r.withdraw_reason,
                COALESCE((SELECT jsonb_agg(jsonb_build_object('reviewer_id', x, 'name', u.display_name,
                          'decision', v.vote, 'comment', v.comment, 'conditions', v.conditions, 'decided_at', v.voted_at) ORDER BY ord)
                            FROM unnest(r.reviewers) WITH ORDINALITY AS rv(x, ord)
                            LEFT JOIN identity.users u ON u.id = rv.x
                            LEFT JOIN compliance.ethics_review_votes v ON v.review_id = r.id AND v.reviewer_id = rv.x), '[]') AS decisions,
                (r.status = 'approved' AND (r.valid_until IS NULL OR r.valid_until >= current_date)) AS in_force
           FROM compliance.ethics_reviews r LEFT JOIN identity.users ru ON ru.id = r.requested_by ORDER BY r.requested_at DESC LIMIT 200`)).rows;
      return { settings, use_cases: USE_CASES, reviews };
    }));
  }

  @Post('compliance/ethics-reviews')
  @Roles('tenant_owner')
  async requestEthicsReview(@Req() req: Request, @CurrentPrincipal() p: Principal, @Body() body: unknown) {
    const b = parseBody(ReviewCreate, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const id = (await c.query<{ id: string }>('SELECT compliance.request_ethics_review($1, $2, $3, $4, $5) AS id',
        [b.use_case, b.purpose, b.safeguards, b.reviewers, b.valid_until ?? null])).rows[0]!.id;
      await auditCustomer(c, req, p, { action: 'compliance.ethics_review.requested', objectType: 'ethics_review', objectId: id,
        details: { use_case: b.use_case, reviewers: b.reviewers, valid_until: b.valid_until ?? null } });
      return one(c, 'SELECT id, use_case, status, reviewers, requested_at, valid_until FROM compliance.ethics_reviews WHERE id = $1', id);
    }));
  }

  /** A named reviewer decides; the database admits only the review's named reviewers, in the configured roles. */
  @Post('compliance/ethics-reviews/:reviewId/decision')
  @HttpCode(200)
  async decideEthicsReview(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('reviewId') id: string, @Body() body: unknown) {
    uuidParam('reviewId', id);
    const b = parseBody(ReviewDecision, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const status = (await c.query<{ s: string }>('SELECT compliance.decide_ethics_review($1, $2, $3, $4) AS s', [id, b.decision, b.comment, b.conditions ?? null])).rows[0]!.s;
      await auditCustomer(c, req, p, { action: 'compliance.ethics_review.decided', objectType: 'ethics_review', objectId: id,
        details: { decision: b.decision, status, conditions: b.conditions ?? null } });
      return { id, status };
    }));
  }

  @Post('compliance/ethics-reviews/:reviewId/withdraw')
  @HttpCode(200)
  @Roles('tenant_owner', 'compliance_officer')
  async withdrawEthicsReview(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('reviewId') id: string, @Body() body: unknown) {
    uuidParam('reviewId', id);
    const b = parseBody(Reason, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      await c.query('SELECT compliance.withdraw_ethics_review($1, $2)', [id, b.reason]);
      await auditCustomer(c, req, p, { action: 'compliance.ethics_review.withdrawn', objectType: 'ethics_review', objectId: id, details: { reason: b.reason } });
      return { id, status: 'withdrawn' };
    }));
  }

  // ---------------------------------------------------------------- 213 transparency reports, 215 policies (read)
  @Get('transparency/reports')
  async transparencyReports(@Req() req: Request, @CurrentPrincipal() p: Principal) {
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const s = (await c.query<{ publishing_enabled: boolean; cadence: string | null }>('SELECT publishing_enabled, cadence FROM global.transparency_state()')).rows[0];
      const reports = (await c.query('SELECT * FROM global.published_transparency_reports()')).rows;
      return { publishing: s?.publishing_enabled ?? false, cadence: s?.publishing_enabled ? s.cadence : null, reports };
    }));
  }

  @Get('policies')
  async policies(@Req() req: Request, @CurrentPrincipal() p: Principal) {
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) =>
      (await c.query('SELECT * FROM global.policies_in_force($1)', [p.tenantId])).rows));
  }
}
