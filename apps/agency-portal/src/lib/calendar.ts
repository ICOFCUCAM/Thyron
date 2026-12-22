// Calendar arithmetic in the session's time zone. Days are ISO calendar
// dates (`YYYY-MM-DD`); instants become days through the time zone, never
// through the runtime's own zone.
import { FALLBACK_LANGUAGE } from '@thyron/web-core';

export type CalendarView = 'day' | 'week' | 'month';
export const CALENDAR_VIEWS: readonly CalendarView[] = ['day', 'week', 'month'];

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const partsCache = new Map<string, Intl.DateTimeFormat>();

function partsFormat(timeZone: string): Intl.DateTimeFormat {
  let f = partsCache.get(timeZone);
  if (!f) {
    // Numeric parts only (latin digits), so the language does not matter: the fallback catalogue's is used.
    f = new Intl.DateTimeFormat(FALLBACK_LANGUAGE, { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23', numberingSystem: 'latn' });
    partsCache.set(timeZone, f);
  }
  return f;
}

function zonedParts(instant: Date, timeZone: string) {
  const p: Record<string, number> = {};
  for (const part of partsFormat(timeZone).formatToParts(instant)) if (part.type !== 'literal') p[part.type] = Number(part.value);
  return { year: p.year!, month: p.month!, day: p.day!, hour: p.hour! % 24, minute: p.minute!, second: p.second! };
}

function pad(n: number, w = 2) { return String(n).padStart(w, '0'); }

export function isIsoDate(s: string): boolean {
  const m = ISO_DATE.exec(s);
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]);
}

function parse(iso: string): Date {
  const m = ISO_DATE.exec(iso);
  if (!m) throw new RangeError(`Not a calendar date: ${iso}`);
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
}

function format(d: Date): string {
  return `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

/** The calendar day of an instant in a time zone. */
export function zonedDay(instant: Date | string | number, timeZone: string): string {
  const p = zonedParts(new Date(instant), timeZone);
  return `${pad(p.year, 4)}-${pad(p.month)}-${pad(p.day)}`;
}

/** Offset of the time zone from UTC at an instant, in milliseconds. */
function offsetAt(instant: Date, timeZone: string): number {
  const p = zonedParts(instant, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(instant.getTime() / 1000) * 1000;
}

/** The instant of a wall-clock time on a day in a time zone. */
export function zonedInstant(iso: string, timeZone: string, hour = 0, minute = 0): Date {
  const d = parse(iso);
  const guess = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), hour, minute);
  let t = guess - offsetAt(new Date(guess), timeZone);
  // Once more, in case the first guess fell on the other side of an offset change.
  t = guess - offsetAt(new Date(t), timeZone);
  return new Date(t);
}

export function addDays(iso: string, n: number): string {
  const d = parse(iso);
  d.setUTCDate(d.getUTCDate() + n);
  return format(d);
}

export function addMonths(iso: string, n: number): string {
  const d = parse(iso);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + n);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return format(d);
}

/** ISO weekday: 1 Monday … 7 Sunday. */
export function isoWeekday(iso: string): number {
  return ((parse(iso).getUTCDay() + 6) % 7) + 1;
}

/**
 * The first day of the week in a language's region (CLDR, through
 * Intl.Locale week information). Where the browser cannot say, the ISO 8601
 * week (Monday) is used.
 */
export function firstDayOfWeek(language: string): number {
  try {
    const loc = new Intl.Locale(language).maximize() as Intl.Locale & { getWeekInfo?: () => { firstDay: number }; weekInfo?: { firstDay: number } };
    const info = loc.getWeekInfo?.() ?? loc.weekInfo;
    if (info && info.firstDay >= 1 && info.firstDay <= 7) return info.firstDay;
  } catch { /* fall through */ }
  return 1;
}

export function startOfWeek(iso: string, firstDay: number): string {
  return addDays(iso, -((isoWeekday(iso) - firstDay + 7) % 7));
}

export interface CalendarRange {
  view: CalendarView;
  /** First and last day shown (inclusive). */
  start: string;
  end: string;
  /** Every day shown, in order (whole weeks for the month view). */
  days: string[];
  /** For the month view: the month's first day, to tell days of other months apart. */
  month: string | null;
}

export function rangeFor(view: CalendarView, anchor: string, firstDay: number): CalendarRange {
  let start: string;
  let end: string;
  let month: string | null = null;
  if (view === 'day') {
    start = end = anchor;
  } else if (view === 'week') {
    start = startOfWeek(anchor, firstDay);
    end = addDays(start, 6);
  } else {
    month = `${anchor.slice(0, 7)}-01`;
    const lastOfMonth = addDays(addMonths(month, 1), -1);
    start = startOfWeek(month, firstDay);
    end = addDays(startOfWeek(lastOfMonth, firstDay), 6);
  }
  const days: string[] = [];
  for (let d = start; d <= end; d = addDays(d, 1)) days.push(d);
  return { view, start, end, days, month };
}

/** Moves the anchor by one period of the view. */
export function shift(view: CalendarView, anchor: string, direction: 1 | -1): string {
  if (view === 'day') return addDays(anchor, direction);
  if (view === 'week') return addDays(anchor, 7 * direction);
  return addMonths(anchor, direction);
}

export function sameMonth(a: string, b: string): boolean {
  return a.slice(0, 7) === b.slice(0, 7);
}

/** Splits `days` into rows of seven. */
export function weeks(days: readonly string[]): string[][] {
  const out: string[][] = [];
  for (let i = 0; i < days.length; i += 7) out.push(days.slice(i, i + 7));
  return out;
}

/** Groups items by their day in the time zone, each day's items in time order. */
export function groupByDay<T>(items: readonly T[], when: (item: T) => string | null, timeZone: string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  const sorted = items.filter((i) => when(i)).sort((a, b) => Date.parse(when(a)!) - Date.parse(when(b)!));
  for (const item of sorted) {
    const day = zonedDay(when(item)!, timeZone);
    const list = out.get(day);
    if (list) list.push(item); else out.set(day, [item]);
  }
  return out;
}
