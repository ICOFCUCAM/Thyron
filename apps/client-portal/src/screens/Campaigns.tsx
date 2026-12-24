import { BarChart, Button, Form, Heatmap, LineChart, Select, StatusTag, Table, TextField, useFormErrors, useI18n, useToast, type Column } from '@thyron/ui';
import { useState } from 'react';
import { useParams } from 'react-router';
import { AccessNotice, AppLink, DataCard, Page, ProblemNotice, useLabel } from '../app/components.js';
import { useSession } from '../app/session.js';
import { collect, useQuery } from '../lib/async.js';

const METRICS = ['impressions', 'engagements', 'reach', 'followers'] as const;
type Metric = (typeof METRICS)[number];
const PLAN_STATUSES = ['planned', 'active', 'completed', 'cancelled'] as const;
interface Objective { text: string; metric: Metric; target?: number }
interface Audience { name: string; description?: string }

/** The campaigns of the workspace (created when publishing), each opening its planner. */
export function CampaignsScreen() {
  const { t } = useI18n();
  const { api, can, access } = useSession();
  const campaigns = useQuery(async (signal) => collect(api.paginate('/publishing/campaigns', { signal }), 500), [], can('listCampaigns'));
  if (!can('listCampaigns')) return <Page title={t('app.campaigns.title')}><AccessNotice access={access('listCampaigns')} /></Page>;
  return (
    <Page title={t('app.campaigns.title')} intro={t('app.campaigns.intro')}>
      <DataCard title={t('app.campaigns.list')} query={campaigns} empty={(d) => d.length === 0}>
        {(d) => <ul className="cp-list">{d.map((c) => <li key={c.id}><AppLink to={`/publishing/campaigns/${c.id}`}>{c.name}</AppLink> <span className="cp-muted">{c.objective}</span></li>)}</ul>}
      </DataCard>
    </Page>
  );
}

/**
 * A campaign's planner and report (review items 164–166): objectives and
 * audiences (groups, never people), the content linked to it, what the
 * platforms measured for its posts, and when the workspace's own posts on an
 * account did best, explained from that account's past data. A metric no
 * platform reported is shown as missing, never as zero.
 */
export function CampaignDetailScreen() {
  const { campaignId = '' } = useParams();
  const { t, locale } = useI18n();
  const { api, can, access } = useSession();
  const [nonce, setNonce] = useState(0);
  const campaign = useQuery((signal) => api.get('/publishing/campaigns/{campaignId}', { path: { campaignId }, signal }), [campaignId, nonce], can('getCampaign'));
  const report = useQuery((signal) => api.get('/publishing/campaigns/{campaignId}/report', { path: { campaignId }, query: { time_zone: locale.timeZone }, signal }),
    [campaignId, nonce, locale.timeZone], can('getCampaignReport') && !!locale.timeZone);
  if (!can('getCampaign')) return <Page title={t('app.campaigns.title')}><AccessNotice access={access('getCampaign')} /></Page>;
  const c = campaign.data;
  return (
    <Page title={c?.name ?? t('app.campaigns.title')} intro={c?.objective ?? undefined}>
      {campaign.error ? <ProblemNotice error={campaign.error} /> : c && (
        <>
          {can('planCampaign') ? <PlanForm campaignId={campaignId} plan={c.plan as Plan | null} onSaved={() => setNonce((n) => n + 1)} /> : <PlanView plan={c.plan as Plan | null} />}
          <LinkedContent campaignId={campaignId} content={c.content as { asset_id: string; title?: string | null; status: string }[]} onLinked={() => setNonce((n) => n + 1)} />
          {can('getCampaignReport') && <Report query={report} />}
          {can('getBestTimes') && <BestTimes />}
        </>
      )}
    </Page>
  );
}

interface Plan { objectives: Objective[]; audiences: Audience[]; starts_on?: string | null; ends_on?: string | null; status: string }

function PlanView({ plan }: { plan: Plan | null }) {
  const { t } = useI18n();
  if (!plan) return <p className="cp-muted">{t('app.campaigns.noPlan')}</p>;
  return (
    <section className="cp-panel" aria-labelledby="cp-plan-view">
      <h2 id="cp-plan-view">{t('app.campaigns.plan')} <StatusTag status={plan.status} /></h2>
      <ul className="cp-list">{plan.objectives.map((o, i) => <li key={i}>{o.text} · {t(`app.campaigns.metric.${o.metric}`)}</li>)}</ul>
      <ul className="cp-list">{plan.audiences.map((a, i) => <li key={i}>{a.name}{a.description ? ` · ${a.description}` : ''}</li>)}</ul>
    </section>
  );
}

function PlanForm({ campaignId, plan, onSaved }: { campaignId: string; plan: Plan | null; onSaved: () => void }) {
  const { t } = useI18n();
  const { api } = useSession();
  const toast = useToast();
  const [objectives, setObjectives] = useState<{ text: string; metric: Metric; target: string }[]>(
    plan?.objectives.map((o) => ({ text: o.text, metric: o.metric, target: o.target ? String(o.target) : '' })) ?? [{ text: '', metric: 'reach', target: '' }]);
  const [audiences, setAudiences] = useState<Audience[]>(plan?.audiences ?? [{ name: '' }]);
  const [startsOn, setStartsOn] = useState(plan?.starts_on ?? '');
  const [endsOn, setEndsOn] = useState(plan?.ends_on ?? '');
  const [status, setStatus] = useState(plan?.status ?? 'planned');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const errors = useFormErrors(error, { starts_on: 'cp-plan-start', ends_on: 'cp-plan-end' });
  async function save() {
    setBusy(true); setError(null);
    try {
      await api.put('/publishing/campaigns/{campaignId}/plan', { path: { campaignId }, body: {
        objectives: objectives.filter((o) => o.text.trim()).map((o) => ({ text: o.text.trim(), metric: o.metric, ...(Number(o.target) > 0 ? { target: Number(o.target) } : {}) })),
        audiences: audiences.filter((a) => a.name.trim()).map((a) => ({ name: a.name.trim(), ...(a.description?.trim() ? { description: a.description.trim() } : {}) })),
        ...(startsOn ? { starts_on: startsOn } : {}), ...(endsOn ? { ends_on: endsOn } : {}), status: status as 'planned' } });
      toast.show({ message: t('app.campaigns.saved'), tone: 'success' });
      onSaved();
    } catch (e) { setError(e); }
    setBusy(false);
  }
  return (
    <Form onSubmit={() => void save()} errors={errors} aria-labelledby="cp-plan-title" className="cp-panel">
      <h2 id="cp-plan-title">{t('app.campaigns.plan')}</h2>
      <fieldset className="cp-fieldset">
        <legend>{t('app.campaigns.objectives')}</legend>
        {objectives.map((o, i) => (
          <div key={i} className="cp-row">
            <TextField label={t('app.campaigns.objective', { n: i + 1 })} value={o.text} maxLength={500} onChange={(e) => setObjectives(objectives.map((x, j) => (j === i ? { ...x, text: e.target.value } : x)))} />
            <Select label={t('app.campaigns.measuredBy')} value={o.metric} onChange={(e) => setObjectives(objectives.map((x, j) => (j === i ? { ...x, metric: e.target.value as Metric } : x)))}
              options={METRICS.map((m) => ({ value: m, label: t(`app.campaigns.metric.${m}`) }))} />
            <TextField label={t('app.campaigns.target')} type="number" inputMode="numeric" value={o.target} onChange={(e) => setObjectives(objectives.map((x, j) => (j === i ? { ...x, target: e.target.value } : x)))} />
          </div>
        ))}
        <Button size="small" disabled={objectives.length >= 20} onClick={() => setObjectives([...objectives, { text: '', metric: 'reach', target: '' }])}>{t('app.campaigns.addObjective')}</Button>
      </fieldset>
      <fieldset className="cp-fieldset">
        <legend>{t('app.campaigns.audiences')}</legend>
        <p className="cp-muted">{t('app.campaigns.audiencesRule')}</p>
        {audiences.map((a, i) => (
          <div key={i} className="cp-row">
            <TextField label={t('app.campaigns.audience', { n: i + 1 })} value={a.name} maxLength={200} onChange={(e) => setAudiences(audiences.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} />
            <TextField label={t('app.campaigns.audienceDescription')} value={a.description ?? ''} maxLength={1000} onChange={(e) => setAudiences(audiences.map((x, j) => (j === i ? { ...x, description: e.target.value } : x)))} />
          </div>
        ))}
        <Button size="small" disabled={audiences.length >= 20} onClick={() => setAudiences([...audiences, { name: '' }])}>{t('app.campaigns.addAudience')}</Button>
      </fieldset>
      <div className="cp-row">
        <TextField id="cp-plan-start" label={t('app.campaigns.startsOn')} type="date" value={startsOn} error={errors.fieldError('starts_on')} onChange={(e) => setStartsOn(e.target.value)} />
        <TextField id="cp-plan-end" label={t('app.campaigns.endsOn')} type="date" value={endsOn} error={errors.fieldError('ends_on')} onChange={(e) => setEndsOn(e.target.value)} />
        <Select label={t('app.common.status')} value={status} onChange={(e) => setStatus(e.target.value)} options={PLAN_STATUSES.map((s) => ({ value: s, label: t(`app.campaigns.status.${s}`) }))} />
      </div>
      <Button variant="primary" type="submit" loading={busy}>{t('app.campaigns.savePlan')}</Button>
    </Form>
  );
}

function LinkedContent({ campaignId, content, onLinked }: { campaignId: string; content: { asset_id: string; title?: string | null; status: string }[]; onLinked: () => void }) {
  const { t } = useI18n();
  const { api, can } = useSession();
  const [pick, setPick] = useState('');
  const [error, setError] = useState<unknown>(null);
  const items = useQuery(async (signal) => collect(api.paginate('/content', { signal }), 200), [], can('linkCampaignContent'));
  const options = (items.data ?? []).filter((i) => !content.some((c) => c.asset_id === i.id));
  return (
    <section className="cp-panel" aria-labelledby="cp-linked">
      <h2 id="cp-linked">{t('app.campaigns.content')}</h2>
      <ul className="cp-list">
        {content.map((c) => <li key={c.asset_id}><AppLink to={`/content/${c.asset_id}`}>{c.title?.trim() || t('app.content.untitled')}</AppLink> <StatusTag status={c.status} /></li>)}
        {content.length === 0 && <li className="cp-muted">{t('app.campaigns.noContent')}</li>}
      </ul>
      {can('linkCampaignContent') && (
        <div className="cp-row">
          <Select label={t('app.campaigns.linkContent')} value={pick} onChange={(e) => setPick(e.target.value)}
            options={[{ value: '', label: t('app.campaigns.chooseContent') }, ...options.map((i) => ({ value: i.id, label: i.current_version?.title?.trim() || t('app.content.untitled') }))]} />
          <Button size="small" disabled={!pick} onClick={async () => {
            setError(null);
            try { await api.post('/publishing/campaigns/{campaignId}/content', { path: { campaignId }, body: { asset_id: pick } }); setPick(''); onLinked(); } catch (e) { setError(e); }
          }}>{t('app.campaigns.link')}</Button>
        </div>
      )}
      {error !== null && <ProblemNotice error={error} />}
    </section>
  );
}

type ReportData = { totals: Record<string, number | null>; series: { metric: string; points: { day: string; value: number }[] }[]; posts_by_platform: { platform_code: string; posts: number }[];
  objectives: { text: string; metric: string; target?: number; measured: number | null; progress: number | null }[] };

function Report({ query }: { query: { data?: unknown; error?: unknown; loading?: boolean; reload?: () => void } }) {
  const { t, fmt } = useI18n();
  const label = useLabel();
  const r = query.data as ReportData | undefined;
  const days = [...new Set((r?.series ?? []).flatMap((s) => s.points.map((p) => p.day)))].sort();
  const objectiveColumns: Column<ReportData['objectives'][number]>[] = [
    { key: 'text', header: t('app.campaigns.objectiveColumn'), rowHeader: true, cell: (o) => o.text },
    { key: 'metric', header: t('app.campaigns.measuredBy'), cell: (o) => t(`app.campaigns.metric.${o.metric}`) },
    { key: 'target', header: t('app.campaigns.target'), cell: (o) => (o.target ? fmt.number(o.target) : t('app.common.none')) },
    { key: 'measured', header: t('app.campaigns.measured'), cell: (o) => (o.measured === null ? t('app.campaigns.notReported') : fmt.number(o.measured)) },
    { key: 'progress', header: t('app.campaigns.progress'), cell: (o) => (o.progress === null ? t('app.common.none') : fmt.number(o.progress, { style: 'percent' })) },
  ];
  return (
    <section className="cp-stack" aria-labelledby="cp-report">
      <h2 id="cp-report">{t('app.campaigns.report')}</h2>
      {query.error ? <ProblemNotice error={query.error} /> : (
        <>
          <LineChart title={t('app.campaigns.daily')} description={t('app.campaigns.dailyDescription')} loading={!r && !query.error} categories={days}
            series={METRICS.map((m, i) => ({ id: m, label: t(`app.campaigns.metric.${m}`), slot: i,
              values: days.map((d) => r?.series.find((s) => s.metric === m)?.points.find((p) => p.day === d)?.value ?? null) }))}
            integer emptyTitle={t('app.campaigns.noMeasurements')} />
          <BarChart title={t('app.campaigns.postsByPlatform')} loading={!r && !query.error} categories={(r?.posts_by_platform ?? []).map((p) => p.platform_code)}
            formatCategory={(c) => label('platform', c)} series={[{ id: 'posts', label: t('app.campaigns.posts'), values: (r?.posts_by_platform ?? []).map((p) => p.posts) }]}
            integer emptyTitle={t('app.campaigns.noPosts')} />
          {r && <Table caption={t('app.campaigns.objectivesResults')} columns={objectiveColumns} rows={r.objectives} rowKey={(o) => `${o.text}-${o.metric}`} empty={t('app.campaigns.noObjectives')} />}
        </>
      )}
    </section>
  );
}

function BestTimes() {
  const { t, fmt, locale } = useI18n();
  const { api } = useSession();
  const label = useLabel();
  const accounts = useQuery(async (signal) => collect(api.paginate('/accounts', { signal }), 200), []);
  const [account, setAccount] = useState('');
  const best = useQuery((signal) => api.get('/analytics/best-times', { query: { account_id: account, time_zone: locale.timeZone }, signal }), [account, locale.timeZone], !!account);
  const weekdays = [1, 2, 3, 4, 5, 6, 7];
  const hours = Array.from({ length: 24 }, (_, h) => String(h));
  // Names only: 1 January 2024 was a Monday (ISO weekday 1); the hours are the account's local hours in the zone asked for.
  const weekdayName = (d: number) => new Intl.DateTimeFormat(locale.language, { weekday: 'long', timeZone: 'UTC' }).format(new Date(Date.UTC(2024, 0, d)));
  const hourName = (h: string) => new Intl.DateTimeFormat(locale.language, { hour: 'numeric', timeZone: 'UTC' }).format(new Date(Date.UTC(2024, 0, 1, Number(h))));
  type Slot = { weekday: number; hour: number; posts: number; median_engagements: number };
  const d = best.data as (Omit<NonNullable<typeof best.data>, 'best' | 'slots'> & { best: Slot[]; slots: Slot[]; days: number; measured_posts: number; min_posts_per_slot: number; overall_median_engagements: number | null; enough_data: boolean; time_zone: string }) | undefined;
  return (
    <section className="cp-stack" aria-labelledby="cp-best">
      <h2 id="cp-best">{t('app.campaigns.bestTimes')}</h2>
      <p className="cp-muted">{t('app.campaigns.bestIntro')}</p>
      <Select label={t('app.campaigns.account')} value={account} onChange={(e) => setAccount(e.target.value)}
        options={[{ value: '', label: t('app.campaigns.chooseAccount') }, ...(accounts.data ?? []).map((a) => ({ value: a.id, label: `${a.account_name} (${label('platform', a.platform_code ?? '')})` }))]} />
      {best.error ? <ProblemNotice error={best.error} /> : d && (
        <>
          <p role="status">{d.enough_data && d.best[0]
            ? t('app.campaigns.bestExplained', { weekday: weekdayName(d.best[0].weekday), hour: hourName(String(d.best[0].hour)), posts: fmt.number(d.best[0].posts),
              median: fmt.number(d.best[0].median_engagements), overall: fmt.number(d.overall_median_engagements ?? 0), days: fmt.number(d.days), zone: d.time_zone })
            : t('app.campaigns.notEnough', { posts: fmt.number(d.measured_posts), needed: fmt.number(d.min_posts_per_slot) })}</p>
          <Heatmap title={t('app.campaigns.heatmap')} description={t('app.campaigns.heatmapDescription', { zone: d.time_zone })}
            rows={weekdays.map((w) => ({ key: String(w), label: weekdayName(w) }))} columns={hours} formatColumn={hourName}
            values={weekdays.map((w) => hours.map((h) => d.slots.find((s) => s.weekday === w && s.hour === Number(h))?.median_engagements ?? null))}
            emptyTitle={t('app.campaigns.noMeasurements')} />
        </>
      )}
    </section>
  );
}
