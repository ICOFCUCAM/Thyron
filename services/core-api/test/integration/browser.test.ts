import request from 'supertest';
import { startHarness, type Harness } from './harness';

/** M13: web applications call the API from their own origins (CORS), with bearer tokens only. */
const PORTAL = 'https://portal.example';
const AGENCY = 'http://127.0.0.1:4173';

let h: Harness;
beforeAll(async () => { h = await startHarness({ env: { WEB_ALLOWED_ORIGINS: `${PORTAL},${AGENCY}` } }); });
afterAll(async () => { await h?.close(); });

const http = () => request(h.app.getHttpServer());

describe('browser access (CORS)', () => {
  it('an allowed origin reads an authenticated response and its headers', async () => {
    const t = await h.token('idp|author');
    const r = await http().get('/api/v1/identity/me').set('Origin', PORTAL).set('Authorization', `Bearer ${t}`)
      .set('X-Request-Id', 'it-browser-0001').expect(200);
    expect(r.headers['access-control-allow-origin']).toBe(PORTAL);
    expect(r.headers['access-control-expose-headers']).toContain('X-Request-Id');
    expect(r.headers['access-control-allow-credentials']).toBeUndefined();
    expect(r.headers['x-request-id']).toBe('it-browser-0001');
    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    expect(r.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(r.body.data ?? r.body).toBeTruthy();
  });

  it('an allowed origin can read a refusal (problem+json and WWW-Authenticate)', async () => {
    const r = await http().get('/api/v1/identity/me').set('Origin', AGENCY).expect(401);
    expect(r.headers['access-control-allow-origin']).toBe(AGENCY);
    expect(r.headers['access-control-expose-headers']).toContain('WWW-Authenticate');
    expect(r.body.code).toBe('auth.token_missing');
  });

  it('a disallowed origin gets no CORS headers', async () => {
    const t = await h.token('idp|author');
    const r = await http().get('/api/v1/identity/me').set('Origin', 'https://other.example').set('Authorization', `Bearer ${t}`).expect(200);
    expect(r.headers['access-control-allow-origin']).toBeUndefined();
    expect(r.headers['vary']).toContain('Origin');
  });

  it('answers a preflight for a write with the contract headers', async () => {
    const r = await http().options('/api/v1/content/items').set('Origin', PORTAL).set('Access-Control-Request-Method', 'POST')
      .set('Access-Control-Request-Headers', 'authorization,content-type,idempotency-key,x-workspace-id,x-request-id').expect(204);
    expect(r.headers['access-control-allow-origin']).toBe(PORTAL);
    expect(r.headers['access-control-allow-methods']).toContain('POST');
    expect(r.headers['access-control-allow-headers']).toContain('idempotency-key');
  });

  it('refuses a preflight from a disallowed origin', async () => {
    const r = await http().options('/api/v1/content/items').set('Origin', 'https://other.example').set('Access-Control-Request-Method', 'POST').expect(403);
    expect(r.headers['access-control-allow-origin']).toBeUndefined();
    expect(r.headers['content-type']).toMatch(/application\/problem\+json/);
  });
});
