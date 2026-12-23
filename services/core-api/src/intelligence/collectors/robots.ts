import { CollectorFailure, CollectorRefusal } from './errors';
import { decodeText, type EgressFetcher, type EgressMeter, type FetchOptions } from './egress';

/** The product token collectors identify themselves with in robots.txt groups (RFC 9309 §2.2.1). */
export const ROBOTS_TOKEN = 'thyron-collector';

interface Rule { allow: boolean; pattern: string }
interface Group { agents: string[]; rules: Rule[] }
export interface RobotsRules { groups: Group[] }

/** Parses robots.txt (RFC 9309): groups of user-agent lines and their allow and disallow rules. Unknown lines are ignored. */
export function parseRobots(text: string): RobotsRules {
  const groups: Group[] = [];
  let current: Group | null = null;
  let lastWasAgent = false;
  for (const raw of text.split(/\r\n|\r|\n/).slice(0, 10000)) {
    const line = raw.replace(/#.*$/, '').trim();
    const m = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(line);
    if (!m) continue;
    const key = m[1]!.toLowerCase();
    const value = m[2]!.trim();
    if (key === 'user-agent') {
      if (!current || !lastWasAgent) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
    } else if ((key === 'allow' || key === 'disallow') && current) {
      lastWasAgent = false;
      if (key === 'disallow' && value === '') continue;   // an empty disallow allows everything
      current.rules.push({ allow: key === 'allow', pattern: value });
    } else {
      lastWasAgent = false;
    }
  }
  return { groups };
}

function patternMatches(pattern: string, path: string): boolean {
  const anchored = pattern.endsWith('$');
  const body = anchored ? pattern.slice(0, -1) : pattern;
  const re = body.split('*').map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*');
  return new RegExp(`^${re}${anchored ? '$' : ''}`).test(path);
}

/**
 * Whether `token` may fetch `path` (path and query). The groups naming the
 * token are used, or else the `*` group; the longest matching rule wins and,
 * at equal length, allow wins (RFC 9309 §2.2.2). /robots.txt is always allowed.
 */
export function robotsAllows(rules: RobotsRules, path: string, token = ROBOTS_TOKEN): boolean {
  if (path === '/robots.txt') return true;
  const own = rules.groups.filter((g) => g.agents.includes(token.toLowerCase()));
  const chosen = own.length > 0 ? own : rules.groups.filter((g) => g.agents.includes('*'));
  let best: Rule | null = null;
  for (const r of chosen.flatMap((g) => g.rules)) {
    if (!patternMatches(r.pattern, path)) continue;
    if (!best || r.pattern.length > best.pattern.length || (r.pattern.length === best.pattern.length && r.allow && !best.allow)) best = r;
  }
  return best ? best.allow : true;
}

interface Cached { rules: RobotsRules | 'allow_all'; at: number }

/**
 * robots.txt per origin, honoured before every page or feed is fetched.
 * Following RFC 9309 §2.3.1: a 2xx answer is parsed; a 4xx answer means
 * there are no rules; a 5xx answer or no answer means everything is
 * disallowed (collection is refused as robots_unreachable). Cached at most 24 hours.
 */
export class RobotsCache {
  private readonly cache = new Map<string, Cached>();
  constructor(private readonly fetcher: EgressFetcher, private readonly ttlMs = 24 * 3600_000, private readonly now: () => number = Date.now) {}

  async check(url: URL, o: Pick<FetchOptions, 'sourceHosts' | 'limiter' | 'maxRequestsPerHour'>, meter: EgressMeter): Promise<void> {
    const origin = url.origin;
    let c = this.cache.get(origin);
    if (!c || this.now() - c.at > this.ttlMs) {
      c = { rules: await this.load(new URL('/robots.txt', origin), o, meter), at: this.now() };
      this.cache.set(origin, c);
    }
    if (c.rules !== 'allow_all' && !robotsAllows(c.rules, url.pathname + url.search)) {
      throw new CollectorRefusal('robots_disallowed', `robots.txt of ${url.host} does not allow ${url.pathname}`);
    }
  }

  private async load(robots: URL, o: Pick<FetchOptions, 'sourceHosts' | 'limiter' | 'maxRequestsPerHour'>, meter: EgressMeter): Promise<RobotsRules | 'allow_all'> {
    try {
      const r = await this.fetcher.fetch(robots.toString(), { ...o, accept: [], maxBytes: 512 * 1024 }, meter);
      return parseRobots(decodeText(r.body, r.charset));
    } catch (e) {
      if (e instanceof CollectorRefusal && e.code === 'access_denied') return 'allow_all';   // 401/403: "unavailable", RFC 9309 §2.3.1.3
      if (e instanceof CollectorFailure && e.code === 'http_error' && e.httpStatus !== null && e.httpStatus >= 400 && e.httpStatus < 500) return 'allow_all';
      if (e instanceof CollectorRefusal && e.code === 'rate_limited' && e.httpStatus === 429) {
        throw new CollectorRefusal('robots_unreachable', `robots.txt of ${robots.host} could not be read (429): nothing is fetched`, 429);
      }
      if (e instanceof CollectorRefusal) throw e;
      throw new CollectorRefusal('robots_unreachable', `robots.txt of ${robots.host} could not be read: nothing is fetched`,
        e instanceof CollectorFailure ? e.httpStatus : null);
    }
  }
}
