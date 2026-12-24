import { Controller, HttpCode, Inject, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { z } from 'zod';
import { Public } from '../auth/decorators';
import { ApiProblem, Problems } from '../http/problem';
import { METRICS, type MetricsRegistry } from './registry';

export const RUM_SETTINGS = Symbol('RUM_SETTINGS');
/** Outside the versioned API (like the health probes), under /api so every ingress already routes it. */
export const RUM_BEACON_PATH = '/api/rum/beacon';
export const RUM_BEACON_MAX_BYTES = 2048;

export interface RumSettings {
  enabled: boolean;
  /** The edge's country header (lower case), or null: then every beacon is country "unknown". */
  countryHeader: string | null;
  /** When not empty, only beacons from these countries are counted. */
  countries: string[];
  maxPerSecond: number;
  /** The browser origins of THYRON's own applications (WEB_ALLOWED_ORIGINS): beacons from anywhere else are ignored. */
  allowedOrigins: string[];
}

/** The applications that send beacons; nothing else is a label value. */
export const RUM_APPS = ['client-portal', 'agency-portal', 'global-admin', 'partner-portal'] as const;
/** Timings in milliseconds, as the browser measures them (Navigation Timing, Paint Timing, Largest Contentful Paint, Event Timing). */
const ms = z.number().finite().min(0).max(120000);
/**
 * The whole beacon. Strict: nothing else is accepted, so no identifier, address, path, query or user
 * agent can be sent. The route kind says whether the page was loaded or changed inside the application.
 */
export const RumBeacon = z.strictObject({
  v: z.literal(1),
  app: z.enum(RUM_APPS),
  nav: z.enum(['load', 'route']),
  ttfb: ms.optional(), fcp: ms.optional(), lcp: ms.optional(), load: ms.optional(), inp: ms.optional(), route: ms.optional(),
  cls: z.number().finite().min(0).max(100).optional(),
});
export type RumBeacon = z.infer<typeof RumBeacon>;

const SECONDS_BUCKETS = [0.1, 0.2, 0.3, 0.5, 0.75, 1, 1.5, 2, 2.5, 3, 4, 5, 7.5, 10, 15, 20, 30, 60];
const CLS_BUCKETS = [0.01, 0.025, 0.05, 0.1, 0.15, 0.25, 0.5, 1];
const TIMINGS = ['ttfb', 'fcp', 'lcp', 'load', 'inp', 'route'] as const;
/** Codes some edges use for "not a country" (unknown, anonymiser, satellite). */
const NOT_A_COUNTRY = new Set(['XX', 'T1', 'A1', 'A2', 'O1', 'EU', 'AP', 'ZZ']);

interface Headers { header(name: string): string | undefined }

/** The country of a request, from the configured edge header only: never from the address, never assumed. */
export function countryOf(req: Headers, header: string | null): string {
  if (!header) return 'unknown';
  const v = (req.header(header) ?? '').trim().toUpperCase();
  return /^[A-Z]{2}$/.test(v) && !NOT_A_COUNTRY.has(v) ? v : 'unknown';
}

/** Do Not Track or Global Privacy Control: the browser asked not to be measured. */
export function optedOut(req: Headers): boolean {
  return req.header('dnt') === '1' || req.header('sec-gpc') === '1';
}

/**
 * Real-user monitoring of the applications' speed (M22 workstream C, review
 * item 217; specification 20 §15.2; an owner decision per national environment: off unless RUM_ENABLED). THYRON's
 * own applications send one small beacon per page load or route change, with
 * no cookie and no token (packages/web-core/src/rum). Nothing is stored:
 * each beacon only adds to in-memory histograms by application, country
 * and timing, which Prometheus reads from the metrics port. No person, no
 * address and no page is recorded; the access log carries the path and
 * status only. A browser with Do Not Track or Global Privacy Control set is
 * never counted (it does not send, and if it does, the beacon is dropped).
 */
@Public()
@Controller('api/rum')
export class RumController {
  private windowStart = 0;
  private inWindow = 0;

  constructor(@Inject(RUM_SETTINGS) private readonly settings: RumSettings, @Inject(METRICS) private readonly metrics: MetricsRegistry) {}

  @Post('beacon')
  @HttpCode(204)
  beacon(@Req() req: Request): void {
    if (!this.settings.enabled) throw Problems.notFound();
    const outcome = this.record(req);
    this.metrics.counter('thyron_rum_beacons_total', 'Real-user monitoring beacons received, by outcome (only "recorded" adds to the histograms)', { outcome }).inc();
    if (outcome === 'invalid') throw new ApiProblem(400, 'request.invalid', 'Not a page-speed beacon');
  }

  private record(req: Request): 'recorded' | 'opted_out' | 'foreign_origin' | 'country_not_enabled' | 'rate_limited' | 'invalid' {
    if (optedOut(req)) return 'opted_out';
    const origin = req.header('origin');
    if (!origin || !this.settings.allowedOrigins.includes(origin)) return 'foreign_origin';
    const country = countryOf(req, this.settings.countryHeader);
    if (this.settings.countries.length > 0 && !this.settings.countries.includes(country)) return 'country_not_enabled';
    const now = Date.now();
    if (now - this.windowStart >= 1000) { this.windowStart = now; this.inWindow = 0; }
    if (++this.inWindow > this.settings.maxPerSecond) return 'rate_limited';
    const raw = (req as Request & { rawBody?: Buffer }).rawBody;
    let body: unknown;
    try { body = JSON.parse(raw ? raw.toString('utf8') : ''); } catch { return 'invalid'; }
    const b = RumBeacon.safeParse(body);
    if (!b.success) return 'invalid';
    for (const t of TIMINGS) {
      const v = b.data[t];
      if (v === undefined) continue;
      this.metrics.histogram('thyron_rum_timing_seconds', 'Page speed measured in real browsers, by application, country (edge header) and timing',
        SECONDS_BUCKETS, { app: b.data.app, country, timing: t, nav: b.data.nav }).observe(v / 1000);
    }
    if (b.data.cls !== undefined) {
      this.metrics.histogram('thyron_rum_layout_shift', 'Cumulative layout shift measured in real browsers, by application and country', CLS_BUCKETS,
        { app: b.data.app, country }).observe(b.data.cls);
    }
    return 'recorded';
  }
}
