import { FALLBACK_LANGUAGE } from '@thyron/web-core';

/**
 * The instant at which the wall-clock `date` (YYYY-MM-DD) and `time` (HH:MM)
 * occur in the IANA time zone `timeZone`, as an ISO 8601 UTC string. Used for
 * schedules: the user picks a time in their session's time zone, the API
 * takes an instant. Null when the input is not a real date and time.
 */
export function zonedToInstant(date: string, time: string, timeZone: string): string | null {
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const tm = /^(\d{1,2}):(\d{2})$/.exec(time);
  if (!d || !tm) return null;
  const [y, mo, da, h, mi] = [Number(d[1]), Number(d[2]), Number(d[3]), Number(tm[1]), Number(tm[2])];
  if (h > 23 || mi > 59) return null;
  const wall = Date.UTC(y, mo - 1, da, h, mi);
  // The zone's offset at a given instant, from the parts the zone shows for it.
  const fmt = new Intl.DateTimeFormat(FALLBACK_LANGUAGE, { numberingSystem: 'latn', timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const offsetAt = (instant: number) => {
    const p = Object.fromEntries(fmt.formatToParts(new Date(instant)).map((x) => [x.type, x.value]));
    return Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second)) - instant;
  };
  // Two passes settle the offset around a change of daylight saving time.
  let instant = wall - offsetAt(wall);
  instant = wall - offsetAt(instant);
  return new Date(instant).toISOString();
}

/** Today's date (YYYY-MM-DD) in the IANA time zone `timeZone`. */
export function todayIn(timeZone: string, now: Date = new Date()): string {
  const p = Object.fromEntries(new Intl.DateTimeFormat(FALLBACK_LANGUAGE, { numberingSystem: 'latn', timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(now).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}
