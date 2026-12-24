import { Checkbox, Link, Select, StatusTag, Table, TextArea, TextField, useI18n } from '@thyron/ui';
import { directionOf } from '@thyron/web-core';
import { useEffect, useState } from 'react';
import { useParams } from 'react-router';
import { useSession } from '../app/session.js';
import { ActionForm } from '../components/ActionForm.js';
import { Code, Facts, PageHeader, Section } from '../components/Layout.js';
import { LoadError } from '../components/Problem.js';
import { all, useLoad } from '../lib/load.js';
import type { StatusComponent, StatusIncident } from '../lib/types.js';
import { PriorityTag } from './Support.js';

export const STATUS_LANGUAGES = ['en', 'fr', 'ar'] as const;
export const COMPONENTS = ['web_application', 'api', 'alerts', 'incidents', 'cases', 'publishing', 'website'] as const;
const IMPACTS = ['none', 'minor', 'major', 'critical', 'maintenance'] as const;
const INCIDENT_STATUSES = ['investigating', 'identified', 'monitoring', 'resolved'] as const;
const MAINTENANCE_STATUSES = ['scheduled', 'in_progress', 'completed'] as const;
const OVERRIDES = ['operational', 'degraded', 'outage', 'maintenance'] as const;
type Lang = (typeof STATUS_LANGUAGES)[number];
type Localised = Partial<Record<Lang, string>>;
type IncidentStatus = (typeof INCIDENT_STATUSES)[number] | (typeof MAINTENANCE_STATUSES)[number];

/** The text in the reader's language, else the first one written (the page has no default language). */
export function localised(text: Localised | Record<string, string | undefined> | undefined, language: string): string {
  if (!text) return '';
  const l = language.split('-')[0] as Lang;
  return text[l] ?? STATUS_LANGUAGES.map((x) => text[x]).find(Boolean) ?? '';
}

function compact(text: Localised): Localised {
  return Object.fromEntries(Object.entries(text).map(([k, v]) => [k, (v ?? '').trim()]).filter(([, v]) => v)) as Localised;
}

/** Text fields in each of the status page's languages; at least one is required. */
function LocalisedFields({ id, label, value, onChange, multiline, error }: { id: string; label: string; value: Localised; onChange: (v: Localised) => void; multiline?: boolean; error?: string }) {
  const { t } = useI18n();
  return (
    <fieldset id={id} className="ga-fieldset">
      <legend>{label}</legend>
      <p className="ga-muted">{t('ga.stp.languagesHint')}</p>
      {STATUS_LANGUAGES.map((l) => {
        const props = { id: `${id}-${l}`, label: t(`ga.stp.lang.${l}`), lang: l, dir: directionOf(l), value: value[l] ?? '', maxLength: 4000 } as const;
        return multiline
          ? <TextArea key={l} {...props} onChange={(e) => onChange({ ...value, [l]: e.target.value })} />
          : <TextField key={l} {...props} onChange={(e) => onChange({ ...value, [l]: e.target.value })} />;
      })}
      {error && <p className="thy-field__error">{error}</p>}
    </fieldset>
  );
}

/**
 * The status page (M22): component health from the synthetic journeys with
 * staff overrides, incidents and maintenance published by staff in en, fr
 * and ar, and how many people subscribe (never who). The public page
 * (apps/status) shows only what is published here, once hosting is
 * configured (STATUS_PAGE_ENABLED).
 */
export function StatusPageAdmin() {
  const { t } = useI18n();
  return (
    <div className="ga-page">
      <PageHeader title={t('ga.stp.title')} intro={t('ga.stp.intro')} />
      <Components />
      <Incidents />
      <Subscribers />
    </div>
  );
}

function Components() {
  const { t, fmt } = useI18n();
  const { api } = useSession();
  const loaded = useLoad(() => api.get('/global/status/components'));
  return (
    <Section id="ga-stp-components" title={t('ga.stp.components')}>
      <p>{t('ga.stp.componentsIntro')}</p>
      {loaded.error !== null && <LoadError error={loaded.error} onRetry={loaded.reload} />}
      <Table caption={t('ga.stp.components')} rows={loaded.data ?? []} rowKey={(c) => c.code} loading={loaded.loading} empty={t('ga.stp.noComponents')}
        columns={[
          { key: 'name', header: t('ga.stp.component'), rowHeader: true, cell: (c) => t(`ga.stp.comp.${c.code}`) },
          { key: 'auto', header: t('ga.stp.automated'), cell: (c) => <><StatusTag status={c.automated_status} />{c.automated_at && <> <span className="ga-muted">{fmt.relativeTime(c.automated_at)}</span></>}</> },
          { key: 'override', header: t('ga.stp.override'), cell: (c) => (c.override_status ? <><StatusTag status={c.override_status} /> <span className="ga-muted">{c.override_reason}</span></> : '—') },
          { key: 'actions', header: t('ga.ops.actions'), cell: (c) => <Override component={c} onDone={loaded.reload} /> },
        ]} />
    </Section>
  );
}

function Override({ component, onDone }: { component: StatusComponent; onDone: () => void }) {
  const { t } = useI18n();
  const { api } = useSession();
  const [status, setStatus] = useState(component.override_status ?? '');
  const name = t(`ga.stp.comp.${component.code}`);
  return (
    <ActionForm triggerLabel={t('ga.stp.setStatus')} title={t('ga.stp.overrideTitle', { name })} description={t('ga.stp.overrideHint')} submitLabel={t('ga.action.save')}
      triggerVariant="ghost" fields={{ status: `ga-ov-${component.code}` }} onOpen={() => setStatus(component.override_status ?? '')}
      onSubmit={async (reason) => {
        await api.put('/global/status/components/{componentCode}/override', { path: { componentCode: component.code },
          body: { status: (status || null) as (typeof OVERRIDES)[number] | null, reason } });
      }} onDone={onDone}>
      {(errors) => (
        <Select id={`ga-ov-${component.code}`} label={t('ga.stp.override')} value={status} onChange={(e) => setStatus(e.target.value)} placeholder={t('ga.stp.automatic')}
          options={OVERRIDES.map((o) => ({ value: o, label: t(`ui.status.${o}`) }))} error={errors.fieldError('status')} />
      )}
    </ActionForm>
  );
}

function Incidents() {
  const { t, fmt, locale } = useI18n();
  const { api } = useSession();
  const [state, setState] = useState('');
  const loaded = useLoad(() => all(api.paginate('/global/status/incidents', { query: state ? { state: state as 'draft' | 'open' | 'ended' } : {} }), 200), [state]);
  return (
    <Section id="ga-stp-incidents" title={t('ga.stp.incidents')} actions={<OpenIncident onDone={loaded.reload} />}>
      <Select id="ga-stp-state" label={t('ga.stp.state')} value={state} onChange={(e) => setState(e.target.value)} placeholder={t('ga.rules.filterAll')}
        options={['draft', 'open', 'ended'].map((s) => ({ value: s, label: t(`ga.stp.stateName.${s}`) }))} />
      {loaded.error !== null && <LoadError error={loaded.error} onRetry={loaded.reload} />}
      <Table caption={t('ga.stp.incidents')} rows={loaded.data ?? []} rowKey={(i) => i.id} loading={loaded.loading} empty={t('ga.stp.noIncidents')}
        columns={[
          { key: 'ref', header: t('ga.sup.reference'), rowHeader: true, cell: (i) => <Link href={`/status-page/${i.id}`}><span className="ga-nowrap"><Code>{i.reference}</Code></span></Link> },
          { key: 'title', header: t('ga.stp.incidentTitle'), cell: (i) => localised(i.title, locale.language) },
          { key: 'impact', header: t('ga.stp.impact'), cell: (i) => t(`ga.stp.impactName.${i.impact}`) },
          { key: 'status', header: t('ga.field.status'), cell: (i) => <StatusTag status={i.status} /> },
          { key: 'published', header: t('ga.stp.published'), cell: (i) => (i.published_at ? fmt.dateTime(i.published_at, 'medium', 'short') : <StatusTag status="draft" />) },
          { key: 'components', header: t('ga.stp.components'), cell: (i) => fmt.list(i.components.map((c) => t(`ga.stp.comp.${c}`))) },
        ]} />
    </Section>
  );
}

function OpenIncident({ onDone }: { onDone: () => void }) {
  const { t } = useI18n();
  const { api } = useSession();
  const [impact, setImpact] = useState<(typeof IMPACTS)[number]>('minor');
  const [status, setStatus] = useState<IncidentStatus>('investigating');
  const [components, setComponents] = useState<string[]>([]);
  const [title, setTitle] = useState<Localised>({});
  const [message, setMessage] = useState<Localised>({});
  const [publish, setPublish] = useState(false);
  const statuses = impact === 'maintenance' ? MAINTENANCE_STATUSES : INCIDENT_STATUSES;
  return (
    <ActionForm triggerLabel={t('ga.stp.open')} title={t('ga.stp.openTitle')} description={t('ga.stp.openHint')} submitLabel={publish ? t('ga.stp.openPublish') : t('ga.stp.saveDraft')}
      reason="none" triggerVariant="primary" fields={{ impact: 'ga-si-impact', status: 'ga-si-status', components: 'ga-si-components', title: 'ga-si-title', message: 'ga-si-message' }}
      onOpen={() => { setImpact('minor'); setStatus('investigating'); setComponents([]); setTitle({}); setMessage({}); setPublish(false); }}
      validate={() => ({
        components: components.length ? undefined : t('ga.form.required'),
        title: Object.keys(compact(title)).length ? undefined : t('ga.stp.oneLanguage'),
        message: Object.keys(compact(message)).length ? undefined : t('ga.stp.oneLanguage'),
      })}
      onSubmit={async () => {
        await api.post('/global/status/incidents', { body: { impact, status, components: components as (typeof COMPONENTS)[number][], title: compact(title), message: compact(message), publish } });
      }} onDone={onDone}>
      {(errors) => (
        <>
          <Select id="ga-si-impact" label={t('ga.stp.impact')} value={impact} onChange={(e) => {
            const v = e.target.value as (typeof IMPACTS)[number]; setImpact(v); setStatus(v === 'maintenance' ? 'scheduled' : 'investigating');
          }} options={IMPACTS.map((i) => ({ value: i, label: t(`ga.stp.impactName.${i}`) }))} error={errors.fieldError('impact')} />
          <Select id="ga-si-status" label={t('ga.field.status')} value={status} onChange={(e) => setStatus(e.target.value as IncidentStatus)}
            options={statuses.map((s) => ({ value: s, label: t(`ui.status.${s}`) }))} error={errors.fieldError('status')} />
          <fieldset id="ga-si-components" className="ga-fieldset">
            <legend>{t('ga.stp.affected')}</legend>
            {COMPONENTS.map((c) => (
              <Checkbox key={c} label={t(`ga.stp.comp.${c}`)} checked={components.includes(c)}
                onChange={(e) => setComponents((cur) => (e.target.checked ? [...cur, c] : cur.filter((x) => x !== c)))} />
            ))}
            {errors.fieldError('components') && <p className="thy-field__error">{errors.fieldError('components')}</p>}
          </fieldset>
          <LocalisedFields id="ga-si-title" label={t('ga.stp.incidentTitle')} value={title} onChange={setTitle} error={errors.fieldError('title')} />
          <LocalisedFields id="ga-si-message" label={t('ga.stp.firstUpdate')} value={message} onChange={setMessage} multiline error={errors.fieldError('message')} />
          <Checkbox label={t('ga.stp.publishNow')} hint={t('ga.stp.publishHint')} checked={publish} onChange={(e) => setPublish(e.target.checked)} />
        </>
      )}
    </ActionForm>
  );
}

function Subscribers() {
  const { t, fmt } = useI18n();
  const { api } = useSession();
  const loaded = useLoad(() => api.get('/global/status/subscribers'));
  const c = loaded.data;
  return (
    <Section id="ga-stp-subscribers" title={t('ga.stp.subscribers')}>
      <p>{t('ga.stp.subscribersIntro')}</p>
      {loaded.error !== null && <LoadError error={loaded.error} onRetry={loaded.reload} />}
      {c && <Facts items={[
        { label: t('ga.stp.confirmed'), value: fmt.number(c.confirmed) },
        { label: t('ga.stp.pending'), value: fmt.number(c.pending) },
        { label: t('ga.stp.emailsPending'), value: fmt.number(c.emails_pending) },
        { label: t('ga.stp.emailsFailed'), value: fmt.number(c.emails_failed_24h) },
      ]} />}
    </Section>
  );
}

/** One incident: its updates (never edited), a new update, publication of a draft, and the tickets linked to it. */
export function StatusIncidentPage() {
  const { t, fmt, locale } = useI18n();
  const { api } = useSession();
  const { incidentId = '' } = useParams();
  const loaded = useLoad(() => api.get('/global/status/incidents/{incidentId}', { path: { incidentId } }), [incidentId]);
  const i = loaded.data;
  const title = i ? `${i.reference} · ${localised(i.title, locale.language)}` : t('ga.stp.incident');
  useEffect(() => { document.title = `${title} · ${t('ga.brand.title')}`; }, [title, t]);
  const ended = i && ['resolved', 'completed'].includes(i.status);
  return (
    <div className="ga-page">
      <PageHeader title={title} crumbs={[{ label: t('ga.nav.statusPage'), href: '/status-page' }, { label: i?.reference ?? '…' }]}
        intro={i && <><StatusTag status={i.status} /> {!i.published_at && <StatusTag status="draft" />}</>} />
      {loaded.error !== null && <LoadError error={loaded.error} onRetry={loaded.reload} />}
      {i && (
        <>
          <Section id="ga-inc-facts" title={t('ga.sup.facts')} actions={<>
            {!ended && <PostUpdate incident={i} onDone={loaded.reload} />}
            {!i.published_at && <ActionForm triggerLabel={t('ga.stp.publish')} title={t('ga.stp.publishTitle', { ref: i.reference })} description={t('ga.stp.publishHint')}
              submitLabel={t('ga.stp.publish')} reason="none" onSubmit={async () => { await api.post('/global/status/incidents/{incidentId}/publication', { path: { incidentId: i.id } }); }}
              onDone={loaded.reload} />}
          </>}>
            <Facts items={[
              { label: t('ga.stp.impact'), value: t(`ga.stp.impactName.${i.impact}`) },
              { label: t('ga.stp.components'), value: fmt.list(i.components.map((c) => t(`ga.stp.comp.${c}`))) },
              { label: t('ga.stp.started'), value: i.started_at ? fmt.dateTime(i.started_at, 'medium', 'short') : null },
              { label: t('ga.stp.published'), value: i.published_at ? fmt.dateTime(i.published_at, 'medium', 'short') : t('ga.stp.notPublished') },
              { label: t('ga.stp.resolved'), value: i.resolved_at ? fmt.dateTime(i.resolved_at, 'medium', 'short') : null },
            ]} />
            <h3>{t('ga.stp.titles')}</h3>
            <Facts items={STATUS_LANGUAGES.map((l) => ({ label: t(`ga.stp.lang.${l}`), value: i.title[l] ? <span lang={l} dir={directionOf(l)}>{i.title[l]}</span> : t('ga.stp.missingLanguage') }))} />
          </Section>
          <Section id="ga-inc-updates" title={t('ga.stp.updates')}>
            <ol className="ga-timeline">
              {(i.updates ?? []).map((u) => (
                <li key={u.id}>
                  <span className="ga-muted">{u.created_at ? fmt.dateTime(u.created_at, 'medium', 'short') : ''}</span> <StatusTag status={u.status} />
                  {STATUS_LANGUAGES.filter((l) => u.message[l]).map((l) => <p key={l} lang={l} dir={directionOf(l)} className="ga-prewrap"><span className="ga-muted">{l}</span> {u.message[l]}</p>)}
                </li>
              ))}
            </ol>
          </Section>
          <Section id="ga-inc-tickets" title={t('ga.stp.tickets')}>
            <Table caption={t('ga.stp.tickets')} rows={i.tickets ?? []} rowKey={(x) => x.id} empty={t('ga.stp.noTickets')}
              columns={[
                { key: 'ref', header: t('ga.sup.reference'), rowHeader: true, cell: (x) => <Link href={`/support/${x.id}`}><Code>{x.reference}</Code></Link> },
                { key: 'priority', header: t('ga.sup.priority'), cell: (x) => (x.priority ? <PriorityTag priority={x.priority} /> : '—') },
                { key: 'status', header: t('ga.field.status'), cell: (x) => (x.status ? <StatusTag status={x.status} /> : '—') },
              ]} />
          </Section>
        </>
      )}
    </div>
  );
}

function PostUpdate({ incident, onDone }: { incident: StatusIncident; onDone: () => void }) {
  const { t } = useI18n();
  const { api } = useSession();
  const statuses = incident.impact === 'maintenance' ? MAINTENANCE_STATUSES : INCIDENT_STATUSES;
  const [status, setStatus] = useState<IncidentStatus>(incident.status as IncidentStatus);
  const [message, setMessage] = useState<Localised>({});
  return (
    <ActionForm triggerLabel={t('ga.stp.postUpdate')} title={t('ga.stp.updateTitle', { ref: incident.reference })} description={t('ga.stp.updateHint')} submitLabel={t('ga.stp.postUpdate')}
      reason="none" triggerVariant="primary" fields={{ status: 'ga-su-status', message: 'ga-su-message' }} onOpen={() => { setStatus(incident.status as IncidentStatus); setMessage({}); }}
      validate={() => ({ message: Object.keys(compact(message)).length ? undefined : t('ga.stp.oneLanguage') })}
      onSubmit={async () => { await api.post('/global/status/incidents/{incidentId}/updates', { path: { incidentId: incident.id }, body: { status, message: compact(message) } }); }}
      onDone={onDone}>
      {(errors) => (
        <>
          <Select id="ga-su-status" label={t('ga.field.status')} value={status} onChange={(e) => setStatus(e.target.value as IncidentStatus)}
            options={statuses.map((s) => ({ value: s, label: t(`ui.status.${s}`) }))} error={errors.fieldError('status')} />
          <LocalisedFields id="ga-su-message" label={t('ga.stp.message')} value={message} onChange={setMessage} multiline error={errors.fieldError('message')} />
        </>
      )}
    </ActionForm>
  );
}
