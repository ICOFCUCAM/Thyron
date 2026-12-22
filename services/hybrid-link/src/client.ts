import { createHash } from 'node:crypto';
import { createWriteStream, promises as fs } from 'node:fs';
import * as http from 'node:http';
import * as tls from 'node:tls';

/**
 * The Plane B side of the link: outbound mutual-TLS requests to the gateway,
 * directly or through an HTTP proxy (CONNECT). Nothing here listens.
 * Certificate, key and CA are read from their files on every connection, so
 * a rotated certificate is used as soon as the secret store replaces it.
 */

export interface LinkClientOptions {
  /** https://host[:port] of the gateway (the Plane B link endpoint). */
  gatewayUrl: string;
  caFile: string;
  certFile: string;
  keyFile: string;
  /** Name in the gateway certificate, when it differs from the URL host (for example behind a private endpoint). */
  serverName?: string;
  /** http://[user:password@]proxy:port; defaults to HTTPS_PROXY / https_proxy. */
  proxy?: string | null;
  noProxy?: string;
  timeoutMs?: number;
}

export interface LinkResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}

export class LinkError extends Error {
  constructor(message: string, readonly kind: 'connect' | 'tls' | 'proxy' | 'timeout' | 'protocol') {
    super(message);
  }
}

function noProxyMatches(host: string, list: string | undefined): boolean {
  if (!list) return false;
  return list.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean).some((p) => {
    if (p === '*') return true;
    const bare = p.replace(/^\*?\./, '').replace(/:\d+$/, '');
    return host === bare || host.endsWith(`.${bare}`);
  });
}

export class LinkClient {
  private readonly url: URL;
  private readonly proxy: URL | null;

  constructor(private readonly o: LinkClientOptions) {
    this.url = new URL(o.gatewayUrl);
    if (this.url.protocol !== 'https:') throw new Error('the gateway URL must be https');
    const p = o.proxy === undefined ? process.env.HTTPS_PROXY ?? process.env.https_proxy ?? null : o.proxy;
    // NO_PROXY from the environment applies to the proxy from the environment; an explicit proxy uses only an explicit noProxy.
    const noProxy = o.noProxy ?? (o.proxy === undefined ? process.env.NO_PROXY ?? process.env.no_proxy : undefined);
    this.proxy = p && !noProxyMatches(this.url.hostname.toLowerCase(), noProxy) ? new URL(p) : null;
    if (this.proxy && this.proxy.protocol !== 'http:') throw new Error('the proxy must be an http:// proxy that supports CONNECT');
  }

  get viaProxy(): boolean {
    return this.proxy !== null;
  }

  private get port(): number {
    return Number(this.url.port || 443);
  }

  private tunnel(): Promise<import('node:net').Socket> {
    const proxy = this.proxy!;
    const target = `${this.url.hostname}:${this.port}`;
    const headers: Record<string, string> = { host: target };
    if (proxy.username) headers['proxy-authorization'] = `Basic ${Buffer.from(`${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`).toString('base64')}`;
    return new Promise((resolve, reject) => {
      const req = http.request({ host: proxy.hostname, port: Number(proxy.port || 80), method: 'CONNECT', path: target, headers, timeout: this.o.timeoutMs ?? 20_000 });
      req.once('connect', (res, socket) => {
        if (res.statusCode !== 200) {
          socket.destroy();
          reject(new LinkError(`the proxy refused the tunnel (HTTP ${res.statusCode})`, 'proxy'));
        } else resolve(socket);
      });
      req.once('timeout', () => req.destroy(new LinkError('the proxy did not answer in time', 'timeout')));
      req.once('error', (e) => reject(e instanceof LinkError ? e : new LinkError(`the proxy cannot be reached: ${(e as NodeJS.ErrnoException).code ?? e.message}`, 'proxy')));
      req.end();
    });
  }

  private async connect(): Promise<tls.TLSSocket> {
    const [ca, cert, key] = await Promise.all([fs.readFile(this.o.caFile), fs.readFile(this.o.certFile), fs.readFile(this.o.keyFile)]);
    const raw = this.proxy ? await this.tunnel() : undefined;
    return new Promise((resolve, reject) => {
      const s = tls.connect({
        ...(raw ? { socket: raw } : { host: this.url.hostname, port: this.port }),
        servername: this.o.serverName ?? (/^[0-9.:]+$/.test(this.url.hostname) ? undefined : this.url.hostname),
        ...(this.o.serverName ? { checkServerIdentity: (_h: string, c: tls.PeerCertificate) => tls.checkServerIdentity(this.o.serverName!, c) } : {}),
        ca, cert, key, minVersion: 'TLSv1.3', rejectUnauthorized: true,
      });
      const timer = setTimeout(() => s.destroy(new LinkError('the gateway did not answer in time', 'timeout')), this.o.timeoutMs ?? 20_000);
      s.once('secureConnect', () => {
        clearTimeout(timer);
        resolve(s);
      });
      s.once('error', (e: NodeJS.ErrnoException) => {
        clearTimeout(timer);
        if (e instanceof LinkError) return reject(e);
        const tlsLike = /CERT|SSL|TLS|ALERT|SELF_SIGNED|ERR_TLS/.test(`${e.code ?? ''} ${e.message}`);
        reject(new LinkError(`the gateway cannot be reached: ${e.code ?? e.message}`, tlsLike ? 'tls' : 'connect'));
      });
    });
  }

  private async open(method: 'GET' | 'POST', path: string, body?: Buffer): Promise<http.IncomingMessage> {
    const socket = await this.connect();
    return new Promise((resolve, reject) => {
      const req = http.request({
        // No agent: with createConnection, the request uses the mutual-TLS socket opened above (one request per connection).
        method, path, host: this.url.hostname, port: this.port, createConnection: () => socket, timeout: this.o.timeoutMs ?? 20_000,
        headers: { host: this.url.host, accept: 'application/json', connection: 'close', ...(body ? { 'content-type': 'application/json', 'content-length': String(body.length) } : {}) },
      }, resolve);
      req.once('timeout', () => req.destroy(new LinkError('the gateway did not answer in time', 'timeout')));
      req.once('error', (e) => {
        socket.destroy();
        reject(e instanceof LinkError ? e : new LinkError(`the link failed: ${(e as NodeJS.ErrnoException).code ?? e.message}`, /reset|closed|socket hang up|ECONNRESET/i.test(e.message) ? 'tls' : 'protocol'));
      });
      req.end(body);
    });
  }

  async request(method: 'GET' | 'POST', path: string, json?: unknown, maxBytes = 64 * 1024 * 1024): Promise<LinkResponse> {
    const res = await this.open(method, path, json === undefined ? undefined : Buffer.from(JSON.stringify(json), 'utf8'));
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const c of res) {
      size += (c as Buffer).length;
      if (size > maxBytes) {
        res.destroy();
        throw new LinkError('the gateway sent more than allowed', 'protocol');
      }
      chunks.push(c as Buffer);
    }
    return { status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) };
  }

  /** Streams a file to disk and stops past maxBytes (tooLarge); returns status, size and SHA-256. */
  async download(path: string, dest: string, maxBytes: number): Promise<{ status: number; size: number; sha256: string; retryAfter?: number; tooLarge?: boolean }> {
    const res = await this.open('GET', path);
    if (res.statusCode !== 200) {
      res.resume();
      return { status: res.statusCode ?? 0, size: 0, sha256: '', retryAfter: Number(res.headers['retry-after']) || undefined };
    }
    const h = createHash('sha256');
    let size = 0;
    let tooLarge = false;
    const out = createWriteStream(dest, { mode: 0o640 });
    try {
      for await (const c of res) {
        size += (c as Buffer).length;
        if (size > maxBytes) {
          tooLarge = true;
          break;
        }
        h.update(c as Buffer);
        if (!out.write(c)) await new Promise<void>((r) => out.once('drain', () => r()));
      }
    } finally {
      await new Promise<void>((r) => out.end(() => r()));
      res.destroy();
    }
    return { status: 200, size, sha256: tooLarge ? '' : h.digest('hex'), tooLarge };
  }
}
