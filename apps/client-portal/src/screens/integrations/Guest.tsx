import { Button, Table, useI18n, useToast, type Column } from '@thyron/ui';
import { isApiError } from '@thyron/web-core';
import { useState } from 'react';
import { useParams } from 'react-router';
import { AppLink, DataCard, Facts, Loading, Page, ProblemNotice } from '../../app/components.js';
import { useRuntime } from '../../app/context.js';
import { useSession } from '../../app/session.js';
import { useQuery } from '../../lib/async.js';
import type { GuestCase } from '../../lib/types.js';
import { When } from '../shared.js';
import { downloadFrom } from './shown-once.js';

/** External counsel (M21): the one case each grant opens, until it ends. No channels, meetings or other cases. */
export function GuestCasesScreen() {
  const { t } = useI18n();
  const { api } = useSession();
  const list = useQuery((signal) => api.get('/guest/cases', { signal }), []);
  const columns: Column<GuestCase>[] = [
    { key: 'number', header: t('app.guest.case'), rowHeader: true, cell: (c) => <AppLink to={`/guest/cases/${c.id}`}>{c.case_number} · {c.title}</AppLink> },
    { key: 'until', header: t('app.guest.until'), cell: (c) => <When value={c.access_until} /> },
  ];
  return (
    <Page title={t('app.guest.title')} intro={t('app.guest.intro')}>
      <DataCard title={t('app.guest.cases')} query={list} empty={(d) => d.length === 0}>
        {(d) => <Table caption={t('app.guest.cases')} columns={columns} rows={d} rowKey={(c) => c.id} />}
      </DataCard>
    </Page>
  );
}

export function GuestCaseScreen() {
  const { t } = useI18n();
  const { caseId = '' } = useParams();
  const { api } = useSession();
  const runtime = useRuntime();
  const toast = useToast();
  const item = useQuery((signal) => api.get('/guest/cases/{caseId}', { path: { caseId }, signal }), [caseId]);
  const [error, setError] = useState<unknown>(null);
  if (item.error) return <Page title={t('app.guest.title')}>{isApiError(item.error) && item.error.status === 404 ? <p>{t('app.guest.ended')}</p> : <ProblemNotice error={item.error} />}</Page>;
  if (!item.data) return <Page title={t('app.guest.title')}><Loading /></Page>;
  const c = item.data;
  async function download() {
    setError(null);
    try {
      await downloadFrom(runtime, `/guest/cases/${c.id}/download`, `${c.case_number}.json`);
      toast.show({ message: t('app.guest.downloaded'), tone: 'success' });
    } catch (e) { setError(e); }
  }
  return (
    <Page title={`${c.case_number} · ${c.title}`}>
      <p className="cp-breadcrumb"><AppLink to="/guest">{t('app.guest.back')}</AppLink></p>
      <p className="cp-notice" role="note">{t('app.guest.watermarkNote')}</p>
      <Facts items={[
        [t('app.guest.until'), <When value={c.access_until} />],
        !!c.purpose && [t('app.guest.purpose'), c.purpose],
        !!c.status && [t('app.common.status'), c.status],
        [t('app.guest.opened'), <When value={c.opened_at} />],
      ]} />
      <section className="cp-panel" aria-labelledby="cp-guest-findings">
        <h2 id="cp-guest-findings">{t('app.guest.findings')}</h2>
        {(c.findings ?? []).length === 0 ? <p>{t('app.guest.noFindings')}</p> : (
          <ul className="cp-list">{(c.findings ?? []).map((f, i) => <li key={String((f as { id?: string }).id ?? i)}>{String((f as { statement?: string }).statement ?? '')}</li>)}</ul>
        )}
      </section>
      {error !== null && <ProblemNotice error={error} />}
      <Button variant="primary" onClick={() => void download()}>{t('app.guest.download')}</Button>
    </Page>
  );
}
