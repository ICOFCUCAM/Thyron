import { isIP } from 'node:net';
import type { Logger } from '@thyron/observability';
import type { Pool, PoolClient } from 'pg';
import type { MetricsRegistry } from '../metrics/registry';
import { EgressFetcher, EgressMeter, isBlockedAddress, type EgressPolicy, type FetchResult } from './collectors/egress';
import { CollectorFailure, CollectorRefusal } from './collectors/errors';
import { HostRateLimiter } from './collectors/rate-limit';
import { RobotsCache } from './collectors/robots';
import type { EvidenceStore, StoredObject } from './evidence-store';
import { httpRequestBlock, httpResponseBlock, warcRecord } from './warc';

/**
 * Forensic web capture of public pages (M21, review item 138; migration
 * 0046). Requests are queued through the API (POST
 * /intelligence/cases/{id}/web-captures) where the country's evidence legal
 * pack permits it and the host belongs to an approved public source; the
 * capture itself runs only here, in the capture worker's own process
 * (src/capture-worker.ts), never in the API process.
 *
 * Every request goes through the collectors' egress fetcher: https only
 * (http in development), the deployment's and the source's host
 * allow-lists, no loopback, private, link-local or reserved address (also
 * after DNS, and the connection is pinned to the checked address), every
 * redirect checked again, a size and time limit, the source's hourly
 * request limit, and robots.txt (RFC 9309) honoured first.
 *
 * The result is a WARC/1.1 file (warcinfo, request, response, metadata) and,
 * where a renderer is configured, a PNG screenshot, each stored write-once,
 * hashed and registered as evidence with custody (finish_web_capture).
 */

export const CAPTURE_ACCEPT = ['text/html', 'application/xhtml+xml', 'text/plain', 'application/pdf', 'image/png', 'image/jpeg', 'image/gif', 'image/webp',
  'application/json', 'application/xml', 'text/xml', 'application/rss+xml', 'application/atom+xml'];

/**
 * Takes the screenshot of a fetched page. Implementations render with
 * scripts off and fetch every subresource through `fetchSub` (the same
 * egress checks); a subresource that is refused is left out.
 */
export interface CaptureRenderer {
  screenshot(page: FetchResult, fetchSub: (url: string) => Promise<FetchResult | null>): Promise<Buffer | null>;
}

export interface WebCaptureSettings {
  enabled: boolean;
  batch: number;
  policy: EgressPolicy;
  software: string;
}

interface Claimed {
  capture_id: string; tenant_id: string; workspace_id: string; case_id: string; url: string; allowed_hosts: string[];
  max_bytes: number | null; max_requests_per_hour: number | null; attempts: number;
}

export interface CaptureOutcome { captureId: string; outcome: 'captured' | 'refused' | 'failed'; reasonCode: string | null }

/** The early check the API makes before queueing (the worker checks again): a public http(s) URL, no credentials, no private address literal. */
export function captureUrlProblem(raw: string, allowHttp: boolean): string | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return 'is not a URL';
  }
  if (u.protocol !== 'https:' && !(allowHttp && u.protocol === 'http:')) return 'must use https';
  if (u.username || u.password) return 'must not carry credentials';
  if (u.hash) return 'must not carry a fragment';
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host)) return isBlockedAddress(host) ? 'is a private or reserved address' : 'must name a host, not an address';
  if (!/^[a-z0-9.-]+$/.test(host) || !host.includes('.')) return 'must name a public host';
  if (/(^|\.)(localhost|local|internal|intranet|lan|home|corp)$/.test(host)) return 'is a private host name';
  if (u.port !== '' && !allowHttp) return 'must use the default port';
  return null;
}

async function workerTx<T>(pool: Pool, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query('SET LOCAL ROLE thyron_worker');
    await c.query(`SELECT set_config('app.tenant_id', '', true), set_config('app.workspace_id', '', true), set_config('app.actor_id', '', true), set_config('app.scope', '', true)`);
    const out = await fn(c);
    await c.query('COMMIT');
    return out;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    c.release();
  }
}

const objectJson = (o: StoredObject, backend: string) => ({ ref: o.ref, sha256: o.sha256, size: o.size, backend, version_id: o.versionId,
  retention_mode: o.retentionMode, retain_until: o.retainUntil, legal_hold: o.legalHold });

export class WebCaptureWorker {
  private readonly fetcher: EgressFetcher;
  private readonly robots: RobotsCache;
  private readonly limiter = new HostRateLimiter();

  constructor(private readonly pool: Pool, private readonly settings: WebCaptureSettings, private readonly store: EvidenceStore,
              private readonly renderer: CaptureRenderer | null, private readonly logger: Logger, private readonly metrics: MetricsRegistry | null,
              fetcher?: EgressFetcher, private readonly now: () => Date = () => new Date()) {
    this.fetcher = fetcher ?? new EgressFetcher(settings.policy);
    this.robots = new RobotsCache(this.fetcher);
  }

  /** One round: claims due captures and runs each. Records the queue's health for THY-MON-52. */
  async runOnce(): Promise<CaptureOutcome[]> {
    if (!this.settings.enabled) return [];
    const due = await workerTx(this.pool, async (c) => (await c.query<Claimed>('SELECT * FROM intelligence.claim_web_captures($1)', [this.settings.batch])).rows);
    const out: CaptureOutcome[] = [];
    for (const d of due) out.push(await this.capture(d));
    await this.sampleHealth();
    return out;
  }

  async sampleHealth(): Promise<void> {
    if (!this.metrics) return;
    const h = await workerTx(this.pool, async (c) => (await c.query('SELECT * FROM intelligence.web_capture_health()')).rows[0]);
    this.metrics.gauge('thyron_web_capture_queued', 'Web captures waiting or in progress').set(Number(h.queued));
    this.metrics.gauge('thyron_web_capture_oldest_queued_seconds', 'Age of the oldest web capture waiting').set(Number(h.oldest_queued_seconds));
    this.metrics.gauge('thyron_web_capture_failed_24h', 'Web captures that failed in the last 24 hours').set(Number(h.failed_24h));
    this.metrics.gauge('thyron_web_capture_captured_24h', 'Web captures completed in the last 24 hours').set(Number(h.captured_24h));
    this.metrics.gauge('thyron_web_capture_worker_last_run_timestamp_seconds', 'When the capture worker last completed a round').set(Math.floor(Date.now() / 1000));
  }

  private async capture(d: Claimed): Promise<CaptureOutcome> {
    const meter = new EgressMeter();
    const o = { sourceHosts: d.allowed_hosts, limiter: this.limiter, maxRequestsPerHour: d.max_requests_per_hour ?? 30 };
    let outcome: CaptureOutcome;
    try {
      const target = this.fetcher.check(d.url, o);
      await this.robots.check(target, o, meter);
      const startedAt = this.now();
      const page = await this.fetcher.fetch(target.toString(), { ...o, accept: CAPTURE_ACCEPT, maxBytes: d.max_bytes ?? this.settings.policy.maxBytes }, meter);
      if (page.url.toString() !== target.toString()) await this.robots.check(page.url, o, meter);
      const capturedAt = this.now();
      let shot: Buffer | null = null;
      if (this.renderer) {
        shot = await this.renderer.screenshot(page, async (sub) => {
          try {
            const u = this.fetcher.check(sub, o);
            await this.robots.check(u, o, meter);
            return await this.fetcher.fetch(u.toString(), { ...o, accept: [], maxBytes: Math.min(this.settings.policy.maxBytes, 5 * 1024 * 1024) }, meter);
          } catch {
            return null;
          }
        }).catch((err) => { this.logger.warn({ err, capture_id: d.capture_id }, 'screenshot not taken'); return null; });
      }
      const warc = this.warc(d, target, page, startedAt, capturedAt, shot, meter);
      let warcObj: StoredObject, shotObj: StoredObject | null = null;
      try {
        warcObj = await this.store.put(d.tenant_id, warc, { purpose: 'evidence' });
        if (shot) shotObj = await this.store.put(d.tenant_id, shot, { purpose: 'evidence' });
      } catch {
        throw new CollectorFailure('storage_error', 'the evidence store did not accept the capture');
      }
      const r = await workerTx(this.pool, async (c) => (await c.query<{ r: { status: string } }>(
        'SELECT intelligence.finish_web_capture($1, $2, NULL, $3, $4, $5, $6, $7, $8) AS r',
        [d.capture_id, 'captured', `${meter.requests} requests, ${meter.bytes} bytes`, page.status, page.url.toString(), capturedAt.toISOString(),
         objectJson(warcObj, this.store.backend), shotObj ? objectJson(shotObj, this.store.backend) : null])).rows[0]!.r);
      outcome = { captureId: d.capture_id, outcome: r.status === 'captured' ? 'captured' : 'refused', reasonCode: r.status === 'captured' ? null : 'case_not_open' };
    } catch (e) {
      const refused = e instanceof CollectorRefusal;
      const code = refused || e instanceof CollectorFailure ? (e as CollectorRefusal | CollectorFailure).code : 'internal_error';
      const status = refused || e instanceof CollectorFailure ? (e as CollectorRefusal | CollectorFailure).httpStatus : null;
      const detail = e instanceof Error && (refused || e instanceof CollectorFailure) ? e.message : 'the capture failed';
      if (!refused && !(e instanceof CollectorFailure)) this.logger.error({ err: e, capture_id: d.capture_id }, 'web capture failed');
      await workerTx(this.pool, (c) => c.query('SELECT intelligence.finish_web_capture($1, $2, $3, $4, $5, NULL, NULL, NULL, NULL)',
        [d.capture_id, refused ? 'refused' : 'failed', code, detail, status !== null && status >= 100 && status <= 599 ? status : null]));
      outcome = { captureId: d.capture_id, outcome: refused ? 'refused' : 'failed', reasonCode: code };
    }
    this.metrics?.counter('thyron_web_capture_runs_total', 'Forensic web captures run, by outcome', { outcome: outcome.outcome }).inc();
    return outcome;
  }

  private warc(d: Claimed, target: URL, page: FetchResult, startedAt: Date, capturedAt: Date, shot: Buffer | null, meter: EgressMeter): Buffer {
    const info = warcRecord({ type: 'warcinfo', date: startedAt, contentType: 'application/warc-fields',
      block: Buffer.from([`software: ${this.settings.software}`, 'format: WARC File Format 1.1', 'conformsTo: https://iipc.github.io/warc-specifications/specifications/warc-format/warc-1.1/',
        `isPartOf: case ${d.case_id}`, `description: forensic web capture ${d.capture_id}`, 'robots: obey', ''].join('\r\n'), 'utf8') });
    const req = warcRecord({ type: 'request', targetUri: page.url.toString(), date: capturedAt, contentType: 'application/http; msgtype=request',
      block: httpRequestBlock(page.url, page.requestHeaders ?? []) });
    const res = warcRecord({ type: 'response', targetUri: page.url.toString(), date: capturedAt, contentType: 'application/http; msgtype=response',
      block: httpResponseBlock(page.status, page.statusText ?? '', page.httpVersion ?? '1.1', page.headers ?? [], page.body), concurrentTo: req.id,
      extra: target.toString() !== page.url.toString() ? { 'WARC-Refers-To-Target-URI': target.toString() } : undefined });
    const records = [info.bytes, req.bytes, res.bytes];
    if (shot) {
      records.push(warcRecord({ type: 'resource', targetUri: `urn:thyron:screenshot:${d.capture_id}`, date: capturedAt, contentType: 'image/png', block: shot,
        concurrentTo: res.id }).bytes);
    }
    records.push(warcRecord({ type: 'metadata', targetUri: page.url.toString(), date: capturedAt, contentType: 'application/warc-fields', concurrentTo: res.id,
      block: Buffer.from([`requested-uri: ${target.toString()}`, `final-uri: ${page.url.toString()}`, `http-status: ${page.status}`, `requests: ${meter.requests}`,
        `screenshot: ${shot ? 'taken' : 'not taken'}`, ''].join('\r\n'), 'utf8') }).bytes);
    return Buffer.concat(records);
  }
}

/**
 * The headless-browser renderer (WEB_CAPTURE_SCREENSHOTS=headless). It
 * needs the optional `playwright` package on the capture worker's image and
 * loads it at run time; without it, captures hold the WARC only. Scripts
 * are disabled, the page is set from the fetched body (never navigated to
 * directly), and every request the page makes is answered from the safe
 * fetcher or aborted.
 */
export async function headlessRenderer(logger: Logger): Promise<CaptureRenderer | null> {
  let pw: { chromium: { launch(o: unknown): Promise<HeadlessBrowser> } };
  try {
    const name = 'playwright';
    pw = await import(name);
  } catch {
    logger.warn('WEB_CAPTURE_SCREENSHOTS=headless but no headless browser is installed: captures hold the WARC only');
    return null;
  }
  return {
    async screenshot(page, fetchSub) {
      const browser = await pw.chromium.launch({ headless: true, args: ['--disable-extensions', '--no-first-run'] });
      try {
        const ctx = await browser.newContext({ javaScriptEnabled: false, serviceWorkers: 'block', acceptDownloads: false, viewport: { width: 1280, height: 900 } });
        const tab = await ctx.newPage();
        await tab.route('**/*', async (route: HeadlessRoute) => {
          const u = route.request().url();
          if (u === page.url.toString()) {
            return route.fulfill({ status: 200, contentType: page.mediaType ?? 'text/html', body: page.body });
          }
          const r = await fetchSub(u);
          return r ? route.fulfill({ status: r.status, contentType: r.mediaType ?? 'application/octet-stream', body: r.body }) : route.abort();
        });
        await tab.goto(page.url.toString(), { waitUntil: 'load', timeout: 30000 });
        return await tab.screenshot({ fullPage: true, type: 'png' });
      } finally {
        await browser.close();
      }
    },
  };
}
interface HeadlessRoute { request(): { url(): string }; fulfill(o: unknown): Promise<void>; abort(): Promise<void> }
interface HeadlessBrowser {
  newContext(o: unknown): Promise<{ newPage(): Promise<{ route(p: string, h: (r: HeadlessRoute) => Promise<void>): Promise<void>; goto(u: string, o: unknown): Promise<unknown>;
    screenshot(o: unknown): Promise<Buffer> }> }>;
  close(): Promise<void>;
}
