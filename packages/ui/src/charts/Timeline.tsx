import { useId, type ReactNode } from 'react';
import { useI18n } from '../i18n/ThyronProvider.js';
import type { HeadingLevel } from '../components/Card.js';
import type { Column } from '../components/Table.js';
import { cx } from '../components/util.js';
import { ChartFrame, type ChartState, type ChartTone } from './ChartFrame.js';

export interface TimelineEvent {
  id: string;
  /** What happened, in words (the status is never told by colour alone). */
  title: string;
  detail?: ReactNode;
  /** An ISO date-time. */
  at: string;
  tone?: ChartTone;
  /** A decorative icon (lucide-react), hidden from assistive technology. */
  icon?: ReactNode;
  /** A link to the record behind the event. */
  action?: ReactNode;
  /** The kind of event in words, for the table ("Decision", "Evidence"). */
  kindLabel?: string;
}

export interface TimelineProps extends ChartState {
  title: ReactNode;
  description?: ReactNode;
  headingLevel?: HeadingLevel;
  action?: ReactNode;
  className?: string;
  emptyTitle?: ReactNode;
  emptyDescription?: ReactNode;
  /** Events in any order; they are shown oldest first. */
  events: readonly TimelineEvent[];
  /** Newest first instead. */
  newestFirst?: boolean;
  tableCaption?: string;
}

/** Events, decisions and evidence on one time axis, each with its icon, status and time. */
export function Timeline(p: TimelineProps) {
  const { t, fmt } = useI18n();
  const uid = useId();
  const events = [...p.events].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  if (p.newestFirst) events.reverse();
  const empty = events.length === 0;
  // Times only when every event falls on the same day; otherwise date and time.
  const days = new Set(events.map((e) => fmt.dayKey(e.at)));
  const when = (at: string) => (days.size <= 1 ? fmt.time(at) : fmt.dateTime(at, 'medium', 'short'));
  const ordered = [...events].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const summary = empty ? '' : t('ui.chart.summary.timeline', {
    title: typeof p.title === 'string' ? p.title : '', count: fmt.number(events.length),
    first: fmt.dateTime(ordered[0]!.at, 'medium', 'short'), last: fmt.dateTime(ordered[ordered.length - 1]!.at, 'medium', 'short'), latest: ordered[ordered.length - 1]!.title,
  });
  const columns: Column<TimelineEvent>[] = [
    { key: 'at', header: t('ui.chart.table.time'), rowHeader: true, cell: (e) => fmt.dateTime(e.at, 'medium', 'short') },
    { key: 'title', header: t('ui.chart.table.event'), cell: (e) => e.title },
    ...(events.some((e) => e.kindLabel) ? [{ key: 'kind', header: t('ui.chart.table.kind'), cell: (e: TimelineEvent) => e.kindLabel ?? '' }] : []),
    { key: 'detail', header: t('ui.chart.table.detail'), cell: (e) => e.detail ?? '' },
  ];
  return (
    <ChartFrame
      title={p.title} description={p.description} headingLevel={p.headingLevel} action={p.action} className={cx('thy-chart--timeline', p.className)}
      loading={p.loading} error={p.error} onRetry={p.onRetry} empty={empty} emptyTitle={p.emptyTitle} emptyDescription={p.emptyDescription}
      summary={summary} interactive={false}
      table={{ caption: p.tableCaption ?? (typeof p.title === 'string' ? p.title : t('ui.chart.table.caption')), columns, rows: events, rowKey: (e) => e.id }}
    >
      <ol className="thy-timeline">
        {events.map((e) => (
          <li key={e.id} className={cx('thy-timeline__item', `thy-timeline__item--${e.tone ?? 'neutral'}`)}>
            <span className="thy-timeline__marker" aria-hidden="true">{e.icon ?? <span className="thy-timeline__dot" />}</span>
            <div className="thy-timeline__body">
              <p className="thy-timeline__title" id={`${uid}-${e.id}`}>{e.title}</p>
              {e.detail && <p className="thy-timeline__detail">{e.detail}</p>}
              {e.action && <p className="thy-timeline__action">{e.action}</p>}
            </div>
            <time className="thy-timeline__time" dateTime={e.at}>{when(e.at)}</time>
          </li>
        ))}
      </ol>
    </ChartFrame>
  );
}
