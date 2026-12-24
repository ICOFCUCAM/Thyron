// Small, dependency-free geometry helpers for the chart layer: linear and
// band scales, "nice" ticks, line, area and arc paths, and stacking. They
// return numbers and SVG path strings only, so every chart draws plain SVG
// with attributes (no inline style: the content security policy has no
// 'unsafe-inline').

export interface LinearScale {
  (value: number): number;
  domain: readonly [number, number];
  range: readonly [number, number];
  ticks: number[];
}

/** Rounds a step to 1, 2 or 5 times a power of ten. */
function niceStep(span: number, count: number): number {
  if (span <= 0 || !Number.isFinite(span)) return 1;
  const raw = span / Math.max(1, count);
  const power = 10 ** Math.floor(Math.log10(raw));
  const f = raw / power;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * power;
}

/** Ticks from `min` to at least `max` on a 1-2-5 step; integers only when `integer`. */
export function niceTicks(min: number, max: number, count = 4, integer = false): number[] {
  if (max <= min) max = min + (integer ? Math.max(1, count) : 1);
  let step = niceStep(max - min, count);
  if (integer) step = Math.max(1, Math.round(step));
  const start = Math.floor(min / step) * step;
  const out: number[] = [];
  for (let v = start; v < max + step / 2; v += step) out.push(Number(v.toFixed(10)));
  if (out[out.length - 1]! < max) out.push(Number((out[out.length - 1]! + step).toFixed(10)));
  return out;
}

/** A linear scale whose domain is extended to nice ticks (from zero unless `fromZero` is false). */
export function linearScale(values: readonly number[], range: readonly [number, number], { fromZero = true, integer = false, ticks = 4 } = {}): LinearScale {
  const finite = values.filter((v) => Number.isFinite(v));
  let lo = finite.length ? Math.min(...finite) : 0;
  let hi = finite.length ? Math.max(...finite) : 0;
  if (fromZero) { lo = Math.min(0, lo); hi = Math.max(0, hi); }
  const t = niceTicks(lo, hi, ticks, integer);
  const d0 = t[0]!, d1 = t[t.length - 1]!;
  const [r0, r1] = range;
  const f = ((v: number) => (d1 === d0 ? r0 : r0 + ((v - d0) / (d1 - d0)) * (r1 - r0))) as LinearScale;
  return Object.assign(f, { domain: [d0, d1] as const, range, ticks: t });
}

/** Positions for `n` evenly spaced points from `start` to `end` (end may be smaller: right to left). */
export function pointPositions(n: number, start: number, end: number): number[] {
  if (n <= 0) return [];
  if (n === 1) return [(start + end) / 2];
  return Array.from({ length: n }, (_, i) => start + (i * (end - start)) / (n - 1));
}

export interface Band { start: number; size: number; center: number }

/** Bands for `n` categories between `start` and `end`, with `padding` (0–1) of each step left empty. */
export function bands(n: number, start: number, end: number, padding = 0.3): Band[] {
  if (n <= 0) return [];
  const step = (end - start) / n;
  const size = Math.abs(step) * (1 - padding);
  return Array.from({ length: n }, (_, i) => {
    const center = start + step * (i + 0.5);
    return { start: center - size / 2, size, center };
  });
}

const r = (v: number) => Math.round(v * 10) / 10;

/** An SVG path through the points; a null value breaks the line (a gap in the data is never drawn as zero). */
export function linePath(xs: readonly number[], ys: readonly (number | null)[]): string {
  let d = '';
  let pen = false;
  ys.forEach((y, i) => {
    if (y === null || !Number.isFinite(y)) { pen = false; return; }
    d += `${pen ? 'L' : 'M'}${r(xs[i]!)} ${r(y)}`;
    pen = true;
  });
  return d;
}

/** A closed area between `top` and `base` (both in pixels); null values break it into pieces. */
export function areaPath(xs: readonly number[], top: readonly (number | null)[], base: readonly number[]): string {
  const pieces: number[][] = [];
  let cur: number[] = [];
  top.forEach((y, i) => {
    if (y === null || !Number.isFinite(y)) { if (cur.length) pieces.push(cur); cur = []; return; }
    cur.push(i);
  });
  if (cur.length) pieces.push(cur);
  return pieces.map((idx) => {
    const up = idx.map((i, k) => `${k === 0 ? 'M' : 'L'}${r(xs[i]!)} ${r(top[i]!)}`).join('');
    const down = [...idx].reverse().map((i) => `L${r(xs[i]!)} ${r(base[i]!)}`).join('');
    return `${up}${down}Z`;
  }).join('');
}

/** Cumulative stacks: for each series and point, [lower, upper] in data units. Nulls count as zero in a stack. */
export function stack(series: readonly (readonly (number | null)[])[]): [number, number][][] {
  const n = Math.max(0, ...series.map((s) => s.length));
  const acc = new Array<number>(n).fill(0);
  return series.map((s) => Array.from({ length: n }, (_, i) => {
    const lo = acc[i]!;
    acc[i] = lo + Math.max(0, s[i] ?? 0);
    return [lo, acc[i]!] as [number, number];
  }));
}

/** A ring segment from angle a0 to a1 (radians, 0 at 12 o'clock, clockwise). */
export function arcPath(cx: number, cy: number, outer: number, inner: number, a0: number, a1: number): string {
  const full = a1 - a0 >= Math.PI * 2 - 1e-6;
  if (full) a1 = a0 + Math.PI * 2 - 1e-4;
  const p = (rad: number, a: number) => `${r(cx + rad * Math.sin(a))} ${r(cy - rad * Math.cos(a))}`;
  const large = a1 - a0 > Math.PI ? 1 : 0;
  return `M${p(outer, a0)}A${r(outer)} ${r(outer)} 0 ${large} 1 ${p(outer, a1)}L${p(inner, a1)}A${r(inner)} ${r(inner)} 0 ${large} 0 ${p(inner, a0)}Z`;
}

/** The index of the position nearest to `x`. */
export function nearestIndex(positions: readonly number[], x: number): number {
  let best = 0;
  positions.forEach((p, i) => { if (Math.abs(p - x) < Math.abs(positions[best]! - x)) best = i; });
  return best;
}

/** Quantile class (1–steps) of a value between 0 and `max`; 0 for no data or zero. */
export function quantile(value: number | null | undefined, max: number, steps = 5): number {
  if (value === null || value === undefined || !Number.isFinite(value) || value <= 0 || max <= 0) return 0;
  return Math.min(steps, Math.max(1, Math.ceil((value / max) * steps)));
}

/** Calendar days from `start` to `end` inclusive (`YYYY-MM-DD`), for filling gaps in a daily series. */
export function daysBetween(start: string, end: string): string[] {
  const out: string[] = [];
  const d = new Date(`${start}T00:00:00Z`);
  const last = new Date(`${end}T00:00:00Z`).getTime();
  for (let guard = 0; d.getTime() <= last && guard < 4000; guard++) {
    out.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}

/** Adds days to a calendar date (`YYYY-MM-DD`). */
export function addCalendarDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * Counts instants per calendar day (in the reader's time zone, through
 * `dayKey`). Days before `completeFrom` are null: the list read was cut
 * (a page limit), so those days are unknown, not zero.
 */
export function countByDay(instants: readonly (string | null | undefined)[], days: readonly string[], dayKey: (v: string) => string, completeFrom?: string): (number | null)[] {
  const counts = new Map(days.map((d) => [d, 0]));
  for (const i of instants) {
    if (!i) continue;
    const k = dayKey(i);
    if (counts.has(k)) counts.set(k, counts.get(k)! + 1);
  }
  return days.map((d) => (completeFrom && d < completeFrom ? null : counts.get(d)!));
}

/** The last `n` calendar days up to and including `today`, oldest first. */
export function lastDays(today: string, n: number): string[] {
  return daysBetween(addCalendarDays(today, -(n - 1)), today);
}
