/**
 * Semantic versions (semver.org 2.0.0) and version ranges, enough to check a
 * perpetual licence's `licensed_version_scope` with no dependency.
 *
 * Range grammar (the common npm subset):
 *   range      := set ( '||' set )*
 *   set        := comparator+ | partial ' - ' partial
 *   comparator := ( '>=' | '>' | '<=' | '<' | '=' )? version
 *               | '^' partial | '~' partial | partial     (1, 1.2, 1.x, 1.2.*)
 * A pre-release version (2.0.0-rc.1) satisfies a set only when one of the
 * set's comparators names a pre-release of the same major.minor.patch, as in
 * npm; so ">=1.0.0 <2.0.0" does not admit 2.0.0-rc.1.
 */

export interface Version { major: number; minor: number; patch: number; pre: (string | number)[] }

const NUM = '0|[1-9]\\d*';
const IDENT = '(?:0|[1-9]\\d*|\\d*[A-Za-z-][0-9A-Za-z-]*)';
const VERSION_RE = new RegExp(`^(${NUM})\\.(${NUM})\\.(${NUM})(?:-(${IDENT}(?:\\.${IDENT})*))?(?:\\+[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*)?$`);

export function parseVersion(s: string): Version | null {
  if (typeof s !== 'string') return null;
  const m = VERSION_RE.exec(s.trim().replace(/^v/, ''));
  if (!m) return null;
  const nums = [m[1], m[2], m[3]].map(Number);
  if (!nums.every(Number.isSafeInteger)) return null;
  return {
    major: nums[0]!, minor: nums[1]!, patch: nums[2]!,
    pre: m[4] ? m[4].split('.').map((x) => (/^\d+$/.test(x) ? Number(x) : x)) : [],
  };
}

export const isValidVersion = (s: string) => parseVersion(s) !== null;

export function compareVersions(a: Version, b: Version): number {
  for (const k of ['major', 'minor', 'patch'] as const) if (a[k] !== b[k]) return a[k] < b[k] ? -1 : 1;
  if (!a.pre.length || !b.pre.length) return a.pre.length === b.pre.length ? 0 : a.pre.length ? -1 : 1;
  for (let i = 0; i < Math.max(a.pre.length, b.pre.length); i++) {
    const x = a.pre[i], y = b.pre[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    if (x === y) continue;
    if (typeof x === 'number' && typeof y === 'number') return x < y ? -1 : 1;
    if (typeof x === 'number') return -1;
    if (typeof y === 'number') return 1;
    return x < y ? -1 : 1;
  }
  return 0;
}

type Op = '>=' | '>' | '<=' | '<' | '=';
interface Comparator { op: Op; v: Version }
type ComparatorSet = Comparator[];

const v = (major: number, minor: number, patch: number, pre: (string | number)[] = []): Version => ({ major, minor, patch, pre });

interface Partial { major: number | null; minor: number | null; patch: number | null; pre: (string | number)[] }

function parsePartial(s: string): Partial | null {
  const t = s.replace(/^v/, '');
  const full = parseVersion(t);
  if (full) return full;
  const m = /^(\d+|[xX*])(?:\.(\d+|[xX*]))?(?:\.(\d+|[xX*]))?$/.exec(t);
  if (!m) return null;
  const n = (x: string | undefined) => (x === undefined || /^[xX*]$/.test(x) ? null : Number(x));
  const p = { major: n(m[1]), minor: n(m[2]), patch: n(m[3]), pre: [] };
  // No number may follow a wildcard (1.x.3 is meaningless).
  if ((p.major === null && (p.minor !== null || p.patch !== null)) || (p.minor === null && p.patch !== null)) return null;
  for (const x of [m[1], m[2], m[3]]) if (x !== undefined && /^\d+$/.test(x) && x.length > 1 && x.startsWith('0')) return null;
  return p;
}

/** The comparators for one token: ^1.2.3, ~1.2, >=1.0.0, 1.x, and so on. */
function expand(token: string): Comparator[] | null {
  const m = /^(\^|~|>=|<=|>|<|=)?(.+)$/.exec(token);
  if (!m) return null;
  const op = m[1] ?? '';
  const p = parsePartial(m[2]!);
  if (!p) return null;
  const { major: M, minor: m2, patch: P, pre } = p;
  if (M === null) return op === '' || op === '=' || op === '>=' || op === '<=' ? [] : op === '<' || op === '>' ? [{ op: '<', v: v(0, 0, 0) }] : [];
  if (op === '^') {
    const lo = v(M, m2 ?? 0, P ?? 0, pre);
    const hi = M > 0 || m2 === null ? v(M + 1, 0, 0) : m2 > 0 || P === null ? v(0, m2 + 1, 0) : v(0, 0, P + 1);
    return [{ op: '>=', v: lo }, { op: '<', v: hi }];
  }
  if (op === '~') {
    const lo = v(M, m2 ?? 0, P ?? 0, pre);
    const hi = m2 === null ? v(M + 1, 0, 0) : v(M, m2 + 1, 0);
    return [{ op: '>=', v: lo }, { op: '<', v: hi }];
  }
  if (m2 === null || P === null) {
    // A partial version stands for every version it covers.
    const lo = v(M, m2 ?? 0, 0);
    const hi = m2 === null ? v(M + 1, 0, 0) : v(M, m2 + 1, 0);
    switch (op) {
      case '': case '=': return [{ op: '>=', v: lo }, { op: '<', v: hi }];
      case '>=': return [{ op: '>=', v: lo }];
      case '<': return [{ op: '<', v: lo }];
      case '>': return [{ op: '>=', v: hi }];
      case '<=': return [{ op: '<', v: hi }];
    }
  }
  if (m2 === null || P === null) return null;
  return [{ op: (op || '=') as Op, v: v(M, m2, P, pre) }];
}

/** Parses a range; returns null when it is not a valid range. */
export function parseRange(range: string): ComparatorSet[] | null {
  if (typeof range !== 'string' || range.trim() === '') return null;
  const sets: ComparatorSet[] = [];
  for (const part of range.split('||')) {
    const s = part.trim().replace(/(>=|<=|>|<|=|\^|~)\s+/g, '$1');
    if (s === '') return null;
    const hyphen = /^(\S+)\s+-\s+(\S+)$/.exec(s);
    if (hyphen) {
      const a = parsePartial(hyphen[1]!), b = parsePartial(hyphen[2]!);
      if (!a || !b || a.major === null || b.major === null) return null;
      const lo: Comparator = { op: '>=', v: v(a.major, a.minor ?? 0, a.patch ?? 0, a.pre) };
      const hi: Comparator = b.minor === null ? { op: '<', v: v(b.major + 1, 0, 0) }
        : b.patch === null ? { op: '<', v: v(b.major, b.minor + 1, 0) }
        : { op: '<=', v: v(b.major, b.minor, b.patch, b.pre) };
      sets.push([lo, hi]);
      continue;
    }
    const set: ComparatorSet = [];
    for (const token of s.split(/\s+/)) {
      const c = expand(token);
      if (!c) return null;
      set.push(...c);
    }
    sets.push(set);
  }
  return sets;
}

export const isValidRange = (range: string) => parseRange(range) !== null;

function test(c: Comparator, x: Version): boolean {
  const r = compareVersions(x, c.v);
  switch (c.op) {
    case '>=': return r >= 0;
    case '>': return r > 0;
    case '<=': return r <= 0;
    case '<': return r < 0;
    case '=': return r === 0;
  }
}

/** True when version satisfies range. False for an invalid version or range. */
export function satisfies(version: string, range: string): boolean {
  const x = parseVersion(version);
  const sets = parseRange(range);
  if (!x || !sets) return false;
  return sets.some((set) => {
    if (!set.every((c) => test(c, x))) return false;
    if (!x.pre.length) return true;
    return set.some((c) => c.v.pre.length > 0 && c.v.major === x.major && c.v.minor === x.minor && c.v.patch === x.patch);
  });
}
