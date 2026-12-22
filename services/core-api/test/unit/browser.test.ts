import express from 'express';
import request from 'supertest';
import { loadConfig } from '../../src/config/config';
import { browserSecurity, CORS_ALLOWED_HEADERS, parseOrigin } from '../../src/http/browser';

const PORTAL = 'https://portal.example';
const LOCAL = 'http://127.0.0.1:5173';

function app(origins: string[]) {
  const a = express();
  a.use(browserSecurity(origins));
  a.get('/x', (_req, res) => { res.setHeader('Location', '/x/1'); res.json({ ok: true }); });
  return a;
}

describe('parseOrigin', () => {
  it('accepts bare origins only', () => {
    expect(parseOrigin(PORTAL)).toBe(PORTAL);
    expect(parseOrigin('https://portal.example:8443')).toBe('https://portal.example:8443');
    expect(parseOrigin(LOCAL)).toBe(LOCAL);
    for (const bad of ['https://portal.example/', 'https://portal.example/app', 'portal.example', '*', 'null',
      'ftp://portal.example', 'https://u:p@portal.example', 'https://portal.example?x=1', 'https://PORTAL.example']) {
      expect(parseOrigin(bad)).toBeNull();
    }
  });
});

describe('WEB_ALLOWED_ORIGINS', () => {
  const base = { DATABASE_URL: 'postgres://svc:x@db:5432/thyron', OIDC_ISSUER: 'https://id.test/', OIDC_AUDIENCE: 'thyron-api', OIDC_JWKS_URI: 'https://id.test/jwks' };
  it('defaults to no browser origin', () => {
    expect(loadConfig(base).WEB_ALLOWED_ORIGINS).toEqual([]);
  });
  it('parses a comma-separated list', () => {
    expect(loadConfig({ ...base, WEB_ALLOWED_ORIGINS: ` ${PORTAL}, ${LOCAL} ,` }).WEB_ALLOWED_ORIGINS).toEqual([PORTAL, LOCAL]);
  });
  it('refuses paths, wildcards and plain http in production', () => {
    expect(() => loadConfig({ ...base, WEB_ALLOWED_ORIGINS: 'https://portal.example/app' })).toThrow(/WEB_ALLOWED_ORIGINS/);
    expect(() => loadConfig({ ...base, WEB_ALLOWED_ORIGINS: '*' })).toThrow(/WEB_ALLOWED_ORIGINS/);
    expect(() => loadConfig({ ...base, NODE_ENV: 'production', CREDENTIAL_VAULT: 'kv', VAULT_ADDR: 'https://v.test', VAULT_TOKEN: 't',
      EVIDENCE_STORE: 's3', EVIDENCE_S3_BUCKET: 'evidence-bucket', EVIDENCE_S3_REGION: 'region-1', EVIDENCE_S3_KMS_KEY_ID: 'alias/evidence', EVIDENCE_RETENTION_DAYS: '2555', DATA_EXPORT_RETENTION_DAYS: '30', WEB_ALLOWED_ORIGINS: LOCAL })).toThrow(/WEB_ALLOWED_ORIGINS: must use https in production/);
  });
});

describe('browserSecurity', () => {
  it('sets the API security headers on every response', async () => {
    const r = await request(app([])).get('/x').expect(200);
    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    expect(r.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(r.headers['x-frame-options']).toBe('DENY');
    expect(r.headers['vary']).toContain('Origin');
  });
  it('gives an allowed origin the CORS headers, never credentials', async () => {
    const r = await request(app([PORTAL])).get('/x').set('Origin', PORTAL).expect(200);
    expect(r.headers['access-control-allow-origin']).toBe(PORTAL);
    expect(r.headers['access-control-expose-headers']).toMatch(/X-Request-Id/);
    expect(r.headers['access-control-expose-headers']).toMatch(/Location/);
    expect(r.headers['access-control-expose-headers']).toMatch(/Retry-After/);
    expect(r.headers['access-control-allow-credentials']).toBeUndefined();
  });
  it('gives a disallowed origin no CORS headers', async () => {
    for (const o of ['https://evil.example', 'null', `${PORTAL}.evil.example`, 'http://portal.example']) {
      const r = await request(app([PORTAL])).get('/x').set('Origin', o).expect(200);
      expect(r.headers['access-control-allow-origin']).toBeUndefined();
    }
  });
  it('allows nothing when the list is empty', async () => {
    const r = await request(app([])).options('/x').set('Origin', PORTAL).set('Access-Control-Request-Method', 'GET').expect(403);
    expect(r.headers['access-control-allow-origin']).toBeUndefined();
  });
  it('answers a preflight for an allowed origin, method and headers', async () => {
    const r = await request(app([PORTAL])).options('/x').set('Origin', PORTAL).set('Access-Control-Request-Method', 'POST')
      .set('Access-Control-Request-Headers', 'Authorization, Content-Type, Idempotency-Key, X-Workspace-Id').expect(204);
    expect(r.headers['access-control-allow-origin']).toBe(PORTAL);
    expect(r.headers['access-control-allow-methods']).toBe('GET, POST, PUT, PATCH');
    expect(r.headers['access-control-allow-headers']!.split(', ')).toEqual([...CORS_ALLOWED_HEADERS]);
    expect(r.headers['access-control-max-age']).toBe('600');
    expect(r.headers['access-control-allow-credentials']).toBeUndefined();
  });
  it('refuses a preflight for another method or header', async () => {
    await request(app([PORTAL])).options('/x').set('Origin', PORTAL).set('Access-Control-Request-Method', 'DELETE').expect(403);
    const r = await request(app([PORTAL])).options('/x').set('Origin', PORTAL).set('Access-Control-Request-Method', 'GET')
      .set('Access-Control-Request-Headers', 'authorization, cookie').expect(403);
    expect(r.headers['access-control-allow-origin']).toBeUndefined();
  });
});
