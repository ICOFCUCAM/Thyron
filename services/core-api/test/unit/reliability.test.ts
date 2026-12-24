import { randomBytes } from 'node:crypto';
import { loadConfig } from '../../src/config/config';
import { MetricsRegistry } from '../../src/metrics/registry';
import { ReliabilityRunner, type ReliabilitySettings } from '../../src/reliability/reliability.runner';
import { newSubscription, readStatusSecrets, statusLinkToken, tokenHash } from '../../src/reliability/status-links';

const base = {
  DATABASE_URL: 'postgres://svc:pa55word@db:5432/thyron', OIDC_ISSUER: 'https://id.test/', OIDC_AUDIENCE: 'thyron-api', OIDC_JWKS_URI: 'https://id.test/jwks',
};
const settings: ReliabilitySettings = { intervalMs: 60000, emailBatch: 20, statusPageEnabled: true, statusPageUrl: 'https://status.example.test',
  publishUrl: 'https://host.example.test/status.json', publishTimeoutMs: 1000 };
const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() } as never;

/** A pool whose one client answers status.feed() with a fixed page and records every query. */
function fakePool(feed: Record<string, unknown>) {
  const queries: string[] = [];
  const client = { query: jest.fn(async (sql: string) => { queries.push(sql); return { rows: sql.includes('status.feed()') ? [{ f: feed }] : [] }; }), release: jest.fn() };
  return { pool: { connect: async () => client } as never, queries };
}

describe('status-page links (M22)', () => {
  it('derives the same 43-character link from a subscription id and key, and a different one for another id or key', () => {
    const key = randomBytes(32).toString('base64url');
    const a = statusLinkToken(key, '00000000-0000-4000-8000-000000000001');
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(statusLinkToken(key, '00000000-0000-4000-8000-000000000001')).toBe(a);
    expect(statusLinkToken(key, '00000000-0000-4000-8000-000000000002')).not.toBe(a);
    expect(statusLinkToken(randomBytes(32).toString('base64url'), '00000000-0000-4000-8000-000000000001')).not.toBe(a);
    const s = newSubscription(key);
    expect(s.sha256).toBe(tokenHash(s.token));
    expect(s.token).toBe(statusLinkToken(key, s.id));
  });

  it('reads its secrets from their own variables and refuses a short key', () => {
    expect(readStatusSecrets({})).toEqual({ linkSecret: null, publishToken: null });
    expect(() => readStatusSecrets({ STATUS_LINK_SECRET: 'short' })).toThrow(/at least 32/);
    expect(() => readStatusSecrets({ STATUS_LINK_SECRET: 'short' })).not.toThrow(/short/);
  });
});

describe('status-page configuration (D-45: off until the owner decides)', () => {
  it('is off by default and publishes nowhere', () => {
    expect(loadConfig(base)).toMatchObject({ STATUS_PAGE_ENABLED: false, RELIABILITY_INTERVAL_MS: 60000 });
    expect(loadConfig(base).STATUS_PUBLISH_URL).toBeUndefined();
  });
  it('needs its public address and the workers\' login when enabled, and https addresses', () => {
    expect(() => loadConfig({ ...base, STATUS_PAGE_ENABLED: 'true' })).toThrow(/STATUS_PAGE_URL/);
    expect(() => loadConfig({ ...base, STATUS_PAGE_ENABLED: 'true', STATUS_PAGE_URL: 'http://status.test' })).toThrow(/STATUS_PAGE_URL/);
    expect(() => loadConfig({ ...base, STATUS_PUBLISH_URL: 'https://host.test/x' })).toThrow(/STATUS_PUBLISH_URL/);
    expect(loadConfig({ ...base, STATUS_PAGE_ENABLED: 'true', STATUS_PAGE_URL: 'https://status.test', WORKER_DATABASE_URL: 'postgres://w@db/thyron' }).STATUS_PAGE_ENABLED)
      .toBe(true);
  });
});

describe('the reliability worker publishes the status page', () => {
  it('publishes nothing without a host, or while the page is off', async () => {
    const { pool } = fakePool({ components: [] });
    const off = new ReliabilityRunner(pool, { ...settings, publishUrl: null }, { linkSecret: null, publishToken: null }, logger);
    expect(await off.publishStatus()).toBe(false);
    const disabled = new ReliabilityRunner(pool, { ...settings, statusPageEnabled: false }, { linkSecret: null, publishToken: null }, logger);
    expect(await disabled.publishStatus()).toBe(false);
    expect(off.statusEmailEnabled).toBe(false);
  });

  it('PUTs the page with its token, once per change, and counts a refusal', async () => {
    const feed = { generated_at: '2026-12-24T10:00:00Z', components: [{ code: 'api', status: 'operational' }], incidents: [] };
    const { pool } = fakePool(feed);
    const metrics = new MetricsRegistry();
    const r = new ReliabilityRunner(pool, settings, { linkSecret: null, publishToken: 'host-token-for-test' }, logger, null, metrics);
    const calls: { url: string; init: RequestInit }[] = [];
    r.fetchImpl = async (url, init) => { calls.push({ url, init }); return new Response(null, { status: 204 }); };
    expect(await r.publishStatus()).toBe(true);
    expect(await r.publishStatus()).toBe(false);   // unchanged: not sent again
    expect(calls).toHaveLength(1);
    expect(calls[0]!.init.method).toBe('PUT');
    expect((calls[0]!.init.headers as Record<string, string>).authorization).toBe('Bearer host-token-for-test');
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual(feed);
    const refused = new ReliabilityRunner(pool, settings, { linkSecret: null, publishToken: null }, logger, null, metrics);
    refused.fetchImpl = async () => new Response('', { status: 403 });
    await expect(refused.publishStatus()).rejects.toThrow(/403/);
    expect(metrics.render()).toContain('thyron_status_publications_total{outcome="failed"} 1');
    expect(metrics.render()).not.toContain('host-token-for-test');
  });
});
