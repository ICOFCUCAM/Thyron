import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join, normalize, sep } from 'node:path';

/**
 * A static server for the app under test when nginx is not installed. It
 * mirrors infra/web (nginx.conf.template, security-headers.conf.template):
 * the same Content-Security-Policy rule, headers, caching and /config.json.
 * CI runs the suite with the real nginx configuration (THYRON_E2E_WEB_SERVER=nginx).
 */
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.webmanifest': 'application/manifest+json',
};

export function contentSecurityPolicy(connectOrigins: string[]): string {
  return `default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self'; `
    + `connect-src 'self' ${connectOrigins.join(' ')}; manifest-src 'self'; worker-src 'self'; frame-src 'none'; `
    + `object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`;
}

export function securityHeaders(connectOrigins: string[]): Record<string, string> {
  return {
    'Content-Security-Policy': contentSecurityPolicy(connectOrigins),
    'Strict-Transport-Security': 'max-age=63072000; includeSubDomains',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'accelerometer=(), autoplay=(), camera=(), display-capture=(), geolocation=(), gyroscope=(), magnetometer=(), microphone=(), payment=(), usb=()',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
  };
}

export async function startStaticServer(opts: { root: string; port: number; config: object; connectOrigins: string[] }): Promise<{ url: string; close(): Promise<void> }> {
  const headers = securityHeaders(opts.connectOrigins);
  const configBody = JSON.stringify(opts.config, null, 2);
  const server: Server = createServer((req, res) => {
    const send = (status: number, extra: Record<string, string>, body?: string) => {
      res.writeHead(status, { ...headers, ...extra });
      res.end(req.method === 'HEAD' ? undefined : body);
    };
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(403, { 'Content-Type': 'text/plain' }, 'forbidden');
    const path = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname);
    if (path === '/healthz') return send(200, { 'Cache-Control': 'no-store', 'Content-Type': 'text/plain' }, 'ok\n');
    if (path === '/config.json') return send(200, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json' }, configBody);
    if (path.split('/').some((p) => p.startsWith('.'))) return send(404, { 'Content-Type': 'text/plain' }, 'not found');
    const file = normalize(join(opts.root, path));
    if (!file.startsWith(opts.root + sep) && file !== opts.root) return send(404, { 'Content-Type': 'text/plain' }, 'not found');
    const isFile = existsSync(file) && statSync(file).isFile();
    if (path.startsWith('/assets/')) {
      if (!isFile) return send(404, { 'Content-Type': 'text/plain' }, 'not found');
      res.writeHead(200, { ...headers, 'Cache-Control': 'public, max-age=31536000, immutable', 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream' });
      if (req.method === 'HEAD') return res.end();
      return void createReadStream(file).pipe(res);
    }
    // Installable application (mobile access): only if built, never answered with the shell.
    if (path === '/manifest.webmanifest' || path === '/sw.js' || path.startsWith('/icons/')) {
      if (!isFile) return send(404, { 'Content-Type': 'text/plain' }, 'not found');
      res.writeHead(200, { ...headers, 'Cache-Control': path.startsWith('/icons/') ? 'public, max-age=86400' : 'no-cache', 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream' });
      if (req.method === 'HEAD') return res.end();
      return void createReadStream(file).pipe(res);
    }
    const target = isFile ? file : join(opts.root, 'index.html');
    res.writeHead(200, { ...headers, 'Cache-Control': 'no-cache', 'Content-Type': TYPES[extname(target)] ?? 'application/octet-stream' });
    if (req.method === 'HEAD') return res.end();
    createReadStream(target).pipe(res);
  });
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(opts.port, '127.0.0.1', () => resolve()); });
  const port = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
}
