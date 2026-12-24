import type { LocaleContext } from './resolve.js';

export type DateInput = Date | string | number;
export type DateStyle = 'short' | 'medium' | 'long' | 'full';

export interface Formatters {
  readonly language: string;
  readonly timeZone: string;
  /** A date in the session's time zone. */
  date(value: DateInput, style?: DateStyle): string;
  time(value: DateInput, style?: 'short' | 'medium'): string;
  dateTime(value: DateInput, dateStyle?: DateStyle, timeStyle?: 'short' | 'medium'): string;
  /** A calendar date (`YYYY-MM-DD`, as the API sends dates without time), shown without shifting time zones. */
  calendarDate(isoDate: string, style?: DateStyle): string;
  number(value: number, options?: Intl.NumberFormatOptions): string;
  percent(fraction: number, maximumFractionDigits?: number): string;
  /** An amount in `currency` (ISO 4217). The currency is always given: there is no default. */
  money(amount: number, currency: string): string;
  /** An amount in minor units (as the API stores money, e.g. `total_contract_value_minor`). */
  moneyMinor(amountMinor: number, currency: string, minorDigits?: number): string;
  /** An amount in the environment's currency; throws if the environment has none. */
  environmentMoney(amount: number): string;
  /** "3 hours ago", "in 2 days": the largest unit that fits. */
  relativeTime(value: DateInput, now?: DateInput): string;
  list(items: readonly string[], type?: 'conjunction' | 'disjunction' | 'unit'): string;
  /** The name of a language, region or currency in the session's language. */
  displayName(code: string, type: 'language' | 'region' | 'currency'): string;
  /**
   * Only the chosen fields of a date ("24 Dec", "Dec 2026", "Tue", "14"), for
   * chart axes and calendars, in the session's time zone. A calendar date
   * (`YYYY-MM-DD`) is shown as that day, without shifting time zones.
   */
  dateParts(value: DateInput, fields: DateFields): string;
  /** The calendar date (`YYYY-MM-DD`) on which an instant falls in the session's time zone (for grouping by day). */
  dayKey(value: DateInput): string;
  /** The hour (0–23) of an instant in the session's time zone. */
  hourOf(value: DateInput): number;
  /** The first day of the week in the session's language (1 = Monday … 7 = Sunday, as `Intl.Locale` week info). */
  readonly firstDayOfWeek: number;
}

/** The date fields `dateParts` may show. */
export type DateFields = Pick<Intl.DateTimeFormatOptions, 'weekday' | 'year' | 'month' | 'day' | 'hour' | 'minute'>;

const CALENDAR_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Week info of a language, where the runtime has it (ISO 8601's Monday otherwise, which is no country's default). */
function firstDayOf(language: string): number {
  try {
    const l = new Intl.Locale(language) as Intl.Locale & { getWeekInfo?: () => { firstDay: number }; weekInfo?: { firstDay: number } };
    const info = l.getWeekInfo?.() ?? l.weekInfo;
    if (info && info.firstDay >= 1 && info.firstDay <= 7) return info.firstDay;
  } catch { /* an unknown tag: fall through */ }
  return 1;
}

function toDate(v: DateInput): Date {
  const d = v instanceof Date ? v : new Date(v);
  if (Number.isNaN(d.getTime())) throw new RangeError(`Not a date: ${String(v)}`);
  return d;
}

const CURRENCY = /^[A-Z]{3}$/;

/**
 * Formatters for one locale context, built on the Intl APIs of the browser
 * (CLDR data). Every date and time is shown in the context's time zone.
 */
export function createFormatters(ctx: Pick<LocaleContext, 'language' | 'timeZone' | 'currency'>): Formatters {
  const { language, timeZone } = ctx;
  const cache = new Map<string, unknown>();
  function cached<T>(key: string, make: () => T): T {
    let v = cache.get(key) as T | undefined;
    if (v === undefined) { v = make(); cache.set(key, v); }
    return v;
  }
  const dtf = (o: Intl.DateTimeFormatOptions) => cached(`dt:${JSON.stringify(o)}`, () => new Intl.DateTimeFormat(language, { timeZone, ...o }));
  const nf = (o: Intl.NumberFormatOptions) => cached(`nf:${JSON.stringify(o)}`, () => new Intl.NumberFormat(language, o));

  function money(amount: number, currency: string): string {
    if (!CURRENCY.test(currency)) throw new RangeError(`Not an ISO 4217 currency code: ${currency}`);
    return nf({ style: 'currency', currency }).format(amount);
  }

  const units: [Intl.RelativeTimeFormatUnit, number][] = [
    ['year', 365 * 24 * 3600], ['month', 30 * 24 * 3600], ['week', 7 * 24 * 3600], ['day', 24 * 3600], ['hour', 3600], ['minute', 60], ['second', 1],
  ];

  return {
    language,
    timeZone,
    date: (v, style = 'medium') => dtf({ dateStyle: style }).format(toDate(v)),
    time: (v, style = 'short') => dtf({ timeStyle: style }).format(toDate(v)),
    dateTime: (v, dateStyle = 'medium', timeStyle = 'short') => dtf({ dateStyle, timeStyle }).format(toDate(v)),
    calendarDate(iso, style = 'medium') {
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
      if (!m) throw new RangeError(`Not a calendar date: ${iso}`);
      const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12));
      return cached(`cd:${style}`, () => new Intl.DateTimeFormat(language, { dateStyle: style, timeZone: 'UTC' })).format(d);
    },
    number: (v, o = {}) => nf(o).format(v),
    percent: (f, max = 0) => nf({ style: 'percent', maximumFractionDigits: max }).format(f),
    money,
    moneyMinor(minor, currency, minorDigits) {
      if (!Number.isInteger(minor)) throw new RangeError('Minor units must be an integer');
      const digits = minorDigits ?? (nf({ style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2);
      return money(minor / 10 ** digits, currency);
    },
    environmentMoney(amount) {
      if (!ctx.currency) throw new Error('The national environment has no currency; give the currency explicitly');
      return money(amount, ctx.currency);
    },
    relativeTime(v, nowInput = Date.now()) {
      const seconds = (toDate(v).getTime() - toDate(nowInput).getTime()) / 1000;
      const rtf = cached('rt', () => new Intl.RelativeTimeFormat(language, { numeric: 'auto' }));
      for (const [unit, size] of units) {
        if (Math.abs(seconds) >= size || unit === 'second') return rtf.format(Math.round(seconds / size), unit);
      }
      return rtf.format(0, 'second');
    },
    list: (items, type = 'conjunction') => cached(`lf:${type}`, () => new Intl.ListFormat(language, { type, style: 'long' })).format(items),
    displayName: (code, type) => cached(`dn:${type}`, () => new Intl.DisplayNames(language, { type, fallback: 'code' })).of(code) ?? code,
    dateParts(v, fields) {
      if (typeof v === 'string') {
        const m = CALENDAR_DATE.exec(v);
        if (m) {
          const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12));
          return cached(`dpc:${JSON.stringify(fields)}`, () => new Intl.DateTimeFormat(language, { ...fields, timeZone: 'UTC' })).format(d);
        }
      }
      return dtf(fields).format(toDate(v));
    },
    dayKey(v) {
      const parts = cached('day-key', () => new Intl.DateTimeFormat(language, { timeZone, numberingSystem: 'latn', calendar: 'gregory', year: 'numeric', month: '2-digit', day: '2-digit' })).formatToParts(toDate(v));
      const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
      return `${get('year')}-${get('month')}-${get('day')}`;
    },
    hourOf(v) {
      const parts = cached('hour-of', () => new Intl.DateTimeFormat(language, { timeZone, numberingSystem: 'latn', hour: '2-digit', hourCycle: 'h23' })).formatToParts(toDate(v));
      return Number(parts.find((p) => p.type === 'hour')?.value ?? '0') % 24;
    },
    firstDayOfWeek: firstDayOf(language),
  };
}

/** The order of day, month and year in the locale's numeric dates. */
export function dateFieldOrder(language: string): ('day' | 'month' | 'year')[] {
  const parts = new Intl.DateTimeFormat(language, { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'UTC' }).formatToParts(new Date(Date.UTC(2000, 10, 22)));
  return parts.map((p) => p.type).filter((t): t is 'day' | 'month' | 'year' => t === 'day' || t === 'month' || t === 'year');
}

/**
 * Converts decimal digits of any script (Arabic-Indic, Devanagari, Thai,
 * full-width and the others Unicode lists as decimal digits) into ASCII
 * digits, so that a number typed in any script is understood.
 */
export function normaliseDigits(input: string): string {
  return input.replace(/\p{Nd}/gu, (ch) => {
    const cp = ch.codePointAt(0)!;
    if (cp >= 0x30 && cp <= 0x39) return ch;
    // Unicode decimal digits come in runs of ten starting at zero, sometimes
    // back to back: the digit is the count of digits before it, modulo ten.
    let before = 0;
    while (cp - before - 1 >= 0 && /\p{Nd}/u.test(String.fromCodePoint(cp - before - 1))) before++;
    return String(before % 10);
  });
}
