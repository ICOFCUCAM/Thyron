import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import { CollectorFailure, CollectorRefusal, safeUrl } from './errors';
import type { HostRateLimiter } from './rate-limit';

/** The deployment's egress rules for collectors (configuration COLLECTOR_*). */
export interface EgressPolicy {
  /**
   * Hosts this deployment's collectors may reach at all: exact names, or
   * `*.example.org` for the subdomains of a name. A source's own allowed
   * hosts (from its registry entry) must also list the host. Empty: nothing.
   */
  allowedHosts: readonly string[];
  userAgent: string;
  timeoutMs: number;
  maxBytes: number;
  maxRedirects: number;
  /** Development and tests only (refused in production): plain http. */
  allowHttp: boolean;
  /** Development and tests only (refused in production): loopback and private addresses, and any port. */
  allowPrivateAddresses: boolean;
}

export interface FetchOptions {
  /** The registry entry's allowed hosts. */
  sourceHosts: readonly string[];
  /** Media types accepted (lower case, without parameters). */
  accept: readonly string[];
  maxBytes?: number;
  /** Conditional request validators from the last successful run. */
  etag?: string | null;
  lastModified?: string | null;
  limiter?: HostRateLimiter;
  maxRequestsPerHour?: number;
}

export interface FetchResult {
  status: number;
  url: URL;
  mediaType: string | null;
  charset: string | null;
  body: Buffer;
  etag: string | null;
  lastModified: string | null;
  notModified: boolean;
  /** The response's header lines as received (name, value), for a forensic record (WARC, M21). Never logged. */
  headers?: [string, string][];
  /** The HTTP version and status text of the response. */
  httpVersion?: string;
  statusText?: string;
  /** The request's header lines as sent. */
  requestHeaders?: [string, string][];
}

/** Counts what one run asked for and received, for the run record and the metrics. */
export class EgressMeter {
  requests = 0;
  bytes = 0;
  lastStatus: number | null = null;
}

// Addresses a collector never connects to (SSRF): loopback, private, link-local
// (cloud metadata), carrier-grade NAT, multicast, reserved, and their IPv6 forms.
const BLOCKED = new BlockList();
for (const [net, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4],
  ['240.0.0.0', 4]] as const) BLOCKED.addSubnet(net, bits, 'ipv4');
for (const [net, bits] of [['::', 128], ['::1', 128], ['100::', 64], ['2001:db8::', 32], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]] as const) {
  BLOCKED.addSubnet(net, bits, 'ipv6');
}

export function isBlockedAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 0) return true;
  if (family === 6) {
    // IPv4-mapped (::ffff:a.b.c.d) and NAT64 (64:ff9b::a.b.c.d) addresses are judged by their IPv4 address.
    const m = /^(?:::ffff:|64:ff9b::)(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(address);
    if (m) return isBlockedAddress(m[1]!);
    if (/^(?:::ffff:|64:ff9b::)/i.test(address)) return true;
    return BLOCKED.check(address, 'ipv6');
  }
  return BLOCKED.check(address, 'ipv4');
}

export function hostMatches(host: string, patterns: readonly string[]): boolean {
  const h = host.toLowerCase().replace(/\.$/, '');
  return patterns.some((p) => {
    const q = p.toLowerCase();
    return q.startsWith('*.') ? h.endsWith(q.slice(1)) && h.length > q.length - 1 : h === q;
  });
}

/**
 * Outbound HTTP for collectors. Every request (and every redirect hop) must
 * pass, in order: the scheme (https; http only in development), the port
 * (the scheme's default), the deployment's allow-list and the source's own
 * hosts, the source's rate limit, and the resolved addresses (none private,
 * loopback or link-local; the connection is pinned to the checked address,
 * so a DNS answer cannot change between the check and the connection). The
 * response must have an accepted media type and fit the size limit, read as
 * a stream and cut off at the limit; content is never decompressed (the
 * request asks for identity encoding). No cookies, no credentials.
 */
export class EgressFetcher {
  constructor(readonly policy: EgressPolicy,
              private readonly resolve: (host: string) => Promise<LookupAddress[]> = defaultResolve) {}

  async fetch(url: string, o: FetchOptions, meter: EgressMeter = new EgressMeter()): Promise<FetchResult> {
    let current = this.check(url, o);
    for (let hop = 0; ; hop++) {
      const address = await this.address(current);
      if (o.limiter && !o.limiter.take(current.hostname.toLowerCase(), o.maxRequestsPerHour ?? 1)) {
        throw new CollectorRefusal('rate_limited', `the hourly request limit for ${current.hostname} is reached`);
      }
      meter.requests++;
      const { res, finish, timedOut } = await this.once(current, address, o, hop === 0);
      meter.lastStatus = res.statusCode ?? null;
      const status = res.statusCode ?? 0;
      if (status >= 300 && status < 400 && status !== 304) {
        res.resume();
        finish();
        const location = res.headers.location;
        if (!location) throw new CollectorFailure('http_error', `redirect ${status} without a location`, status);
        if (hop + 1 > this.policy.maxRedirects) throw new CollectorRefusal('too_many_redirects', `more than ${this.policy.maxRedirects} redirects`, status);
        let next: URL;
        try {
          next = new URL(location, current);
        } catch {
          throw new CollectorFailure('http_error', 'redirect to an invalid URL', status);
        }
        try {
          current = this.check(next.toString(), o);
        } catch (e) {
          if (e instanceof CollectorRefusal) throw new CollectorRefusal('redirect_not_allowed', `redirect to ${safeUrl(next)}: ${e.code}`, status);
          throw e;
        }
        continue;
      }
      try {
        return await this.read(res, current, o, meter);
      } catch (e) {
        if (timedOut()) throw new CollectorFailure('timeout', `${current.hostname} did not finish within ${this.policy.timeoutMs} ms`, meter.lastStatus);
        throw e;
      } finally {
        finish();
      }
    }
  }

  /** The URL's scheme, port and host against the policy and the source's hosts. */
  check(raw: string, o: Pick<FetchOptions, 'sourceHosts'>): URL {
    let u: URL;
    try {
      u = new URL(raw);
    } catch {
      throw new CollectorRefusal('host_not_allowed', 'not a URL');
    }
    if (u.protocol !== 'https:' && !(u.protocol === 'http:' && this.policy.allowHttp)) {
      throw new CollectorRefusal('scheme_not_allowed', `${u.protocol} is not allowed`);
    }
    if (u.username || u.password) throw new CollectorRefusal('host_not_allowed', 'URLs with credentials are not fetched');
    if (u.port !== '' && !this.policy.allowPrivateAddresses) throw new CollectorRefusal('port_not_allowed', `port ${u.port} is not allowed`);
    const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (!hostMatches(host, this.policy.allowedHosts)) throw new CollectorRefusal('host_not_allowed', `${host} is not on the deployment's egress allow-list`);
    if (!hostMatches(host, o.sourceHosts)) throw new CollectorRefusal('host_not_allowed', `${host} is not one of the source's hosts`);
    return u;
  }

  private async address(u: URL): Promise<LookupAddress> {
    const host = u.hostname.replace(/^\[|\]$/g, '');
    let all: LookupAddress[];
    if (isIP(host)) {
      all = [{ address: host, family: isIP(host) }];
    } else {
      try {
        all = await this.resolve(host);
      } catch {
        throw new CollectorFailure('network_error', `${host} does not resolve`);
      }
    }
    if (all.length === 0) throw new CollectorFailure('network_error', `${host} does not resolve`);
    if (!this.policy.allowPrivateAddresses && all.some((a) => isBlockedAddress(a.address))) {
      throw new CollectorRefusal('private_address', `${host} resolves to a private or reserved address`);
    }
    return all[0]!;
  }

  private once(u: URL, address: LookupAddress, o: FetchOptions, first: boolean): Promise<{ res: IncomingMessage; finish: () => void; timedOut: () => boolean }> {
    const pinned: LookupFunction = (_h, opts, cb) => {
      if ((opts as { all?: boolean }).all) (cb as unknown as (e: null, a: LookupAddress[]) => void)(null, [address]);
      else cb(null, address.address, address.family);
    };
    const headers: Record<string, string> = {
      'User-Agent': this.policy.userAgent,
      Accept: o.accept.length > 0 ? o.accept.join(', ') : '*/*',
      'Accept-Encoding': 'identity',
    };
    if (first && o.etag) headers['If-None-Match'] = o.etag;
    if (first && o.lastModified) headers['If-Modified-Since'] = o.lastModified;
    const send = u.protocol === 'https:' ? httpsRequest : httpRequest;
    return new Promise((resolve, reject) => {
      let expired = false;
      // One deadline for the whole exchange, body included.
      const deadline = setTimeout(() => { expired = true; req.destroy(new CollectorFailure('timeout', `no answer from ${u.hostname} within ${this.policy.timeoutMs} ms`)); },
        this.policy.timeoutMs);
      deadline.unref();
      const finish = () => clearTimeout(deadline);
      const req = send(u, { method: 'GET', headers, lookup: pinned, timeout: this.policy.timeoutMs, agent: false },
        (res) => resolve({ res, finish, timedOut: () => expired }));
      req.on('timeout', () => { expired = true; req.destroy(new CollectorFailure('timeout', `no answer from ${u.hostname} within ${this.policy.timeoutMs} ms`)); });
      req.on('error', (e) => {
        clearTimeout(deadline);
        reject(e instanceof CollectorFailure || e instanceof CollectorRefusal ? e : new CollectorFailure('network_error', `${u.hostname}: ${(e as NodeJS.ErrnoException).code ?? 'connection failed'}`));
      });
      req.end();
    });
  }

  private async read(res: IncomingMessage, u: URL, o: FetchOptions, meter: EgressMeter): Promise<FetchResult> {
    const status = res.statusCode ?? 0;
    const etag = typeof res.headers.etag === 'string' ? res.headers.etag : null;
    const lastModified = typeof res.headers['last-modified'] === 'string' ? res.headers['last-modified'] : null;
    if (status === 304) {
      res.resume();
      return { status, url: u, mediaType: null, charset: null, body: Buffer.alloc(0), etag, lastModified, notModified: true };
    }
    if (status === 401 || status === 403 || status === 451) {
      res.resume();
      throw new CollectorRefusal('access_denied', `${u.hostname} refused access (${status})`, status);
    }
    if (status === 429) {
      res.resume();
      throw new CollectorRefusal('rate_limited', `${u.hostname} asked the collector to slow down (429)`, status);
    }
    if (status < 200 || status >= 300) {
      res.resume();
      throw new CollectorFailure('http_error', `${safeUrl(u)} answered ${status}`, status);
    }
    const [type, ...params] = String(res.headers['content-type'] ?? '').split(';').map((x) => x.trim().toLowerCase());
    const mediaType = type || null;
    if (o.accept.length > 0 && (mediaType === null || !o.accept.includes(mediaType))) {
      res.resume();
      throw new CollectorRefusal('content_type', `${safeUrl(u)} sent ${mediaType ?? 'no content type'}`, status);
    }
    const encoding = String(res.headers['content-encoding'] ?? 'identity').toLowerCase();
    if (encoding !== 'identity' && encoding !== '') {
      res.resume();
      throw new CollectorRefusal('content_type', `${safeUrl(u)} sent ${encoding}-encoded content`, status);
    }
    const max = Math.min(o.maxBytes ?? this.policy.maxBytes, this.policy.maxBytes);
    const declared = Number(res.headers['content-length'] ?? NaN);
    if (Number.isFinite(declared) && declared > max) {
      res.destroy();
      throw new CollectorRefusal('oversize', `${safeUrl(u)} declares ${declared} bytes, more than ${max}`, status);
    }
    const chunks: Buffer[] = [];
    let size = 0;
    try {
      for await (const chunk of res as AsyncIterable<Buffer>) {
        size += chunk.length;
        meter.bytes += chunk.length;
        if (size > max) {
          res.destroy();
          throw new CollectorRefusal('oversize', `${safeUrl(u)} sent more than ${max} bytes`, status);
        }
        chunks.push(chunk);
      }
    } catch (e) {
      if (e instanceof CollectorRefusal || e instanceof CollectorFailure) throw e;
      throw new CollectorFailure('network_error', `${u.hostname}: the response was cut off`, status);
    }
    const charset = params.map((p) => /^charset=("?)([a-z0-9_.:-]+)\1$/.exec(p)?.[2] ?? null).find((c) => c !== null) ?? null;
    const raw = res.rawHeaders ?? [];
    const headers: [string, string][] = [];
    for (let i = 0; i + 1 < raw.length; i += 2) headers.push([raw[i]!, raw[i + 1]!]);
    const requestHeaders: [string, string][] = Object.entries(((res as unknown as { req?: { getHeaders?: () => Record<string, unknown> } }).req?.getHeaders?.() ?? {}) as Record<string, unknown>).map(([k, v]) => [k, String(v)]);
    return { status, url: u, mediaType, charset, body: Buffer.concat(chunks, size), etag, lastModified, notModified: false,
      headers, httpVersion: res.httpVersion, statusText: res.statusMessage ?? '', requestHeaders };
  }
}

function defaultResolve(host: string): Promise<LookupAddress[]> {
  return new Promise((resolve, reject) => dnsLookup(host, { all: true, verbatim: true }, (err, addresses) => (err ? reject(err) : resolve(addresses))));
}

/** Decodes a body as text: UTF-8 unless the response or the document names another charset Node can decode. */
export function decodeText(body: Buffer, charset: string | null): string {
  const label = (charset ?? 'utf-8').toLowerCase();
  try {
    return new TextDecoder(label, { fatal: false }).decode(body).replace(/^\uFEFF/, '');
  } catch {
    return new TextDecoder('utf-8').decode(body).replace(/^\uFEFF/, '');
  }
}
