import { lookup as dnsLookup } from 'node:dns/promises';
import { request } from 'node:https';
import { isIP } from 'node:net';
import { isBlockedAddress } from '../intelligence/collectors/egress';

/**
 * Outbound POSTs to addresses a customer or a browser chose (signed
 * webhooks, Web Push services; M21). SSRF protection, in order: https
 * only, no credentials in the address, port 443 or 1024-65535, every
 * address the name resolves to must be public (no private, loopback,
 * link-local, CGNAT, multicast or reserved range: the collectors' list,
 * intelligence/collectors/egress.ts), and the connection is pinned to the
 * checked address so a second DNS answer cannot redirect it. Redirects are
 * never followed; the response body is read up to 4 KiB and dropped.
 */
export class OutboundRefused extends Error {
  constructor(readonly reason: 'scheme' | 'credentials' | 'port' | 'private_address' | 'unresolvable' | 'invalid_url', message: string) { super(message); }
}

export type Resolver = (host: string) => Promise<string[]>;
export const systemResolver: Resolver = async (host) => (await dnsLookup(host, { all: true, verbatim: true })).map((a) => a.address);

export interface OutboundRequest { url: string; headers: Record<string, string>; body: Buffer | string; timeoutMs?: number }
export interface OutboundResponse { status: number; retryAfterSeconds: number | null; durationMs: number }
export interface OutboundTransport { post(r: OutboundRequest): Promise<OutboundResponse> }

/** Checks an address before it is stored (no DNS): scheme, credentials, port, and literal IPs. */
export function checkUrlShape(raw: string): URL {
  let u: URL;
  try { u = new URL(raw); } catch { throw new OutboundRefused('invalid_url', 'not a URL'); }
  if (u.protocol !== 'https:') throw new OutboundRefused('scheme', 'only https addresses');
  if (u.username || u.password) throw new OutboundRefused('credentials', 'no credentials in the address');
  const port = u.port === '' ? 443 : Number(u.port);
  if (port !== 443 && (port < 1024 || port > 65535)) throw new OutboundRefused('port', 'port 443 or 1024-65535');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host) !== 0 && isBlockedAddress(host)) throw new OutboundRefused('private_address', 'a private, loopback or link-local address');
  if (/^(localhost|.*\.localhost|.*\.local|.*\.internal)$/i.test(host)) throw new OutboundRefused('private_address', 'an internal host name');
  return u;
}

/** Resolves and checks every address; returns the one to connect to. */
export async function checkedAddress(u: URL, resolve: Resolver): Promise<string> {
  const host = u.hostname.replace(/^\[|\]$/g, '');
  let addresses: string[];
  if (isIP(host) !== 0) addresses = [host];
  else {
    try { addresses = await resolve(host); } catch { throw new OutboundRefused('unresolvable', 'the host does not resolve'); }
  }
  if (addresses.length === 0) throw new OutboundRefused('unresolvable', 'the host does not resolve');
  const blocked = addresses.find((a) => isBlockedAddress(a));
  if (blocked) throw new OutboundRefused('private_address', `resolves to a private, loopback or link-local address (${blocked})`);
  return addresses[0]!;
}

export function retryAfterSeconds(v: string | string[] | undefined, now = Date.now()): number | null {
  const s = Array.isArray(v) ? v[0] : v;
  if (!s) return null;
  // Honoured up to an hour: a receiver cannot park a delivery for longer.
  if (/^\d{1,7}$/.test(s)) return Math.min(3600, Number(s));
  const t = Date.parse(s);
  return Number.isNaN(t) ? null : Math.min(3600, Math.max(0, Math.round((t - now) / 1000)));
}

export class SafeHttpsTransport implements OutboundTransport {
  constructor(private readonly resolve: Resolver = systemResolver, private readonly userAgent = 'THYRON-Webhooks/1') {}

  async post(r: OutboundRequest): Promise<OutboundResponse> {
    const u = checkUrlShape(r.url);
    const address = await checkedAddress(u, this.resolve);
    const started = Date.now();
    const body = typeof r.body === 'string' ? Buffer.from(r.body, 'utf8') : r.body;
    return new Promise<OutboundResponse>((resolveP, reject) => {
      const req = request({
        protocol: 'https:', hostname: u.hostname.replace(/^\[|\]$/g, ''), port: u.port === '' ? 443 : Number(u.port), path: `${u.pathname}${u.search}`, method: 'POST',
        headers: { ...r.headers, 'user-agent': this.userAgent, 'content-length': String(body.length) },
        // Pinned to the checked address (servername keeps certificate checks on the name).
        lookup: (_h, opts, cb) => {
          const family = isIP(address);
          if ((opts as { all?: boolean }).all) (cb as unknown as (e: null, a: { address: string; family: number }[]) => void)(null, [{ address, family }]);
          else cb(null, address, family);
        },
        servername: isIP(u.hostname) === 0 ? u.hostname : undefined,
        timeout: r.timeoutMs ?? 10_000,
      }, (res) => {
        let read = 0;
        res.on('data', (chunk: Buffer) => { read += chunk.length; if (read > 4096) res.destroy(); });
        res.on('error', () => undefined);
        const done = () => resolveP({ status: res.statusCode ?? 0, retryAfterSeconds: retryAfterSeconds(res.headers['retry-after']), durationMs: Date.now() - started });
        res.on('end', done);
        res.on('close', done);
      });
      req.on('timeout', () => req.destroy(new Error('timed out')));
      req.on('error', reject);
      req.end(body);
    });
  }
}

/** For tests and development: records what would be sent, answers as told. No network. */
export class RecordingTransport implements OutboundTransport {
  readonly sent: OutboundRequest[] = [];
  constructor(private readonly answer: (r: OutboundRequest) => OutboundResponse | Promise<OutboundResponse> = () => ({ status: 204, retryAfterSeconds: null, durationMs: 1 }),
              private readonly resolve: Resolver = async () => ['93.184.215.14']) {}   // any public address: nothing connects
  async post(r: OutboundRequest): Promise<OutboundResponse> {
    await checkedAddress(checkUrlShape(r.url), this.resolve);
    this.sent.push(r);
    return this.answer(r);
  }
}
