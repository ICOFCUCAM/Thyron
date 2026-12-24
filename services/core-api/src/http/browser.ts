import type { NextFunction, Request, RequestHandler, Response } from 'express';

/**
 * Browser access to the API (M13): CORS for an explicit allow-list of web
 * origins, and response headers that keep API responses out of caches and
 * frames. Tokens are bearer tokens, never cookies, so credentials mode is
 * never enabled and no cookie is ever read.
 */

/** Methods the contract uses (packages/contracts/openapi/thyron-api-v1.yaml). */
export const CORS_ALLOWED_METHODS = ['GET', 'POST', 'PUT', 'PATCH'] as const;
/** Request headers the contract uses. Content-Type covers application/json bodies. */
// x-thyron-device (M22): the browser's own random device identifier for the security centre's sign-in history; never a fingerprint.
export const CORS_ALLOWED_HEADERS = ['authorization', 'content-type', 'idempotency-key', 'x-request-id', 'x-workspace-id', 'x-thyron-device'] as const;
/** Response headers a web client may read (correlation, created resources, rate limits). */
export const CORS_EXPOSED_HEADERS = ['X-Request-Id', 'Location', 'Retry-After', 'RateLimit-Limit', 'RateLimit-Remaining', 'RateLimit-Reset', 'WWW-Authenticate', 'Thyron-Usage-Warning'] as const;
/** How long a browser may cache a successful preflight. */
export const CORS_MAX_AGE_SECONDS = 600;

/** Set on every API response, browser or not. */
export const API_SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  // JSON is never a document: nothing may load, and nothing may frame it.
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
};

/**
 * Parses WEB_ALLOWED_ORIGINS. Each entry must be a bare origin
 * (scheme://host[:port], no path, query or trailing slash). Returns null with
 * a reason for the first bad entry; never echoes the value.
 */
export function parseOrigin(s: string): string | null {
  let u: URL;
  try { u = new URL(s); } catch { return null; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  if (u.username || u.password) return null;
  return u.origin === s ? s : null;
}

const METHODS = new Set<string>(CORS_ALLOWED_METHODS);
const HEADERS = new Set<string>(CORS_ALLOWED_HEADERS);

function requestedHeadersAllowed(value: string | undefined): boolean {
  if (!value) return true;
  return value.split(',').map((h) => h.trim().toLowerCase()).filter(Boolean).every((h) => HEADERS.has(h));
}

export function browserSecurity(allowedOrigins: readonly string[]): RequestHandler {
  const allowed = new Set(allowedOrigins);
  return (req: Request, res: Response, next: NextFunction) => {
    for (const [k, v] of Object.entries(API_SECURITY_HEADERS)) res.setHeader(k, v);
    // Responses differ by Origin, so shared caches must key on it.
    res.append('Vary', 'Origin');
    const origin = req.headers.origin;
    const ok = typeof origin === 'string' && allowed.has(origin);
    const preflight = req.method === 'OPTIONS' && typeof req.headers['access-control-request-method'] === 'string';

    if (preflight) {
      const method = String(req.headers['access-control-request-method']).toUpperCase();
      const reqHeaders = req.headers['access-control-request-headers'];
      if (!ok || !METHODS.has(method) || !requestedHeadersAllowed(Array.isArray(reqHeaders) ? reqHeaders.join(',') : reqHeaders)) {
        // No CORS headers: the browser refuses the actual request.
        res.status(403).type('application/problem+json').send(JSON.stringify({
          type: 'https://docs.thyron.example/problems/request.cors_refused', title: 'Cross-origin request refused', status: 403,
          code: 'request.cors_refused', request_id: req.requestId ?? '', instance: req.path,
        }));
        return;
      }
      res.append('Vary', 'Access-Control-Request-Method');
      res.append('Vary', 'Access-Control-Request-Headers');
      res.setHeader('Access-Control-Allow-Origin', origin!);
      res.setHeader('Access-Control-Allow-Methods', CORS_ALLOWED_METHODS.join(', '));
      res.setHeader('Access-Control-Allow-Headers', CORS_ALLOWED_HEADERS.join(', '));
      res.setHeader('Access-Control-Max-Age', String(CORS_MAX_AGE_SECONDS));
      res.status(204).end();
      return;
    }
    if (ok) {
      res.setHeader('Access-Control-Allow-Origin', origin!);
      res.setHeader('Access-Control-Expose-Headers', CORS_EXPOSED_HEADERS.join(', '));
    }
    next();
  };
}
