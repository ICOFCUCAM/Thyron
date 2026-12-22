import { promises as fs } from 'node:fs';
import { GAUGES } from './protocol';

/**
 * Records Plane B heartbeats in Plane A's control plane through the existing
 * core-api route POST /api/v1/global/deployments/{id}/heartbeats (ADR-0025;
 * role deployment_reporter; contract in packages/contracts). The gateway
 * signs in with its own service account (global.platform_operators, kind
 * service, role deployment_reporter): a token from THYRON's staff identity
 * provider, obtained with the OAuth 2.0 client-credentials grant or read
 * from a file that a token agent keeps fresh. The route only accepts numbers
 * under the fixed names of global.valid_metrics (migration 0013).
 */

export interface HeartbeatRecord {
  deploymentId: string;
  productVersion: string;
  status: 'healthy' | 'degraded' | 'down';
  metrics: Partial<Record<(typeof GAUGES)[number], number>>;
}

export interface ControlPlane {
  recordHeartbeat(h: HeartbeatRecord): Promise<void>;
}

export class ControlPlaneError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
  }
}

export type TokenSource = () => Promise<string>;

/** A token file (rotated by a sidecar or the secret store), read on each use. */
export function fileTokenSource(file: string): TokenSource {
  return async () => {
    const t = (await fs.readFile(file, 'utf8')).trim();
    if (!/^[A-Za-z0-9._~+/=-]{20,8192}$/.test(t)) throw new ControlPlaneError('the control-plane token file does not hold a bearer token');
    return t;
  };
}

/** OAuth 2.0 client credentials against the staff identity provider; cached until a minute before expiry. */
export function clientCredentialsTokenSource(o: { tokenUrl: string; clientId: string; clientSecretFile: string; audience?: string; scope?: string; fetchImpl?: typeof fetch }): TokenSource {
  const f = o.fetchImpl ?? fetch;
  let cached: { token: string; until: number } | null = null;
  return async () => {
    if (cached && cached.until > Date.now()) return cached.token;
    const secret = (await fs.readFile(o.clientSecretFile, 'utf8')).trim();
    const body = new URLSearchParams({ grant_type: 'client_credentials', client_id: o.clientId, client_secret: secret });
    if (o.audience) body.set('audience', o.audience);
    if (o.scope) body.set('scope', o.scope);
    const res = await f(o.tokenUrl, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }, body, signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new ControlPlaneError(`the staff identity provider refused the gateway's service account (HTTP ${res.status})`, res.status);
    const j = (await res.json()) as { access_token?: unknown; expires_in?: unknown };
    if (typeof j.access_token !== 'string') throw new ControlPlaneError('the staff identity provider returned no access token');
    const ttl = typeof j.expires_in === 'number' && j.expires_in > 120 ? j.expires_in : 300;
    cached = { token: j.access_token, until: Date.now() + (ttl - 60) * 1000 };
    return cached.token;
  };
}

/** core-api over HTTP(S). `baseUrl` ends in /api/v1. */
export function coreApiControlPlane(o: { baseUrl: string; token: TokenSource; fetchImpl?: typeof fetch }): ControlPlane {
  const f = o.fetchImpl ?? fetch;
  const base = o.baseUrl.replace(/\/+$/, '');
  if (!/^https?:\/\/[^/]+\/api\/v1$/.test(base)) throw new Error('the control-plane URL must end in /api/v1');
  return {
    async recordHeartbeat(h) {
      const res = await f(`${base}/global/deployments/${encodeURIComponent(h.deploymentId)}/heartbeats`, {
        method: 'POST',
        headers: { authorization: `Bearer ${await o.token()}`, 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ product_version: h.productVersion, status: h.status, metrics: h.metrics }),
        signal: AbortSignal.timeout(10_000),
      });
      if (res.status !== 202 && res.status !== 200) throw new ControlPlaneError(`the control plane did not record the heartbeat (HTTP ${res.status})`, res.status);
    },
  };
}
