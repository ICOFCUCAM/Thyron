import type { Formatters } from '@thyron/web-core';

/** What a chart's categories are: calendar days (`YYYY-MM-DD`), instants (ISO date-times) or plain labels. */
export type CategoryKind = 'day' | 'instant' | 'label';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const INSTANT = /^\d{4}-\d{2}-\d{2}T/;

export function kindOf(categories: readonly string[]): CategoryKind {
  if (categories.length && categories.every((c) => DAY.test(c))) return 'day';
  if (categories.length && categories.every((c) => INSTANT.test(c))) return 'instant';
  return 'label';
}

/** A short label for an axis ("24 Dec", "09:40") and a long one for the readout and the table. */
export function categoryFormat(fmt: Formatters, kind: CategoryKind): { short: (c: string) => string; long: (c: string) => string } {
  if (kind === 'day') return { short: (c) => fmt.dateParts(c, { day: 'numeric', month: 'short' }), long: (c) => fmt.calendarDate(c, 'medium') };
  if (kind === 'instant') return { short: (c) => fmt.time(c), long: (c) => fmt.dateTime(c, 'medium', 'short') };
  return { short: (c) => c, long: (c) => c };
}

/** Compact numbers on axes ("1.2K" in the reader's language), full numbers elsewhere. */
export function axisNumber(fmt: Formatters, v: number): string {
  return Math.abs(v) >= 10000 ? fmt.number(v, { notation: 'compact', maximumFractionDigits: 1 }) : fmt.number(v, { maximumFractionDigits: 2 });
}

/** A rough text width in pixels for layout decisions (SVG text cannot be measured before it is drawn). */
export function textWidth(s: string, size = 12): number {
  return Math.ceil([...s].length * size * 0.58);
}
