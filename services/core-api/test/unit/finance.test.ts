import { computeMetrics, convert, currencyExposure, minorDigits, rateOn, scenarioOutputs, type MetricsInput } from '../../src/commercial/finance';
import { MemoryRateCounter, RequestTally, rateHeaders } from '../../src/commercial/rate-limit';

// M18 (E2): the financial metrics of specification 11 §11.1, the currency
// exposure of §13 and the §12 scenario model, worked out from records; and
// the per-customer request counter.
const base = (over: Partial<MetricsInput> = {}): MetricsInput => ({
  asOf: '2027-06-30', reportingCurrency: null, rates: [], contracts: [], lines: [], recognised: [], licences: [], maintenancePeriods: [], costs: [], invoices: [], ...over,
});
const contract = (id: string, tenant: string, currency: string, contracted: number, extra: Record<string, unknown> = {}) => ({
  id, tenant_id: tenant, status: 'active', contract_type: 'enterprise', currency, term_start: '2027-01-01', term_end: '2030-01-01', stated_tcv_minor: null,
  contracted_minor: contracted, recognised_minor: 0, invoiced_minor: 0, collected_minor: 0, outstanding_minor: 0, backlog_minor: contracted, ...extra });
const line = (id: string, k: string, tenant: string, category: string, currency: string, amount: number, start: string | null, end: string | null, extra: Record<string, unknown> = {}) => ({
  id, contract_id: k, tenant_id: tenant, category, currency, amount_minor: amount, service_start: start, service_end: end, status: 'active',
  recurring: ['subscription_licence', 'maintenance', 'module', 'managed_service', 'infrastructure'].includes(category), project_id: null, managed_service_id: null,
  base_line_id: null, licence_id: null, ...extra });

describe('currencies', () => {
  it('knows each currency\'s minor unit from ISO 4217 data, assuming none', () => {
    expect(minorDigits('USD')).toBe(2);
    expect(minorDigits('JPY')).toBe(0);
    expect(minorDigits('KWD')).toBe(3);
  });
  it('converts between minor units at a rate', () => {
    expect(convert(10000, 'USD', 'JPY', 150)).toBe(15000);   // $100.00 → ¥15,000
    expect(convert(15000, 'JPY', 'USD', 1 / 150)).toBe(10000);
  });
  it('uses the latest rate on or before the day, or the inverse of the opposite pair', () => {
    const rates = [{ base_currency: 'EUR', quote_currency: 'USD', rate: '1.10', effective_on: '2027-01-01' },
      { base_currency: 'EUR', quote_currency: 'USD', rate: '1.20', effective_on: '2027-07-01' }];
    expect(rateOn(rates, 'EUR', 'USD', '2027-06-30')?.rate).toBe(1.1);
    expect(rateOn(rates, 'EUR', 'USD', '2027-07-01')?.rate).toBe(1.2);
    expect(rateOn(rates, 'USD', 'EUR', '2027-06-30')?.rate).toBeCloseTo(1 / 1.1);
    expect(rateOn(rates, 'GBP', 'USD', '2027-06-30')).toBeNull();
  });
});

describe('financial metrics (§11.1)', () => {
  const input = base({
    contracts: [contract('k1', 't1', 'USD', 3_600_000_00, { recognised_minor: 600_000_00, backlog_minor: 3_000_000_00 }),
      contract('k2', 't2', 'EUR', 1_000_000_00), contract('k3', 't3', 'USD', 500_000_00, { status: 'draft' })],
    lines: [line('l1', 'k1', 't1', 'subscription_licence', 'USD', 3_000_000_00, '2027-01-01', '2030-01-01'),
      line('l2', 'k1', 't1', 'implementation', 'USD', 600_000_00, null, null),
      line('l3', 'k2', 't2', 'subscription_licence', 'EUR', 1_000_000_00, '2027-01-01', '2028-01-01'),
      line('l4', 'k3', 't3', 'subscription_licence', 'USD', 500_000_00, '2027-01-01', '2028-01-01')],
    recognised: [{ value_line_id: 'l2', amount_minor: 600_000_00, recognised_on: '2027-03-31' }],
    costs: [{ contract_id: 'k1', project_id: 'p1', managed_service_id: null, currency: 'USD', amount_minor: 360_000_00, incurred_on: '2027-03-01' }],
  });
  it('keeps each currency apart without a reporting currency', () => {
    const m = computeMetrics(input);
    expect(m.reporting_currency).toBeNull();
    expect(m.arr.by_currency.USD).toBe(1_000_000_00);   // a three-year subscription of 3,000,000 is 1,000,000 a year
    expect(m.arr.by_currency.EUR).toBe(1_000_000_00);
    expect(m.arr.reporting.amount_minor).toBeNull();
    expect(m.tcv.by_currency).toEqual({ USD: 3_600_000_00, EUR: 1_000_000_00 });   // the draft contract is not contracted
    expect(m.backlog.by_currency.USD).toBe(3_000_000_00);
    expect(m.acv.by_currency.USD).toBe(1_200_000_00);
    expect(m.concentration).toBeNull();
    expect(m.implementation_margin?.margin_pct).toBeCloseTo(40);
    expect(m.managed_services_margin).toBeNull();
    expect(m.customer_acquisition_cost).toBeNull();
  });
  it('totals in the reporting currency at the rates entered, and says what it could not convert', () => {
    const m = computeMetrics({ ...input, reportingCurrency: 'USD', rates: [{ base_currency: 'EUR', quote_currency: 'USD', rate: '1.5', effective_on: '2027-01-01' }] });
    expect(m.tcv.reporting.amount_minor).toBe(3_600_000_00 + 1_500_000_00);
    expect(m.concentration?.customers).toBe(2);
    expect(m.concentration?.top1_share).toBeCloseTo(0.6, 2);
    const noRate = computeMetrics({ ...input, reportingCurrency: 'USD' });
    expect(noRate.tcv.reporting).toEqual({ amount_minor: 3_600_000_00, unconverted: { EUR: 1_000_000_00 } });
  });
  it('infers renewals from a later subscription of the same customer near the end of the old one', () => {
    const m = computeMetrics(base({ licences: [
      { id: 'a', tenant_id: 't1', licence_model: 'subscription', status: 'expired', term_start: '2026-01-01', term_end: '2027-01-01' },
      { id: 'b', tenant_id: 't1', licence_model: 'subscription', status: 'active', term_start: '2027-01-01', term_end: '2028-01-01' },
      { id: 'c', tenant_id: 't2', licence_model: 'subscription', status: 'expired', term_start: '2026-03-01', term_end: '2027-03-01' },
      { id: 'd', tenant_id: 't3', licence_model: 'perpetual', status: 'active', term_start: '2026-01-01', term_end: null },
      { id: 'e', tenant_id: 't4', licence_model: 'perpetual', status: 'active', term_start: '2026-01-01', term_end: null }],
    maintenancePeriods: [{ licence_id: 'd', period_start: '2027-01-01', period_end: '2028-01-01', status: 'active' }] }));
    expect(m.renewal).toMatchObject({ due: 2, renewed: 1, rate: 0.5 });
    expect(m.maintenance_attachment).toEqual({ perpetual_licences: 2, with_maintenance: 1, rate: 0.5 });
  });
  it('ages overdue receivables', () => {
    const m = computeMetrics(base({ invoices: [{ contract_id: 'k', currency: 'USD', balance_minor: 100, days_overdue: 0, standing: 'open' },
      { contract_id: 'k', currency: 'USD', balance_minor: 200, days_overdue: 45, standing: 'overdue' },
      { contract_id: 'k', currency: 'USD', balance_minor: 300, days_overdue: 120, standing: 'overdue' }] }));
    expect(m.receivables.outstanding.by_currency.USD).toBe(600);
    expect(m.receivables.overdue.by_currency.USD).toBe(500);
    expect(m.receivables.ageing.d31_60!.by_currency.USD).toBe(200);
    expect(m.receivables.ageing.d90_plus!.by_currency.USD).toBe(300);
  });
});

describe('currency exposure (§13)', () => {
  it('lists each currency with its share of backlog in the reporting currency, and the missing rates', () => {
    const x = currencyExposure({ asOf: '2027-06-30', reportingCurrency: 'USD', rates: [{ base_currency: 'EUR', quote_currency: 'USD', rate: 2, effective_on: '2027-01-01' }],
      contracts: [contract('k1', 't1', 'USD', 100), contract('k2', 't2', 'EUR', 50), contract('k3', 't3', 'GBP', 10)], lines: [], invoices: [] });
    const by = Object.fromEntries(x.currencies.map((c) => [c.currency, c]));
    expect(by.EUR!.reporting.backlog_minor).toBe(100);
    expect(by.EUR!.backlog_share).toBeCloseTo(0.5);
    expect(by.USD!.exposed).toBe(false);
    expect(by.EUR!.exposed).toBe(true);
    expect(x.missing_rates).toEqual(['GBP']);
  });
});

describe('scenario model (§12)', () => {
  it('reproduces the base case: revenue, gross profit and illustrative EBITDA', () => {
    const M = 100_000_000;   // one million in minor units of a two-digit currency
    const rows = [[1.2, 1.8, 1, 50, 4], [3.2, 3.5, 2.3, 55, 6], [6.5, 6.5, 4, 60, 8], [11, 10, 6, 63, 11], [17, 14, 9, 65, 14]].map(([r, i, m, gm, ox], k) => ({
      year: k + 1, recurring_licensing_minor: r! * M, implementation_minor: i! * M, managed_operations_minor: m! * M, unallocated_revenue_minor: 0,
      gross_margin_pct: gm!, operating_expenses_minor: ox! * M }));
    const out = scenarioOutputs(rows);
    expect(out.years.map((y) => y.revenue_minor / M)).toEqual([4, 9, 17, 27, 40]);
    expect(out.years.map((y) => Math.round(y.ebitda_minor! / M * 100) / 100)).toEqual([-2, -1.05, 2.2, 6.01, 12]);
    expect(out.years.at(-1)!.cumulative_revenue_minor / M).toBe(97);
    expect(out.total_revenue_minor / M).toBe(97);
  });
  it('leaves profit unknown where the margin is not given', () => {
    const out = scenarioOutputs([{ year: 1, recurring_licensing_minor: 0, implementation_minor: 0, managed_operations_minor: 0, unallocated_revenue_minor: 300, gross_margin_pct: null,
      operating_expenses_minor: null }]);
    expect(out.years[0]).toMatchObject({ revenue_minor: 300, gross_profit_minor: null, ebitda_minor: null, cumulative_revenue_minor: 300 });
  });
});

describe('request rate counter', () => {
  it('allows the licensed requests in a minute, then refuses until the window ends', async () => {
    let now = 120_000 + 15_000;
    const c = new MemoryRateCounter(60, () => now);
    expect((await c.take('t', 2)).allowed).toBe(true);
    expect((await c.take('t', 2)).allowed).toBe(true);
    const third = await c.take('t', 2);
    expect(third).toEqual({ allowed: false, used: 3, resetSeconds: 45 });
    expect(rateHeaders(2, third)).toEqual({ 'RateLimit-Limit': '2', 'RateLimit-Remaining': '0', 'RateLimit-Reset': '45' });
    expect((await c.take('other', 2)).allowed).toBe(true);
    now = 180_000;
    expect((await c.take('t', 2))).toMatchObject({ allowed: true, used: 1 });
  });
  it('tallies requests per tenant and keeps what a flush could not write', () => {
    const t = new RequestTally();
    t.add('a'); t.add('a'); t.add('b');
    const d = t.drain();
    expect(d).toEqual([['a', 2], ['b', 1]]);
    expect(t.drain()).toEqual([]);
    t.restore(d);
    expect(t.drain()).toEqual([['a', 2], ['b', 1]]);
  });
});
