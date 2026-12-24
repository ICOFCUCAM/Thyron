import { useId, type ReactNode } from 'react';
import { useI18n } from '../i18n/ThyronProvider.js';
import { Button } from '../components/Button.js';
import type { HeadingLevel } from '../components/Card.js';
import type { Column } from '../components/Table.js';
import { cx } from '../components/util.js';
import { ChartFrame, type ChartState, type ChartTone } from './ChartFrame.js';
import { addCalendarDays } from './scale.js';

export interface CalendarEvent {
  id: string;
  /** An ISO date-time, or a calendar date (`YYYY-MM-DD`). */
  at: string;
  title: string;
  tone?: ChartTone;
  /** The status in words, shown with the event ("Queued", "Awaiting approval"). */
  statusLabel?: string;
  /** Renders the event as a link to its record; gets the event's visible text. */
  renderLink?: (children: ReactNode) => ReactNode;
}

export interface CalendarMonthProps extends ChartState {
  title: ReactNode;
  description?: ReactNode;
  headingLevel?: HeadingLevel;
  action?: ReactNode;
  className?: string;
  /** The month shown, `YYYY-MM`. */
  month: string;
  events: readonly CalendarEvent[];
  /** Offers previous and next month buttons. */
  onMonthChange?: (month: string) => void;
  /** Today's calendar date in the session's time zone (`YYYY-MM-DD`), marked in the grid. */
  today?: string;
  /** At most this many events per day are listed; the rest are counted (default 3). */
  perDay?: number;
  /** A link to every event of a day (the list page filtered to that day). */
  renderDayLink?: (day: string, children: ReactNode) => ReactNode;
  emptyTitle?: ReactNode;
  emptyDescription?: ReactNode;
  tableCaption?: string;
}

function shiftMonth(month: string, by: number): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const d = new Date(Date.UTC(y, m - 1 + by, 1));
  return d.toISOString().slice(0, 7);
}

/** A month of scheduled items (publications), laid out in the reader's week, with the same items as a table. */
export function CalendarMonth(p: CalendarMonthProps) {
  const { t, fmt } = useI18n();
  const uid = useId();
  const first = `${p.month}-01`;
  const last = addCalendarDays(`${shiftMonth(p.month, 1)}-01`, -1);
  const dayOf = (e: CalendarEvent) => (/^\d{4}-\d{2}-\d{2}$/.test(e.at) ? e.at : fmt.dayKey(e.at));
  const inMonth = p.events.filter((e) => dayOf(e).startsWith(p.month)).sort((a, b) => a.at.localeCompare(b.at));
  const byDay = new Map<string, CalendarEvent[]>();
  for (const e of inMonth) byDay.set(dayOf(e), [...(byDay.get(dayOf(e)) ?? []), e]);

  // ISO weekday of the 1st (1 = Monday … 7 = Sunday), and how many blank cells come before it in the reader's week.
  const isoDay = (iso: string) => ((new Date(`${iso}T12:00:00Z`).getUTCDay() + 6) % 7) + 1;
  const lead = (isoDay(first) - fmt.firstDayOfWeek + 7) % 7;
  const daysInMonth = Number(last.slice(8, 10));
  const cells: (string | null)[] = [...Array<null>(lead).fill(null), ...Array.from({ length: daysInMonth }, (_, i) => addCalendarDays(first, i))];
  while (cells.length % 7) cells.push(null);
  const weeks = Array.from({ length: cells.length / 7 }, (_, w) => cells.slice(w * 7, w * 7 + 7));
  // Week day headers from a known week, starting on the reader's first day.
  const weekStart = addCalendarDays('2024-01-01', fmt.firstDayOfWeek - 1); // 2024-01-01 was a Monday
  const headers = Array.from({ length: 7 }, (_, i) => addCalendarDays(weekStart, i));
  const perDay = p.perDay ?? 3;
  const monthName = fmt.dateParts(first, { month: 'long', year: 'numeric' });

  const time = (e: CalendarEvent) => (/^\d{4}-\d{2}-\d{2}$/.test(e.at) ? '' : fmt.time(e.at));
  const busiest = [...byDay.entries()].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))[0];
  const summary = t('ui.chart.summary.calendar', { month: monthName, count: fmt.number(inMonth.length) })
    + (busiest ? ` ${t('ui.chart.summary.calendarBusiest', { day: fmt.calendarDate(busiest[0], 'long'), count: fmt.number(busiest[1].length) })}` : '');
  const columns: Column<CalendarEvent>[] = [
    { key: 'day', header: t('ui.chart.table.date'), rowHeader: true, cell: (e) => fmt.calendarDate(dayOf(e), 'medium') },
    { key: 'time', header: t('ui.chart.table.time'), cell: (e) => time(e) },
    { key: 'title', header: t('ui.chart.table.event'), cell: (e) => e.title },
    ...(inMonth.some((e) => e.statusLabel) ? [{ key: 'status', header: t('ui.chart.table.state'), cell: (e: CalendarEvent) => e.statusLabel ?? '' }] : []),
  ];

  const nav = p.onMonthChange && (
    <div className="thy-calendar__nav">
      <Button size="small" variant="ghost" onClick={() => p.onMonthChange!(shiftMonth(p.month, -1))}><span className="thy-icon--directional" aria-hidden="true">‹</span> {t('ui.chart.calendar.previous')}</Button>
      <Button size="small" variant="ghost" onClick={() => p.onMonthChange!(shiftMonth(p.month, 1))}>{t('ui.chart.calendar.next')} <span className="thy-icon--directional" aria-hidden="true">›</span></Button>
    </div>
  );

  return (
    <ChartFrame
      title={p.title} description={p.description} headingLevel={p.headingLevel} className={cx('thy-chart--calendar', p.className)}
      action={<>{nav}{p.action}</>}
      loading={p.loading} error={p.error} onRetry={p.onRetry} empty={false}
      summary={summary} interactive={false}
      table={{ caption: p.tableCaption ?? t('ui.chart.calendar.tableCaption', { month: monthName }), columns, rows: inMonth, rowKey: (e) => e.id }}
    >
      <div className="thy-calendar">
        <table className="thy-calendar__grid" aria-labelledby={`${uid}-month`}>
          <caption id={`${uid}-month`} className="thy-calendar__month">{monthName}</caption>
          <thead>
            <tr>{headers.map((d) => <th key={d} scope="col"><abbr title={fmt.dateParts(d, { weekday: 'long' })}>{fmt.dateParts(d, { weekday: 'short' })}</abbr></th>)}</tr>
          </thead>
          <tbody>
            {weeks.map((week, w) => (
              <tr key={w}>
                {week.map((day, i) => {
                  if (!day) return <td key={`x${i}`} className="thy-calendar__day thy-calendar__day--outside" />;
                  const items = byDay.get(day) ?? [];
                  const isToday = day === p.today;
                  return (
                    <td key={day} className={cx('thy-calendar__day', isToday && 'thy-calendar__day--today', items.length > 0 && 'thy-calendar__day--busy')} aria-current={isToday ? 'date' : undefined}>
                      <span className="thy-calendar__date"><span aria-hidden="true">{fmt.dateParts(day, { day: 'numeric' })}</span><span className="thy-visually-hidden">{fmt.calendarDate(day, 'long')}</span></span>
                      {items.length > 0 && (
                        <ul className="thy-calendar__events">
                          {items.slice(0, perDay).map((e) => {
                            const text = <><span className="thy-calendar__time">{time(e)}</span> {e.title}{e.statusLabel ? <span className="thy-visually-hidden">, {e.statusLabel}</span> : null}</>;
                            return <li key={e.id} className={cx('thy-calendar__event', `thy-calendar__event--${e.tone ?? 'info'}`)}>{e.renderLink ? e.renderLink(text) : text}</li>;
                          })}
                          {items.length > perDay && (
                            <li className="thy-calendar__more">
                              {p.renderDayLink ? p.renderDayLink(day, t('ui.chart.calendar.more', { count: fmt.number(items.length - perDay) })) : t('ui.chart.calendar.more', { count: fmt.number(items.length - perDay) })}
                            </li>
                          )}
                        </ul>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
        {inMonth.length === 0 && <p className="thy-chart__muted">{p.emptyTitle ?? t('ui.chart.calendar.none')}</p>}
      </div>
    </ChartFrame>
  );
}
