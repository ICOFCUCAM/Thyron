import { Body, Controller, Delete, Get, HttpCode, Inject, Optional, Param, Post, Put, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { Credential, CurrentPrincipal, Roles } from '../auth/decorators';
import type { Principal } from '../auth/principal';
import { DbService, type DbContext } from '../db/db.service';
import { envelope } from '../http/envelope';
import { isUuid } from '../http/pagination';
import { ApiProblem, Problems } from '../http/problem';
import { parseBody } from '../http/validation';
import { METRICS, type MetricsRegistry } from '../metrics/registry';
import { auditCustomer } from '../organisation/customer-actions';
import { generateSampleDataset, SampleLanguageUnsupported, SAMPLE_LANGUAGES } from './sample-data';
import { businessReviewPdf, certificatePdf, invoicePdf, pilotReportPdf, statementPdf, type ReviewDoc } from './success-pdf';

/**
 * Customer success in the client portal (M22, workstream E; review items
 * 231-235, 237, 241): the onboarding wizard's progress, the customer's own
 * pilot and its review report, the business review from its own records,
 * the training sandbox, the academy and the self-service billing view.
 * Every read is the tenant's own (row-level security and definer functions
 * that use the session's tenant); every change is audited.
 */
const ctxOf = (p: Principal): DbContext => ({ tenantId: p.tenantId, workspaceId: p.workspaceId, actorId: p.userId, scope: p.scope });
const tenantCtx = (p: Principal): DbContext => ({ tenantId: p.tenantId, workspaceId: null, actorId: p.userId, scope: 'tenant' });

/** The wizard's five steps, in order, and who may act on each (the roles of the operations it links to). */
export const ONBOARDING_STEPS = [
  { code: 'organisation', operation: 'createOrganisation', roles: ['tenant_owner'], href: '/onboarding?step=organisation' },
  { code: 'people', operation: 'inviteMember', roles: ['tenant_owner', 'client_admin'], href: '/onboarding?step=people' },
  { code: 'accounts', operation: 'connectAccount', roles: ['tenant_owner', 'client_admin'], href: '/accounts' },
  { code: 'sources', operation: 'registerSource', roles: ['tenant_owner', 'client_admin'], href: '/intelligence/sources' },
  { code: 'alert_rule', operation: 'createSavedSearch', href: '/search',
    roles: ['analyst', 'auditor', 'case_investigator', 'client_admin', 'compliance_officer', 'content_creator', 'editorial_manager', 'evidence_custodian', 'incident_coordinator',
      'publishing_operator', 'tenant_owner'] },
] as const;
type StepCode = typeof ONBOARDING_STEPS[number]['code'];

export const BILLING_ROLES = ['tenant_owner', 'contract_manager'] as const;
export const COMMERCIAL_READERS = ['tenant_owner', 'contract_manager', 'client_admin'] as const;

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const LANG = z.string().regex(/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/);
const SandboxCreate = z.strictObject({ organisation_id: z.guid(), language: LANG, time_zone: z.string().min(1).max(64), seed: z.number().int().min(0).max(2_147_483_647).optional() });
const SandboxReset = z.strictObject({ reason: z.string().trim().min(5).max(500), language: LANG.optional(), time_zone: z.string().min(1).max(64).optional(),
  seed: z.number().int().min(0).max(2_147_483_647).optional() });
const Simulation = z.strictObject({ asset_id: z.guid() });
const Progress = z.strictObject({ completed_lessons: z.array(z.string().regex(/^[a-z][a-z0-9_]{0,30}$/)).max(100) });
const Quiz = z.strictObject({ answers: z.record(z.string().regex(/^[a-z][a-z0-9_]{0,30}$/), z.number().int().min(0).max(20)) });

function uuidParam(field: string, v: string) {
  if (!isUuid(v)) throw Problems.validation([{ field: `/${field}`, message: 'must be a UUID' }]);
}

/** The period of a review: both dates, at most 400 days, `to` exclusive. */
export function reviewPeriod(q: { from?: string; to?: string }): { from: string; to: string } {
  const ok = (v?: string) => v !== undefined && date.safeParse(v).success && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));
  if (!ok(q.from) || !ok(q.to)) throw Problems.validation([{ field: '/from', message: 'from and to are required dates (YYYY-MM-DD)' }]);
  const days = (Date.parse(`${q.to}T00:00:00Z`) - Date.parse(`${q.from}T00:00:00Z`)) / 86_400_000;
  if (days < 1 || days > 400) throw Problems.validation([{ field: '/to', message: 'the period is 1 to 400 days' }]);
  return { from: q.from!, to: q.to! };
}

const docLang = (req: Request, q?: string) => (q && /^[a-z]{2}/.test(q) ? q : String(req.headers['accept-language'] ?? 'en').slice(0, 2).toLowerCase());

export function sendPdf(res: Response, pdf: Buffer, file: string) {
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${file.replace(/[^A-Za-z0-9._-]/g, '_')}"`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-store');
  res.status(200).end(pdf);
}

/** The JSON of commercial.business_review(_own) as the PDF's input. */
export function reviewDoc(r: Record<string, any>, customer: string, language: string): ReviewDoc {
  const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
  const conv = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o ?? {}).map(([k, v]) => [k, num(v)]));
  return {
    language, customer, from: r.from, to: r.to, generated_at: new Date().toISOString(), totals: conv(r.totals), previous: conv(r.previous_period?.totals ?? {}),
    monthly: (r.months ?? []).map((m: Record<string, unknown>) => ({ month: String(m.month), values: conv(Object.fromEntries(Object.entries(m).filter(([k]) => !['month', 'from', 'to'].includes(k)))) })),
    sources_registered: num(r.sources_registered), connected_accounts: num(r.connected_accounts),
  };
}

const PILOT_COLS = `p.id, p.contract_id, p.use_cases, p.modules, to_char(p.period_start, 'YYYY-MM-DD') AS period_start, to_char(p.period_end, 'YYYY-MM-DD') AS period_end,
  p.evaluator, p.independent_evaluation, p.status, p.result, p.created_at`;
const CRITERION_COLS = `id, pilot_id, criterion, measure, target, metric, target_value, owner_party, owner_name, to_char(due_on, 'YYYY-MM-DD') AS due_on, measured_result,
  measured_value, measured_from, met, measured_at`;
const numOrNull = (v: unknown) => (v === null || v === undefined ? null : Number(v));

@Controller('api/v1')
export class SuccessController {
  constructor(private readonly db: DbService, @Optional() @Inject(METRICS) private readonly metrics: MetricsRegistry | null = null) {}

  // ---------------------------------------------------------------- onboarding wizard
  @Get('onboarding')
  async onboarding(@Req() req: Request, @CurrentPrincipal() p: Principal) {
    return envelope(req, await this.db.withContext(ctxOf(p), (c) => this.progress(c, p)));
  }

  private async progress(c: PoolClient, p: Principal) {
    const done = (await c.query('SELECT organisation.onboarding_progress() AS r')).rows[0].r as Record<StepCode, boolean>;
    const skips = new Map((await c.query(`SELECT step, skipped_at FROM organisation.onboarding_skips`)).rows.map((r) => [r.step as string, r.skipped_at as string]));
    const steps = ONBOARDING_STEPS.map((s) => ({ code: s.code, operation: s.operation, href: s.href, done: !!done?.[s.code], skipped: skips.has(s.code),
      skipped_at: skips.get(s.code) ?? null, allowed: s.roles.some((r) => p.roles.includes(r)) }));
    const next = steps.find((s) => !s.done && !s.skipped && s.allowed)?.code ?? null;
    return { steps, next, complete: steps.every((s) => s.done || s.skipped), can_skip: ['tenant_owner', 'client_admin'].some((r) => p.roles.includes(r)) };
  }

  @Put('onboarding/skips/:stepCode')
  @Roles('tenant_owner', 'client_admin')
  async skip(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('stepCode') step: string) {
    if (!ONBOARDING_STEPS.some((s) => s.code === step)) throw Problems.notFound();
    return envelope(req, await this.db.withContext(tenantCtx(p), async (c) => {
      await c.query(`INSERT INTO organisation.onboarding_skips (tenant_id, step, skipped_by) VALUES ($1, $2, $3) ON CONFLICT (tenant_id, step) DO NOTHING`,
        [p.tenantId, step, p.userId]);
      await auditCustomer(c, req, p, { action: 'organisation.onboarding.step_skipped', objectType: 'tenant', objectId: p.tenantId, details: { step } });
      return this.progress(c, p);
    }));
  }

  @Delete('onboarding/skips/:stepCode')
  @Roles('tenant_owner', 'client_admin')
  async unskip(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('stepCode') step: string) {
    if (!ONBOARDING_STEPS.some((s) => s.code === step)) throw Problems.notFound();
    return envelope(req, await this.db.withContext(tenantCtx(p), async (c) => {
      const n = (await c.query('DELETE FROM organisation.onboarding_skips WHERE step = $1', [step])).rowCount ?? 0;
      if (n) await auditCustomer(c, req, p, { action: 'organisation.onboarding.step_resumed', objectType: 'tenant', objectId: p.tenantId, details: { step } });
      return this.progress(c, p);
    }));
  }

  // ---------------------------------------------------------------- the customer's pilot
  @Get('commercial/pilots')
  @Roles(...COMMERCIAL_READERS)
  async pilots(@Req() req: Request, @CurrentPrincipal() p: Principal) {
    return envelope(req, await this.db.withContext(tenantCtx(p), async (c) => {
      const pilots = (await c.query(`SELECT ${PILOT_COLS} FROM commercial.pilots p ORDER BY p.period_start DESC`)).rows;
      const crit = (await c.query(`SELECT ${CRITERION_COLS} FROM commercial.pilot_criteria ORDER BY created_at, criterion`)).rows
        .map((r) => ({ ...r, target_value: numOrNull(r.target_value), measured_value: numOrNull(r.measured_value) }));
      return pilots.map((x) => {
        const criteria = crit.filter((k) => k.pilot_id === x.id);
        return { ...x, criteria, summary: { total: criteria.length, measured: criteria.filter((k) => k.met !== null).length, met: criteria.filter((k) => k.met === true).length } };
      });
    }));
  }

  @Get('commercial/pilots/:pilotId/report')
  @Roles(...COMMERCIAL_READERS)
  async pilotReport(@Req() req: Request, @Res() res: Response, @CurrentPrincipal() p: Principal, @Param('pilotId') id: string, @Query('language') language?: string) {
    uuidParam('pilotId', id);
    const pdf = await this.db.withContext(tenantCtx(p), async (c) => {
      const x = (await c.query(`SELECT ${PILOT_COLS}, t.legal_name FROM commercial.pilots p JOIN organisation.tenants t ON t.id = p.tenant_id WHERE p.id = $1`, [id])).rows[0];
      if (!x) throw Problems.notFound();
      const criteria = (await c.query(`SELECT ${CRITERION_COLS} FROM commercial.pilot_criteria WHERE pilot_id = $1 ORDER BY created_at, criterion`, [id])).rows;
      await auditCustomer(c, req, p, { action: 'commercial.pilot.report_downloaded', objectType: 'pilot', objectId: id });
      return pilotReportPdf({ language: docLang(req, language), customer: x.legal_name, use_cases: x.use_cases, modules: x.modules, period_start: x.period_start,
        period_end: x.period_end, status: x.status, evaluator: x.evaluator, independent_evaluation: x.independent_evaluation, result: x.result, evaluation_summary: null,
        generated_at: new Date().toISOString(), criteria });
    });
    sendPdf(res, pdf, `pilot-review-${id.slice(0, 8)}.pdf`);
  }

  // ---------------------------------------------------------------- business review
  @Get('commercial/business-review')
  @Roles(...COMMERCIAL_READERS)
  async review(@Req() req: Request, @CurrentPrincipal() p: Principal, @Query('from') from?: string, @Query('to') to?: string) {
    const period = reviewPeriod({ from, to });
    return envelope(req, await this.db.withContext(tenantCtx(p), async (c) =>
      (await c.query('SELECT commercial.business_review_own($1::date, $2::date) AS r', [period.from, period.to])).rows[0].r));
  }

  @Get('commercial/business-review/pdf')
  @Roles(...COMMERCIAL_READERS)
  async reviewPdf(@Req() req: Request, @Res() res: Response, @CurrentPrincipal() p: Principal, @Query('from') from?: string, @Query('to') to?: string,
                  @Query('language') language?: string) {
    const period = reviewPeriod({ from, to });
    const pdf = await this.db.withContext(tenantCtx(p), async (c) => {
      const r = (await c.query('SELECT commercial.business_review_own($1::date, $2::date) AS r', [period.from, period.to])).rows[0].r;
      const name = (await c.query('SELECT legal_name FROM organisation.tenants WHERE id = $1', [p.tenantId])).rows[0]?.legal_name ?? '';
      await auditCustomer(c, req, p, { action: 'commercial.business_review.downloaded', objectType: 'tenant', objectId: p.tenantId, details: period });
      return businessReviewPdf(reviewDoc(r, name, docLang(req, language)));
    });
    sendPdf(res, pdf, `business-review-${period.from}-${period.to}.pdf`);
  }

  // ---------------------------------------------------------------- self-service billing (no catalogue prices)
  @Get('billing/invoices')
  @Roles(...BILLING_ROLES)
  async invoices(@Req() req: Request, @CurrentPrincipal() p: Principal) {
    return envelope(req, await this.db.withContext(tenantCtx(p), async (c) => (await c.query(`SELECT b.id, b.contract_id, b.invoice_number, b.invoice_type, b.currency,
        b.amount_minor, b.tax_minor, b.total_minor, b.credited_minor, b.collected_minor, b.balance_minor, b.issued_at, to_char(b.due_at, 'YYYY-MM-DD') AS due_at, b.status,
        b.standing, b.days_overdue, i.tax_lines, i.localisation ->> 'country_code' AS country_code
      FROM billing.invoice_balances b JOIN billing.invoices i ON i.id = b.id WHERE b.status <> 'draft' ORDER BY b.issued_at DESC NULLS LAST`)).rows.map(minorNums)));
  }

  @Get('billing/invoices/:invoiceId/pdf')
  @Roles(...BILLING_ROLES)
  async invoicePdf(@Req() req: Request, @Res() res: Response, @CurrentPrincipal() p: Principal, @Param('invoiceId') id: string) {
    uuidParam('invoiceId', id);
    const out = await this.db.withContext(tenantCtx(p), async (c) => {
      const i = (await c.query(`SELECT b.*, to_char(b.due_at, 'YYYY-MM-DD') AS due, i.tax_lines, i.localisation, t.legal_name
        FROM billing.invoice_balances b JOIN billing.invoices i ON i.id = b.id JOIN organisation.tenants t ON t.id = b.tenant_id WHERE b.id = $1 AND b.status <> 'draft'`, [id])).rows[0];
      if (!i) throw Problems.notFound();
      const pays = (await c.query(`SELECT to_char(received_at, 'YYYY-MM-DD') AS received_on, amount_minor, reference FROM billing.payments WHERE invoice_id = $1 ORDER BY received_at`, [id])).rows;
      await auditCustomer(c, req, p, { action: 'billing.invoice.downloaded', objectType: 'invoice', objectId: id, details: { invoice_number: i.invoice_number } });
      return { i, pdf: invoicePdf({ language: i.localisation?.language ?? null, invoice_number: i.invoice_number, invoice_type: i.invoice_type, issued_at: i.issued_at ? new Date(i.issued_at).toISOString() : null,
        due_at: i.due, currency: i.currency, amount_minor: Number(i.amount_minor), tax_minor: Number(i.tax_minor), total_minor: Number(i.total_minor),
        paid_minor: Number(i.collected_minor), credited_minor: Number(i.credited_minor), balance_minor: Number(i.balance_minor), customer: i.legal_name, localisation: i.localisation,
        tax_lines: i.tax_lines ?? [], payments: pays.map((x) => ({ ...x, amount_minor: Number(x.amount_minor) })) }) };
    });
    sendPdf(res, out.pdf, `${out.i.invoice_number}.pdf`);
  }

  @Get('billing/payments')
  @Roles(...BILLING_ROLES)
  async payments(@Req() req: Request, @CurrentPrincipal() p: Principal) {
    return envelope(req, await this.db.withContext(tenantCtx(p), async (c) => {
      const payments = (await c.query(`SELECT p.id, p.invoice_id, i.invoice_number, p.amount_minor, p.currency, p.received_at, p.reference
        FROM billing.payments p JOIN billing.invoices i ON i.id = p.invoice_id ORDER BY p.received_at DESC`)).rows.map(minorNums);
      const credit_notes = (await c.query(`SELECT n.id, n.invoice_id, i.invoice_number, n.credit_note_number, n.amount_minor, n.currency, n.reason, n.issued_at
        FROM billing.credit_notes n JOIN billing.invoices i ON i.id = n.invoice_id ORDER BY n.issued_at DESC`)).rows.map(minorNums);
      return { payments, credit_notes };
    }));
  }

  @Get('billing/statement')
  @Roles(...BILLING_ROLES)
  async statement(@Req() req: Request, @CurrentPrincipal() p: Principal, @Query('from') from?: string, @Query('to') to?: string) {
    const period = reviewPeriod({ from, to });
    return envelope(req, await this.db.withContext(tenantCtx(p), (c) => this.statementOf(c, period)));
  }

  @Get('billing/statement/pdf')
  @Roles(...BILLING_ROLES)
  async statementPdf(@Req() req: Request, @Res() res: Response, @CurrentPrincipal() p: Principal, @Query('from') from?: string, @Query('to') to?: string,
                     @Query('language') language?: string) {
    const period = reviewPeriod({ from, to });
    const pdf = await this.db.withContext(tenantCtx(p), async (c) => {
      const s = await this.statementOf(c, period);
      const name = (await c.query('SELECT legal_name FROM organisation.tenants WHERE id = $1', [p.tenantId])).rows[0]?.legal_name ?? '';
      await auditCustomer(c, req, p, { action: 'billing.statement.downloaded', objectType: 'tenant', objectId: p.tenantId, details: period });
      return statementPdf({ language: docLang(req, language), customer: name, from: period.from, to: period.to, generated_at: new Date().toISOString(),
        invoices: s.invoices.map((i) => ({ ...i, issued_at: i.issued_at ? new Date(i.issued_at).toISOString() : null, paid_minor: i.collected_minor })) });
    });
    sendPdf(res, pdf, `statement-${period.from}-${period.to}.pdf`);
  }

  private async statementOf(c: PoolClient, period: { from: string; to: string }) {
    const invoices = (await c.query(`SELECT b.id, b.invoice_number, b.issued_at, to_char(b.due_at, 'YYYY-MM-DD') AS due_at, b.currency, b.total_minor, b.collected_minor,
        b.credited_minor, b.balance_minor, b.standing
      FROM billing.invoice_balances b WHERE b.status <> 'draft' AND b.issued_at >= $1::date AND b.issued_at < $2::date ORDER BY b.issued_at`, [period.from, period.to])).rows.map(minorNums);
    const totals: Record<string, { invoiced_minor: number; collected_minor: number; credited_minor: number; balance_minor: number }> = {};
    for (const i of invoices) {
      const t = (totals[i.currency] ??= { invoiced_minor: 0, collected_minor: 0, credited_minor: 0, balance_minor: 0 });
      t.invoiced_minor += i.total_minor; t.collected_minor += i.collected_minor; t.credited_minor += i.credited_minor; t.balance_minor += i.balance_minor;
    }
    return { ...period, invoices, totals_by_currency: totals };
  }

  // ---------------------------------------------------------------- training sandbox
  @Get('sandbox')
  @Roles('tenant_owner', 'client_admin')
  async sandbox(@Req() req: Request, @CurrentPrincipal() p: Principal) {
    return envelope(req, await this.db.withContext(tenantCtx(p), (c) => this.sandboxOf(c)));
  }

  private async sandboxOf(c: PoolClient) {
    const s = (await c.query(`SELECT id, workspace_id, generation, language, time_zone, status, dataset_summary, created_at, loaded_at
      FROM organisation.sandboxes WHERE status = 'active'`)).rows[0];
    if (!s) return { sandbox: null, languages: SAMPLE_LANGUAGES };
    const sims = (await c.query('SELECT count(*)::int AS n FROM organisation.sandbox_simulations WHERE sandbox_id = $1', [s.id])).rows[0].n as number;
    return { sandbox: { ...s, simulated_publications: sims, example_data: true }, languages: SAMPLE_LANGUAGES };
  }

  @Post('sandbox')
  @Roles('tenant_owner')
  async createSandbox(@Req() req: Request, @Res({ passthrough: true }) res: Response, @CurrentPrincipal() p: Principal, @Body() body: unknown) {
    const b = parseBody(SandboxCreate, body);
    const seed = b.seed ?? Math.floor(Math.random() * 2_147_483_647);
    const dataset = this.dataset(b.language, b.time_zone, seed);
    const out = await this.db.withContext(tenantCtx(p), async (c) => {
      const s = (await c.query('SELECT * FROM organisation.create_sandbox($1, $2, $3, $4)', [b.organisation_id, b.language, b.time_zone, seed])).rows[0];
      const summary = (await c.query('SELECT organisation.load_sandbox_dataset($1, $2::jsonb) AS s', [s.id, JSON.stringify(dataset)])).rows[0].s;
      await auditCustomer(c, req, p, { action: 'organisation.sandbox.created', objectType: 'sandbox', objectId: s.id, workspaceId: s.workspace_id,
        details: { language: b.language, time_zone: b.time_zone, seed, dataset: summary } });
      return this.sandboxOf(c);
    });
    res.status(201);
    return envelope(req, out);
  }

  @Post('sandbox/reset')
  @Roles('tenant_owner')
  @HttpCode(200)
  async resetSandbox(@Req() req: Request, @CurrentPrincipal() p: Principal, @Body() body: unknown) {
    const b = parseBody(SandboxReset, body);
    try {
      return envelope(req, await this.db.withContext(tenantCtx(p), async (c) => {
        const old = (await c.query(`SELECT id, language, time_zone FROM organisation.sandboxes WHERE status = 'active'`)).rows[0];
        if (!old) throw Problems.notFound();
        const seed = b.seed ?? Math.floor(Math.random() * 2_147_483_647);
        const dataset = this.dataset(b.language ?? old.language, b.time_zone ?? old.time_zone, seed);
        const s = (await c.query('SELECT * FROM organisation.reset_sandbox($1, $2, $3, $4, $5)', [old.id, b.reason, b.language ?? null, b.time_zone ?? null, seed])).rows[0];
        const summary = (await c.query('SELECT organisation.load_sandbox_dataset($1, $2::jsonb) AS s', [s.id, JSON.stringify(dataset)])).rows[0].s;
        await auditCustomer(c, req, p, { action: 'organisation.sandbox.reset', objectType: 'sandbox', objectId: s.id, workspaceId: s.workspace_id,
          details: { replaces: old.id, reason: b.reason, language: s.language, time_zone: s.time_zone, seed, dataset: summary } });
        return this.sandboxOf(c);
      }));
    } catch (e) {
      // THY-MON-69: a reset the customer could not correct (not a refusal of the request) is counted.
      const status = e instanceof ApiProblem ? e.getStatus() : (e as { code?: string }).code?.match(/^(23|22|42|P0)/) ? 400 : 500;
      if (status >= 500) this.metrics?.counter('thyron_sandbox_reset_failures_total', 'Training sandbox resets that failed unexpectedly (THY-MON-69)').inc();
      throw e;
    }
  }

  private dataset(language: string, timeZone: string, seed: number) {
    try { return generateSampleDataset({ language, timeZone, seed }); } catch (e) {
      if (e instanceof SampleLanguageUnsupported) {
        throw new ApiProblem(422, 'sandbox.language_unsupported', 'No example data in this language',
          `Example data is written in ${SAMPLE_LANGUAGES.join(', ')}; choose one of them for the sandbox.`);
      }
      throw e;
    }
  }

  @Post('sandbox/simulations')
  @Roles('tenant_owner', 'client_admin', 'publishing_operator', 'editorial_manager', 'content_creator')
  async simulate(@Req() req: Request, @Res({ passthrough: true }) res: Response, @CurrentPrincipal() p: Principal, @Body() body: unknown) {
    const b = parseBody(Simulation, body);
    const r = await this.db.withContext(ctxOf(p), async (c) => {
      const x = (await c.query(`SELECT id, workspace_id, asset_id, simulator, simulated_post, simulated_at FROM organisation.simulate_sandbox_publication($1, 'simulator')`,
        [b.asset_id])).rows[0];
      await auditCustomer(c, req, p, { action: 'organisation.sandbox.publication_simulated', objectType: 'content', objectId: b.asset_id, workspaceId: x.workspace_id,
        details: { simulated_post: x.simulated_post } });
      return { ...x, simulated: true, published: false };
    });
    res.status(201);
    return envelope(req, r);
  }

  // ---------------------------------------------------------------- academy
  @Get('academy/courses')
  async courses(@Req() req: Request, @CurrentPrincipal() p: Principal) {
    return envelope(req, await this.db.withContext(tenantCtx(p), async (c) => {
      const enabled = (await c.query('SELECT national.feature_switch($1, $2) AS on', [p.tenantId, 'training_academy'])).rows[0].on as boolean;
      const rows = (await c.query(`SELECT v.id AS version_id, k.code, v.version, v.language, v.title, v.summary, v.estimated_minutes, v.pass_mark_pct,
          jsonb_array_length(v.lessons) AS lessons, v.published_at, pr.completed_lessons, pr.completed_at,
          (SELECT x.id FROM organisation.academy_certificates x WHERE x.course_version_id = v.id AND x.user_id = $1) AS certificate_id,
          (SELECT array_agg(d.language ORDER BY d.language) FROM global.academy_course_versions d WHERE d.course_id = v.course_id AND d.review_status = 'review_required') AS languages_in_review
        FROM global.academy_course_versions v JOIN global.academy_courses k ON k.id = v.course_id
        LEFT JOIN organisation.academy_progress pr ON pr.course_version_id = v.id AND pr.user_id = $1
        WHERE v.review_status = 'published' AND 'customer' = ANY (k.tracks) ORDER BY k.code, v.language`, [p.userId])).rows;
      return { enabled, courses: enabled ? rows : [] };
    }));
  }

  @Get('academy/courses/:versionId')
  async course(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('versionId') id: string) {
    uuidParam('versionId', id);
    return envelope(req, await this.db.withContext(tenantCtx(p), async (c) => {
      if (!(await c.query('SELECT national.feature_switch($1, $2) AS on', [p.tenantId, 'training_academy'])).rows[0].on) throw Problems.notFound();
      const v = (await c.query(`SELECT v.id AS version_id, k.code, v.version, v.language, v.title, v.summary, v.lessons, v.quiz, v.pass_mark_pct, v.estimated_minutes, v.content_sha256
        FROM global.academy_course_versions v JOIN global.academy_courses k ON k.id = v.course_id
        WHERE v.id = $1 AND v.review_status = 'published' AND 'customer' = ANY (k.tracks)`, [id])).rows[0];
      if (!v) throw Problems.notFound();
      const progress = (await c.query('SELECT completed_lessons, started_at, completed_at FROM organisation.academy_progress WHERE course_version_id = $1 AND user_id = $2', [id, p.userId])).rows[0] ?? null;
      const attempts = (await c.query('SELECT score_pct, passed, attempted_at FROM organisation.academy_attempts WHERE course_version_id = $1 AND user_id = $2 ORDER BY attempted_at DESC LIMIT 5',
        [id, p.userId])).rows;
      return { ...v, progress, attempts };
    }));
  }

  @Put('academy/courses/:versionId/progress')
  async progressPut(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('versionId') id: string, @Body() body: unknown) {
    uuidParam('versionId', id);
    const b = parseBody(Progress, body);
    return envelope(req, await this.db.withContext(tenantCtx(p), async (c) => {
      const r = (await c.query(`INSERT INTO organisation.academy_progress (tenant_id, user_id, course_version_id, completed_lessons) VALUES ($1, $2, $3, $4)
        ON CONFLICT (tenant_id, user_id, course_version_id) DO UPDATE SET completed_lessons = EXCLUDED.completed_lessons, updated_at = now()
        RETURNING completed_lessons, started_at, completed_at`, [p.tenantId, p.userId, id, [...new Set(b.completed_lessons)]])).rows[0];
      return r;
    }));
  }

  @Post('academy/courses/:versionId/quiz')
  @HttpCode(200)
  async quiz(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('versionId') id: string, @Body() body: unknown) {
    uuidParam('versionId', id);
    const b = parseBody(Quiz, body);
    return envelope(req, await this.db.withContext(tenantCtx(p), async (c) => {
      const r = (await c.query('SELECT organisation.academy_submit_quiz($1, $2::jsonb) AS r', [id, JSON.stringify(b.answers)])).rows[0].r;
      await auditCustomer(c, req, p, { action: 'academy.quiz.submitted', objectType: 'course_version', objectId: id,
        details: { score_pct: r.score_pct, passed: r.passed, certificate_id: r.certificate_id ?? null } });
      return r;
    }));
  }

  @Get('academy/certificates')
  async certificates(@Req() req: Request, @CurrentPrincipal() p: Principal) {
    return envelope(req, await this.db.withContext(tenantCtx(p), async (c) => (await c.query(`SELECT x.id, x.course_version_id, v.title AS course_title, v.language,
        x.verification_code, x.holder_name, x.issued_at, x.revoked_at FROM organisation.academy_certificates x JOIN global.academy_course_versions v ON v.id = x.course_version_id
       WHERE x.user_id = $1 ORDER BY x.issued_at DESC`, [p.userId])).rows));
  }

  @Get('academy/certificates/:certificateId/pdf')
  async certificatePdf(@Req() req: Request, @Res() res: Response, @CurrentPrincipal() p: Principal, @Param('certificateId') id: string) {
    uuidParam('certificateId', id);
    const x = await this.db.withContext(tenantCtx(p), async (c) => (await c.query(`SELECT x.verification_code, x.holder_name, x.issued_at, x.revoked_at, v.title, v.language,
        a.score_pct, t.legal_name FROM organisation.academy_certificates x JOIN global.academy_course_versions v ON v.id = x.course_version_id
        JOIN organisation.academy_attempts a ON a.id = x.attempt_id JOIN organisation.tenants t ON t.id = x.tenant_id WHERE x.id = $1 AND x.user_id = $2`, [id, p.userId])).rows[0]
      ?? null).then(async (row) => {
      if (row) await this.db.withContext(tenantCtx(p), (c) => auditCustomer(c, req, p, { action: 'academy.certificate.downloaded', objectType: 'certificate', objectId: id }));
      return row;
    });
    if (!x) throw Problems.notFound();
    sendPdf(res, certificatePdf({ language: x.language, holder_name: x.holder_name, course_title: x.title, track: 'customer', issued_at: new Date(x.issued_at).toISOString(),
      verification_code: x.verification_code, score_pct: x.score_pct, revoked: x.revoked_at !== null, organisation: x.legal_name }), `${x.verification_code}.pdf`);
  }

  /**
   * Anyone holding a certificate's code may check it (an employer, a
   * customer): the code is the credential. The answer is the course, the
   * holder's name and the dates, or 404.
   */
  @Get('academy/certificate-verification/:token')
  @Credential('certificate_code')
  async verify(@Req() req: Request, @Param('token') code: string) {
    // An unknown or malformed code answers 404 like any other secret address: nothing says whether a certificate exists.
    if (!/^THY-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/i.test(code.trim())) throw Problems.notFound();
    const r = (await this.db.transaction((c) => c.query('SELECT * FROM global.verify_certificate($1)', [code]))).rows[0];
    if (!r) throw Problems.notFound();
    return envelope(req, { valid: r.valid, course_title: r.course_title, course_language: r.course_language, course_version: r.course_version, holder_name: r.holder_name,
      issued_at: r.issued_at, revoked_at: r.revoked_at, track: r.track });
  }
}

const MINOR = ['amount_minor', 'tax_minor', 'total_minor', 'credited_minor', 'collected_minor', 'balance_minor', 'days_overdue'];
function minorNums<T extends Record<string, any>>(r: T): T {
  const o: Record<string, any> = { ...r };
  for (const k of MINOR) if (k in o && o[k] !== null) o[k] = Number(o[k]);
  return o as T;
}
