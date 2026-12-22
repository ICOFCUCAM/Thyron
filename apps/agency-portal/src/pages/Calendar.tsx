import { Button, Card, Select, StatusTag, useI18n, VisuallyHidden } from '@thyron/ui';
import { useMemo } from 'react';
import { Link, useSearchParams } from 'react-router';
import { across, type AcrossResult } from '../app/across.js';
import { AcrossNotes, Loading, SectionProblem } from '../app/components.js';
import { useSession } from '../app/Session.js';
import { Page } from '../app/Shell.js';
import type { JobStatus, PublishingJob, SocialAccount } from '../app/types.js';
import { CALENDAR_VIEWS, firstDayOfWeek, groupByDay, isIsoDate, rangeFor, sameMonth, shift, weeks, zonedDay, zonedInstant, type CalendarView } from '../lib/calendar.js';
import { useAsync } from '../lib/useAsync.js';
import { jobWhen } from './model.js';

const STATUSES: JobStatus[] = ['queued', 'started', 'completed', 'failed', 'ambiguous', 'cancelled'];

/**
 * The Campaign Calendar (specification 05 §3.1): scheduled and published
 * jobs across workspaces by day, week or month, in the session's time zone.
 * The grid is a table (weekday column headers, each day cell names its
 * date), so it reads by keyboard and screen reader; every item is a link to
 * its publishing detail.
 */
export function CalendarPage() {
  const { t, fmt, locale } = useI18n();
  const s = useSession();
  const [params, setParams] = useSearchParams();
  const tz = locale.timeZone;
  const today = zonedDay(Date.now(), tz);
  const view = (CALENDAR_VIEWS as readonly string[]).includes(params.get('view') ?? '') ? (params.get('view') as CalendarView) : 'month';
  const anchor = isIsoDate(params.get('date') ?? '') ? params.get('date')! : today;
  const wsFilter = params.get('workspace') ?? '';
  const accountFilter = params.get('account') ?? '';
  const statusFilter = params.get('status') ?? '';
  const update = (changes: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(changes)) if (v) next.set(k, v); else next.delete(k);
    setParams(next, { replace: false });
  };

  const jobs = useAsync<AcrossResult<PublishingJob>>(
    () => across(s, 'listPublishingJobs', (ws) => s.api.paginate('/publishing/jobs', { query: { limit: 200 }, workspaceId: ws })), [s.api, s.workspaceId, s.workspaces]);
  const accounts = useAsync<AcrossResult<SocialAccount>>(
    () => across(s, 'listAccounts', (ws) => s.api.paginate('/accounts', { query: { limit: 200 }, workspaceId: ws })), [s.api, s.workspaceId, s.workspaces]);
  const accountName = useMemo(() => new Map((accounts.data?.items ?? []).map((a) => [a.id, a.account_name])), [accounts.data]);

  const firstDay = firstDayOfWeek(locale.language);
  const range = rangeFor(view, anchor, firstDay);
  const filtered = (jobs.data?.items ?? []).filter((j) =>
    (!wsFilter || j.workspace_id === wsFilter) && (!accountFilter || j.account_id === accountFilter) && (!statusFilter || j.status === statusFilter));
  const byDay = groupByDay(filtered, jobWhen, tz);
  const inRange = range.days.reduce((n, d) => n + (byDay.get(d)?.length ?? 0), 0);

  const dayLabel = (iso: string, style: 'full' | 'long' | 'medium' = 'full') => fmt.calendarDate(iso, style);
  const rangeLabel = view === 'day' ? dayLabel(anchor)
    : view === 'week' ? t('app.calendar.weekOf', { start: dayLabel(range.start, 'medium'), end: dayLabel(range.end, 'medium') })
      : new Intl.DateTimeFormat(locale.language, { month: 'long', year: 'numeric', timeZone: tz }).format(zonedInstant(range.month!, tz, 12));
  const weekdayFmt = (style: 'long' | 'short') => new Intl.DateTimeFormat(locale.language, { weekday: style, timeZone: tz });
  const weekdays = range.days.slice(0, 7).map((d) => ({ iso: d, long: weekdayFmt('long').format(zonedInstant(d, tz, 12)), short: weekdayFmt('short').format(zonedInstant(d, tz, 12)) }));

  const jobWorkspaces = s.workspacesFor('listPublishingJobs');
  const accountOptions = (accounts.data?.items ?? []).filter((a) => !wsFilter || a.workspace_id === wsFilter);

  function Item({ job }: { job: PublishingJob }) {
    const when = jobWhen(job)!;
    return (
      <li className="app-cal__item">
        <Link className="thy-link app-cal__link" to={`/calendar/jobs/${job.workspace_id}/${job.id}`}>
          <time dateTime={when}>{fmt.time(when)}</time>{' '}
          <span>{accountName.get(job.account_id) ?? t('app.common.unknownAccount')}</span>
          {!wsFilter && jobWorkspaces.length > 1 && <span className="app-muted"> · {s.workspaceName(job.workspace_id)}</span>}
          <VisuallyHidden>{`, ${t(`ui.status.${job.status}`)}${job.scheduled_at ? '' : `, ${t('app.calendar.notScheduled')}`}`}</VisuallyHidden>
        </Link>{' '}
        <span aria-hidden="true"><StatusTag status={job.status} /></span>
      </li>
    );
  }

  function DayItems({ iso }: { iso: string }) {
    const items = byDay.get(iso) ?? [];
    if (items.length === 0) return null;
    return <ul className="app-cal__items" aria-label={t('app.calendar.itemsOn', { date: dayLabel(iso), count: items.length })}>{items.map((j) => <Item key={j.id} job={j} />)}</ul>;
  }

  return (
    <Page title={t('app.calendar.title')} description={t('app.calendar.description', { zone: tz })}>
      <div className="app-toolbar" role="group" aria-label={t('app.calendar.filters')}>
        <Select id="cal-ws" label={t('app.calendar.workspace')} value={wsFilter} onChange={(e) => update({ workspace: e.target.value, account: null })}
          options={[{ value: '', label: t('app.common.all') }, ...jobWorkspaces.map((w) => ({ value: w.id, label: w.name }))]} />
        <Select id="cal-account" label={t('app.calendar.account')} value={accountFilter} onChange={(e) => update({ account: e.target.value })}
          options={[{ value: '', label: t('app.common.all') }, ...accountOptions.map((a) => ({ value: a.id, label: a.account_name }))]} />
        <Select id="cal-status" label={t('app.calendar.status')} value={statusFilter} onChange={(e) => update({ status: e.target.value })}
          options={[{ value: '', label: t('app.common.all') }, ...STATUSES.map((st) => ({ value: st, label: t(`ui.status.${st}`) }))]} />
      </div>
      <div className="app-toolbar">
        <div role="group" aria-label={t('app.calendar.view')} className="app-segmented">
          {CALENDAR_VIEWS.map((v) => (
            <Button key={v} size="small" variant={v === view ? 'primary' : 'secondary'} aria-pressed={v === view} onClick={() => update({ view: v })}>{t(`app.calendar.view.${v}`)}</Button>
          ))}
        </div>
        <div role="group" aria-label={t('app.calendar.move')} className="app-segmented">
          <Button size="small" onClick={() => update({ date: shift(view, anchor, -1) })}>
            <span className="thy-icon--directional" aria-hidden="true">‹</span> {t(`app.calendar.previous.${view}`)}
          </Button>
          <Button size="small" onClick={() => update({ date: null })} disabled={anchor === today}>{t('app.calendar.today')}</Button>
          <Button size="small" onClick={() => update({ date: shift(view, anchor, 1) })}>
            {t(`app.calendar.next.${view}`)} <span className="thy-icon--directional" aria-hidden="true">›</span>
          </Button>
        </div>
      </div>

      <Card>
        <h2 className="app-cal__title" aria-live="polite">{rangeLabel}</h2>
        {jobs.loading ? <Loading /> : jobs.error ? <SectionProblem error={jobs.error} onRetry={jobs.reload} /> : (
          <>
            <p role="status" className="app-muted">{t('app.calendar.count', { count: inRange })}</p>
            {view === 'day' ? (
              (byDay.get(anchor)?.length ?? 0) === 0 ? <p>{t('app.calendar.nothing')}</p> : <DayItems iso={anchor} />
            ) : (
              <div className="thy-table-scroll" role="region" aria-label={rangeLabel} tabIndex={0}>
                <table className={`app-cal app-cal--${view}`}>
                  <caption className="thy-visually-hidden">{t('app.calendar.caption', { range: rangeLabel })}</caption>
                  <thead>
                    <tr>{weekdays.map((w) => <th key={w.iso} scope="col" abbr={w.long}><span aria-hidden="true">{w.short}</span><VisuallyHidden>{w.long}</VisuallyHidden></th>)}</tr>
                  </thead>
                  <tbody>
                    {weeks(range.days).map((week) => (
                      <tr key={week[0]}>
                        {week.map((d) => {
                          const outside = range.month !== null && !sameMonth(d, range.month);
                          const count = byDay.get(d)?.length ?? 0;
                          return (
                            <td key={d} className={['app-cal__day', outside && 'app-cal__day--outside', d === today && 'app-cal__day--today'].filter(Boolean).join(' ')}
                              aria-current={d === today ? 'date' : undefined}>
                              <div className="app-cal__date">
                                <time dateTime={d}><span aria-hidden="true">{fmt.number(Number(d.slice(8)))}</span><VisuallyHidden>{dayLabel(d)}</VisuallyHidden></time>
                                {count === 0 && <VisuallyHidden>{t('app.calendar.noneThatDay')}</VisuallyHidden>}
                              </div>
                              <DayItems iso={d} />
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <AcrossNotes result={jobs.data!} />
          </>
        )}
      </Card>
    </Page>
  );
}
