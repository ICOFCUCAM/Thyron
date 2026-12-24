/**
 * iCalendar feeds (RFC 5545) for publications and legal authorisation
 * expiries (M21; review item 189). Titles appear only where the person may
 * see them: the feed is built inside the person's own database context, so
 * row-level security decides, exactly as in the app.
 */
export interface CalendarItem { uid: string; start: Date; end?: Date | null; allDay?: boolean; summary: string; description?: string | null; url?: string | null; updated?: Date | null }

/** RFC 5545 §3.3.11 text escaping. */
export function icsText(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
}

/** RFC 5545 §3.1: lines longer than 75 octets are folded (never inside a UTF-8 sequence). */
export function fold(line: string): string {
  const out: string[] = [];
  let cur = '';
  let bytes = 0;
  for (const ch of line) {
    const n = Buffer.byteLength(ch, 'utf8');
    if (bytes + n > (out.length === 0 ? 75 : 74)) { out.push(cur); cur = ''; bytes = 0; }
    cur += ch; bytes += n;
  }
  out.push(cur);
  return out.join('\r\n ');
}

const stamp = (d: Date) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
const day = (d: Date) => d.toISOString().slice(0, 10).replace(/-/g, '');

export function buildCalendar(name: string, items: CalendarItem[], now = new Date()): string {
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//THYRON//Calendar feed//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', `X-WR-CALNAME:${icsText(name)}`];
  for (const i of items) {
    lines.push('BEGIN:VEVENT', `UID:${i.uid}`, `DTSTAMP:${stamp(i.updated ?? now)}`);
    if (i.allDay) {
      const next = new Date(i.start.getTime() + 86_400_000);
      lines.push(`DTSTART;VALUE=DATE:${day(i.start)}`, `DTEND;VALUE=DATE:${day(next)}`);
    } else {
      lines.push(`DTSTART:${stamp(i.start)}`, `DTEND:${stamp(i.end ?? new Date(i.start.getTime() + 15 * 60_000))}`);
    }
    lines.push(`SUMMARY:${icsText(i.summary)}`);
    if (i.description) lines.push(`DESCRIPTION:${icsText(i.description)}`);
    if (i.url) lines.push(`URL:${i.url}`);
    lines.push('END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return lines.map(fold).join('\r\n') + '\r\n';
}
