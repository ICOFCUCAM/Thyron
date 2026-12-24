import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { explainHealth, HEALTH_RULES } from '../../src/success/health';
import { invoiceFailureReason } from '../../src/success/invoice-failures';
import { generateSampleDataset, SampleLanguageUnsupported, SAMPLE_LANGUAGES } from '../../src/success/sample-data';
import { businessReviewPdf, certificatePdf, invoicePdf, money, pilotReportPdf } from '../../src/success/success-pdf';
import { parse } from 'yaml';
import { ONBOARDING_STEPS, reviewPeriod } from '../../src/success/success.controller';

// Milestone M22, workstream E: the sandbox's example data, the health score's explanations, the success documents and the refusal reasons.
const migration = (n: string) => readFileSync(join(__dirname, '../../../../database/migrations', n), 'utf8');
const text = (pdf: Buffer) => pdf.toString('latin1');

describe('sample data for the training sandbox', () => {
  it('is generated in the language and time zone the trainer chooses; nothing is assumed', () => {
    const d = generateSampleDataset({ language: 'fr', timeZone: 'Europe/Paris', seed: 7 });
    expect(d).toMatchObject({ synthetic: true, language: 'fr', time_zone: 'Europe/Paris', label: 'Données d\'exemple :' });
    expect(() => generateSampleDataset({ language: 'de', timeZone: 'Europe/Berlin', seed: 1 })).toThrow(SampleLanguageUnsupported);
    expect(SAMPLE_LANGUAGES.sort()).toEqual(['ar', 'en', 'fr']);
  });

  it.each(SAMPLE_LANGUAGES)('labels every name and title as example data (%s)', (language) => {
    const d = generateSampleDataset({ language, timeZone: 'UTC', seed: 3 });
    const names = [...d.sources.map((s) => s.name), ...d.alerts.map((a) => a.title), ...d.incidents.map((i) => i.title), ...d.content.map((c) => c.title)];
    expect(names.length).toBeGreaterThan(10);
    for (const n of names) expect(n.startsWith(d.label)).toBe(true);
    for (const c of d.content) expect(c.body.startsWith(d.label)).toBe(true);
    expect(d.organisations.length).toBeGreaterThan(0);
  });

  it('is deterministic for a seed and differs across seeds', () => {
    const a = generateSampleDataset({ language: 'en', timeZone: 'UTC', seed: 42 });
    expect(generateSampleDataset({ language: 'en', timeZone: 'UTC', seed: 42 })).toEqual(a);
    const others = [1, 2, 3, 4, 5].map((seed) => JSON.stringify(generateSampleDataset({ language: 'en', timeZone: 'UTC', seed })));
    expect(new Set(others).size).toBeGreaterThan(1);
  });

  it('names no real country, capital or institution, and nothing that could publish or connect', () => {
    const all = SAMPLE_LANGUAGES.map((language) => JSON.stringify(generateSampleDataset({ language, timeZone: 'UTC', seed: 11 }))).join(' ');
    for (const real of ['Uganda', 'Kampala', 'Kenya', 'Nairobi', 'France', 'Paris', 'United States', 'Washington', 'Ouganda', 'أوغندا', 'كمبالا', 'Parliament of', 'Police'])
      expect(all).not.toContain(real);
    for (const field of ['account', 'platform', 'token', 'url', 'email']) expect(all).not.toMatch(new RegExp(`"${field}[a-z_]*":`));
  });
});

describe('the health score explained (no black box)', () => {
  it('has an explanation for every rule the database returns', () => {
    const rules = [...migration('0069_customer_success.sql').matchAll(/'rule', '([a-z0-9_]+)'/g)].map((m) => m[1]!);
    expect(rules.length).toBe(4);
    for (const r of rules) expect(Object.keys(HEALTH_RULES)).toContain(r);
  });

  it('says what was counted and how it became the score', () => {
    const h = explainHealth({ tenant_id: 't', score: 52, band: 'watch', method: 'Weighted mean of the components that have data.', components: [
      { code: 'adoption', score: 50, weight: 35, rule: 'active_share_60', inputs: { active_people_30d: 3, people_with_membership: 10, active_share: 0.3 } },
      { code: 'usage', score: 40, weight: 25, rule: 'core_activities_20_each', inputs: { activities_used: 2, activities_total: 5, publications: 4, approvals: 1 } },
      { code: 'issues', score: 80, weight: 25, rule: 'deductions', inputs: { failed_publishing_jobs_30d: 0, overdue_invoices: 1, dead_lettered_events: 0 } },
      { code: 'renewal', score: null, weight: 15, rule: 'days_to_term_end', inputs: {} },
    ] });
    expect(h.components[0]!.explanation).toContain('3 of 10 people');
    expect(h.components[0]!.explanation).toContain('30 %');
    expect(h.components[1]!.explanation).toContain('2 of 5 core activities');
    expect(h.components[2]!.explanation).toContain('1 found');
    expect(h.components[3]!.explanation).toContain('No licence in force');
    expect(h.explanation).toContain('healthy at 70');
  });
});

describe('customer success documents', () => {
  it('a certificate carries its verification code on the brand', () => {
    const pdf = certificatePdf({ language: 'en', holder_name: 'Amina Okello', course_title: 'Getting started with THYRON', track: 'customer',
      issued_at: '2026-12-24T10:00:00Z', verification_code: 'THY-ABCD-EFGH-JKLM', score_pct: 100, revoked: false, organisation: 'Example Ministry' });
    expect(text(pdf).startsWith('%PDF-1.7')).toBe(true);
    expect(text(pdf)).toContain('(Verification code: THY-ABCD-EFGH-JKLM)');
    expect(text(pdf)).toContain('(Amina Okello)');
    expect(text(pdf)).not.toContain('REVOKED');
    expect(text(certificatePdf({ language: 'fr', holder_name: 'A', course_title: 'C', track: 'partner', issued_at: '2026-12-24T10:00:00Z',
      verification_code: 'THY-ABCD-EFGH-JKLM', score_pct: 80, revoked: true, organisation: null }))).toContain('(R\\311VOQU\\311)');
  });

  it('an invoice prints the country configuration it was issued under, in the invoice\'s currency', () => {
    const pdf = text(invoicePdf({ language: 'en', invoice_number: 'ZZ-INV-000001', invoice_type: 'licence', issued_at: '2026-12-01T00:00:00Z', due_at: '2026-12-31',
      currency: 'EUR', amount_minor: 100000, tax_minor: 18000, total_minor: 118000, paid_minor: 18000, credited_minor: 0, balance_minor: 100000, customer: 'Customer',
      localisation: { language: 'en', country_code: 'ZZ', config_version: 2, legal_entity: { name: 'THYRON Testland Ltd' }, tax_identifiers: [{ scheme: 'TIN', value: '123' }],
        wording: { title: 'Tax invoice', lines: ['Required wording line'] } },
      tax_lines: [{ code: 'vat', label: 'VAT', rate_pct: 18, amount_minor: 18000 }], payments: [{ received_on: '2026-12-02', amount_minor: 18000, reference: 'Ref 1' }] }));
    expect(pdf).toContain('(Tax invoice ZZ-INV-000001)');
    expect(pdf).toContain('THYRON Testland Ltd');
    expect(pdf).toContain('(TIN 123)');
    expect(pdf).toContain('EUR 1,180.00');
    expect(pdf).toContain('Required wording line');
    expect(money(5000, 'UGX')).toBe('UGX 5,000');   // zero-decimal currency: digits from the runtime, not assumed
  });

  it('a pilot review report shows each criterion, its owner, due date and how it was measured', () => {
    const pdf = text(pilotReportPdf({ language: 'en', customer: 'Customer', use_cases: ['Alert triage'], modules: ['media_monitoring'], period_start: '2026-10-01',
      period_end: '2026-12-31', status: 'evaluating', evaluator: null, independent_evaluation: false, result: null, evaluation_summary: null, generated_at: '2026-12-24T00:00:00Z',
      criteria: [{ criterion: 'Alerts triaged', measure: 'count', target: 'at least 50', metric: 'alerts_triaged', owner_party: 'customer', owner_name: 'Head of comms',
        due_on: '2026-12-15', measured_result: '62 alerts (target at least 50)', measured_from: 'product_data', met: true },
      { criterion: 'Training done', measure: 'manual', target: 'all staff', metric: null, owner_party: 'thyron', owner_name: 'Success manager', due_on: null,
        measured_result: null, measured_from: null, met: null }] }));
    expect(pdf).toContain('(Success criteria \\(1 / 2 met\\))');
    expect(pdf).toContain('from product data');
    expect(pdf).toContain('Not measured yet');
    expect(pdf).toContain('Head of comms');
  });

  it('a business review compares with the customer\'s own previous period and names no benchmark', () => {
    const pdf = text(businessReviewPdf({ language: 'en', customer: 'Customer', from: '2026-10-01', to: '2027-01-01', generated_at: '2026-12-24T00:00:00Z',
      totals: { publications: 30, alerts_triaged: 12 }, previous: { publications: 20, alerts_triaged: 0 },
      monthly: [{ month: '2026-10', values: { publications: 10 } }, { month: '2026-11', values: { publications: 20 } }], sources_registered: 4, connected_accounts: 2 }));
    expect(pdf).toContain('+50 %');
    expect(pdf).toContain('No benchmarks');
    expect(pdf).toContain('Training sandbox activity is left out');
  });
});

describe('requests and refusals', () => {
  it('a review period is required, bounded and never assumed', () => {
    expect(() => reviewPeriod({})).toThrow();
    expect(() => reviewPeriod({ from: '2026-01-01', to: '2027-06-01' })).toThrow();
    expect(() => reviewPeriod({ from: '2026-02-01', to: '2026-01-01' })).toThrow();
    expect(reviewPeriod({ from: '2026-10-01', to: '2027-01-01' })).toEqual({ from: '2026-10-01', to: '2027-01-01' });
  });

  it('the onboarding wizard has the five steps, each on an existing operation', () => {
    expect(ONBOARDING_STEPS.map((s) => s.code)).toEqual(['organisation', 'people', 'accounts', 'sources', 'alert_rule']);
    const contract = readFileSync(join(__dirname, '../../../../packages/contracts/openapi/thyron-api-v1.yaml'), 'utf8');
    for (const s of ONBOARDING_STEPS) expect(contract).toContain(`operationId: ${s.operation}\n`);
    // Each step is offered to exactly the roles its operation allows.
    const doc = parse(contract) as { paths: Record<string, Record<string, { operationId?: string; 'x-thyron-roles'?: string[] }>> };
    const ops = new Map(Object.values(doc.paths).flatMap((p) => Object.values(p)).filter((o) => o?.operationId).map((o) => [o.operationId!, o['x-thyron-roles'] ?? []]));
    for (const s of ONBOARDING_STEPS) expect([...s.roles].sort()).toEqual([...ops.get(s.operation)!].sort());
  });

  it('counts an invoice that could not be generated by reason, not the caller\'s own mistakes', () => {
    expect(invoiceFailureReason({ code: '23514', hint: 'billing.country_config_required' })).toBe('country_config_missing');
    expect(invoiceFailureReason({ code: '23514', hint: 'billing.currency_not_configured' })).toBe('currency_not_configured');
    expect(invoiceFailureReason({ code: '23514', hint: 'billing.exceeds_value_line' })).toBeNull();
    expect(invoiceFailureReason({ status: 404 })).toBeNull();
    expect(invoiceFailureReason({ code: '57P01' })).toBe('unexpected');
    expect(invoiceFailureReason(new Error('connection reset'))).toBe('unexpected');
  });
});
