// Multi-country load test (M15): many countries and tenants at once on one
// regional data plane. Specification 20 §4.1 (reference load), NFR-PF-01,
// -02 and -05 (latency per class), NFR-AV-01 (error rate), NFR-SC-06 (500
// tenants in one shared cluster) and NFR-SC-07 (50 national environments).
//
// Every request is sent as a user of a tenant chosen at random among all the
// seeded tenants of every country (multi-country-seed.ts), at fixed arrival
// rates, so that the API, its tenant-scoped transactions and its residency
// check run for hundreds of tenants at the same time. Two scenarios check
// correctness under load:
//   isolation  a user names another tenant's workspace: must be refused (403 or 404)
//   residency  a user of a tenant homed in another region: must be refused 421
//              with that region in Thyron-Home-Region
//   k6 run -e BASE_URL=… -e TOKENS=…/tokens.json tests/load/multi-country.js
// RATE_SCALE multiplies every rate (default 1); DURATION (default 5m).
import http from 'k6/http';
import { check } from 'k6';
import { Counter } from 'k6/metrics';

const BASE_URL = (__ENV.BASE_URL || 'http://127.0.0.1:8080').replace(/\/$/, '');
const DURATION = __ENV.DURATION || '5m';
const data = JSON.parse(open(__ENV.TOKENS || '/tmp/thyron-load-mc/tokens.json'));
if (!data.tenants || !data.tenants.length) throw new Error('tokens.json has no tenants: run multi-country-seed.ts first');

http.setResponseCallback(http.expectedStatuses(200, 201, 202));
const REFUSED = http.expectedStatuses(403, 404);
const MISDIRECTED = http.expectedStatuses(421);

const isolationBreaches = new Counter('tenant_isolation_breaches');
const residencyBreaches = new Counter('residency_breaches');

const S = Number(__ENV.RATE_SCALE || 1);
const rate = (n) => Math.max(1, Math.round(n * S));
const scenario = (exec, perSecond, vus) => ({
  executor: 'constant-arrival-rate', exec, rate: rate(perSecond), timeUnit: '1s', duration: DURATION,
  preAllocatedVUs: Math.ceil(vus * S), maxVUs: Math.ceil(vus * S * 4),
});

export const options = {
  scenarios: {
    reads: scenario('reads', 40, 40),
    writes: scenario('writes', 5, 10),
    publishing: scenario('publishing', 2, 5),
    isolation: scenario('isolation', 1, 2),
    residency: scenario('residency', 1, 2),
  },
  // Specification 20: NFR-PF-01 reads, NFR-PF-02 writes, NFR-PF-05 asynchronous submissions, NFR-AV-01 at most 0.1% failed.
  thresholds: {
    http_req_failed: ['rate<0.001'],
    checks: ['rate>0.999'],
    'http_req_duration{class:read}': ['p(50)<80', 'p(95)<250', 'p(99)<600'],
    'http_req_duration{class:write}': ['p(50)<150', 'p(95)<400', 'p(99)<1000'],
    'http_req_duration{class:async}': ['p(50)<150', 'p(95)<400', 'p(99)<1000'],
    tenant_isolation_breaches: ['count==0'],
    residency_breaches: ['count==0'],
  },
};

const pick = (list) => list[Math.floor(Math.random() * list.length)];

function req(method, path, body, tenant, token, cls, name, extra = {}) {
  return http.request(method, `${BASE_URL}${path}`, body === null ? null : JSON.stringify(body), {
    headers: { Authorization: `Bearer ${token}`, 'X-Workspace-Id': extra.workspace || tenant.workspace_id, 'Content-Type': 'application/json', ...(extra.headers || {}) },
    // The country tag lets a run be broken down per national environment (k6 --summary-trend-stats, or an output).
    tags: { class: cls, name, country: tenant.country },
    ...(extra.responseCallback ? { responseCallback: extra.responseCallback } : {}),
  });
}

const READS = ['/api/v1/accounts?limit=50', '/api/v1/accounts/summary', '/api/v1/publishing/jobs?limit=50', '/api/v1/publishing/campaigns?limit=50'];

export function reads() {
  const t = pick(data.tenants);
  const path = pick(READS);
  const r = req('GET', path, null, t, t.tokens.reader, 'read', `GET ${path.split('?')[0]}`);
  check(r, { 'read 200': (x) => x.status === 200 });
  if (Math.random() < 0.25) {
    const c = req('GET', '/api/v1/content?limit=50', null, t, t.tokens.author, 'read', 'GET /api/v1/content');
    check(c, { 'content read 200': (x) => x.status === 200 });
  }
}

export function writes() {
  const t = pick(data.tenants);
  const r = req('POST', '/api/v1/content', { workspace_id: t.workspace_id, content_type: 'public_announcement', responsible_organisation_id: t.organisation_id,
    language: 'en', title: 'Load test draft', body: `Synthetic draft written at ${new Date().toISOString()} by the multi-country load test.` },
  t, t.tokens.author, 'write', 'POST /api/v1/content');
  check(r, { 'content created (201)': (x) => x.status === 201 });
  if (r.status === 201 && Math.random() < 0.3) {
    const v = req('POST', `/api/v1/content/${r.json('data.id')}/versions`, { language: 'en', title: 'Load test draft', body: 'Revised synthetic draft.' },
      t, t.tokens.author, 'write', 'POST /api/v1/content/:id/versions');
    check(v, { 'version created (201)': (x) => x.status === 201 });
  }
}

export function publishing() {
  const t = pick(data.tenants);
  const item = pick(t.items);
  const n = 1 + Math.floor(Math.random() * Math.min(5, t.accounts.length));
  const accounts = new Set();
  while (accounts.size < n) accounts.add(pick(t.accounts));
  const key = `loadmc-${__VU}-${__ITER}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const r = req('POST', '/api/v1/publishing/jobs', { content_version_id: item.version_id, account_ids: [...accounts], approval_reference: item.approval_id },
    t, t.tokens.publisher, 'async', 'POST /api/v1/publishing/jobs', { headers: { 'Idempotency-Key': key } });
  check(r, {
    'publishing request acknowledged (202)': (x) => x.status === 202,
    'one job per account': (x) => x.status === 202 && x.json('data.job_ids').length === n,
  });
}

export function isolation() {
  const t = pick(data.tenants);
  let other = pick(data.tenants);
  while (other.tenant_id === t.tenant_id) other = pick(data.tenants);
  const r = req('GET', '/api/v1/accounts?limit=50', null, t, t.tokens.reader, 'isolation', 'GET /api/v1/accounts (other tenant)',
    { workspace: other.workspace_id, responseCallback: REFUSED });
  const ok = r.status === 403 || r.status === 404;
  if (!ok) isolationBreaches.add(1);
  check(r, { 'another tenant\'s workspace refused': () => ok });
}

export function residency() {
  if (!data.outside || !data.outside.length) return;
  const t = pick(data.outside);
  const r = req('GET', '/api/v1/accounts?limit=50', null, t, t.tokens.reader, 'residency', 'GET /api/v1/accounts (homed elsewhere)',
    { responseCallback: MISDIRECTED });
  const ok = r.status === 421 && r.headers['Thyron-Home-Region'] === data.elsewhere;
  if (!ok) residencyBreaches.add(1);
  check(r, { 'tenant homed elsewhere refused 421 with its home region': () => ok });
}
