import { Checkbox, DateField, Link, StatusTag, Table, TextField, useI18n, useToast } from '@thyron/ui';
import { useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { useSession } from '../app/session.js';
import { ActionForm } from '../components/ActionForm.js';
import { Code, Facts, Loading, PageHeader, Section } from '../components/Layout.js';
import { LoadError } from '../components/Problem.js';
import { all, useLoad } from '../lib/load.js';
import { isCurrency, toMinor } from '../lib/money.js';
import type { PriceCatalogueItem, PriceCatalogueVersion } from '../lib/types.js';

const SECTIONS = ['licence', 'module', 'implementation', 'managed_service', 'sovereign'] as const;

function DraftCopy({ from, onDone }: { from: PriceCatalogueVersion; onDone: (id: string) => void }) {
  const { api } = useSession();
  const { t } = useI18n();
  const toast = useToast();
  const [start, setStart] = useState('');
  const [created, setCreated] = useState<string | null>(null);
  return (
    <ActionForm triggerLabel={t('ga.catalogue.draft')} title={t('ga.catalogue.draftTitle', { version: String(from.version_no) })} description={t('ga.catalogue.draftHint')}
      submitLabel={t('ga.catalogue.draftSubmit')} fields={{ effective_from: 'ga-pc-start' }} onOpen={() => { setStart(''); setCreated(null); }}
      validate={() => ({ effective_from: start ? undefined : t('ga.form.required') })}
      onSubmit={async (reason) => {
        const v = await api.post('/global/price-catalogue', { body: { from_version_id: from.id, effective_from: start, reason } });
        setCreated(v.id);
        toast.show({ message: t('ga.catalogue.drafted', { version: String(v.version_no) }), tone: 'success' });
      }} onDone={() => { if (created) onDone(created); }}>
      {(errors) => <DateField id="ga-pc-start" label={t('ga.catalogue.effectiveFrom')} required value={start} onChange={setStart} error={errors.fieldError('effective_from')} />}
    </ActionForm>
  );
}

function Publish({ version, onDone }: { version: PriceCatalogueVersion; onDone: () => void }) {
  const { api } = useSession();
  const { t } = useI18n();
  const toast = useToast();
  return (
    <ActionForm triggerLabel={t('ga.catalogue.publish')} triggerVariant="primary" title={t('ga.catalogue.publishTitle', { version: String(version.version_no) })}
      description={t('ga.catalogue.publishHint')} submitLabel={t('ga.catalogue.publishSubmit')}
      onSubmit={async (reason) => {
        await api.post('/global/price-catalogue/{versionId}/publish', { path: { versionId: version.id }, body: { reason } });
        toast.show({ message: t('ga.catalogue.published'), tone: 'success' });
      }} onDone={onDone} />
  );
}

function SetBand({ item, onDone }: { item: PriceCatalogueItem; onDone: () => void }) {
  const { api } = useSession();
  const { t } = useI18n();
  const toast = useToast();
  const empty = { currency: '', min: '', max: '', open: false };
  const [f, setF] = useState(empty);
  const ids = { currency: `ga-pb-cur-${item.id}`, min_minor: `ga-pb-min-${item.id}`, max_minor: `ga-pb-max-${item.id}` };
  return (
    <ActionForm triggerLabel={t('ga.catalogue.setBand')} triggerVariant="secondary" title={t('ga.catalogue.setBandTitle', { name: item.name })} description={t('ga.catalogue.setBandHint')}
      submitLabel={t('ga.catalogue.setBandSubmit')} reason="none" fields={ids} onOpen={() => setF(empty)}
      validate={() => {
        const cur = f.currency.trim().toUpperCase();
        const lo = isCurrency(cur) ? toMinor(f.min, cur) : null;
        const hi = isCurrency(cur) ? toMinor(f.max, cur) : null;
        return { currency: isCurrency(cur) ? undefined : t('ga.money.currencyHint'), min_minor: lo === null ? t('ga.money.amountInvalid') : undefined,
          max_minor: hi === null ? t('ga.money.amountInvalid') : lo !== null && hi < lo ? t('ga.catalogue.maxBelowMin') : undefined };
      }}
      onSubmit={async () => {
        const cur = f.currency.trim().toUpperCase();
        await api.put('/global/price-catalogue-items/{itemId}/bands/{currency}', { path: { itemId: item.id, currency: cur },
          body: { min_minor: toMinor(f.min, cur)!, max_minor: toMinor(f.max, cur)!, open_ended: f.open } });
        toast.show({ message: t('ga.catalogue.bandSet'), tone: 'success' });
      }} onDone={onDone}>
      {(errors) => (
        <>
          <TextField id={ids.currency} label={t('ga.field.currency')} hint={t('ga.money.currencyHint')} required dir="ltr" value={f.currency}
            onChange={(e) => setF({ ...f, currency: e.target.value })} error={errors.fieldError('currency')} />
          <TextField id={ids.min_minor} label={t('ga.catalogue.min')} required inputMode="decimal" dir="ltr" value={f.min} onChange={(e) => setF({ ...f, min: e.target.value })} error={errors.fieldError('min_minor')} />
          <TextField id={ids.max_minor} label={t('ga.catalogue.max')} required inputMode="decimal" dir="ltr" value={f.max} onChange={(e) => setF({ ...f, max: e.target.value })} error={errors.fieldError('max_minor')} />
          <Checkbox id={`ga-pb-open-${item.id}`} label={t('ga.catalogue.openEnded')} checked={f.open} onChange={(e) => setF({ ...f, open: e.target.checked })} />
        </>
      )}
    </ActionForm>
  );
}

/** The price catalogue's versions (staff only; never shown to customers or the public). */
export function PriceCatalogue() {
  const { api } = useSession();
  const { t, fmt } = useI18n();
  const navigate = useNavigate();
  const loaded = useLoad(() => all(api.paginate('/global/price-catalogue')));
  const versions = loaded.data;
  const current = versions?.find((v) => v.in_force) ?? versions?.find((v) => v.status === 'published');
  return (
    <>
      <PageHeader title={t('ga.catalogue.title')} intro={t('ga.catalogue.intro')} actions={current ? <DraftCopy from={current} onDone={(id) => navigate(`/price-catalogue/${id}`)} /> : undefined} />
      {loaded.loading && !versions ? <Loading /> : loaded.error !== null ? <LoadError error={loaded.error} onRetry={loaded.reload} /> : (
        <Table caption={t('ga.catalogue.caption')} rows={versions ?? []} rowKey={(r) => r.id} empty={t('ga.catalogue.none')}
          columns={[
            { key: 'no', header: t('ga.catalogue.version'), rowHeader: true, cell: (r) => <Link href={`/price-catalogue/${r.id}`}>{t('ga.catalogue.versionNo', { version: String(r.version_no) })}</Link> },
            { key: 'status', header: t('ga.field.status'), cell: (r) => <StatusTag status={r.status} /> },
            { key: 'from', header: t('ga.catalogue.effectiveFrom'), cell: (r) => fmt.calendarDate(r.effective_from) },
            { key: 'to', header: t('ga.catalogue.effectiveTo'), cell: (r) => (r.effective_to ? fmt.calendarDate(r.effective_to) : '—') },
            { key: 'items', header: t('ga.catalogue.items'), align: 'end', cell: (r) => fmt.number(r.items ?? 0) },
            { key: 'force', header: t('ga.catalogue.inForce'), cell: (r) => (r.in_force ? t('ga.catalogue.inForceYes') : '—') },
          ]} />
      )}
    </>
  );
}

export function PriceCatalogueVersionPage() {
  const { versionId = '' } = useParams();
  const { api } = useSession();
  const { t, fmt } = useI18n();
  const loaded = useLoad(() => api.get('/global/price-catalogue/{versionId}', { path: { versionId } }), [versionId]);
  const v = loaded.data;
  const crumbs = [{ label: t('ga.catalogue.title'), href: '/price-catalogue' }];
  if (loaded.loading && !v) return <><PageHeader title={t('ga.catalogue.title')} crumbs={crumbs} /><Loading /></>;
  if (loaded.error !== null || !v) return <><PageHeader title={t('ga.catalogue.title')} crumbs={crumbs} /><LoadError error={loaded.error} onRetry={loaded.reload} /></>;
  const draft = v.status === 'draft';
  const items = (v.items ?? []) as PriceCatalogueItem[];
  return (
    <>
      <PageHeader title={t('ga.catalogue.versionNo', { version: String(v.version_no) })} crumbs={crumbs} intro={t('ga.catalogue.intro')}
        actions={draft ? <Publish version={v} onDone={loaded.reload} /> : undefined} />
      <Facts items={[
        { label: t('ga.field.status'), value: <StatusTag status={v.status} /> }, { label: t('ga.catalogue.effectiveFrom'), value: fmt.calendarDate(v.effective_from) },
        { label: t('ga.catalogue.effectiveTo'), value: v.effective_to ? fmt.calendarDate(v.effective_to) : null }, { label: t('ga.catalogue.basis'), value: v.basis_note },
      ]} />
      {SECTIONS.map((section) => (
        <Section key={section} id={`ga-pc-${section}`} title={t(`ga.catalogueSection.${section}`)}>
          <Table caption={t(`ga.catalogueSection.${section}`)} rows={items.filter((i) => i.section === section)} rowKey={(r) => r.id} empty={t('ga.catalogue.noItems')}
            columns={[
              { key: 'name', header: t('ga.field.name'), rowHeader: true, cell: (r) => <>{r.name} <Code>{r.code}</Code></> },
              { key: 'basis', header: t('ga.catalogue.basisShort'), cell: (r) => t(`ga.pricingBasis.${r.pricing_basis}`) },
              { key: 'bands', header: t('ga.catalogue.bands'), cell: (r) => (r.pricing_method !== 'band' ? t(`ga.pricingMethod.${r.pricing_method}`)
                : (r.bands ?? []).length === 0 ? '—' : (r.bands ?? []).map((b) => (
                  <span key={b.currency} className="ga-band" data-band={b.currency}>
                    {b.open_ended ? t('ga.catalogue.bandOpen', { min: fmt.moneyMinor(b.min_minor, b.currency) })
                      : t('ga.catalogue.band', { min: fmt.moneyMinor(b.min_minor, b.currency), max: fmt.moneyMinor(b.max_minor, b.currency) })}
                  </span>))) },
              { key: 'notes', header: t('ga.catalogue.notes'), cell: (r) => r.notes ?? '—' },
              ...(draft ? [{ key: 'act', header: t('ga.field.actions'), cell: (r: PriceCatalogueItem) => (r.pricing_method === 'band' ? <SetBand item={r} onDone={loaded.reload} /> : null) }] : []),
            ]} />
        </Section>
      ))}
    </>
  );
}
