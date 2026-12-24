import { Body, Controller, Get, Param, Post, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { CurrentStaff, Staff } from '../auth/decorators';
import type { StaffPrincipal } from '../auth/staff';
import { StaffDbService } from '../db/staff-db.service';
import { auditStaff } from '../global/staff-actions';
import { envelope } from '../http/envelope';
import { isUuid } from '../http/pagination';
import { Problems } from '../http/problem';
import { parseBody } from '../http/validation';
import { explainHealth, type Health } from './health';
import { reviewDoc, reviewPeriod, sendPdf } from './success.controller';
import { businessReviewPdf, invoicePdf, pilotReportPdf } from './success-pdf';

/**
 * Customer success in the staff console (M22, workstream E; review items
 * 231, 236, 237, 240): each customer's health score with every component
 * explained, renewal and expansion insights, the pilot review report, a
 * customer's business review, and the invoicing configuration of each
 * country (recorded as a draft, approved by another person naming counsel
 * and an accountant). Commercial administration only; every read of a
 * customer's figures is audited.
 */
const uuidParam = (field: string, v: string) => { if (!isUuid(v)) throw Problems.validation([{ field: `/${field}`, message: 'must be a UUID' }]); };
const text = (max: number) => z.string().trim().min(2).max(max);
const TaxRule = z.strictObject({ code: z.string().regex(/^[a-z][a-z0-9_]{1,30}$/), label: text(100), rate_pct: z.number().min(0).max(100),
  applies_to: z.array(z.string().regex(/^[a-z][a-z_]{1,40}$/)).min(1).max(20) });
const ConfigCreate = z.strictObject({
  country_code: z.string().regex(/^[A-Z]{2}$/), national_environment_id: z.guid().nullable().optional(),
  legal_entity: z.strictObject({ name: text(300), address: text(500).optional(), registration_number: text(100).optional() }),
  tax_identifiers: z.array(z.strictObject({ scheme: text(40), value: text(100) })).max(10).default([]),
  tax_rules: z.array(TaxRule).max(10).default([]),
  invoice_language: z.string().regex(/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/),
  invoice_wording: z.strictObject({ title: text(100).optional(), lines: z.array(text(500)).max(10).optional() }).default({}),
  contract_language: z.string().regex(/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/).nullable().optional(),
  contract_wording: z.strictObject({ clauses: z.array(text(2000)).max(20).optional() }).default({}),
  currencies: z.array(z.string().regex(/^[A-Z]{3}$/)).min(1).max(5),
  number_prefix: z.string().regex(/^[A-Z][A-Z0-9-]{0,15}$/), number_padding: z.number().int().min(4).max(10).default(6),
  confirmation_note: z.string().trim().min(5).max(1000).nullable().optional(),
});
const ConfigApproval = z.strictObject({ counsel_confirmed_by: text(200), accountant_confirmed_by: text(200) });
const CONFIG = `id, country_code, national_environment_id, version, status, legal_entity, tax_identifiers, tax_rules, invoice_language, invoice_wording, contract_language,
  contract_wording, currencies, number_prefix, number_padding, next_number, confirmation_note, counsel_confirmed_by, accountant_confirmed_by, recorded_by, created_at,
  approved_by, approved_at, retired_at`;
const numCfg = (r: Record<string, any>) => ({ ...r, next_number: Number(r.next_number), currencies: (r.currencies as string[]).map((c) => c.trim()) });

@Controller('api/v1/global')
export class SuccessStaffController {
  constructor(private readonly db: StaffDbService) {}

  // ---------------------------------------------------------------- health and insights
  @Get('renewal-insights')
  @Staff('commercial_admin')
  async insights(@Req() req: Request, @CurrentStaff() s: StaffPrincipal) {
    return envelope(req, await this.db.tx(s, async (c) => {
      const rows = (await c.query('SELECT * FROM commercial.renewal_insights()')).rows.map((r) => ({ ...r,
        users_used: num(r.users_used), users_limit: num(r.users_limit), accounts_used: num(r.accounts_used), accounts_limit: num(r.accounts_limit),
        health_score: num(r.health_score),
        // Expansion signals, from the records only: a limit at its alert threshold or reached.
        expansion_signal: (r.limits_at_alert ?? 0) > 0 || (r.limits_reached ?? 0) > 0,
        renewal_due: r.days_to_end !== null && r.days_to_end <= 90 }));
      await auditStaff(c, req, s, { action: 'commercial.renewal_insights.read', objectType: 'platform', objectId: null, details: { customers: rows.length } });
      return rows;
    }));
  }

  @Get('tenants/:tenantId/health')
  @Staff('commercial_admin')
  async health(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('tenantId') id: string) {
    uuidParam('tenantId', id);
    return envelope(req, await this.db.tx(s, async (c) => {
      if (!(await c.query('SELECT 1 FROM organisation.tenants WHERE id = $1', [id])).rowCount) throw Problems.notFound();
      const h = (await c.query('SELECT commercial.customer_health($1) AS h', [id])).rows[0].h as Health;
      await auditStaff(c, req, s, { action: 'commercial.customer_health.read', objectType: 'tenant', objectId: id, details: { score: h.score, band: h.band } });
      return explainHealth(h);
    }));
  }

  // ---------------------------------------------------------------- pilot review report
  @Get('pilots/:pilotId/report')
  @Staff('commercial_admin')
  async pilotReport(@Req() req: Request, @Res() res: Response, @CurrentStaff() s: StaffPrincipal, @Param('pilotId') id: string, @Query('language') language?: string) {
    uuidParam('pilotId', id);
    const pdf = await this.db.tx(s, async (c) => {
      const p = (await c.query(`SELECT p.*, to_char(p.period_start, 'YYYY-MM-DD') AS ps, to_char(p.period_end, 'YYYY-MM-DD') AS pe, t.legal_name
        FROM commercial.pilots p JOIN organisation.tenants t ON t.id = p.tenant_id WHERE p.id = $1`, [id])).rows[0];
      if (!p) throw Problems.notFound();
      const criteria = (await c.query(`SELECT criterion, measure, target, metric, owner_party, owner_name, to_char(due_on, 'YYYY-MM-DD') AS due_on, measured_result, measured_from, met
        FROM commercial.pilot_criteria WHERE pilot_id = $1 ORDER BY created_at, criterion`, [id])).rows;
      await auditStaff(c, req, s, { action: 'commercial.pilot.report_generated', objectType: 'pilot', objectId: id });
      return pilotReportPdf({ language: language ?? 'en', customer: p.legal_name, use_cases: p.use_cases, modules: p.modules, period_start: p.ps, period_end: p.pe,
        status: p.status, evaluator: p.evaluator, independent_evaluation: p.independent_evaluation, result: p.result, evaluation_summary: p.evaluation_summary,
        generated_at: new Date().toISOString(), criteria });
    });
    sendPdf(res, pdf, `pilot-review-${id.slice(0, 8)}.pdf`);
  }

  // ---------------------------------------------------------------- business review of a customer
  @Get('tenants/:tenantId/business-review')
  @Staff('commercial_admin')
  async review(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('tenantId') id: string, @Query('from') from?: string, @Query('to') to?: string) {
    uuidParam('tenantId', id);
    const period = reviewPeriod({ from, to });
    return envelope(req, await this.db.tx(s, async (c) => {
      if (!(await c.query('SELECT 1 FROM organisation.tenants WHERE id = $1', [id])).rowCount) throw Problems.notFound();
      const r = (await c.query('SELECT commercial.business_review($1, $2::date, $3::date) AS r', [id, period.from, period.to])).rows[0].r;
      await auditStaff(c, req, s, { action: 'commercial.business_review.read', objectType: 'tenant', objectId: id, details: period });
      return r;
    }));
  }

  @Get('tenants/:tenantId/business-review/pdf')
  @Staff('commercial_admin')
  async reviewPdf(@Req() req: Request, @Res() res: Response, @CurrentStaff() s: StaffPrincipal, @Param('tenantId') id: string, @Query('from') from?: string,
                  @Query('to') to?: string, @Query('language') language?: string) {
    uuidParam('tenantId', id);
    const period = reviewPeriod({ from, to });
    const pdf = await this.db.tx(s, async (c) => {
      const t = (await c.query('SELECT legal_name FROM organisation.tenants WHERE id = $1', [id])).rows[0];
      if (!t) throw Problems.notFound();
      const r = (await c.query('SELECT commercial.business_review($1, $2::date, $3::date) AS r', [id, period.from, period.to])).rows[0].r;
      await auditStaff(c, req, s, { action: 'commercial.business_review.generated', objectType: 'tenant', objectId: id, details: period });
      return businessReviewPdf(reviewDoc(r, t.legal_name, language ?? 'en'));
    });
    sendPdf(res, pdf, `business-review-${period.from}-${period.to}.pdf`);
  }

  // ---------------------------------------------------------------- invoices per country
  @Get('invoice-country-configs')
  @Staff('commercial_admin')
  async configs(@Req() req: Request, @CurrentStaff() s: StaffPrincipal) {
    return envelope(req, await this.db.tx(s, async (c) =>
      (await c.query(`SELECT ${CONFIG} FROM global.invoice_country_configs ORDER BY country_code, national_environment_id NULLS FIRST, version DESC`)).rows.map(numCfg)));
  }

  @Post('invoice-country-configs')
  @Staff('commercial_admin')
  async recordConfig(@Req() req: Request, @Res({ passthrough: true }) res: Response, @CurrentStaff() s: StaffPrincipal, @Body() body: unknown) {
    const b = parseBody(ConfigCreate, body);
    const row = await this.db.tx(s, async (c) => {
      const v = (await c.query(`SELECT COALESCE(max(version), 0) + 1 AS v FROM global.invoice_country_configs WHERE country_code = $1
        AND national_environment_id IS NOT DISTINCT FROM $2`, [b.country_code, b.national_environment_id ?? null])).rows[0].v as number;
      const r = (await c.query(`INSERT INTO global.invoice_country_configs (country_code, national_environment_id, version, legal_entity, tax_identifiers, tax_rules,
          invoice_language, invoice_wording, contract_language, contract_wording, currencies, number_prefix, number_padding, confirmation_note)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) RETURNING ${CONFIG}`,
        [b.country_code, b.national_environment_id ?? null, v, b.legal_entity, JSON.stringify(b.tax_identifiers), JSON.stringify(b.tax_rules), b.invoice_language,
          b.invoice_wording, b.contract_language ?? null, b.contract_wording, b.currencies, b.number_prefix, b.number_padding, b.confirmation_note ?? null])).rows[0];
      await auditStaff(c, req, s, { action: 'billing.country_config.recorded', objectType: 'invoice_country_config', objectId: r.id,
        details: { country_code: b.country_code, version: v, currencies: b.currencies, tax_rules: b.tax_rules.map((x) => ({ code: x.code, rate_pct: x.rate_pct })) } });
      return numCfg(r);
    });
    res.status(201);
    return envelope(req, row);
  }

  @Post('invoice-country-configs/:configId/approval')
  @Staff('commercial_admin')
  async approveConfig(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('configId') id: string, @Body() body: unknown) {
    uuidParam('configId', id);
    const b = parseBody(ConfigApproval, body);
    return envelope(req, await this.db.tx(s, async (c) => {
      const r = (await c.query(`UPDATE global.invoice_country_configs SET status = 'approved', counsel_confirmed_by = $2, accountant_confirmed_by = $3
        WHERE id = $1 AND status = 'draft' RETURNING ${CONFIG}`, [id, b.counsel_confirmed_by, b.accountant_confirmed_by])).rows[0];
      if (!r) throw Problems.notFound();
      await auditStaff(c, req, s, { action: 'billing.country_config.approved', objectType: 'invoice_country_config', objectId: id,
        details: { country_code: r.country_code, version: r.version, counsel_confirmed_by: b.counsel_confirmed_by, accountant_confirmed_by: b.accountant_confirmed_by },
        event: { type: 'billing.country_config.approved', aggregateId: id, payload: { country_code: r.country_code, version: r.version } } });
      return numCfg(r);
    }));
  }

  @Get('invoices/:invoiceId/pdf')
  @Staff('commercial_admin')
  async invoicePdf(@Req() req: Request, @Res() res: Response, @CurrentStaff() s: StaffPrincipal, @Param('invoiceId') id: string) {
    uuidParam('invoiceId', id);
    const out = await this.db.tx(s, async (c) => {
      const i = (await c.query(`SELECT b.*, to_char(b.due_at, 'YYYY-MM-DD') AS due, i.tax_lines, i.localisation, t.legal_name
        FROM billing.invoice_balances b JOIN billing.invoices i ON i.id = b.id JOIN organisation.tenants t ON t.id = b.tenant_id WHERE b.id = $1 AND b.status <> 'draft'`, [id])).rows[0];
      if (!i) throw Problems.notFound();
      const pays = (await c.query(`SELECT to_char(received_at, 'YYYY-MM-DD') AS received_on, amount_minor, reference FROM billing.payments WHERE invoice_id = $1 ORDER BY received_at`, [id])).rows;
      await auditStaff(c, req, s, { action: 'billing.invoice.pdf_generated', objectType: 'invoice', objectId: id });
      return { n: i.invoice_number as string, pdf: invoicePdf({ language: i.localisation?.language ?? null, invoice_number: i.invoice_number, invoice_type: i.invoice_type,
        issued_at: i.issued_at ? new Date(i.issued_at).toISOString() : null, due_at: i.due, currency: i.currency, amount_minor: Number(i.amount_minor),
        tax_minor: Number(i.tax_minor), total_minor: Number(i.total_minor), paid_minor: Number(i.collected_minor), credited_minor: Number(i.credited_minor),
        balance_minor: Number(i.balance_minor), customer: i.legal_name, localisation: i.localisation, tax_lines: i.tax_lines ?? [],
        payments: pays.map((x) => ({ ...x, amount_minor: Number(x.amount_minor) })) }) };
    });
    sendPdf(res, out.pdf, `${out.n}.pdf`);
  }
}

const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
