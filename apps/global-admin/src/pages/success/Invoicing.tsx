import { Badge, Button, StatusTag, Table, TextArea, TextField, useI18n } from '@thyron/ui';
import { useEffect, useState } from 'react';
import { useSession } from '../../app/session.js';
import { ActionForm } from '../../components/ActionForm.js';
import { Code, PageHeader, Section } from '../../components/Layout.js';
import { LoadError } from '../../components/Problem.js';
import { useLoad } from '../../lib/load.js';
import type { InvoiceCountryConfig } from '../../lib/types.js';
import { savePdf } from './pdf.js';

/** Invoice types a tax rule recorded here applies to (all of them; a finer rule is a new version). */
const INVOICE_TYPES = ['licence', 'maintenance', 'module', 'implementation', 'managed_service', 'usage', 'infrastructure', 'training'] as const;

/**
 * Invoicing by country (M22, review item 240). Each country's legal entity,
 * tax identifiers and rules, numbering, wording, language and currencies are
 * recorded as a draft and approved by another commercial administrator who
 * names the counsel and the accountant who confirmed them. An invoice is
 * issued only under the approved configuration of the customer's country:
 * there is no default country, entity or tax.
 */
export function Invoicing() {
  const { api } = useSession();
  const { t } = useI18n();
  useEffect(() => { document.title = `${t('ga.nav.invoicing')} · ${t('ga.brand.title')}`; }, [t]);
  const q = useLoad(async () => api.get('/global/invoice-country-configs'), []);
  const rows = (q.data ?? []) as InvoiceCountryConfig[];
  return (
    <div className="ga-page">
      <PageHeader title={t('ga.invoicing.title')} intro={t('ga.invoicing.intro')} actions={<RecordConfig onDone={q.reload} />} />
      {q.error !== null && <LoadError error={q.error} onRetry={q.reload} />}
      <Section id="ga-invoicing" title={t('ga.invoicing.list')}>
        <Table caption={t('ga.invoicing.list')} rows={rows} rowKey={(r) => r.id} empty={t('ga.invoicing.none')} loading={q.loading}
          columns={[
            { key: 'country', header: t('ga.invoicing.country'), rowHeader: true, cell: (r) => <Code>{r.country_code}</Code> },
            { key: 'version', header: t('ga.invoicing.version'), align: 'end', cell: (r) => r.version },
            { key: 'status', header: t('ga.field.status'), cell: (r) => <StatusTag status={r.status} /> },
            { key: 'entity', header: t('ga.invoicing.entity'), cell: (r) => (r.legal_entity as { name?: string }).name ?? '—' },
            { key: 'tax', header: t('ga.invoicing.tax'), cell: (r) => r.tax_rules.map((x) => `${x.label} ${x.rate_pct} %`).join('; ') || '—' },
            { key: 'cur', header: t('ga.invoicing.currencies'), cell: (r) => <Code>{r.currencies.join(', ')}</Code> },
            { key: 'numbering', header: t('ga.invoicing.numbering'), cell: (r) => <Code>{`${r.number_prefix}-${'0'.repeat(Math.max(0, (r.number_padding ?? 6) - 1))}1`}</Code> },
            { key: 'note', header: t('ga.invoicing.confirmation'), cell: (r) => (r.status === 'approved'
              ? t('ga.invoicing.confirmedBy', { counsel: r.counsel_confirmed_by ?? '', accountant: r.accountant_confirmed_by ?? '' })
              : <Badge tone="warning">{r.confirmation_note ?? t('ga.invoicing.notConfirmed')}</Badge>) },
            { key: 'act', header: t('ga.field.actions'), cell: (r) => (r.status === 'draft' ? <Approve config={r} onDone={q.reload} /> : null) },
          ]} />
      </Section>
      <InvoicePdf />
    </div>
  );
}

function Approve({ config, onDone }: { config: InvoiceCountryConfig; onDone: () => void }) {
  const { api } = useSession();
  const { t } = useI18n();
  const [counsel, setCounsel] = useState('');
  const [accountant, setAccountant] = useState('');
  const ids = { counsel_confirmed_by: `ga-ic-c-${config.id.slice(0, 8)}`, accountant_confirmed_by: `ga-ic-a-${config.id.slice(0, 8)}` };
  return (
    <ActionForm triggerLabel={t('ga.invoicing.approve')} title={t('ga.invoicing.approveTitle', { country: config.country_code, version: config.version })}
      description={t('ga.invoicing.approveHint')} submitLabel={t('ga.invoicing.approve')} reason="none" fields={ids} onOpen={() => { setCounsel(''); setAccountant(''); }} onDone={onDone}
      validate={() => ({ counsel_confirmed_by: counsel.trim().length >= 2 ? undefined : t('ga.form.required'), accountant_confirmed_by: accountant.trim().length >= 2 ? undefined : t('ga.form.required') })}
      onSubmit={async () => { await api.post('/global/invoice-country-configs/{configId}/approval', { path: { configId: config.id }, body: { counsel_confirmed_by: counsel.trim(), accountant_confirmed_by: accountant.trim() } }); }}>
      {(errors) => (
        <>
          <TextField id={ids.counsel_confirmed_by} label={t('ga.invoicing.counsel')} required value={counsel} onChange={(e) => setCounsel(e.target.value)} error={errors.fieldError('counsel_confirmed_by')} />
          <TextField id={ids.accountant_confirmed_by} label={t('ga.invoicing.accountant')} required value={accountant} onChange={(e) => setAccountant(e.target.value)} error={errors.fieldError('accountant_confirmed_by')} />
        </>
      )}
    </ActionForm>
  );
}

function RecordConfig({ onDone }: { onDone: () => void }) {
  const { api } = useSession();
  const { t } = useI18n();
  const empty = { country: '', entity: '', address: '', registration: '', language: '', currencies: '', prefix: '', taxLabel: '', taxRate: '', title: '', lines: '', note: '' };
  const [f, setF] = useState(empty);
  const ids = { country_code: 'ga-ic-country', legal_entity: 'ga-ic-entity', invoice_language: 'ga-ic-lang', currencies: 'ga-ic-cur', number_prefix: 'ga-ic-prefix',
    tax_rules: 'ga-ic-tax', invoice_wording: 'ga-ic-wording', confirmation_note: 'ga-ic-note' };
  const set = (k: keyof typeof empty) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  return (
    <ActionForm triggerLabel={t('ga.invoicing.record')} title={t('ga.invoicing.record')} description={t('ga.invoicing.recordHint')} submitLabel={t('ga.invoicing.recordSubmit')}
      reason="none" fields={ids} onOpen={() => setF(empty)} onDone={onDone}
      validate={() => ({
        country_code: /^[A-Za-z]{2}$/.test(f.country.trim()) ? undefined : t('ga.invoicing.countryHint'),
        legal_entity: f.entity.trim().length >= 2 ? undefined : t('ga.form.required'),
        invoice_language: /^[a-z]{2,3}$/.test(f.language.trim()) ? undefined : t('ga.invoicing.languageHint'),
        currencies: f.currencies.split(',').map((x) => x.trim()).filter(Boolean).every((c) => /^[A-Za-z]{3}$/.test(c)) && f.currencies.trim() ? undefined : t('ga.invoicing.currenciesHint'),
        number_prefix: /^[A-Z][A-Z0-9-]{0,15}$/.test(f.prefix.trim()) ? undefined : t('ga.invoicing.prefixHint'),
        tax_rules: !f.taxLabel.trim() || /^\d+(\.\d+)?$/.test(f.taxRate.trim()) ? undefined : t('ga.invoicing.taxHint'),
      })}
      onSubmit={async () => {
        await api.post('/global/invoice-country-configs', { body: {
          country_code: f.country.trim().toUpperCase(),
          legal_entity: { name: f.entity.trim(), ...(f.address.trim() ? { address: f.address.trim() } : {}), ...(f.registration.trim() ? { registration_number: f.registration.trim() } : {}) },
          invoice_language: f.language.trim(), currencies: f.currencies.split(',').map((x) => x.trim().toUpperCase()).filter(Boolean), number_prefix: f.prefix.trim(),
          tax_rules: f.taxLabel.trim() ? [{ code: 'tax_1', label: f.taxLabel.trim(), rate_pct: Number(f.taxRate), applies_to: [...INVOICE_TYPES] }] : [],
          invoice_wording: { ...(f.title.trim() ? { title: f.title.trim() } : {}), lines: f.lines.split('\n').map((x) => x.trim()).filter(Boolean) },
          ...(f.note.trim() ? { confirmation_note: f.note.trim() } : {}) } });
      }}>
      {(errors) => (
        <>
          <p className="ga-muted">{t('ga.invoicing.noDefaults')}</p>
          <TextField id={ids.country_code} label={t('ga.invoicing.country')} hint={t('ga.invoicing.countryHint')} dir="ltr" required value={f.country} onChange={set('country')} error={errors.fieldError('country_code')} />
          <TextField id={ids.legal_entity} label={t('ga.invoicing.entity')} required value={f.entity} onChange={set('entity')} error={errors.fieldError('legal_entity')} />
          <TextField id="ga-ic-address" label={t('ga.invoicing.address')} value={f.address} onChange={set('address')} />
          <TextField id="ga-ic-reg" label={t('ga.invoicing.registration')} value={f.registration} onChange={set('registration')} />
          <TextField id={ids.invoice_language} label={t('ga.invoicing.language')} hint={t('ga.invoicing.languageHint')} dir="ltr" required value={f.language} onChange={set('language')} error={errors.fieldError('invoice_language')} />
          <TextField id={ids.currencies} label={t('ga.invoicing.currencies')} hint={t('ga.invoicing.currenciesHint')} dir="ltr" required value={f.currencies} onChange={set('currencies')} error={errors.fieldError('currencies')} />
          <TextField id={ids.number_prefix} label={t('ga.invoicing.prefix')} hint={t('ga.invoicing.prefixHint')} dir="ltr" required value={f.prefix} onChange={set('prefix')} error={errors.fieldError('number_prefix')} />
          <TextField id={ids.tax_rules} label={t('ga.invoicing.taxLabel')} value={f.taxLabel} onChange={set('taxLabel')} error={errors.fieldError('tax_rules')} />
          <TextField id="ga-ic-rate" type="number" inputMode="decimal" label={t('ga.invoicing.taxRate')} value={f.taxRate} onChange={set('taxRate')} />
          <TextField id={ids.invoice_wording} label={t('ga.invoicing.wordingTitle')} value={f.title} onChange={set('title')} error={errors.fieldError('invoice_wording')} />
          <TextArea id="ga-ic-lines" label={t('ga.invoicing.wordingLines')} hint={t('ga.invoicing.wordingLinesHint')} value={f.lines} onChange={set('lines')} />
          <TextArea id={ids.confirmation_note} label={t('ga.invoicing.note')} hint={t('ga.invoicing.noteHint')} value={f.note} onChange={set('note')} error={errors.fieldError('confirmation_note')} />
        </>
      )}
    </ActionForm>
  );
}

/** An issued invoice's PDF by its id (from the customer's finance page). */
function InvoicePdf() {
  const { api } = useSession();
  const { t } = useI18n();
  const [id, setId] = useState('');
  const [error, setError] = useState<unknown>(null);
  async function get() {
    setError(null);
    try { savePdf(await api.get('/global/invoices/{invoiceId}/pdf', { path: { invoiceId: id.trim() } }), `invoice-${id.trim()}.pdf`); } catch (e) { setError(e); }
  }
  return (
    <Section id="ga-invoice-pdf" title={t('ga.invoicing.pdf')}>
      <div className="ga-actions">
        <TextField id="ga-inv-id" label={t('ga.invoicing.invoiceId')} dir="ltr" value={id} onChange={(e) => setId(e.target.value)} />
        <Button variant="secondary" disabled={!/^[0-9a-f-]{36}$/i.test(id.trim())} onClick={() => void get()}>{t('ga.invoicing.downloadPdf')}</Button>
      </div>
      {error !== null && <LoadError error={error} />}
    </Section>
  );
}
