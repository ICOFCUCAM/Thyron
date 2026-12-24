import { Badge, Button, Checkbox, ConfirmAction, Dialog, Form, Select, Table, TextField, useFormErrors, useI18n, useToast, type Column } from '@thyron/ui';
import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { AccessNotice, AppLink, DataCard, Page, ProblemNotice } from '../app/components.js';
import { useSession } from '../app/session.js';
import { useQuery } from '../lib/async.js';
import type { SavedSearch, SearchHit } from '../lib/types.js';
import { ALERT_SEVERITIES } from '../lib/vocabulary.js';
import { useAction } from './intelligence/common.js';
import { When } from './shared.js';

export const SEARCH_KINDS = ['alert', 'observation', 'incident', 'case', 'content', 'source'] as const;
type Kind = (typeof SEARCH_KINDS)[number];

/** Where a search hit opens in the portal. */
export function hitHref(h: Pick<SearchHit, 'kind' | 'id'>): string {
  switch (h.kind) {
    case 'alert': return '/intelligence/alerts';
    case 'observation': return '/intelligence/observations';
    case 'incident': return `/incidents/${h.id}`;
    case 'case': return `/intelligence/cases/${h.id}`;
    case 'content': return `/content/${h.id}`;
    case 'source': return '/intelligence/sources';
  }
}

/**
 * Search (M21): one query across the kinds of record the member may list
 * (alerts, observations, incidents, cases, content, sources), answered by
 * the server's full-text search in the language the member names, or the
 * national environment's language. Saved searches can raise alerts (SAV-01)
 * for new observations they match, for analysts and case investigators.
 */
export function SearchScreen() {
  const { t, locale } = useI18n();
  const { api, can, access, me } = useSession();
  const [params, setParams] = useSearchParams();
  const q = params.get('q') ?? '';
  const [text, setText] = useState(q);
  const [lang, setLang] = useState<string>(params.get('lang') ?? locale.language);
  const [kinds, setKinds] = useState<readonly Kind[]>([]);
  const [saving, setSaving] = useState(false);
  const [nonce, setNonce] = useState(0);
  const hits = useQuery((signal) => api.get('/search', { query: { q, ...(lang ? { lang } : {}), ...(kinds.length ? { kinds: kinds.join(',') } : {}), limit: 50 }, signal }),
    [q, lang, kinds.join(',')], can('search') && q.trim().length > 0);
  const saved = useQuery((signal) => api.get('/saved-searches', { signal }), [nonce], can('listSavedSearches'));
  if (!can('search')) return <Page title={t('app.search.title')}><AccessNotice access={access('search')} /></Page>;
  const columns: Column<SearchHit>[] = [
    { key: 'title', header: t('app.search.result'), rowHeader: true, cell: (h) => <AppLink to={hitHref(h)}>{h.title}</AppLink> },
    { key: 'kind', header: t('app.search.kind'), cell: (h) => <Badge tone="neutral">{t(`app.search.kinds.${h.kind}`)}</Badge> },
    { key: 'when', header: t('app.search.when'), cell: (h) => (h.occurred_at ? <When value={h.occurred_at} /> : '') },
  ];
  const languages = [{ value: '', label: t('app.search.environmentLanguage') }, ...locale.languages.map((l) => ({ value: l.code, label: l.name }))];
  return (
    <Page title={t('app.search.title')} intro={t('app.search.intro')}>
      <Form onSubmit={() => setParams(text.trim() ? { q: text.trim(), ...(lang ? { lang } : {}) } : {})} aria-label={t('app.search.title')}>
        <div className="cp-filters">
          <TextField id="cp-search-q" type="search" label={t('app.search.query')} hint={t('app.search.queryHint')} value={text} onChange={(e) => setText(e.target.value)} />
          <Select id="cp-search-lang" label={t('app.search.language')} value={lang} onChange={(e) => setLang(e.target.value)} options={languages} />
        </div>
        <fieldset className="cp-fieldset">
          <legend>{t('app.search.kindsLabel')}</legend>
          <div className="cp-row">
            {SEARCH_KINDS.map((k) => (
              <Checkbox key={k} id={`cp-search-kind-${k}`} label={t(`app.search.kinds.${k}`)} checked={kinds.includes(k)}
                onChange={(e) => setKinds(e.target.checked ? [...kinds, k] : kinds.filter((x) => x !== k))} />
            ))}
          </div>
        </fieldset>
        <div className="cp-row">
          <Button variant="primary" type="submit">{t('app.search.go')}</Button>
          {q && can('createSavedSearch') && <Button variant="secondary" onClick={() => setSaving(true)}>{t('app.search.save')}</Button>}
        </div>
      </Form>
      {q && (hits.error ? <ProblemNotice error={hits.error} /> : (
        <>
          <p role="status" className="cp-muted">{hits.data ? t('app.search.count', { count: hits.data.length, query: q }) : ''}</p>
          <Table caption={t('app.search.results', { query: q })} columns={columns} rows={hits.data ?? []} rowKey={(h) => `${h.kind}:${h.id}`}
            loading={hits.loading} empty={t('app.search.none', { query: q })} />
        </>
      ))}
      {can('listSavedSearches') && (
        <DataCard title={t('app.search.saved')} query={saved} empty={(d) => d.length === 0}>
          {(d) => <SavedList rows={d} me={me.user.id} onChanged={() => setNonce((n) => n + 1)} />}
        </DataCard>
      )}
      {saving && <SaveDialog query={q} lang={lang} kinds={kinds} onClose={(done) => { setSaving(false); if (done) setNonce((n) => n + 1); }} />}
    </Page>
  );
}

function SavedList({ rows, me, onChanged }: { rows: readonly SavedSearch[]; me: string; onChanged: () => void }) {
  const { t } = useI18n();
  const label = (s: string) => t(`app.alertSeverity.${s}`);
  const { api } = useSession();
  const toast = useToast();
  const columns: Column<SavedSearch>[] = [
    { key: 'name', header: t('app.search.name'), rowHeader: true, cell: (s) => <AppLink to={`/search?q=${encodeURIComponent(s.query)}${s.language ? `&lang=${s.language}` : ''}`}>{s.name}</AppLink> },
    { key: 'query', header: t('app.search.query'), cell: (s) => <q>{s.query}</q> },
    { key: 'alerts', header: t('app.search.alerts'), cell: (s) => (s.alert_severity ? t('app.search.raises', { severity: label(s.alert_severity) }) : t('app.search.noAlerts')) },
    { key: 'actions', header: t('app.common.actions'), cell: (s) => (s.owner_id === me ? (
      <ConfirmAction triggerLabel={t('app.search.retire')} triggerVariant="secondary" title={t('app.search.retireTitle', { name: s.name })} confirmLabel={t('app.search.retire')}
        onConfirm={async () => {
          await api.patch('/saved-searches/{savedSearchId}', { path: { savedSearchId: s.id }, body: { status: 'retired' } });
          toast.show({ message: t('app.search.retired'), tone: 'success' }); onChanged();
        }} />) : <span className="cp-muted">{t('app.search.sharedAlerting')}</span>) },
  ];
  return <Table caption={t('app.search.saved')} columns={columns} rows={rows} rowKey={(s) => s.id} />;
}

function SaveDialog({ query, lang, kinds, onClose }: { query: string; lang: string; kinds: readonly Kind[]; onClose: (done: boolean) => void }) {
  const { t } = useI18n();
  const { api, me } = useSession();
  const toast = useToast();
  const [name, setName] = useState(query.slice(0, 200));
  const [severity, setSeverity] = useState('');
  const act = useAction();
  const errors = useFormErrors(act.error, { name: 'cp-save-name', alert_severity: 'cp-save-sev' });
  const mayAlert = me.roles.includes('analyst') || me.roles.includes('case_investigator');
  async function submit() {
    if (await act.run(async () => {
      await api.post('/saved-searches', { body: { name: name.trim(), query, ...(lang ? { language: lang } : {}), ...(kinds.length ? { kinds: [...kinds] } : {}),
        ...(severity ? { alert_severity: severity as (typeof ALERT_SEVERITIES)[number] } : {}) } });
    })) { toast.show({ message: t('app.search.savedToast'), tone: 'success' }); onClose(true); }
  }
  return (
    <Dialog open onClose={() => onClose(false)} title={t('app.search.save')} description={query}>
      <Form onSubmit={() => void submit()} errors={errors} aria-label={t('app.search.save')}>
        <TextField id="cp-save-name" label={t('app.search.name')} required value={name} error={errors.fieldError('name')} onChange={(e) => setName(e.target.value)} />
        {mayAlert && (
          <Select id="cp-save-sev" label={t('app.search.raiseAlerts')} hint={t('app.search.raiseAlertsHint')} value={severity} error={errors.fieldError('alert_severity')}
            onChange={(e) => setSeverity(e.target.value)}
            options={[{ value: '', label: t('app.search.noAlerts') }, ...ALERT_SEVERITIES.map((s) => ({ value: s, label: t(`app.alertSeverity.${s}`) }))]} />
        )}
        <div className="cp-row">
          <Button variant="primary" type="submit" loading={act.busy}>{t('app.search.save')}</Button>
          <Button onClick={() => onClose(false)} disabled={act.busy}>{t('app.common.cancel')}</Button>
        </div>
      </Form>
    </Dialog>
  );
}
