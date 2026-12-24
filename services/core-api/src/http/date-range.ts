import { Problems } from './problem';

/** A date (YYYY-MM-DD) or an RFC 3339 date-time with its offset. A bare date names no time zone and is read as the start of that day in UTC. */
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:\d{2})$/;

/**
 * The `from` and `to` filters of the lists the dashboards read (M21): from
 * is inclusive, to exclusive, so consecutive periods do not overlap. Both
 * optional; `to` must come after `from`.
 */
export function parseDateRange(q: Record<string, unknown>): { from: string | null; to: string | null } {
  const errors: { field: string; message: string }[] = [];
  const read = (name: 'from' | 'to'): string | null => {
    const v = q[name];
    if (v === undefined) return null;
    const s = String(v);
    if (!DATE.test(s) && !DATE_TIME.test(s)) { errors.push({ field: `/${name}`, message: 'must be a date (YYYY-MM-DD) or a date-time with its offset' }); return null; }
    const d = new Date(DATE.test(s) ? `${s}T00:00:00Z` : s);
    if (Number.isNaN(d.getTime())) { errors.push({ field: `/${name}`, message: 'is not a real date' }); return null; }
    return d.toISOString();
  };
  const from = read('from');
  const to = read('to');
  if (from && to && to <= from) errors.push({ field: '/to', message: 'must come after from' });
  if (errors.length) throw Problems.validation(errors);
  return { from, to };
}
