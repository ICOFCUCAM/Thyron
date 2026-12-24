import { Badge, Button, ConfirmAction, Form, Select, Table, TextField, useCursorPagination, useFormErrors, useI18n, useToast, type Column } from '@thyron/ui';
import { useState } from 'react';
import { AccessNotice, DataCard, Page, ProblemNotice } from '../../app/components.js';
import { useSession } from '../../app/session.js';
import { collect, useQuery } from '../../lib/async.js';
import type { Watchlist, WatchlistEntry } from '../../lib/types.js';
import { ALERT_SEVERITIES } from '../../lib/vocabulary.js';
import { When } from '../shared.js';
import { IntelNav, useAction } from './common.js';

const ENTRY_TYPES = ['topic', 'term', 'official_account', 'individual'] as const;
type EntryType = (typeof ENTRY_TYPES)[number];

/**
 * Watchlists (M21): topics, terms and official accounts that raise an alert
 * (WCH-01) when a new observation names them. A private individual is added
 * only by a case investigator under an active legal authorisation that
 * permits it, and the alert never names the person.
 */
export function WatchlistsScreen() {
  const { t } = useI18n();
  const { api, can, access } = useSession();
  const toast = useToast();
  const [open, setOpen] = useState<Watchlist | null>(null);
  const [creating, setCreating] = useState(false);
  const list = useCursorPagination((cursor) => api.page('/intelligence/watchlists', { query: { limit: 20, ...(cursor ? { cursor } : {}) } }), []);
  if (!can('listWatchlists')) return <Page title={t('app.intel.watch.title')}><IntelNav /><AccessNotice access={access('listWatchlists')} /></Page>;
  const columns: Column<Watchlist>[] = [
    { key: 'name', header: t('app.intel.watch.name'), rowHeader: true, cell: (w) => (
      <Button variant="ghost" aria-expanded={open?.id === w.id} onClick={() => setOpen(open?.id === w.id ? null : w)}>{w.name}</Button>) },
    { key: 'alerts', header: t('app.intel.watch.alerts'), cell: (w) => (w.alert_severity ? t(`app.alertSeverity.${w.alert_severity}`) : t('app.intel.watch.noAlerts')) },
    { key: 'entries', header: t('app.intel.watch.entries'), cell: (w) => w.entries },
    { key: 'hits', header: t('app.intel.watch.hits'), cell: (w) => w.hits },
    { key: 'status', header: t('app.common.status'), cell: (w) => <Badge tone={w.status === 'active' ? 'success' : 'neutral'}>{t(`app.intel.watch.status.${w.status}`)}</Badge> },
    ...(can('updateWatchlist') ? [{ key: 'actions', header: t('app.common.actions'), cell: (w: Watchlist) => (w.status === 'active' ? (
      <ConfirmAction triggerLabel={t('app.intel.watch.retire')} triggerVariant="secondary" title={t('app.intel.watch.retireTitle', { name: w.name })} confirmLabel={t('app.intel.watch.retire')}
        onConfirm={async (reason) => {
          await api.patch('/intelligence/watchlists/{watchlistId}', { path: { watchlistId: w.id }, body: { status: 'retired', reason } });
          toast.show({ message: t('app.intel.watch.retired'), tone: 'success' }); list.reload();
        }} />) : null) }] : []),
  ];
  return (
    <Page title={t('app.intel.watch.title')} intro={t('app.intel.watch.intro')}
      actions={can('createWatchlist') && !creating ? <Button variant="primary" onClick={() => setCreating(true)}>{t('app.intel.watch.create')}</Button> : undefined}>
      <IntelNav />
      {creating && <CreateForm onDone={() => { setCreating(false); list.reload(); }} />}
      {list.error ? <ProblemNotice error={list.error} /> : (
        <Table caption={t('app.intel.watch.caption')} columns={columns} rows={list.items} rowKey={(w) => w.id} loading={list.loading} pagination={list.pagination} empty={t('app.intel.watch.empty')} />
      )}
      {open && <WatchlistDetail watchlist={open} onChanged={() => list.reload()} />}
    </Page>
  );
}

function CreateForm({ onDone }: { onDone: () => void }) {
  const { t } = useI18n();
  const { api } = useSession();
  const toast = useToast();
  const [name, setName] = useState('');
  const [severity, setSeverity] = useState('medium');
  const act = useAction();
  const errors = useFormErrors(act.error, { name: 'cp-watch-name', alert_severity: 'cp-watch-sev' });
  async function submit() {
    if (await act.run(async () => {
      await api.post('/intelligence/watchlists', { body: { name: name.trim(), ...(severity ? { alert_severity: severity as (typeof ALERT_SEVERITIES)[number] } : {}) } });
    })) { toast.show({ message: t('app.intel.watch.created'), tone: 'success' }); onDone(); }
  }
  return (
    <Form onSubmit={() => void submit()} errors={errors} aria-labelledby="cp-watch-new" className="cp-panel">
      <h2 id="cp-watch-new">{t('app.intel.watch.create')}</h2>
      <TextField id="cp-watch-name" label={t('app.intel.watch.name')} required value={name} error={errors.fieldError('name')} onChange={(e) => setName(e.target.value)} />
      <Select id="cp-watch-sev" label={t('app.intel.watch.alerts')} value={severity} onChange={(e) => setSeverity(e.target.value)}
        options={[{ value: '', label: t('app.intel.watch.noAlerts') }, ...ALERT_SEVERITIES.map((s) => ({ value: s, label: t(`app.alertSeverity.${s}`) }))]} />
      <div className="cp-row">
        <Button variant="primary" type="submit" loading={act.busy}>{t('app.intel.watch.create')}</Button>
        <Button onClick={onDone} disabled={act.busy}>{t('app.common.cancel')}</Button>
      </div>
    </Form>
  );
}

function WatchlistDetail({ watchlist, onChanged }: { watchlist: Watchlist; onChanged: () => void }) {
  const { t } = useI18n();
  const { api, can, me } = useSession();
  const toast = useToast();
  const [nonce, setNonce] = useState(0);
  const entries = useQuery((signal) => api.get('/intelligence/watchlists/{watchlistId}/entries', { path: { watchlistId: watchlist.id }, signal }), [watchlist.id, nonce]);
  const hits = useQuery((signal) => api.page('/intelligence/watchlists/{watchlistId}/hits', { path: { watchlistId: watchlist.id }, query: { limit: 20 }, signal }), [watchlist.id, nonce]);
  const investigator = me.roles.includes('case_investigator');
  const types = ENTRY_TYPES.filter((x) => x !== 'individual' || investigator);
  const [type, setType] = useState<EntryType>('term');
  const [value, setValue] = useState('');
  const [authorisation, setAuthorisation] = useState('');
  const auths = useQuery((signal) => collect(api.paginate('/intelligence/legal-authorisations', { signal })), [], type === 'individual' && can('listLegalAuthorisations'));
  const act = useAction();
  const errors = useFormErrors(act.error, { entry_type: 'cp-entry-type', value: 'cp-entry-value', authorisation_id: 'cp-entry-auth' });
  async function add() {
    if (await act.run(async () => {
      await api.post('/intelligence/watchlists/{watchlistId}/entries', { path: { watchlistId: watchlist.id }, body: {
        entry_type: type, value: value.trim(), ...(type === 'individual' ? { authorisation_id: authorisation } : {}) } });
    })) { toast.show({ message: t('app.intel.watch.entryAdded'), tone: 'success' }); setValue(''); setNonce((n) => n + 1); onChanged(); }
  }
  async function remove(e: WatchlistEntry) {
    if (await act.run(async () => { await api.post('/intelligence/watchlist-entries/{entryId}/removal', { path: { entryId: e.id } }); })) {
      toast.show({ message: t('app.intel.watch.entryRemoved'), tone: 'success' }); setNonce((n) => n + 1); onChanged();
    }
  }
  const write = can('addWatchlistEntry') && watchlist.status === 'active';
  return (
    <section className="cp-panel cp-stack" aria-labelledby="cp-watch-detail">
      <h2 id="cp-watch-detail">{watchlist.name}</h2>
      <DataCard title={t('app.intel.watch.entries')} headingLevel={3} query={entries} empty={(d) => d.length === 0}>
        {(d) => (
          <Table caption={t('app.intel.watch.entries')} rows={d} rowKey={(e) => e.id} columns={[
            { key: 'value', header: t('app.intel.watch.value'), rowHeader: true, cell: (e) => (e.value ?? <Badge tone="warning">{t('app.intel.watch.individualHidden')}</Badge>) },
            { key: 'type', header: t('app.intel.watch.entryType'), cell: (e) => t(`app.intel.watch.type.${e.entry_type}`) },
            { key: 'state', header: t('app.common.status'), cell: (e) => (e.removed_at ? <>{t('app.intel.watch.removed')} <When value={e.removed_at} /></> : t('app.intel.watch.watching')) },
            ...(write ? [{ key: 'actions', header: t('app.common.actions'), cell: (e: WatchlistEntry) => (!e.removed_at && (e.entry_type !== 'individual' || investigator)
              ? <Button size="small" variant="secondary" loading={act.busy} onClick={() => void remove(e)}>{t('app.intel.watch.remove')}</Button> : null) }] : []),
          ]} />
        )}
      </DataCard>
      {write && (
        <Form onSubmit={() => void add()} errors={errors} aria-labelledby="cp-entry-new">
          <h3 id="cp-entry-new">{t('app.intel.watch.addEntry')}</h3>
          <Select id="cp-entry-type" label={t('app.intel.watch.entryType')} value={type} onChange={(e) => setType(e.target.value as EntryType)}
            options={types.map((x) => ({ value: x, label: t(`app.intel.watch.type.${x}`) }))} />
          <TextField id="cp-entry-value" label={t('app.intel.watch.value')} required value={value} error={errors.fieldError('value')} onChange={(e) => setValue(e.target.value)} />
          {type === 'individual' && <>
            <p className="cp-notice" role="note">{t('app.intel.watch.individualRule')}</p>
            {can('listLegalAuthorisations')
              ? <Select id="cp-entry-auth" label={t('app.intel.watch.authorisation')} required value={authorisation} placeholder={t('app.intel.watch.chooseAuthorisation')}
                  error={errors.fieldError('authorisation_id')} onChange={(e) => setAuthorisation(e.target.value)}
                  options={(auths.data ?? []).filter((a) => a.status === 'active').map((a) => ({ value: a.id, label: a.reference }))} />
              // A case investigator does not list authorisations: they give the identifier of the one they hold.
              : <TextField id="cp-entry-auth" label={t('app.intel.watch.authorisation')} hint={t('app.intel.cases.authorisationHint')} required dir="ltr" value={authorisation}
                  error={errors.fieldError('authorisation_id')} onChange={(e) => setAuthorisation(e.target.value.trim())} />}
          </>}
          <Button type="submit" loading={act.busy}>{t('app.intel.watch.addEntry')}</Button>
        </Form>
      )}
      <DataCard title={t('app.intel.watch.hits')} headingLevel={3} query={hits} empty={(d) => d.items.length === 0}>
        {(d) => (
          <Table caption={t('app.intel.watch.hits')} rows={d.items} rowKey={(h) => h.id} columns={[
            { key: 'when', header: t('app.intel.watch.when'), rowHeader: true, cell: (h) => <When value={h.created_at} /> },
            { key: 'type', header: t('app.intel.watch.entryType'), cell: (h) => t(`app.intel.watch.type.${h.entry_type}`) },
            { key: 'alert', header: t('app.intel.watch.alert'), cell: (h) => (h.alert_id ? t('app.intel.watch.alertRaised') : '') },
          ]} />
        )}
      </DataCard>
    </section>
  );
}
