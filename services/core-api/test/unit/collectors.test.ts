import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { canonicalBytes, containsPersonalData, htmlToText, matchesQuery, summaryOf, type CollectedDocument } from '../../src/intelligence/collectors/document';
import { EgressFetcher, EgressMeter, hostMatches, isBlockedAddress, type EgressPolicy } from '../../src/intelligence/collectors/egress';
import { CollectorFailure, CollectorRefusal } from '../../src/intelligence/collectors/errors';
import { FeedCollector, parseFeed } from '../../src/intelligence/collectors/feed';
import { PlatformApiCollector, SimulatedPlatformApi } from '../../src/intelligence/collectors/platform-api';
import { HostRateLimiter } from '../../src/intelligence/collectors/rate-limit';
import { parseRobots, robotsAllows, RobotsCache } from '../../src/intelligence/collectors/robots';
import type { CollectorContext, DueSource } from '../../src/intelligence/collectors/types';
import { parsePage, WebPageCollector } from '../../src/intelligence/collectors/web-page';
import { loadConfig } from '../../src/config/config';

// Milestone M17 workstream B: the collectors' building blocks, against a local HTTP server.
type Handler = (req: IncomingMessage, res: ServerResponse) => void;
let server: Server;
let base: string;
let port: number;
const routes = new Map<string, Handler>();
const hits: string[] = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    hits.push(req.url ?? '');
    const h = routes.get((req.url ?? '').split('?')[0]!);
    if (h) h(req, res);
    else { res.statusCode = 404; res.end('not found'); }
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  port = (server.address() as AddressInfo).port;
  base = `http://127.0.0.1:${port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));
beforeEach(() => { routes.clear(); hits.length = 0; });

const send = (type: string, body: string | Buffer, extra: Record<string, string> = {}): Handler => (_req, res) => {
  res.writeHead(200, { 'content-type': type, ...extra });
  res.end(body);
};
const policy = (o: Partial<EgressPolicy> = {}): EgressPolicy => ({ allowedHosts: ['127.0.0.1'], userAgent: 'thyron-collector/test', timeoutMs: 2000, maxBytes: 4096,
  maxRedirects: 3, allowHttp: true, allowPrivateAddresses: true, ...o });
const opts = { sourceHosts: ['127.0.0.1'], accept: ['application/rss+xml'] };

const RSS = `<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0"><channel><title>Ministry news</title><language>en</language>
<item><title>Flood warning for the river valley</title><link>https://news.example/1</link><guid>n-1</guid><pubDate>Tue, 22 Dec 2026 08:00:00 GMT</pubDate>
<description><![CDATA[<p>Residents should <b>move</b> to higher ground. Contact desk@ministry.example.</p>]]></description></item>
<item><title>Budget &amp; tax notice</title><link>https://news.example/2</link><guid>n-2</guid><description>The &lt;b&gt;budget&lt;/b&gt; was published.</description></item>
</channel></rss>`;
const ATOM = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom" xml:lang="fr"><title>Gazette</title>
<entry><id>urn:g:1</id><title type="html">Avis &lt;i&gt;inondation&lt;/i&gt;</title><link rel="alternate" href="https://gazette.example/1"/><link rel="edit" href="https://x/edit"/>
<updated>2026-12-21T10:00:00Z</updated><summary>Avis officiel sur les inondations.</summary></entry></feed>`;

describe('egress', () => {
  it('fetches an allowed URL and identifies itself', async () => {
    let ua = '';
    routes.set('/feed', (req, res) => { ua = String(req.headers['user-agent']); send('application/rss+xml; charset=utf-8', RSS)(req, res); });
    const meter = new EgressMeter();
    const r = await new EgressFetcher(policy()).fetch(`${base}/feed`, opts, meter);
    expect(r.status).toBe(200);
    expect(r.mediaType).toBe('application/rss+xml');
    expect(r.charset).toBe('utf-8');
    expect(ua).toBe('thyron-collector/test');
    expect(meter.requests).toBe(1);
    expect(meter.bytes).toBe(Buffer.byteLength(RSS));
  });

  it('refuses hosts that are not on both allow-lists, other schemes, ports and private addresses', async () => {
    const f = new EgressFetcher(policy());
    await expect(f.fetch(`http://localhost:${port}/feed`, opts)).rejects.toMatchObject({ code: 'host_not_allowed' });
    await expect(new EgressFetcher(policy({ allowedHosts: ['other.example'] })).fetch(`${base}/feed`, opts)).rejects.toMatchObject({ code: 'host_not_allowed' });
    await expect(f.fetch(`${base}/feed`, { ...opts, sourceHosts: ['other.example'] })).rejects.toMatchObject({ code: 'host_not_allowed' });
    await expect(new EgressFetcher(policy({ allowHttp: false })).fetch(`${base}/feed`, opts)).rejects.toMatchObject({ code: 'scheme_not_allowed' });
    await expect(f.fetch(`ftp://127.0.0.1/x`, opts)).rejects.toMatchObject({ code: 'scheme_not_allowed' });
    await expect(new EgressFetcher(policy({ allowPrivateAddresses: false })).fetch(`${base}/feed`, opts)).rejects.toMatchObject({ code: 'port_not_allowed' });
    const pinned = new EgressFetcher(policy({ allowPrivateAddresses: false, allowedHosts: ['news.example'], allowHttp: false }),
      async () => [{ address: '10.1.2.3', family: 4 }]);
    await expect(pinned.fetch('https://news.example/feed', { ...opts, sourceHosts: ['news.example'] })).rejects.toMatchObject({ code: 'private_address' });
    const metadata = new EgressFetcher(policy({ allowPrivateAddresses: false, allowedHosts: ['news.example'], allowHttp: false }),
      async () => [{ address: '93.184.216.34', family: 4 }, { address: '169.254.169.254', family: 4 }]);
    await expect(metadata.fetch('https://news.example/feed', { ...opts, sourceHosts: ['news.example'] })).rejects.toMatchObject({ code: 'private_address' });
    expect(hits).toEqual([]);
  });

  it('classifies addresses and host patterns', () => {
    for (const a of ['127.0.0.1', '10.0.0.1', '172.16.5.5', '192.168.1.1', '169.254.169.254', '100.64.0.1', '::1', 'fe80::1', 'fd00::1', '::ffff:10.0.0.1', '64:ff9b::7f00:1', '0.0.0.0', 'nonsense']) {
      expect(isBlockedAddress(a)).toBe(true);
    }
    for (const a of ['93.184.216.34', '::ffff:93.184.216.34', '2606:2800:220:1:248:1893:25c8:1946']) expect(isBlockedAddress(a)).toBe(false);
    expect(hostMatches('feeds.gov.example', ['*.gov.example'])).toBe(true);
    expect(hostMatches('gov.example', ['*.gov.example'])).toBe(false);
    expect(hostMatches('evilgov.example', ['*.gov.example'])).toBe(false);
    expect(hostMatches('NEWS.example.', ['news.example'])).toBe(true);
  });

  it('refuses the wrong content type, oversize bodies (declared or streamed) and encoded content', async () => {
    const f = new EgressFetcher(policy());
    routes.set('/html', send('text/html', '<html></html>'));
    routes.set('/big', send('application/rss+xml', Buffer.alloc(5000, 'a')));
    routes.set('/stream', (_req, res) => { res.writeHead(200, { 'content-type': 'application/rss+xml' }); for (let i = 0; i < 10; i++) res.write(Buffer.alloc(1000, 'b')); res.end(); });
    routes.set('/gzip', send('application/rss+xml', 'x', { 'content-encoding': 'gzip' }));
    await expect(f.fetch(`${base}/html`, opts)).rejects.toMatchObject({ code: 'content_type' });
    await expect(f.fetch(`${base}/big`, opts)).rejects.toMatchObject({ code: 'oversize' });
    const meter = new EgressMeter();
    await expect(f.fetch(`${base}/stream`, opts, meter)).rejects.toMatchObject({ code: 'oversize' });
    expect(meter.bytes).toBeLessThanOrEqual(10_000);
    await expect(f.fetch(`${base}/gzip`, opts)).rejects.toMatchObject({ code: 'content_type' });
    await expect(f.fetch(`${base}/big`, { ...opts, maxBytes: 10_000 })).rejects.toMatchObject({ code: 'oversize' });   // the deployment's limit caps the source's
  });

  it('follows redirects only to allowed hosts, and at most the configured number', async () => {
    const f = new EgressFetcher(policy());
    routes.set('/moved', (_req, res) => { res.writeHead(301, { location: '/feed' }); res.end(); });
    routes.set('/feed', send('application/rss+xml', RSS));
    routes.set('/away', (_req, res) => { res.writeHead(302, { location: `http://localhost:${port}/feed` }); res.end(); });
    routes.set('/loop', (_req, res) => { res.writeHead(302, { location: '/loop' }); res.end(); });
    const meter = new EgressMeter();
    const r = await f.fetch(`${base}/moved`, opts, meter);
    expect(r.url.pathname).toBe('/feed');
    expect(meter.requests).toBe(2);
    await expect(f.fetch(`${base}/away`, opts)).rejects.toMatchObject({ code: 'redirect_not_allowed' });
    await expect(f.fetch(`${base}/loop`, opts)).rejects.toMatchObject({ code: 'too_many_redirects' });
    expect(hits.filter((h) => h === '/loop')).toHaveLength(4);
  });

  it('maps answers: 304 not modified, 401/403/451 access denied, 429 rate limited, 5xx a failure; and times out', async () => {
    const f = new EgressFetcher(policy({ timeoutMs: 300 }));
    let seen: string | undefined;
    routes.set('/same', (req, res) => { seen = String(req.headers['if-none-match']); res.writeHead(304); res.end(); });
    routes.set('/denied', (_req, res) => { res.writeHead(403); res.end(); });
    routes.set('/slow-down', (_req, res) => { res.writeHead(429); res.end(); });
    routes.set('/broken', (_req, res) => { res.writeHead(503); res.end(); });
    routes.set('/hang', () => undefined);
    expect((await f.fetch(`${base}/same`, { ...opts, etag: '"v1"' })).notModified).toBe(true);
    expect(seen).toBe('"v1"');
    await expect(f.fetch(`${base}/denied`, opts)).rejects.toMatchObject({ code: 'access_denied', httpStatus: 403 });
    await expect(f.fetch(`${base}/slow-down`, opts)).rejects.toMatchObject({ code: 'rate_limited', httpStatus: 429 });
    const broken = await f.fetch(`${base}/broken`, opts).catch((e) => e);
    expect(broken).toBeInstanceOf(CollectorFailure);
    expect(broken).toMatchObject({ code: 'http_error', httpStatus: 503 });
    await expect(f.fetch(`${base}/hang`, opts)).rejects.toMatchObject({ code: 'timeout' });
  });

  it('keeps to the hourly request limit per host', async () => {
    routes.set('/feed', send('application/rss+xml', RSS));
    const limiter = new HostRateLimiter();
    const f = new EgressFetcher(policy());
    await f.fetch(`${base}/feed`, { ...opts, limiter, maxRequestsPerHour: 2 });
    await f.fetch(`${base}/feed`, { ...opts, limiter, maxRequestsPerHour: 2 });
    await expect(f.fetch(`${base}/feed`, { ...opts, limiter, maxRequestsPerHour: 2 })).rejects.toMatchObject({ code: 'rate_limited', httpStatus: null });
    let t = 0;
    const l = new HostRateLimiter(() => t);
    expect(l.take('h', 1)).toBe(true);
    expect(l.take('h', 1)).toBe(false);
    t = 3600_001;
    expect(l.take('h', 1)).toBe(true);
  });
});

describe('robots.txt (RFC 9309)', () => {
  const rules = parseRobots(`# comment
User-agent: *
Disallow: /private
Allow: /private/press$

User-agent: other-bot
User-agent: THYRON-collector
Disallow: /drafts/
Allow: /drafts/public*
Disallow: /*.pdf$
`);
  it('applies the group naming the collector, longest match first, allow on ties', () => {
    expect(robotsAllows(rules, '/drafts/x')).toBe(false);
    expect(robotsAllows(rules, '/drafts/public-notice')).toBe(true);
    expect(robotsAllows(rules, '/report.pdf')).toBe(false);
    expect(robotsAllows(rules, '/report.pdf?x=1')).toBe(true);
    expect(robotsAllows(rules, '/private/anything')).toBe(true);   // the named group replaces the * group
    expect(robotsAllows(rules, '/robots.txt')).toBe(true);
  });
  it('falls back on the * group for other agents, and allows everything without rules', () => {
    expect(robotsAllows(rules, '/private/x', 'someone-else')).toBe(false);
    expect(robotsAllows(rules, '/private/press', 'someone-else')).toBe(true);
    expect(robotsAllows(parseRobots('User-agent: *\nDisallow:\n'), '/x')).toBe(true);
    expect(robotsAllows(parseRobots(''), '/x')).toBe(true);
  });

  it('is fetched once per origin; 4xx allows all, 5xx or no answer refuses everything', async () => {
    const f = new EgressFetcher(policy());
    const ctx = { sourceHosts: ['127.0.0.1'] };
    routes.set('/robots.txt', send('text/plain', 'User-agent: *\nDisallow: /closed\n'));
    const cache = new RobotsCache(f);
    const meter = new EgressMeter();
    await cache.check(new URL(`${base}/open`), ctx, meter);
    await expect(cache.check(new URL(`${base}/closed/page`), ctx, meter)).rejects.toMatchObject({ code: 'robots_disallowed' });
    expect(hits.filter((h) => h === '/robots.txt')).toHaveLength(1);
    routes.set('/robots.txt', (_req, res) => { res.writeHead(404); res.end(); });
    await new RobotsCache(f).check(new URL(`${base}/closed/page`), ctx, meter);
    routes.set('/robots.txt', (_req, res) => { res.writeHead(503); res.end(); });
    await expect(new RobotsCache(f).check(new URL(`${base}/open`), ctx, meter)).rejects.toMatchObject({ code: 'robots_unreachable' });
  });
});

describe('feeds', () => {
  it('reads RSS: items, CDATA and escaped HTML as text, the channel language', () => {
    const f = parseFeed(RSS);
    expect(f.kind).toBe('rss');
    expect(f.language).toBe('en');
    expect(f.items).toHaveLength(2);
    expect(f.items[0]).toMatchObject({ id: 'n-1', link: 'https://news.example/1', title: 'Flood warning for the river valley', published: '2026-12-22T08:00:00.000Z' });
    expect(f.items[0]!.text).toBe('Residents should move to higher ground. Contact desk@ministry.example.');
    expect(f.items[1]).toMatchObject({ title: 'Budget & tax notice', text: 'The budget was published.' });
  });
  it('reads Atom: alternate link, entry language from the feed', () => {
    const f = parseFeed(ATOM);
    expect(f.kind).toBe('atom');
    expect(f.language).toBe('fr');
    expect(f.items[0]).toMatchObject({ id: 'urn:g:1', link: 'https://gazette.example/1', title: 'Avis inondation', text: 'Avis officiel sur les inondations.',
      published: '2026-12-21T10:00:00.000Z' });
  });
  it('refuses document types and entities (no XXE, no entity expansion) and documents that are not feeds', () => {
    expect(() => parseFeed('<?xml version="1.0"?><!DOCTYPE r [<!ENTITY x SYSTEM "file:///etc/passwd">]><rss><channel><item><title>&x;</title></item></channel></rss>'))
      .toThrow(CollectorFailure);
    expect(() => parseFeed('<html><body>hello</body></html>')).toThrow(/not an RSS or Atom feed/);
  });
});

describe('web pages', () => {
  it('keeps the title, language, publication time and main text, without scripts or navigation', () => {
    const p = parsePage(`<!doctype html><html lang="en-GB"><head><title>Notice 12 | Gazette</title><meta property="article:published_time" content="2026-12-20T09:00:00Z">
      <script>alert('x')</script><style>p{}</style></head><body><nav>Home | About</nav><main><h1>Notice 12</h1><p>Road closures &amp; flood
      defences.</p><script>track()</script></main><footer>(c)</footer></body></html>`);
    expect(p).toMatchObject({ title: 'Notice 12 | Gazette', language: 'en-GB', publishedAt: '2026-12-20T09:00:00.000Z', robots: [] });
    expect(p.text).toBe('Notice 12\nRoad closures & flood defences.');
    expect(parsePage('<meta name="robots" content="noindex, NOARCHIVE"><body>x</body>').robots).toEqual(['noindex', 'noarchive']);
    expect(htmlToText('<p>a<!-- hidden --></p><template>t</template>b')).toBe('a\nb');
  });
});

describe('documents', () => {
  const doc = (o: Partial<CollectedDocument> = {}): CollectedDocument => ({ collector: 'feed', sourceUrl: 'https://s/', itemUrl: null, itemId: null,
    title: 'Flood warning', publishedAt: null, language: 'en', text: 'The river is rising near the bridge.', ...o });
  it('match a task by whole words or phrases in any script, case folded, within its languages', () => {
    expect(matchesQuery(doc(), { topics: ['flood'] })).toBe(true);
    expect(matchesQuery(doc(), { keywords: ['FLOOD WARNING'] })).toBe(true);
    expect(matchesQuery(doc(), { topics: ['floo'] })).toBe(false);
    expect(matchesQuery(doc(), { topics: ['bridge'], languages: ['fr'] })).toBe(false);
    expect(matchesQuery(doc({ language: 'en-GB' }), { topics: ['bridge'], languages: ['en'] })).toBe(true);
    expect(matchesQuery(doc({ language: null }), { topics: ['bridge'], languages: ['fr'] })).toBe(true);
    expect(matchesQuery(doc({ title: null, text: 'Hochwasser in Köln' }), { topics: ['köln'] })).toBe(true);
    expect(matchesQuery(doc({ title: null, text: 'فيضان في المدينة' }), { topics: ['فيضان'] })).toBe(true);
    expect(matchesQuery(doc(), { regions: ['north'], languages: ['en'] })).toBe(false);
  });
  it('flag personal data and keep it out of the summary', () => {
    expect(containsPersonalData(doc())).toBe(false);
    expect(containsPersonalData(doc({ text: 'Write to jane.doe@mail.example' }))).toBe(true);
    expect(containsPersonalData(doc({ text: 'Call +00 700 123 456 now' }))).toBe(true);
    expect(containsPersonalData(doc({ text: 'In 2026, 12 roads closed' }))).toBe(false);
    expect(containsPersonalData(doc({ authorKind: 'person' }))).toBe(true);
    expect(summaryOf(doc({ title: 'Contact jane.doe@mail.example or +44 20 7946 0958' }))).toBe('Contact [e-mail] or [number]');
    expect(summaryOf(doc({ title: null, text: 'x'.repeat(400) }))!.length).toBe(300);
  });
  it('are canonical: the same item gives the same bytes and hash whatever the key order', () => {
    const a = canonicalBytes(doc());
    const b = canonicalBytes({ text: 'The river is rising near the bridge.', language: 'en', publishedAt: null, title: 'Flood warning', itemId: null, itemUrl: null,
      sourceUrl: 'https://s/', collector: 'feed' });
    expect(a.equals(b)).toBe(true);
    expect(JSON.parse(a.toString())).toMatchObject({ format: 'thyron.collected/1', title: 'Flood warning' });
  });
});

const due = (o: Partial<DueSource> = {}): DueSource => ({ sourceId: 's', tenantId: 't', workspaceId: 'w', publicSourceId: 'p', countryCode: 'ZZ',
  collectorType: 'feed', endpointUrl: `${base}/feed`, allowedHosts: ['127.0.0.1'], platformCode: null, language: null, reliability: 'B',
  credibilityBaseline: 3, minIntervalSeconds: 3600, maxRequestsPerHour: 10, maxBytes: null, etag: null, lastModified: null, ...o });
const ctxFor = (f: EgressFetcher): CollectorContext => ({ fetcher: f, robots: new RobotsCache(f), limiter: new HostRateLimiter(), meter: new EgressMeter(),
  signal: new AbortController().signal });

describe('collector types', () => {
  it('feed: honours robots.txt before the feed, and returns one document per item', async () => {
    routes.set('/robots.txt', send('text/plain', 'User-agent: *\nAllow: /\n'));
    routes.set('/feed', send('application/rss+xml', RSS, { etag: '"e1"' }));
    const f = new EgressFetcher(policy({ maxBytes: 100_000 }));
    const r = await new FeedCollector().collect(due(), ctxFor(f));
    expect(hits).toEqual(['/robots.txt', '/feed']);
    expect(r.documents.map((d) => d.itemId)).toEqual(['n-1', 'n-2']);
    expect(r.documents[0]!.language).toBe('en');
    expect(r.etag).toBe('"e1"');
    routes.set('/robots.txt', send('text/plain', 'User-agent: thyron-collector\nDisallow: /feed\n'));
    hits.length = 0;
    await expect(new FeedCollector().collect(due(), ctxFor(f))).rejects.toMatchObject({ code: 'robots_disallowed' });
    expect(hits).toEqual(['/robots.txt']);
  });

  it('web page: one document; a page that asks not to be archived is refused', async () => {
    routes.set('/notice', send('text/html; charset=utf-8', '<html lang="en"><title>Notice</title><body><p>Flood defences open.</p></body></html>'));
    routes.set('/private', send('text/html', '<html><head><meta name="robots" content="noarchive"></head><body>x</body></html>'));
    const f = new EgressFetcher(policy({ maxBytes: 100_000 }));
    const r = await new WebPageCollector().collect(due({ collectorType: 'web_page', endpointUrl: `${base}/notice` }), ctxFor(f));
    expect(r.documents).toEqual([expect.objectContaining({ collector: 'web_page', title: 'Notice', text: 'Flood defences open.', language: 'en' })]);
    await expect(new WebPageCollector().collect(due({ collectorType: 'web_page', endpointUrl: `${base}/private` }), ctxFor(f)))
      .rejects.toMatchObject({ code: 'robots_disallowed' });
  });

  it('platform API: refused without an adapter; the simulated platform pages through public posts', async () => {
    const f = new EgressFetcher(policy({ maxBytes: 100_000 }));
    await expect(new PlatformApiCollector().collect(due({ collectorType: 'platform_api', platformCode: 'somewhere' }), ctxFor(f)))
      .rejects.toBeInstanceOf(CollectorRefusal);
    routes.set('/api/posts', (req, res) => {
      const page2 = (req.url ?? '').includes('page=2');
      send('application/json', JSON.stringify(page2
        ? { data: [{ id: 'p3', text: 'Bridge closed', created_at: '2026-12-22T10:00:00Z', author_kind: 'organisation' }], next: null }
        : { data: [{ id: 'p1', text: 'Flood here', created_at: '2026-12-22T09:00:00Z', lang: 'en' }, { id: 'p2', text: 'Sunny', created_at: 'x' }],
          next: '/api/posts?page=2' }))(req, res);
    });
    const c = new PlatformApiCollector([new SimulatedPlatformApi('simulated')]);
    expect(c.platforms).toEqual(['simulated']);
    const r = await c.collect(due({ collectorType: 'platform_api', platformCode: 'simulated', endpointUrl: `${base}/api/posts` }), ctxFor(f));
    expect(r.documents.map((d) => [d.itemId, d.authorKind])).toEqual([['p1', 'person'], ['p2', 'person'], ['p3', 'organisation']]);
    expect(hits.some((h) => h === '/robots.txt')).toBe(false);
  });
});

describe('configuration', () => {
  const base_ = { NODE_ENV: 'test', DATABASE_URL: 'postgres://x/y', OIDC_ISSUER: 'https://idp.example/', OIDC_AUDIENCE: 'a', OIDC_JWKS_URI: 'https://idp.example/jwks' };
  it('leaves collectors off by default, with nothing on the allow-list', () => {
    const c = loadConfig(base_);
    expect(c.COLLECTORS_ENABLED).toBe(false);
    expect(c.COLLECTOR_EGRESS_ALLOWED_HOSTS).toBeUndefined();
    expect(c.COLLECTOR_SIMULATED_PLATFORM).toBeUndefined();
  });
  it('needs the workers\' login and an allow-list to turn them on', () => {
    expect(() => loadConfig({ ...base_, COLLECTORS_ENABLED: 'true' })).toThrow(/WORKER_DATABASE_URL.*COLLECTOR_EGRESS_ALLOWED_HOSTS|COLLECTOR_EGRESS_ALLOWED_HOSTS.*WORKER_DATABASE_URL/s);
    const c = loadConfig({ ...base_, COLLECTORS_ENABLED: 'true', WORKER_DATABASE_URL: 'postgres://w/y', COLLECTOR_EGRESS_ALLOWED_HOSTS: 'feeds.gov.example, *.news.example' });
    expect(c.COLLECTOR_EGRESS_ALLOWED_HOSTS).toEqual(['feeds.gov.example', '*.news.example']);
    expect(() => loadConfig({ ...base_, COLLECTOR_EGRESS_ALLOWED_HOSTS: 'http://x' })).toThrow(/COLLECTOR_EGRESS_ALLOWED_HOSTS/);
  });
});
