/**
 * Financial metrics of specification 11 §11.1, the currency exposure of §13
 * and the §12 scenario model, worked out from the commercial records
 * (migration 0036). Pure functions: the controllers read the rows, these
 * compute. Amounts are integer minor units of their own currency; a total
 * across currencies exists only in the deployment's reporting currency, at
 * exchange rates entered as data. Nothing here assumes a currency.
 */

export type Minor = number;
export type ByCurrency = Record<string, Minor>;

export interface ContractRow { id: string; tenant_id: string; status: string; contract_type: string; currency: string; term_start: string | null; term_end: string | null;
  stated_tcv_minor: Minor | null; contracted_minor: Minor; recognised_minor: Minor; invoiced_minor: Minor; collected_minor: Minor; outstanding_minor: Minor; backlog_minor: Minor }
export interface LineRow { id: string; contract_id: string; tenant_id: string; category: string; currency: string; amount_minor: Minor; service_start: string | null;
  service_end: string | null; status: string; recurring: boolean; project_id: string | null; managed_service_id: string | null; base_line_id: string | null; licence_id: string | null }
export interface RecognisedRow { value_line_id: string; amount_minor: Minor; recognised_on: string }
export interface LicenceRow { id: string; tenant_id: string; licence_model: string; status: string; term_start: string; term_end: string | null }
export interface MaintenancePeriodRow { licence_id: string; period_start: string; period_end: string; status: string }
export interface CostRow { contract_id: string; project_id: string | null; managed_service_id: string | null; currency: string; amount_minor: Minor; incurred_on: string }
export interface InvoiceBalanceRow { contract_id: string; currency: string; balance_minor: Minor; days_overdue: number; standing: string }
export interface RateRow { base_currency: string; quote_currency: string; rate: string | number; effective_on: string }

/** Live contracts: signed or active (§11: contracted, not earned). */
export const LIVE = new Set(['signed', 'active']);
const DAY = 86_400_000;

export function days(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY);
}
export function addDays(d: string, n: number): string {
  return new Date(Date.parse(`${d}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
}

/** Digits of a currency's minor unit (ISO 4217), from the runtime's own data. */
export function minorDigits(currency: string): number {
  try { return new Intl.NumberFormat('und', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2; } catch { return 2; }
}

function add(m: ByCurrency, c: string, v: Minor) { m[c] = (m[c] ?? 0) + v; }

/** Whole calendar months from one day to another, when the period is whole months (same day of the month); else null. */
export function wholeMonths(from: string, to: string): number | null {
  const [y1, m1, d1] = from.split('-').map(Number) as [number, number, number];
  const [y2, m2, d2] = to.split('-').map(Number) as [number, number, number];
  if (d1 !== d2) return null;
  const n = (y2 - y1) * 12 + (m2 - m1);
  return n > 0 ? n : null;
}

/** A recurring line's value per year, from its service period (by months where the period is whole months, else by days). */
export function annualised(l: Pick<LineRow, 'amount_minor' | 'service_start' | 'service_end'>): Minor {
  if (!l.service_start || !l.service_end) return 0;
  const months = wholeMonths(l.service_start, l.service_end);
  if (months) return Math.round(l.amount_minor * 12 / months);
  const d = days(l.service_start, l.service_end);
  return d > 0 ? Math.round(l.amount_minor * 365.25 / d) : 0;
}

export interface Rate { rate: number; effective_on: string; inverted: boolean }

/**
 * The rate converting one major unit of `from` into `to` on a day: the latest
 * rate entered on or before it, or the inverse of the opposite pair. Null
 * when none is entered (the amount is then reported as unconverted).
 */
export function rateOn(rates: RateRow[], from: string, to: string, on: string): Rate | null {
  if (from === to) return { rate: 1, effective_on: on, inverted: false };
  let best: Rate | null = null;
  for (const r of rates) {
    if (r.effective_on > on) continue;
    const direct = r.base_currency === from && r.quote_currency === to;
    const inverse = r.base_currency === to && r.quote_currency === from;
    if (!direct && !inverse) continue;
    // A direct rate wins over an inverse one of the same day.
    if (best && (r.effective_on < best.effective_on || (r.effective_on === best.effective_on && (inverse || !best.inverted)))) continue;
    best = { rate: direct ? Number(r.rate) : 1 / Number(r.rate), effective_on: r.effective_on, inverted: inverse };
  }
  return best;
}

export function convert(minor: Minor, from: string, to: string, rate: number): Minor {
  return Math.round(minor / 10 ** minorDigits(from) * rate * 10 ** minorDigits(to));
}

export interface Converter {
  currency: string | null;
  /** Sum of amounts by currency in the reporting currency, and what could not be converted. */
  total(m: ByCurrency): { amount_minor: Minor | null; unconverted: ByCurrency };
  one(minor: Minor, from: string): Minor | null;
}
export function converter(reporting: string | null, rates: RateRow[], on: string): Converter {
  const cache = new Map<string, Rate | null>();
  const rate = (from: string) => {
    if (!cache.has(from)) cache.set(from, reporting ? rateOn(rates, from, reporting, on) : null);
    return cache.get(from)!;
  };
  return {
    currency: reporting,
    one(minor, from) {
      const r = rate(from);
      return reporting && r ? convert(minor, from, reporting, r.rate) : null;
    },
    total(m) {
      if (!reporting) return { amount_minor: null, unconverted: { ...m } };
      let sum = 0;
      const unconverted: ByCurrency = {};
      for (const [c, v] of Object.entries(m)) {
        const r = rate(c);
        if (r) sum += convert(v, c, reporting, r.rate); else unconverted[c] = v;
      }
      return { amount_minor: sum, unconverted };
    },
  };
}

export interface MetricsInput {
  asOf: string;
  reportingCurrency: string | null;
  rates: RateRow[];
  contracts: ContractRow[];
  lines: LineRow[];
  recognised: RecognisedRow[];
  licences: LicenceRow[];
  maintenancePeriods: MaintenancePeriodRow[];
  costs: CostRow[];
  invoices: InvoiceBalanceRow[];
  /** Days before and after a subscription's end in which a new subscription of the customer counts as its renewal. */
  renewalWindow?: { before: number; after: number };
}

/** ARR on a day: live contracts' recurring lines in service that day, per year. */
export function arrByTenant(contracts: ContractRow[], lines: LineRow[], on: string): Map<string, ByCurrency> {
  const live = new Set(contracts.filter((c) => LIVE.has(c.status)).map((c) => c.id));
  const out = new Map<string, ByCurrency>();
  for (const l of lines) {
    if (!l.recurring || l.status !== 'active' || !live.has(l.contract_id) || !l.service_start || !l.service_end) continue;
    if (!(l.service_start <= on && on < l.service_end)) continue;
    const m = out.get(l.tenant_id) ?? {};
    add(m, l.currency, annualised(l));
    out.set(l.tenant_id, m);
  }
  return out;
}

function span(from: string, to: string): number {
  const months = wholeMonths(from, to);
  return Math.max(1, months ? months / 12 : days(from, to) / 365.25);
}
function years(c: ContractRow, lines: LineRow[]): number {
  if (c.term_start && c.term_end) return span(c.term_start, c.term_end);
  const own = lines.filter((l) => l.contract_id === c.id && l.service_start && l.service_end);
  if (own.length === 0) return 1;
  const start = own.map((l) => l.service_start!).sort()[0]!;
  const end = own.map((l) => l.service_end!).sort().at(-1)!;
  return span(start, end);
}

export function computeMetrics(i: MetricsInput) {
  const conv = converter(i.reportingCurrency, i.rates, i.asOf);
  const live = i.contracts.filter((c) => LIVE.has(c.status));
  const liveIds = new Set(live.map((c) => c.id));
  const tcv: ByCurrency = {}, acv: ByCurrency = {}, backlog: ByCurrency = {}, recognised: ByCurrency = {}, invoiced: ByCurrency = {}, collected: ByCurrency = {};
  const recurringContracted: ByCurrency = {}, nonRecurringContracted: ByCurrency = {};
  const reconciliation: { contract_id: string; currency: string; stated_tcv_minor: Minor; contracted_minor: Minor }[] = [];
  for (const c of live) {
    add(tcv, c.currency, c.contracted_minor);
    add(acv, c.currency, Math.round(c.contracted_minor / years(c, i.lines)));
    add(backlog, c.currency, c.backlog_minor);
    add(recognised, c.currency, c.recognised_minor);
    add(invoiced, c.currency, c.invoiced_minor);
    add(collected, c.currency, c.collected_minor);
    if (c.stated_tcv_minor !== null && c.stated_tcv_minor !== c.contracted_minor) {
      reconciliation.push({ contract_id: c.id, currency: c.currency, stated_tcv_minor: c.stated_tcv_minor, contracted_minor: c.contracted_minor });
    }
  }
  for (const l of i.lines) {
    if (l.status !== 'active' || !liveIds.has(l.contract_id)) continue;
    add(l.recurring ? recurringContracted : nonRecurringContracted, l.currency, l.amount_minor);
  }

  // ARR, now and a year before; expansion and new ARR by customer.
  const arrNow = arrByTenant(i.contracts, i.lines, i.asOf);
  const arrPrev = arrByTenant(i.contracts, i.lines, addDays(i.asOf, -365));
  const arr: ByCurrency = {};
  for (const m of arrNow.values()) for (const [c, v] of Object.entries(m)) add(arr, c, v);
  const tenantArr = [...arrNow.entries()].map(([tenant, m]) => ({ tenant_id: tenant, ...conv.total(m) }));

  let concentration: { top1_share: number; top5_share: number; hhi: number; customers: number } | null = null;
  let expansion: { expansion_arr_minor: Minor; new_arr_minor: Minor; contraction_arr_minor: Minor } | null = null;
  if (conv.currency) {
    const values = tenantArr.map((t) => t.amount_minor ?? 0).filter((v) => v > 0).sort((a, b) => b - a);
    const total = values.reduce((a, b) => a + b, 0);
    if (total > 0) {
      concentration = { top1_share: values[0]! / total, top5_share: values.slice(0, 5).reduce((a, b) => a + b, 0) / total,
        hhi: values.reduce((a, v) => a + (v / total) ** 2, 0), customers: values.length };
    }
    let exp = 0, neu = 0, con = 0;
    const tenants = new Set([...arrNow.keys(), ...arrPrev.keys()]);
    for (const t of tenants) {
      const now = conv.total(arrNow.get(t) ?? {}).amount_minor ?? 0;
      const prev = conv.total(arrPrev.get(t) ?? {}).amount_minor ?? 0;
      if (prev === 0) neu += now; else if (now > prev) exp += now - prev; else con += prev - now;
    }
    expansion = { expansion_arr_minor: exp, new_arr_minor: neu, contraction_arr_minor: con };
  }

  // Renewal rate over the twelve months to the day.
  const w = i.renewalWindow ?? { before: 90, after: 30 };
  const subs = i.licences.filter((l) => l.licence_model === 'subscription' && l.term_end);
  const due = subs.filter((l) => l.term_end! <= i.asOf && l.term_end! > addDays(i.asOf, -365));
  const renewed = due.filter((l) => subs.some((n) => n.id !== l.id && n.tenant_id === l.tenant_id && n.status !== 'terminated'
    && n.term_start >= addDays(l.term_end!, -w.before) && n.term_start <= addDays(l.term_end!, w.after)));

  // Maintenance attachment: perpetual licences in force with maintenance covering the day.
  const lineById = new Map(i.lines.map((l) => [l.id, l]));
  const perpetual = i.licences.filter((l) => l.licence_model === 'perpetual' && l.status === 'active');
  const attached = perpetual.filter((p) =>
    i.maintenancePeriods.some((m) => m.licence_id === p.id && m.status === 'active' && m.period_start <= i.asOf && i.asOf < m.period_end)
    || i.lines.some((l) => l.category === 'maintenance' && l.status === 'active' && l.service_start! <= i.asOf && i.asOf < l.service_end!
         && (l.licence_id === p.id || (l.base_line_id !== null && lineById.get(l.base_line_id)?.licence_id === p.id))));

  // Perpetual licence revenue recognised, and margins where costs are recorded.
  const recognisedByLine = new Map<string, Minor>();
  for (const r of i.recognised) recognisedByLine.set(r.value_line_id, (recognisedByLine.get(r.value_line_id) ?? 0) + r.amount_minor);
  const perpetualRevenue: ByCurrency = {};
  const implRevenue: ByCurrency = {}, msRevenue: ByCurrency = {}, implCost: ByCurrency = {}, msCost: ByCurrency = {};
  for (const l of i.lines) {
    const r = recognisedByLine.get(l.id) ?? 0;
    if (l.category === 'perpetual_licence') add(perpetualRevenue, l.currency, r);
    if (l.category === 'implementation' || l.category === 'training') add(implRevenue, l.currency, r);
    if (l.category === 'managed_service' || l.category === 'infrastructure') add(msRevenue, l.currency, r);
  }
  for (const c of i.costs) {
    if (c.incurred_on > i.asOf) continue;
    if (c.project_id) add(implCost, c.currency, c.amount_minor);
    else if (c.managed_service_id) add(msCost, c.currency, c.amount_minor);
  }
  const margin = (rev: ByCurrency, cost: ByCurrency) => {
    if (Object.keys(cost).length === 0) return null;   // no costs recorded: no margin claimed
    const r = conv.total(rev).amount_minor, k = conv.total(cost).amount_minor;
    const single = Object.keys({ ...rev, ...cost });
    if (r === null || k === null) {
      // Without a reporting currency a margin exists only within one currency.
      if (single.length !== 1) return { revenue: rev, cost, margin_pct: null };
      const c = single[0]!;
      return { revenue: rev, cost, margin_pct: (rev[c] ?? 0) > 0 ? ((rev[c] ?? 0) - (cost[c] ?? 0)) / (rev[c] ?? 0) * 100 : null };
    }
    return { revenue: rev, cost, margin_pct: r > 0 ? (r - k) / r * 100 : null };
  };

  // Receivables and payment risk.
  const outstanding: ByCurrency = {}, overdue: ByCurrency = {};
  const ageing: Record<'d0_30' | 'd31_60' | 'd61_90' | 'd90_plus', ByCurrency> = { d0_30: {}, d31_60: {}, d61_90: {}, d90_plus: {} };
  for (const inv of i.invoices) {
    if (inv.balance_minor <= 0) continue;
    add(outstanding, inv.currency, inv.balance_minor);
    if (inv.days_overdue > 0) {
      add(overdue, inv.currency, inv.balance_minor);
      const b = inv.days_overdue <= 30 ? 'd0_30' : inv.days_overdue <= 60 ? 'd31_60' : inv.days_overdue <= 90 ? 'd61_90' : 'd90_plus';
      add(ageing[b], inv.currency, inv.balance_minor);
    }
  }

  const figure = (m: ByCurrency) => ({ by_currency: m, reporting: conv.total(m) });
  return {
    as_of: i.asOf,
    reporting_currency: conv.currency,
    note: 'Contracted value is not revenue earned or cash collected (specification 11 §11).',
    arr: figure(arr),
    acv: figure(acv),
    tcv: figure(tcv),
    backlog: figure(backlog),
    recognised: figure(recognised),
    invoiced: figure(invoiced),
    collected: figure(collected),
    recurring_contracted: figure(recurringContracted),
    non_recurring_contracted: figure(nonRecurringContracted),
    perpetual_licence_revenue: figure(perpetualRevenue),
    renewal: { due: due.length, renewed: renewed.length, rate: due.length ? renewed.length / due.length : null, window_days: w },
    maintenance_attachment: { perpetual_licences: perpetual.length, with_maintenance: attached.length, rate: perpetual.length ? attached.length / perpetual.length : null },
    concentration,
    expansion,
    implementation_margin: margin(implRevenue, implCost),
    managed_services_margin: margin(msRevenue, msCost),
    receivables: { outstanding: figure(outstanding), overdue: figure(overdue), ageing: Object.fromEntries(Object.entries(ageing).map(([k, v]) => [k, figure(v)])) },
    tcv_reconciliation: reconciliation,
    customer_acquisition_cost: null as null,
  };
}

/** Amounts by currency against the reporting currency (§13 foreign exchange exposure). */
export function currencyExposure(i: Pick<MetricsInput, 'asOf' | 'reportingCurrency' | 'rates' | 'contracts' | 'lines' | 'invoices'>) {
  const live = i.contracts.filter((c) => LIVE.has(c.status));
  const arr = arrByTenant(i.contracts, i.lines, i.asOf);
  const rows = new Map<string, { contracted: Minor; backlog: Minor; arr: Minor; outstanding: Minor; collected: Minor }>();
  const row = (c: string) => { if (!rows.has(c)) rows.set(c, { contracted: 0, backlog: 0, arr: 0, outstanding: 0, collected: 0 }); return rows.get(c)!; };
  for (const c of live) { const r = row(c.currency); r.contracted += c.contracted_minor; r.backlog += c.backlog_minor; r.collected += c.collected_minor; }
  for (const m of arr.values()) for (const [c, v] of Object.entries(m)) row(c).arr += v;
  for (const inv of i.invoices) if (inv.balance_minor > 0) row(inv.currency).outstanding += inv.balance_minor;
  const conv = converter(i.reportingCurrency, i.rates, i.asOf);
  const out = [...rows.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([currency, r]) => {
    const rate = i.reportingCurrency ? rateOn(i.rates, currency, i.reportingCurrency, i.asOf) : null;
    const inReporting = (v: Minor) => (rate && i.reportingCurrency ? convert(v, currency, i.reportingCurrency, rate.rate) : null);
    return { currency, contracted_minor: r.contracted, backlog_minor: r.backlog, arr_minor: r.arr, outstanding_minor: r.outstanding, collected_minor: r.collected,
      rate: rate ? { value: rate.rate, effective_on: rate.effective_on, inverted: rate.inverted } : null,
      reporting: { contracted_minor: inReporting(r.contracted), backlog_minor: inReporting(r.backlog), arr_minor: inReporting(r.arr), outstanding_minor: inReporting(r.outstanding) } };
  });
  const totalBacklog = out.reduce((a, r) => a + (r.reporting.backlog_minor ?? 0), 0);
  return {
    as_of: i.asOf,
    reporting_currency: conv.currency,
    currencies: out.map((r) => ({ ...r, backlog_share: totalBacklog > 0 && r.reporting.backlog_minor !== null ? r.reporting.backlog_minor / totalBacklog : null,
      exposed: conv.currency !== null && r.currency !== conv.currency })),
    missing_rates: conv.currency ? out.filter((r) => r.rate === null).map((r) => r.currency) : [],
  };
}

export interface ScenarioYear { year: number; recurring_licensing_minor: Minor; implementation_minor: Minor; managed_operations_minor: Minor; unallocated_revenue_minor: Minor;
  gross_margin_pct: string | number | null; operating_expenses_minor: Minor | null }

/** §12: revenue, gross profit and illustrative EBITDA per year, and the cumulative revenue. */
export function scenarioOutputs(years: ScenarioYear[]) {
  let cumulative = 0;
  const rows = [...years].sort((a, b) => a.year - b.year).map((y) => {
    const revenue = Number(y.recurring_licensing_minor) + Number(y.implementation_minor) + Number(y.managed_operations_minor) + Number(y.unallocated_revenue_minor);
    cumulative += revenue;
    const gm = y.gross_margin_pct === null ? null : Number(y.gross_margin_pct);
    const grossProfit = gm === null ? null : Math.round(revenue * gm / 100);
    const ebitda = grossProfit === null || y.operating_expenses_minor === null ? null : grossProfit - Number(y.operating_expenses_minor);
    return { ...y, gross_margin_pct: gm, revenue_minor: revenue, gross_profit_minor: grossProfit, ebitda_minor: ebitda, cumulative_revenue_minor: cumulative };
  });
  return { years: rows, total_revenue_minor: cumulative };
}
