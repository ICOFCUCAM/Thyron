import { Body, Controller, Delete, Get, HttpCode, Inject, Optional, Param, Patch, Post, Put, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { CurrentStaff, Staff } from '../auth/decorators';
import type { StaffPrincipal } from '../auth/staff';
import { computeMetrics, currencyExposure, scenarioOutputs, type MetricsInput } from '../commercial/finance';
import { StaffDbService } from '../db/staff-db.service';
import { envelope } from '../http/envelope';
import { isUuid, pageOf, parsePage } from '../http/pagination';
import { ApiProblem, Problems } from '../http/problem';
import { parseBody } from '../http/validation';
import { METRICS as METRICS_REGISTRY, type MetricsRegistry } from '../metrics/registry';
import { invoiceFailureReason } from '../success/invoice-failures';
import { auditStaff } from './staff-actions';

const reason = z.string().trim().min(5).max(500);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'must be YYYY-MM-DD');
const currency = z.string().regex(/^[A-Z]{3}$/, 'must be an ISO 4217 code');
const minor = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const text = (max: number) => z.string().trim().min(2).max(max);
const code = z.string().regex(/^[a-z][a-z0-9_]{1,60}$/);

const CATEGORIES = ['subscription_licence', 'perpetual_licence', 'maintenance', 'module', 'implementation', 'managed_service', 'infrastructure', 'training'] as const;
const RECOGNITION = ['ratable', 'on_acceptance', 'on_milestone_acceptance', 'as_delivered'] as const;
const SECTIONS = ['licence', 'module', 'implementation', 'managed_service', 'sovereign'] as const;
const SERVICE_LINES = ['technical_platform_operations', 'extended_hours_support', 'platform_operations_24x7', 'public_source_intelligence_operations',
  'digital_incident_management_support', 'national_managed_operations'] as const;
const COST_CATEGORIES = ['staff', 'subcontractor', 'infrastructure', 'third_party', 'ai_and_data_providers', 'travel', 'other'] as const;
const METRICS = ['institutional_users', 'connected_accounts', 'storage_gb', 'ai_tokens', 'api_requests', 'images_generated', 'video_minutes', 'monitoring_items',
  'publishing_operations', 'private_infrastructure_hours'] as const;

const CatalogueCopy = z.strictObject({ from_version_id: z.guid(), effective_from: date, reason });
const Publish = z.strictObject({ reason });
const ItemCreate = z.strictObject({ section: z.enum(SECTIONS), code, name: text(200), edition: z.string().max(40).nullable().optional(),
  module_code: code.nullable().optional(), pricing_basis: z.enum(['annual', 'project']), pricing_method: z.enum(['band', 'negotiated', 'custom']),
  notes: z.string().trim().max(1000).nullable().optional(), sort_order: z.number().int().min(0).max(32000).default(0) });
const ItemUpdate = z.strictObject({ name: text(200).optional(), notes: z.string().trim().max(1000).nullable().optional(), sort_order: z.number().int().min(0).max(32000).optional(),
  pricing_method: z.enum(['band', 'negotiated', 'custom']).optional() });
const Band = z.strictObject({ min_minor: minor, max_minor: minor, open_ended: z.boolean().default(false) })
  .refine((b) => b.max_minor >= b.min_minor, { message: 'max_minor is at least min_minor', path: ['max_minor'] });

const Settings = z.strictObject({ reporting_currency: currency.nullable().optional(), invoice_prefix: z.string().regex(/^[A-Z][A-Z0-9]{0,9}$/).optional(),
  credit_note_prefix: z.string().regex(/^[A-Z][A-Z0-9]{0,9}$/).optional(), reason });
const StreamUpdate = z.strictObject({ recognition: z.enum(RECOGNITION), review_note: text(500), reason });
const RateCreate = z.strictObject({ base_currency: currency, quote_currency: currency, rate: z.number().positive().max(1e9), effective_on: date, source: text(200) })
  .refine((r) => r.base_currency !== r.quote_currency, { message: 'differs from base_currency', path: ['quote_currency'] });

const LineFields = {
  description: text(500), currency, amount_minor: minor, service_start: date.nullable().optional(), service_end: date.nullable().optional(),
  licence_id: z.guid().nullable().optional(), module_code: code.nullable().optional(), maintenance_period_id: z.guid().nullable().optional(),
  base_line_id: z.guid().nullable().optional(), project_id: z.guid().nullable().optional(), managed_service_id: z.guid().nullable().optional(),
  catalogue_item_id: z.guid().nullable().optional(), equivalent_annual_subscription_minor: minor.nullable().optional(), recognition: z.enum(RECOGNITION).optional(),
  guidance_justification: z.string().trim().min(10).max(2000).nullable().optional(), amendment_id: z.guid().nullable().optional(), delivered_on: date.nullable().optional(),
};
const LineCreate = z.strictObject({ category: z.enum(CATEGORIES), line_no: z.number().int().min(1).max(999).optional(), ...LineFields });
const LineUpdate = z.strictObject({ ...Object.fromEntries(Object.entries(LineFields).map(([k, v]) => [k, v.optional()])) as { [K in keyof typeof LineFields]: z.ZodOptional<(typeof LineFields)[K]> },
  status: z.enum(['active', 'cancelled']).optional(), reason });

const ProjectCreate = z.strictObject({ name: text(200), scope: z.string().trim().min(5).max(4000), deliverables: z.array(text(500)).min(1).max(100),
  dependencies: z.string().trim().max(4000).nullable().optional(),
  responsibilities: z.array(z.strictObject({ party: text(200), responsibility: text(1000) })).max(100).default([]), change_control: z.string().trim().min(5).max(2000), warranty_months: z.number().int().min(0).max(60).default(3),
  budget_minor: minor.nullable().optional(), currency, starts_on: date.nullable().optional(), ends_on: date.nullable().optional() });
const ProjectUpdate = z.strictObject({ status: z.enum(['planned', 'in_progress', 'accepted', 'closed', 'cancelled']).optional(), accepted_on: date.nullable().optional(),
  ends_on: date.nullable().optional(), budget_minor: minor.nullable().optional(), scope: text(4000).optional(), reason });
const ServiceCreate = z.strictObject({ service_line: z.enum(SERVICE_LINES), coverage_hours: z.enum(['business_hours', 'extended_hours', 'continuous']),
  staffing_fte: z.number().positive().max(9999), incident_volume_cap: z.number().int().min(0), service_levels: text(4000),
  staffing_budget_minor: minor.nullable().optional(), currency, service_start: date, service_end: date });
const ServiceUpdate = z.strictObject({ status: z.enum(['planned', 'active', 'ended', 'cancelled']).optional(), staffing_fte: z.number().positive().max(9999).optional(),
  incident_volume_cap: z.number().int().min(0).optional(), service_levels: text(4000).optional(), reason });
const CostCreate = z.strictObject({ project_id: z.guid().nullable().optional(), managed_service_id: z.guid().nullable().optional(), category: z.enum(COST_CATEGORIES),
  description: text(500), amount_minor: minor, currency, incurred_on: date });

const InvoiceCreate = z.strictObject({ contract_id: z.guid(), value_line_id: z.guid().nullable().optional(), milestone_id: z.guid().nullable().optional(),
  licence_id: z.guid().nullable().optional(), invoice_type: z.string().regex(/^[a-z_]{3,40}$/).optional(), amount_minor: minor.refine((v) => v > 0, 'is positive'),
  tax_minor: minor.default(0), currency, due_at: date, description: z.string().trim().max(500).nullable().optional() });
const PaymentCreate = z.strictObject({ amount_minor: minor.refine((v) => v > 0, 'is positive'), currency, received_at: z.iso.datetime({ offset: true }).optional(),
  reference: z.string().trim().min(1).max(200).optional() });
const CreditCreate = z.strictObject({ amount_minor: minor.refine((v) => v > 0, 'is positive'), currency, reason });
const Void = z.strictObject({ reason });
const Recognise = z.strictObject({ recognised_on: date.optional() });

const YearUpdate = z.strictObject({ recurring_licensing_minor: minor.optional(), implementation_minor: minor.optional(), managed_operations_minor: minor.optional(),
  unallocated_revenue_minor: minor.optional(), gross_margin_pct: z.number().min(-100).max(100).nullable().optional(),
  operating_expenses_minor: minor.nullable().optional(), reason });

const PilotCreate = z.strictObject({ contract_id: z.guid(), use_cases: z.array(text(300)).min(1).max(20), data_access_limits: text(2000), modules: z.array(code).max(20).default([]),
  period_start: date, period_end: date, evaluator: text(200).nullable().optional(), independent_evaluation: z.boolean().default(false),
  procurement_route: z.string().trim().min(5).max(1000), no_commitment_statement: z.string().trim().min(10).max(500) });
const PilotUpdate = z.strictObject({ status: z.enum(['planned', 'running', 'evaluating', 'concluded']).optional(), evaluation_summary: z.string().trim().min(5).max(4000).optional(),
  result: z.enum(['met', 'partially_met', 'not_met']).optional(), decision: z.enum(['convert', 'extend', 'end']).optional(),
  decision_reason: z.string().trim().min(5).max(1000).optional(), successor_contract_id: z.guid().nullable().optional(), period_end: date.optional(), reason });
// M22 (review item 231): a criterion may name a success metric with a numeric target, measured from the customer's records; its owner and due date.
const CriterionCreate = z.strictObject({ criterion: text(300), measure: text(500), target: z.string().trim().min(1).max(200),
  metric: z.string().regex(/^[a-z][a-z0-9_]{2,60}$/).nullable().optional(), target_value: z.number().min(0).max(1e12).nullable().optional(),
  owner_party: z.enum(['customer', 'thyron']).nullable().optional(), owner_name: text(200).nullable().optional(), due_on: date.nullable().optional() })
  .refine((b) => !b.metric || (b.target_value !== null && b.target_value !== undefined), { message: 'is required with a metric', path: ['target_value'] })
  .refine((b) => (b.owner_party ?? null) === null ? (b.owner_name ?? null) === null : (b.owner_name ?? null) !== null, { message: 'goes with owner_party', path: ['owner_name'] });
const CRITERION = `id, criterion, measure, target, metric, target_value, owner_party, owner_name, to_char(due_on, 'YYYY-MM-DD') AS due_on, measured_result, measured_value,
  measured_from, met, measured_at`;
const critNums = (r: Record<string, any>): Record<string, any> => ({ ...r, target_value: r.target_value === null || r.target_value === undefined ? null : Number(r.target_value),
  measured_value: r.measured_value === null || r.measured_value === undefined ? null : Number(r.measured_value) });
const CriterionUpdate = z.strictObject({ measured_result: z.string().trim().min(1).max(500), met: z.boolean() });
const LimitPut = z.strictObject({ period: z.enum(['instant', 'day', 'month', 'year']), contracted_limit: z.number().nonnegative(), alert_threshold_pct: z.number().int().min(1).max(100).default(80),
  hard_limit: z.boolean().default(true), reason });

function uuidParam(field: string, v: string) {
  if (!isUuid(v)) throw Problems.validation([{ field, message: 'must be a UUID' }]);
  return v;
}

/** bigint and numeric columns leave node-postgres as strings; amounts here fit a double exactly. */
const NUMERIC = /(_minor|_pct|^rate|^quantity|^used|^contracted_limit|^staffing_fte|_share)$/;
function nums<T extends Record<string, unknown>>(r: T): T {
  const o: Record<string, unknown> = { ...r };
  for (const [k, v] of Object.entries(o)) if (typeof v === 'string' && NUMERIC.test(k) && /^-?\d+(\.\d+)?$/.test(v)) o[k] = Number(v);
  return o as T;
}

const d = (col: string, as = col.replace(/^\w+\./, '')) => `to_char(${col}, 'YYYY-MM-DD') AS ${as}`;
const VERSION = `id, version_no, status, ${d('effective_from')}, ${d('effective_to')}, basis_note, created_by, created_at, published_by, published_at`;
const ITEM = 'id, version_id, section, code, name, edition, module_code, pricing_basis, pricing_method, notes, sort_order';
const LINE = `id, tenant_id, contract_id, line_no, category, description, currency, amount_minor, ${d('service_start')}, ${d('service_end')}, licence_id, module_code,
  maintenance_period_id, base_line_id, project_id, managed_service_id, catalogue_item_id, equivalent_annual_subscription_minor, recognition, guidance_warnings,
  guidance_justification, amendment_id, ${d('delivered_on')}, status, created_by, created_at`;
const PROJECT = `id, tenant_id, contract_id, name, scope, deliverables, dependencies, responsibilities, change_control, warranty_months, budget_minor, currency,
  ${d('starts_on')}, ${d('ends_on')}, ${d('accepted_on')}, status, created_by, created_at`;
const SERVICE = `id, tenant_id, contract_id, service_line, coverage_hours, staffing_fte, incident_volume_cap, service_levels, staffing_budget_minor, currency,
  ${d('service_start')}, ${d('service_end')}, status, created_by, created_at`;
const COST = `id, tenant_id, contract_id, project_id, managed_service_id, category, description, amount_minor, currency, ${d('incurred_on')}, recorded_by, recorded_at`;
const INVOICE = `id, tenant_id, contract_id, value_line_id, milestone_id, invoice_number, invoice_type, currency, amount_minor, tax_minor, total_minor, credited_minor,
  collected_minor, balance_minor, issued_at, ${d('due_at')}, status, standing, days_overdue`;
const SCHEDULE = `id, contract_id, value_line_id, seq, ${d('period_start')}, ${d('period_end')}, amount_minor, currency, condition, milestone_id, status, ${d('recognised_on')}, recognised_by`;
const PILOT = `id, tenant_id, contract_id, use_cases, data_access_limits, modules, ${d('period_start')}, ${d('period_end')}, evaluator, independent_evaluation, procurement_route,
  no_commitment_statement, status, evaluation_summary, result, decision, decision_reason, decided_by, decided_at, successor_contract_id, created_by, created_at`;
const FINANCIALS = `contract_id, tenant_id, reference, status, contract_type, currency, ${d('term_start')}, ${d('term_end')}, stated_tcv_minor, contracted_minor, recognised_minor,
  invoiced_minor, collected_minor, outstanding_minor, backlog_minor, lines_outside_guidance`;
const LIMIT = 'id, tenant_id, licence_id, metric, period, contracted_limit, alert_threshold_pct, hard_limit';

async function update(c: PoolClient, table: string, key: string, id: string, b: Record<string, unknown>, allowed: string[], returning: string, extra: Record<string, unknown> = {}) {
  const set = { ...Object.fromEntries(allowed.filter((k) => b[k] !== undefined).map((k) => [k, b[k]])), ...extra };
  const cols = Object.keys(set);
  if (cols.length === 0) throw Problems.validation([{ field: '/', message: 'name at least one field to change' }]);
  const vals = cols.map((k) => (k === 'responsibilities' ? JSON.stringify(set[k]) : set[k]));
  const r = await c.query(`UPDATE ${table} SET ${cols.map((k, i) => `${k} = $${i + 2}`).join(', ')} WHERE ${key} = $1 RETURNING ${returning}`, [id, ...vals]);
  if (r.rowCount === 0) throw Problems.notFound();
  return { row: nums(r.rows[0]), cols };
}

function insert(table: string, row: Record<string, unknown>, returning: string) {
  const cols = Object.keys(row).filter((k) => row[k] !== undefined);
  return { sql: `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING ${returning}`,
    params: cols.map((k) => (k === 'responsibilities' ? JSON.stringify(row[k]) : row[k])) };
}

function today() { return new Date().toISOString().slice(0, 10); }
function asOf(q: Record<string, unknown>) {
  if (q.as_of === undefined) return today();
  const v = String(q.as_of);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(v))) throw Problems.validation([{ field: '/as_of', message: 'must be YYYY-MM-DD' }]);
  return v;
}

/**
 * Money for THYRON's commercial administrators (specification 11 §5–§8,
 * §11–§14; migration 0036): the price catalogue (THYRON's opening proposals,
 * never shown to customers or the public), a contract's value lines with the
 * §4.2 pricing guidance, implementation projects, managed services and their
 * costs, invoices, payments, credit notes, revenue recognition, the financial
 * metrics and the scenario model, pilots, and the usage limits of a licence.
 * Contracted, recognised, invoiced and collected are kept apart (§13).
 */
@Controller('api/v1/global')
export class FinanceController {
  constructor(private readonly db: StaffDbService, @Optional() @Inject(METRICS_REGISTRY) private readonly registry: MetricsRegistry | null = null) {}

  // ------------------------------------------------------------ price catalogue
  @Get('price-catalogue')
  @Staff('commercial_admin')
  async versions(@Req() req: Request, @CurrentStaff() s: StaffPrincipal) {
    return envelope(req, await this.db.tx(s, async (c) => (await c.query(`SELECT ${VERSION},
      (SELECT count(*)::int FROM commercial.price_catalogue_items i WHERE i.version_id = v.id) AS items,
      (v.status = 'published' AND v.effective_from <= current_date AND (v.effective_to IS NULL OR current_date < v.effective_to)) AS in_force
      FROM commercial.price_catalogue_versions v ORDER BY version_no DESC`)).rows));
  }

  @Get('price-catalogue/:versionId')
  @Staff('commercial_admin')
  async version(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('versionId') id: string) {
    uuidParam('versionId', id);
    return envelope(req, await this.db.tx(s, async (c) => this.versionOf(c, id)));
  }

  private async versionOf(c: PoolClient, id: string) {
    const v = (await c.query(`SELECT ${VERSION} FROM commercial.price_catalogue_versions WHERE id = $1`, [id])).rows[0];
    if (!v) throw Problems.notFound();
    const items = (await c.query(`SELECT ${ITEM}, COALESCE((SELECT json_agg(json_build_object('currency', b.currency, 'min_minor', b.min_minor, 'max_minor', b.max_minor,
        'open_ended', b.open_ended) ORDER BY b.currency) FROM commercial.price_bands b WHERE b.item_id = i.id), '[]') AS bands
      FROM commercial.price_catalogue_items i WHERE version_id = $1 ORDER BY section, sort_order, code`, [id])).rows;
    return { ...v, items };
  }

  /** A new draft version: a copy of an existing one, to be revised and then published. */
  @Post('price-catalogue')
  @Staff('commercial_admin')
  async copy(@Req() req: Request, @Res({ passthrough: true }) res: Response, @CurrentStaff() s: StaffPrincipal, @Body() body: unknown) {
    const b = parseBody(CatalogueCopy, body);
    const out = await this.db.tx(s, async (c) => {
      const id = (await c.query('SELECT commercial.copy_price_catalogue($1, $2, $3) AS id', [b.from_version_id, b.effective_from, s.operatorId])).rows[0].id as string;
      await auditStaff(c, req, s, { action: 'commercial.price_catalogue.drafted', objectType: 'price_catalogue_version', objectId: id, reason: b.reason,
        details: { from_version_id: b.from_version_id, effective_from: b.effective_from } });
      return this.versionOf(c, id);
    });
    res.status(201).setHeader('Location', `/api/v1/global/price-catalogue/${out.id}`);
    return envelope(req, out);
  }

  /** Publishes a draft; the version in force until then ends the day the new one starts. */
  @Post('price-catalogue/:versionId/publish')
  @Staff('commercial_admin')
  @HttpCode(200)
  async publish(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('versionId') id: string, @Body() body: unknown) {
    uuidParam('versionId', id);
    const b = parseBody(Publish, body);
    return envelope(req, await this.db.tx(s, async (c) => {
      await c.query('SELECT commercial.publish_price_catalogue($1, $2)', [id, s.operatorId]);
      const v = await this.versionOf(c, id);
      await auditStaff(c, req, s, { action: 'commercial.price_catalogue.published', objectType: 'price_catalogue_version', objectId: id, reason: b.reason,
        details: { version_no: v.version_no, effective_from: v.effective_from } });
      return v;
    }));
  }

  @Post('price-catalogue/:versionId/items')
  @Staff('commercial_admin')
  async addItem(@Req() req: Request, @Res({ passthrough: true }) res: Response, @CurrentStaff() s: StaffPrincipal, @Param('versionId') id: string, @Body() body: unknown) {
    uuidParam('versionId', id);
    const b = parseBody(ItemCreate, body);
    const row = await this.db.tx(s, async (c) => {
      const q = insert('commercial.price_catalogue_items', { version_id: id, ...b }, ITEM);
      const r = (await c.query(q.sql, q.params)).rows[0];
      await auditStaff(c, req, s, { action: 'commercial.price_catalogue.item_added', objectType: 'price_catalogue_item', objectId: r.id, details: { version_id: id, code: b.code } });
      return { ...r, bands: [] };
    });
    res.status(201);
    return envelope(req, row);
  }

  @Patch('price-catalogue-items/:itemId')
  @Staff('commercial_admin')
  async updateItem(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('itemId') id: string, @Body() body: unknown) {
    uuidParam('itemId', id);
    const b = parseBody(ItemUpdate, body);
    return envelope(req, await this.db.tx(s, async (c) => {
      const { row, cols } = await update(c, 'commercial.price_catalogue_items', 'id', id, b, ['name', 'notes', 'sort_order', 'pricing_method'], ITEM);
      await auditStaff(c, req, s, { action: 'commercial.price_catalogue.item_changed', objectType: 'price_catalogue_item', objectId: id, details: { fields: cols } });
      return row;
    }));
  }

  /** Sets an item's price band in one currency (a draft's only). */
  @Put('price-catalogue-items/:itemId/bands/:currency')
  @Staff('commercial_admin')
  async putBand(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('itemId') id: string, @Param('currency') cur: string, @Body() body: unknown) {
    uuidParam('itemId', id);
    if (!/^[A-Z]{3}$/.test(cur)) throw Problems.validation([{ field: 'currency', message: 'must be an ISO 4217 code' }]);
    const b = parseBody(Band, body);
    return envelope(req, nums(await this.db.tx(s, async (c) => {
      const r = (await c.query(`INSERT INTO commercial.price_bands (item_id, currency, min_minor, max_minor, open_ended) VALUES ($1, $2, $3, $4, $5)
        ON CONFLICT (item_id, currency) DO UPDATE SET min_minor = EXCLUDED.min_minor, max_minor = EXCLUDED.max_minor, open_ended = EXCLUDED.open_ended
        RETURNING item_id, currency, min_minor, max_minor, open_ended`, [id, cur, b.min_minor, b.max_minor, b.open_ended])).rows[0];
      await auditStaff(c, req, s, { action: 'commercial.price_catalogue.band_set', objectType: 'price_catalogue_item', objectId: id, details: { currency: cur, ...b } });
      return r;
    })));
  }

  @Delete('price-catalogue-items/:itemId/bands/:currency')
  @Staff('commercial_admin')
  @HttpCode(204)
  async deleteBand(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('itemId') id: string, @Param('currency') cur: string) {
    uuidParam('itemId', id);
    await this.db.tx(s, async (c) => {
      const r = await c.query('DELETE FROM commercial.price_bands WHERE item_id = $1 AND currency = $2', [id, cur]);
      if (r.rowCount === 0) throw Problems.notFound();
      await auditStaff(c, req, s, { action: 'commercial.price_catalogue.band_removed', objectType: 'price_catalogue_item', objectId: id, details: { currency: cur } });
    });
  }

  // ------------------------------------------------------------ settings, recognition rules, rates
  @Get('finance/settings')
  @Staff('commercial_admin')
  async settings(@Req() req: Request, @CurrentStaff() s: StaffPrincipal) {
    return envelope(req, await this.db.tx(s, (c) => this.settingsOf(c)));
  }

  private async settingsOf(c: PoolClient) {
    const settings = (await c.query('SELECT reporting_currency, invoice_prefix, credit_note_prefix, updated_by, updated_at FROM commercial.finance_settings')).rows[0];
    const guidance = (await c.query('SELECT code, low, high, note FROM commercial.pricing_guidance ORDER BY code')).rows.map((r) => ({ ...r, low: Number(r.low), high: Number(r.high) }));
    const streams = (await c.query('SELECT category, stream, classification, recurring, recognition, invoice_type, review_note, updated_at FROM commercial.revenue_streams ORDER BY category')).rows;
    return { ...settings, pricing_guidance: guidance, revenue_streams: streams };
  }

  /** The reporting currency is the deployment's choice; there is none until it is chosen. */
  @Put('finance/settings')
  @Staff('commercial_admin')
  async putSettings(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Body() body: unknown) {
    const b = parseBody(Settings, body);
    return envelope(req, await this.db.tx(s, async (c) => {
      const { cols } = await update(c, 'commercial.finance_settings', 'singleton', 'true', b, ['reporting_currency', 'invoice_prefix', 'credit_note_prefix'], 'singleton',
        { updated_by: s.operatorId, updated_at: new Date().toISOString() });
      await auditStaff(c, req, s, { action: 'commercial.finance_settings.changed', objectType: 'finance_settings', objectId: null, reason: b.reason,
        details: Object.fromEntries(cols.filter((k) => k !== 'updated_by' && k !== 'updated_at').map((k) => [k, (b as Record<string, unknown>)[k]])) });
      return this.settingsOf(c);
    }));
  }

  /** Changes a category's recognition rule (for lines added afterwards); needs the accountant's review note. */
  @Patch('finance/revenue-streams/:category')
  @Staff('commercial_admin')
  async putStream(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('category') category: string, @Body() body: unknown) {
    if (!(CATEGORIES as readonly string[]).includes(category)) throw Problems.notFound();
    const b = parseBody(StreamUpdate, body);
    return envelope(req, await this.db.tx(s, async (c) => {
      const { row } = await update(c, 'commercial.revenue_streams', 'category', category, b, ['recognition', 'review_note'],
        'category, stream, classification, recurring, recognition, invoice_type, review_note, updated_at', { updated_by: s.operatorId, updated_at: new Date().toISOString() });
      await auditStaff(c, req, s, { action: 'commercial.revenue_stream.changed', objectType: 'revenue_stream', objectId: null, reason: b.reason,
        details: { category, recognition: b.recognition } });
      return row;
    }));
  }

  @Get('finance/exchange-rates')
  @Staff('commercial_admin')
  async rates(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Query() q: Record<string, unknown>) {
    const { limit, after } = parsePage(q);
    const rows = await this.db.tx(s, async (c) => (await c.query(`SELECT id, base_currency, quote_currency, rate, ${d('effective_on')}, source, recorded_by, recorded_at
      FROM commercial.exchange_rates WHERE ($1::uuid IS NULL OR id > $1) ORDER BY id LIMIT $2`, [after, limit + 1])).rows.map(nums));
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.id);
    return envelope(req, page, { nextCursor });
  }

  @Post('finance/exchange-rates')
  @Staff('commercial_admin')
  async addRate(@Req() req: Request, @Res({ passthrough: true }) res: Response, @CurrentStaff() s: StaffPrincipal, @Body() body: unknown) {
    const b = parseBody(RateCreate, body);
    const row = await this.db.tx(s, async (c) => {
      const q = insert('commercial.exchange_rates', { ...b, recorded_by: s.operatorId }, `id, base_currency, quote_currency, rate, ${d('effective_on')}, source, recorded_by, recorded_at`);
      const r = nums((await c.query(q.sql, q.params)).rows[0]);
      await auditStaff(c, req, s, { action: 'commercial.exchange_rate.recorded', objectType: 'exchange_rate', objectId: r.id, details: b });
      return r;
    });
    res.status(201);
    return envelope(req, row);
  }

  // ------------------------------------------------------------ value lines
  @Get('contracts/:contractId/value-lines')
  @Staff('commercial_admin')
  async lines(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('contractId') id: string) {
    uuidParam('contractId', id);
    return envelope(req, await this.db.tx(s, async (c) => {
      await this.contract(c, id);
      return (await c.query(`SELECT ${LINE} FROM commercial.contract_value_lines WHERE contract_id = $1 ORDER BY line_no`, [id])).rows.map(nums);
    }));
  }

  private async contract(c: PoolClient, id: string) {
    const k = (await c.query('SELECT id, tenant_id, status, currency FROM commercial.contracts WHERE id = $1', [id])).rows[0];
    if (!k) throw Problems.notFound();
    return k as { id: string; tenant_id: string; status: string; currency: string };
  }

  private async lineRow(c: PoolClient, contractId: string, b: z.infer<typeof LineCreate>) {
    const k = await this.contract(c, contractId);
    const rs = (await c.query('SELECT recognition FROM commercial.revenue_streams WHERE category = $1', [b.category])).rows[0];
    const lineNo = b.line_no ?? (await c.query('SELECT COALESCE(max(line_no), 0) + 1 AS n FROM commercial.contract_value_lines WHERE contract_id = $1', [contractId])).rows[0].n;
    return { tenant_id: k.tenant_id, contract_id: contractId, line_no: lineNo, ...b, recognition: b.recognition ?? rs.recognition };
  }

  /**
   * Adds a value line. A fee outside the §4.2 guidance (perpetual 3–5× the
   * annual subscription, maintenance 18–22% of the perpetual fee) or outside
   * the catalogue band is kept only with a recorded justification: the
   * refusal (`commercial.justification_required`) names the warnings.
   */
  @Post('contracts/:contractId/value-lines')
  @Staff('commercial_admin')
  async addLine(@Req() req: Request, @Res({ passthrough: true }) res: Response, @CurrentStaff() s: StaffPrincipal, @Param('contractId') id: string, @Body() body: unknown) {
    uuidParam('contractId', id);
    const b = parseBody(LineCreate, body);
    const row = await this.db.tx(s, async (c) => {
      const q = insert('commercial.contract_value_lines', { ...(await this.lineRow(c, id, b)), created_by: s.operatorId }, LINE);
      const r = nums((await c.query(q.sql, q.params)).rows[0]);
      await auditStaff(c, req, s, { action: 'commercial.value_line.added', objectType: 'contract_value_line', objectId: r.id,
        details: { contract_id: id, category: r.category, currency: r.currency, amount_minor: r.amount_minor, guidance_warnings: r.guidance_warnings,
          justification: r.guidance_justification, amendment_id: r.amendment_id },
        event: { type: 'commercial.value_line.added', aggregateId: r.id, payload: { contract_id: id, tenant_id: r.tenant_id, category: r.category } } });
      return r;
    });
    res.status(201);
    return envelope(req, row);
  }

  /** The warnings a line would carry, without saving it. */
  @Post('contracts/:contractId/value-lines/check')
  @Staff('commercial_admin')
  @HttpCode(200)
  async checkLine(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('contractId') id: string, @Body() body: unknown) {
    uuidParam('contractId', id);
    const b = parseBody(LineCreate, body);
    return envelope(req, await this.db.tx(s, async (c) => {
      const row = await this.lineRow(c, id, b);
      const w = (await c.query(`SELECT commercial.value_line_warnings(jsonb_populate_record(NULL::commercial.contract_value_lines, $1::jsonb)) AS w`, [JSON.stringify(row)])).rows[0].w as string[];
      const k = await this.contract(c, id);
      return { guidance_warnings: w, justification_required: w.length > 0, currency_matches: b.currency === k.currency, contract_currency: k.currency,
        amendment_required: !['draft', 'negotiation'].includes(k.status) };
    }));
  }

  @Patch('value-lines/:lineId')
  @Staff('commercial_admin')
  async updateLine(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('lineId') id: string, @Body() body: unknown) {
    uuidParam('lineId', id);
    const b = parseBody(LineUpdate, body);
    return envelope(req, await this.db.tx(s, async (c) => {
      const { row, cols } = await update(c, 'commercial.contract_value_lines', 'id', id, b, [...Object.keys(LineFields), 'status'], LINE);
      await auditStaff(c, req, s, { action: 'commercial.value_line.changed', objectType: 'contract_value_line', objectId: id, reason: b.reason,
        details: { fields: cols, amount_minor: row.amount_minor, status: row.status, guidance_warnings: row.guidance_warnings, amendment_id: row.amendment_id } });
      return row;
    }));
  }

  /** The contract's four figures (§13), its revenue schedule and its invoices. */
  @Get('contracts/:contractId/financials')
  @Staff('commercial_admin')
  async financials(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('contractId') id: string) {
    uuidParam('contractId', id);
    return envelope(req, await this.db.tx(s, async (c) => {
      const f = (await c.query(`SELECT ${FINANCIALS} FROM commercial.contract_financials WHERE contract_id = $1`, [id])).rows[0];
      if (!f) throw Problems.notFound();
      const schedule = (await c.query(`SELECT ${SCHEDULE} FROM billing.revenue_schedule WHERE contract_id = $1 ORDER BY value_line_id, seq`, [id])).rows.map(nums);
      const invoices = (await c.query(`SELECT ${INVOICE} FROM billing.invoice_balances WHERE contract_id = $1 ORDER BY issued_at`, [id])).rows.map(nums);
      return { ...nums(f), revenue_schedule: schedule, invoices };
    }));
  }

  // ------------------------------------------------------------ projects, managed services, costs
  @Get('contracts/:contractId/projects')
  @Staff('commercial_admin')
  async projects(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('contractId') id: string) {
    return this.children(req, s, id, `SELECT ${PROJECT} FROM commercial.implementation_projects WHERE contract_id = $1 ORDER BY created_at`);
  }

  @Post('contracts/:contractId/projects')
  @Staff('commercial_admin')
  async addProject(@Req() req: Request, @Res({ passthrough: true }) res: Response, @CurrentStaff() s: StaffPrincipal, @Param('contractId') id: string, @Body() body: unknown) {
    return this.addChild(req, res, s, id, parseBody(ProjectCreate, body), 'commercial.implementation_projects', PROJECT, 'implementation_project', 'commercial.project.created');
  }

  @Patch('projects/:projectId')
  @Staff('commercial_admin')
  async updateProject(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('projectId') id: string, @Body() body: unknown) {
    uuidParam('projectId', id);
    const b = parseBody(ProjectUpdate, body);
    return envelope(req, await this.db.tx(s, async (c) => {
      const { row, cols } = await update(c, 'commercial.implementation_projects', 'id', id, b, ['status', 'accepted_on', 'ends_on', 'budget_minor', 'scope'], PROJECT);
      await auditStaff(c, req, s, { action: 'commercial.project.changed', objectType: 'implementation_project', objectId: id, reason: b.reason, details: { fields: cols, status: row.status } });
      return row;
    }));
  }

  @Get('contracts/:contractId/managed-services')
  @Staff('commercial_admin')
  async services(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('contractId') id: string) {
    return this.children(req, s, id, `SELECT ${SERVICE} FROM commercial.managed_services WHERE contract_id = $1 ORDER BY service_start`);
  }

  @Post('contracts/:contractId/managed-services')
  @Staff('commercial_admin')
  async addService(@Req() req: Request, @Res({ passthrough: true }) res: Response, @CurrentStaff() s: StaffPrincipal, @Param('contractId') id: string, @Body() body: unknown) {
    return this.addChild(req, res, s, id, parseBody(ServiceCreate, body), 'commercial.managed_services', SERVICE, 'managed_service', 'commercial.managed_service.created');
  }

  @Patch('managed-services/:serviceId')
  @Staff('commercial_admin')
  async updateService(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('serviceId') id: string, @Body() body: unknown) {
    uuidParam('serviceId', id);
    const b = parseBody(ServiceUpdate, body);
    return envelope(req, await this.db.tx(s, async (c) => {
      const { row, cols } = await update(c, 'commercial.managed_services', 'id', id, b, ['status', 'staffing_fte', 'incident_volume_cap', 'service_levels'], SERVICE);
      await auditStaff(c, req, s, { action: 'commercial.managed_service.changed', objectType: 'managed_service', objectId: id, reason: b.reason, details: { fields: cols, status: row.status } });
      return row;
    }));
  }

  @Get('contracts/:contractId/costs')
  @Staff('commercial_admin')
  async costs(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('contractId') id: string) {
    return this.children(req, s, id, `SELECT ${COST} FROM commercial.cost_entries WHERE contract_id = $1 ORDER BY incurred_on, recorded_at`);
  }

  /** Records a delivery cost (append-only), for the implementation and managed-services margins. */
  @Post('contracts/:contractId/costs')
  @Staff('commercial_admin')
  async addCost(@Req() req: Request, @Res({ passthrough: true }) res: Response, @CurrentStaff() s: StaffPrincipal, @Param('contractId') id: string, @Body() body: unknown) {
    const b = parseBody(CostCreate, body);
    return this.addChild(req, res, s, id, { ...b, recorded_by: s.operatorId }, 'commercial.cost_entries', COST, 'cost_entry', 'commercial.cost.recorded', false);
  }

  private async children(req: Request, s: StaffPrincipal, id: string, sql: string) {
    uuidParam('contractId', id);
    return envelope(req, await this.db.tx(s, async (c) => {
      await this.contract(c, id);
      return (await c.query(sql, [id])).rows.map(nums);
    }));
  }

  private async addChild(req: Request, res: Response, s: StaffPrincipal, id: string, b: Record<string, unknown>, table: string, ret: string, objectType: string, action: string,
    createdBy = true) {
    uuidParam('contractId', id);
    const row = await this.db.tx(s, async (c) => {
      const k = await this.contract(c, id);
      const q = insert(table, { tenant_id: k.tenant_id, contract_id: id, ...b, ...(createdBy ? { created_by: s.operatorId } : {}) }, ret);
      const r = nums((await c.query(q.sql, q.params)).rows[0]);
      await auditStaff(c, req, s, { action, objectType, objectId: r.id, details: { contract_id: id, tenant_id: k.tenant_id } });
      return r;
    });
    res.status(201);
    return envelope(req, row);
  }

  // ------------------------------------------------------------ invoices, payments, credit notes
  @Get('invoices')
  @Staff('commercial_admin')
  async invoices(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Query() q: Record<string, unknown>) {
    const { limit, after } = parsePage(q);
    const tenant = q.tenant_id === undefined ? null : uuidParam('/tenant_id', String(q.tenant_id));
    const contract = q.contract_id === undefined ? null : uuidParam('/contract_id', String(q.contract_id));
    const standing = q.standing === undefined ? null : String(q.standing);
    if (standing !== null && !['draft', 'open', 'overdue', 'paid', 'void'].includes(standing)) throw Problems.validation([{ field: '/standing', message: 'is not an invoice standing' }]);
    const rows = await this.db.tx(s, async (c) => (await c.query(`SELECT ${INVOICE} FROM billing.invoice_balances
      WHERE ($1::uuid IS NULL OR id > $1) AND ($2::uuid IS NULL OR tenant_id = $2) AND ($3::uuid IS NULL OR contract_id = $3) AND ($4::text IS NULL OR standing = $4)
      ORDER BY id LIMIT $5`, [after, tenant, contract, standing, limit + 1])).rows.map(nums));
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.id);
    return envelope(req, page, { nextCursor });
  }

  /**
   * Issues an invoice against a value line (at most what the line holds) or
   * an accepted milestone (an unaccepted one is refused, 0004). Its number
   * comes from the deployment's sequence.
   */
  @Post('invoices')
  @Staff('commercial_admin')
  async issue(@Req() req: Request, @Res({ passthrough: true }) res: Response, @CurrentStaff() s: StaffPrincipal, @Body() body: unknown) {
    const b = parseBody(InvoiceCreate, body);
    // M22 (THY-MON-68): an invoice that cannot be generated is counted by reason; the refusal still reaches the caller.
    const row = await this.db.tx(s, async (c) => {
      const k = await this.contract(c, b.contract_id);
      let type = b.invoice_type;
      if (!type && b.value_line_id) {
        type = (await c.query(`SELECT rs.invoice_type FROM commercial.contract_value_lines l JOIN commercial.revenue_streams rs ON rs.category = l.category WHERE l.id = $1`,
          [b.value_line_id])).rows[0]?.invoice_type;
      }
      if (!type) throw Problems.validation([{ field: '/invoice_type', message: 'is required without a value line' }]);
      const q = insert('billing.invoices', { tenant_id: k.tenant_id, ...b, invoice_type: type, issued_by: s.operatorId, status: 'issued' }, 'id');
      const id = (await c.query(q.sql, q.params)).rows[0].id as string;
      const r = await this.invoice(c, id);
      await auditStaff(c, req, s, { action: 'billing.invoice.issued', objectType: 'invoice', objectId: id,
        details: { contract_id: b.contract_id, invoice_number: r.invoice_number, amount_minor: b.amount_minor, currency: b.currency, value_line_id: b.value_line_id ?? null,
          milestone_id: b.milestone_id ?? null },
        event: { type: 'billing.invoice.issued', aggregateId: id, payload: { tenant_id: k.tenant_id, contract_id: b.contract_id, invoice_number: r.invoice_number } } });
      return r;
    }).catch((e: unknown) => {
      const reason = invoiceFailureReason(e);
      if (reason) this.registry?.counter('thyron_invoice_generation_failures_total', 'Invoices that could not be generated, by reason (THY-MON-68)', { reason }).inc();
      throw e;
    });
    res.status(201).setHeader('Location', `/api/v1/global/invoices/${row.id}`);
    return envelope(req, row);
  }

  @Get('invoices/:invoiceId')
  @Staff('commercial_admin')
  async getInvoice(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('invoiceId') id: string) {
    uuidParam('invoiceId', id);
    return envelope(req, await this.db.tx(s, async (c) => {
      const inv = await this.invoice(c, id);
      const payments = (await c.query('SELECT id, amount_minor, currency, received_at, reference, recorded_by FROM billing.payments WHERE invoice_id = $1 ORDER BY received_at', [id])).rows.map(nums);
      const credits = (await c.query('SELECT id, credit_note_number, amount_minor, currency, reason, issued_at, issued_by FROM billing.credit_notes WHERE invoice_id = $1 ORDER BY issued_at', [id]))
        .rows.map(nums);
      return { ...inv, payments, credit_notes: credits };
    }));
  }

  private async invoice(c: PoolClient, id: string) {
    const r = (await c.query(`SELECT ${INVOICE} FROM billing.invoice_balances WHERE id = $1`, [id])).rows[0];
    if (!r) throw Problems.notFound();
    return nums(r);
  }

  /** Records a payment (at most the balance, in the invoice's currency); the invoice is paid when nothing remains. */
  @Post('invoices/:invoiceId/payments')
  @Staff('commercial_admin')
  async pay(@Req() req: Request, @Res({ passthrough: true }) res: Response, @CurrentStaff() s: StaffPrincipal, @Param('invoiceId') id: string, @Body() body: unknown) {
    uuidParam('invoiceId', id);
    const b = parseBody(PaymentCreate, body);
    const out = await this.db.tx(s, async (c) => {
      const inv = await this.invoice(c, id);
      const q = insert('billing.payments', { tenant_id: inv.tenant_id, invoice_id: id, ...b, recorded_by: s.operatorId }, 'id, amount_minor, currency, received_at, reference, recorded_by');
      const p = nums((await c.query(q.sql, q.params)).rows[0]);
      const after = await this.invoice(c, id);
      await auditStaff(c, req, s, { action: 'billing.payment.recorded', objectType: 'invoice', objectId: id, details: { payment_id: p.id, amount_minor: b.amount_minor, currency: b.currency,
        balance_minor: after.balance_minor },
        event: { type: 'billing.payment.recorded', aggregateId: id, payload: { tenant_id: inv.tenant_id, invoice_id: id, status: after.status } } });
      return { payment: p, invoice: after };
    });
    res.status(201);
    return envelope(req, out);
  }

  @Post('invoices/:invoiceId/credit-notes')
  @Staff('commercial_admin')
  async credit(@Req() req: Request, @Res({ passthrough: true }) res: Response, @CurrentStaff() s: StaffPrincipal, @Param('invoiceId') id: string, @Body() body: unknown) {
    uuidParam('invoiceId', id);
    const b = parseBody(CreditCreate, body);
    const out = await this.db.tx(s, async (c) => {
      const inv = await this.invoice(c, id);
      const q = insert('billing.credit_notes', { tenant_id: inv.tenant_id, invoice_id: id, ...b, issued_by: s.operatorId }, 'id, credit_note_number, amount_minor, currency, reason, issued_at, issued_by');
      const n = nums((await c.query(q.sql, q.params)).rows[0]);
      await auditStaff(c, req, s, { action: 'billing.credit_note.issued', objectType: 'invoice', objectId: id, reason: b.reason,
        details: { credit_note_id: n.id, credit_note_number: n.credit_note_number, amount_minor: b.amount_minor, currency: b.currency } });
      return { credit_note: n, invoice: await this.invoice(c, id) };
    });
    res.status(201);
    return envelope(req, out);
  }

  @Post('invoices/:invoiceId/void')
  @Staff('commercial_admin')
  @HttpCode(200)
  async void(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('invoiceId') id: string, @Body() body: unknown) {
    uuidParam('invoiceId', id);
    const b = parseBody(Void, body);
    return envelope(req, await this.db.tx(s, async (c) => {
      const inv = await this.invoice(c, id);
      if (inv.collected_minor > 0) throw new ApiProblem(409, 'billing.invoice_paid_in_part', 'A paid invoice is corrected by a credit note, not voided');
      await c.query(`UPDATE billing.invoices SET status = 'void', void_reason = $2 WHERE id = $1`, [id, b.reason]);
      await auditStaff(c, req, s, { action: 'billing.invoice.voided', objectType: 'invoice', objectId: id, reason: b.reason, details: { invoice_number: inv.invoice_number } });
      return this.invoice(c, id);
    }));
  }

  // ------------------------------------------------------------ revenue recognition
  @Post('revenue-schedule/:entryId/recognise')
  @Staff('commercial_admin')
  @HttpCode(200)
  async recognise(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('entryId') id: string, @Body() body: unknown) {
    uuidParam('entryId', id);
    const b = parseBody(Recognise, body);
    return envelope(req, await this.db.tx(s, async (c) => {
      await c.query('SELECT billing.recognise_revenue($1, $2, $3)', [id, b.recognised_on ?? today(), s.operatorId]);
      const r = nums((await c.query(`SELECT ${SCHEDULE} FROM billing.revenue_schedule WHERE id = $1`, [id])).rows[0]);
      await auditStaff(c, req, s, { action: 'billing.revenue.recognised', objectType: 'revenue_schedule_entry', objectId: id,
        details: { value_line_id: r.value_line_id, amount_minor: r.amount_minor, currency: r.currency, recognised_on: r.recognised_on } });
      return r;
    }));
  }

  /** Recognises everything due by a day: ended ratable periods and accepted milestones' shares. */
  @Post('revenue-schedule/recognise-due')
  @Staff('commercial_admin')
  @HttpCode(200)
  async recogniseDue(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Body() body: unknown) {
    const b = parseBody(Recognise, body);
    const on = b.recognised_on ?? today();
    return envelope(req, await this.db.tx(s, async (c) => {
      const n = (await c.query('SELECT billing.recognise_due($1, $2) AS n', [on, s.operatorId])).rows[0].n as number;
      await auditStaff(c, req, s, { action: 'billing.revenue.recognised_due', objectType: 'revenue_schedule', objectId: null, details: { recognised_on: on, entries: n } });
      return { recognised_on: on, entries: n };
    }));
  }

  // ------------------------------------------------------------ metrics, exposure, scenarios
  private async metricsInput(c: PoolClient, on: string): Promise<MetricsInput> {
    const settings = (await c.query('SELECT reporting_currency FROM commercial.finance_settings')).rows[0];
    const q = async (sql: string) => (await c.query(sql)).rows.map(nums);
    return {
      asOf: on,
      reportingCurrency: settings?.reporting_currency ?? null,
      rates: await q(`SELECT base_currency, quote_currency, rate, ${d('effective_on')} FROM commercial.exchange_rates`),
      contracts: await q(`SELECT contract_id AS id, tenant_id, status, contract_type, currency, ${d('term_start')}, ${d('term_end')}, stated_tcv_minor, contracted_minor,
        recognised_minor, invoiced_minor, collected_minor, outstanding_minor, backlog_minor FROM commercial.contract_financials`),
      lines: await q(`SELECT l.id, l.contract_id, l.tenant_id, l.category, l.currency, l.amount_minor, ${d('l.service_start')}, ${d('l.service_end')}, l.status, rs.recurring,
        l.project_id, l.managed_service_id, l.base_line_id, l.licence_id FROM commercial.contract_value_lines l JOIN commercial.revenue_streams rs ON rs.category = l.category`),
      recognised: await q(`SELECT value_line_id, amount_minor, ${d('recognised_on')} FROM billing.revenue_schedule WHERE status = 'recognised'`),
      licences: await q(`SELECT id, tenant_id, licence_model, status, ${d('term_start')}, ${d('term_end')} FROM commercial.licences`),
      maintenancePeriods: await q(`SELECT licence_id, ${d('period_start')}, ${d('period_end')}, status FROM commercial.maintenance_periods`),
      costs: await q(`SELECT contract_id, project_id, managed_service_id, currency, amount_minor, ${d('incurred_on')} FROM commercial.cost_entries`),
      invoices: await q(`SELECT contract_id, currency, balance_minor, days_overdue, standing FROM billing.invoice_balances WHERE status <> 'void'`),
    };
  }

  /** ARR, ACV, TCV, backlog, renewal, maintenance attachment, concentration, margins and receivables, worked out from the records. */
  @Get('finance/metrics')
  @Staff('commercial_admin')
  async metrics(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Query() q: Record<string, unknown>) {
    const on = asOf(q);
    return envelope(req, computeMetrics(await this.db.tx(s, (c) => this.metricsInput(c, on))));
  }

  /** Amounts by currency against the reporting currency (§13); refused until a reporting currency is chosen. */
  @Get('finance/currency-exposure')
  @Staff('commercial_admin')
  async exposure(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Query() q: Record<string, unknown>) {
    const on = asOf(q);
    const input = await this.db.tx(s, (c) => this.metricsInput(c, on));
    if (!input.reportingCurrency) {
      throw new ApiProblem(409, 'finance.reporting_currency_not_set', 'No reporting currency is chosen', 'Choose the deployment\'s reporting currency in the finance settings first');
    }
    return envelope(req, currencyExposure(input));
  }

  @Get('finance/scenarios')
  @Staff('commercial_admin')
  async scenarios(@Req() req: Request, @CurrentStaff() s: StaffPrincipal) {
    return envelope(req, await this.db.tx(s, async (c) => {
      const sc = (await c.query('SELECT code, name, currency, label, notes, sort_order, updated_at FROM commercial.financial_scenarios ORDER BY sort_order')).rows;
      const years = (await c.query(`SELECT scenario_code, year, recurring_licensing_minor, implementation_minor, managed_operations_minor, unallocated_revenue_minor,
        gross_margin_pct, operating_expenses_minor FROM commercial.scenario_years ORDER BY scenario_code, year`)).rows.map(nums);
      return sc.map((x) => ({ ...x, ...scenarioOutputs(years.filter((y) => y.scenario_code === x.code)) }));
    }));
  }

  /** Edits one year's inputs; the outputs are worked out on reading. */
  @Put('finance/scenarios/:code/years/:year')
  @Staff('commercial_admin')
  async putYear(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('code') sc: string, @Param('year') yearParam: string, @Body() body: unknown) {
    const year = Number(yearParam);
    if (!Number.isInteger(year) || year < 1 || year > 10) throw Problems.validation([{ field: 'year', message: 'is a year of the plan, 1 to 10' }]);
    const b = parseBody(YearUpdate, body);
    return envelope(req, await this.db.tx(s, async (c) => {
      if (!(await c.query('SELECT 1 FROM commercial.financial_scenarios WHERE code = $1', [sc])).rowCount) throw Problems.notFound();
      const fields = ['recurring_licensing_minor', 'implementation_minor', 'managed_operations_minor', 'unallocated_revenue_minor', 'gross_margin_pct', 'operating_expenses_minor'] as const;
      const set = fields.filter((k) => b[k] !== undefined);
      if (set.length === 0) throw Problems.validation([{ field: '/', message: 'name at least one field to change' }]);
      await c.query(`INSERT INTO commercial.scenario_years (scenario_code, year, updated_by) VALUES ($1, $2, $3) ON CONFLICT (scenario_code, year) DO NOTHING`, [sc, year, s.operatorId]);
      await c.query(`UPDATE commercial.scenario_years SET ${set.map((k, i) => `${k} = $${i + 3}`).join(', ')}, updated_by = $${set.length + 3}, updated_at = now()
        WHERE scenario_code = $1 AND year = $2`, [sc, year, ...set.map((k) => b[k]), s.operatorId]);
      await auditStaff(c, req, s, { action: 'commercial.scenario.changed', objectType: 'financial_scenario', objectId: null, reason: b.reason,
        details: { scenario: sc, year, ...Object.fromEntries(set.map((k) => [k, b[k]])) } });
      const years = (await c.query(`SELECT scenario_code, year, recurring_licensing_minor, implementation_minor, managed_operations_minor, unallocated_revenue_minor,
        gross_margin_pct, operating_expenses_minor FROM commercial.scenario_years WHERE scenario_code = $1 ORDER BY year`, [sc])).rows.map(nums);
      return { code: sc, ...scenarioOutputs(years) };
    }));
  }

  // ------------------------------------------------------------ pilots (§14.4)
  @Get('pilots')
  @Staff('commercial_admin')
  async pilots(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Query() q: Record<string, unknown>) {
    const { limit, after } = parsePage(q);
    const tenant = q.tenant_id === undefined ? null : uuidParam('/tenant_id', String(q.tenant_id));
    const rows = await this.db.tx(s, async (c) => (await c.query(`SELECT ${PILOT} FROM commercial.pilots WHERE ($1::uuid IS NULL OR id > $1) AND ($2::uuid IS NULL OR tenant_id = $2)
      ORDER BY id LIMIT $3`, [after, tenant, limit + 1])).rows);
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.id);
    return envelope(req, page, { nextCursor });
  }

  @Get('pilots/:pilotId')
  @Staff('commercial_admin')
  async pilot(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('pilotId') id: string) {
    uuidParam('pilotId', id);
    return envelope(req, await this.db.tx(s, (c) => this.pilotOf(c, id)));
  }

  private async pilotOf(c: PoolClient, id: string) {
    const p = (await c.query(`SELECT ${PILOT} FROM commercial.pilots WHERE id = $1`, [id])).rows[0];
    if (!p) throw Problems.notFound();
    const criteria = (await c.query(`SELECT ${CRITERION} FROM commercial.pilot_criteria WHERE pilot_id = $1 ORDER BY created_at, criterion`, [id])).rows.map(critNums);
    return { ...p, criteria };
  }

  @Post('pilots')
  @Staff('commercial_admin')
  async addPilot(@Req() req: Request, @Res({ passthrough: true }) res: Response, @CurrentStaff() s: StaffPrincipal, @Body() body: unknown) {
    const b = parseBody(PilotCreate, body);
    const row = await this.db.tx(s, async (c) => {
      const k = await this.contract(c, b.contract_id);
      const q = insert('commercial.pilots', { tenant_id: k.tenant_id, ...b, created_by: s.operatorId }, 'id');
      const id = (await c.query(q.sql, q.params)).rows[0].id as string;
      await auditStaff(c, req, s, { action: 'commercial.pilot.created', objectType: 'pilot', objectId: id, details: { contract_id: b.contract_id, tenant_id: k.tenant_id } });
      return this.pilotOf(c, id);
    });
    res.status(201).setHeader('Location', `/api/v1/global/pilots/${row.id}`);
    return envelope(req, row);
  }

  /** Moves a pilot on; concluding it records the result and the conversion decision against its measured criteria. */
  @Patch('pilots/:pilotId')
  @Staff('commercial_admin')
  async updatePilot(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('pilotId') id: string, @Body() body: unknown) {
    uuidParam('pilotId', id);
    const b = parseBody(PilotUpdate, body);
    return envelope(req, await this.db.tx(s, async (c) => {
      const extra = b.decision ? { decided_by: s.operatorId, decided_at: new Date().toISOString() } : {};
      const { cols } = await update(c, 'commercial.pilots', 'id', id, b, ['status', 'evaluation_summary', 'result', 'decision', 'decision_reason', 'successor_contract_id', 'period_end'], 'id', extra);
      const p = await this.pilotOf(c, id);
      await auditStaff(c, req, s, { action: b.decision ? 'commercial.pilot.decided' : 'commercial.pilot.changed', objectType: 'pilot', objectId: id, reason: b.reason,
        details: { fields: cols, status: p.status, result: p.result, decision: p.decision, successor_contract_id: p.successor_contract_id },
        ...(b.decision ? { event: { type: 'commercial.pilot.decided', aggregateId: id, payload: { tenant_id: p.tenant_id, decision: p.decision, successor_contract_id: p.successor_contract_id } } } : {}) });
      return p;
    }));
  }

  @Post('pilots/:pilotId/criteria')
  @Staff('commercial_admin')
  async addCriterion(@Req() req: Request, @Res({ passthrough: true }) res: Response, @CurrentStaff() s: StaffPrincipal, @Param('pilotId') id: string, @Body() body: unknown) {
    uuidParam('pilotId', id);
    const b = parseBody(CriterionCreate, body);
    const row = await this.db.tx(s, async (c) => {
      const p = (await c.query('SELECT tenant_id FROM commercial.pilots WHERE id = $1', [id])).rows[0];
      if (!p) throw Problems.notFound();
      const r = critNums((await c.query(`INSERT INTO commercial.pilot_criteria (tenant_id, pilot_id, criterion, measure, target, metric, target_value, owner_party, owner_name, due_on)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING ${CRITERION}`, [p.tenant_id, id, b.criterion, b.measure, b.target, b.metric ?? null, b.target_value ?? null,
        b.owner_party ?? null, b.owner_name ?? null, b.due_on ?? null])).rows[0]);
      await auditStaff(c, req, s, { action: 'commercial.pilot.criterion_added', objectType: 'pilot', objectId: id, details: { criterion_id: r.id, criterion: b.criterion } });
      return r;
    });
    res.status(201);
    return envelope(req, row);
  }

  @Patch('pilot-criteria/:criterionId')
  @Staff('commercial_admin')
  async measure(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('criterionId') id: string, @Body() body: unknown) {
    uuidParam('criterionId', id);
    const b = parseBody(CriterionUpdate, body);
    return envelope(req, await this.db.tx(s, async (c) => {
      const r = (await c.query(`UPDATE commercial.pilot_criteria SET measured_result = $2, met = $3, measured_at = now() WHERE id = $1
        RETURNING pilot_id, ${CRITERION}`, [id, b.measured_result, b.met])).rows[0];
      if (!r) throw Problems.notFound();
      await auditStaff(c, req, s, { action: 'commercial.pilot.criterion_measured', objectType: 'pilot', objectId: r.pilot_id, details: { criterion_id: id, ...b } });
      return r;
    }));
  }

  /**
   * Measures every criterion of the pilot that names a success metric, from
   * the customer's own records over the pilot's period up to the criterion's
   * due date (M22, review item 231). Aggregates only; audited.
   */
  @Post('pilots/:pilotId/measure')
  @Staff('commercial_admin')
  async measurePilot(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('pilotId') id: string) {
    uuidParam('pilotId', id);
    return envelope(req, await this.db.tx(s, async (c) => {
      await this.pilotOf(c, id);
      const n = (await c.query('SELECT commercial.measure_pilot($1) AS n', [id])).rows[0].n as number;
      const p = await this.pilotOf(c, id);
      await auditStaff(c, req, s, { action: 'commercial.pilot.measured', objectType: 'pilot', objectId: id, details: { criteria_measured: n } });
      return { ...p, criteria_measured: n };
    }));
  }

  // ------------------------------------------------------------ usage limits and use
  @Get('licences/:licenceId/usage-limits')
  @Staff('commercial_admin')
  async limits(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('licenceId') id: string) {
    uuidParam('licenceId', id);
    return envelope(req, await this.db.tx(s, async (c) => {
      if (!(await c.query('SELECT 1 FROM commercial.licences WHERE id = $1', [id])).rowCount) throw Problems.notFound();
      return (await c.query(`SELECT ${LIMIT} FROM commercial.usage_limits WHERE licence_id = $1 ORDER BY metric`, [id])).rows.map(nums);
    }));
  }

  /**
   * Sets a usage limit of a licence (specification 11 §4.3): it overrides the
   * licence terms for its metric. A hard limit refuses use past it; a soft
   * one only warns.
   */
  @Put('licences/:licenceId/usage-limits/:metric')
  @Staff('commercial_admin')
  async putLimit(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('licenceId') id: string, @Param('metric') metric: string, @Body() body: unknown) {
    uuidParam('licenceId', id);
    if (!(METRICS as readonly string[]).includes(metric)) throw Problems.validation([{ field: 'metric', message: 'is not a metered measure' }]);
    const b = parseBody(LimitPut, body);
    return envelope(req, await this.db.tx(s, async (c) => {
      const lic = (await c.query('SELECT tenant_id FROM commercial.licences WHERE id = $1', [id])).rows[0];
      if (!lic) throw Problems.notFound();
      const existing = (await c.query('SELECT id FROM commercial.usage_limits WHERE licence_id = $1 AND metric = $2', [id, metric])).rows[0];
      const r = existing
        ? (await c.query(`UPDATE commercial.usage_limits SET period = $2, contracted_limit = $3, alert_threshold_pct = $4, hard_limit = $5 WHERE id = $1 RETURNING ${LIMIT}`,
          [existing.id, b.period, b.contracted_limit, b.alert_threshold_pct, b.hard_limit])).rows[0]
        : (await c.query(`INSERT INTO commercial.usage_limits (tenant_id, licence_id, metric, period, contracted_limit, alert_threshold_pct, hard_limit)
          VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING ${LIMIT}`, [lic.tenant_id, id, metric, b.period, b.contracted_limit, b.alert_threshold_pct, b.hard_limit])).rows[0];
      await auditStaff(c, req, s, { action: 'commercial.usage_limit.set', objectType: 'licence', objectId: id, reason: b.reason,
        details: { metric, period: b.period, contracted_limit: b.contracted_limit, alert_threshold_pct: b.alert_threshold_pct, hard_limit: b.hard_limit } });
      return nums(r);
    }));
  }

  /** A customer's use against every limit in force, and its API rate. */
  @Get('tenants/:tenantId/usage')
  @Staff('commercial_admin')
  async usage(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('tenantId') id: string) {
    uuidParam('tenantId', id);
    return envelope(req, await this.db.tx(s, async (c) => {
      if (!(await c.query('SELECT 1 FROM organisation.tenants WHERE id = $1', [id])).rowCount) throw Problems.notFound();
      const rows = (await c.query(`SELECT licence_ids, metric, period, contracted_limit, alert_threshold_pct, hard_limit, used, limit_reached, alert
        FROM commercial.capacity_status($1) ORDER BY metric`, [id])).rows.map(nums);
      const rate = (await c.query('SELECT commercial.api_rate_limit($1) AS r', [id])).rows[0].r as number | null;
      return { tenant_id: id, limits: rows, api_requests_per_minute: rate };
    }));
  }
}
