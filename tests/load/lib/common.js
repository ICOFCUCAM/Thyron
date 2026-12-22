// Shared settings of the THYRON k6 load tests (M11). See ../README.md.
//
// Environment:
//   BASE_URL   the API (default http://127.0.0.1:8080)
//   TOKENS     tokens.json written by seed.ts (default /tmp/thyron-load/tokens.json): the
//              workspace, accounts, approved items and bearer tokens per population
//   DURATION   steady-state duration (default 5m)
import http from 'k6/http';
import { check } from 'k6';

export const BASE_URL = (__ENV.BASE_URL || 'http://127.0.0.1:8080').replace(/\/$/, '');
export const DURATION = __ENV.DURATION || '5m';
export const data = JSON.parse(open(__ENV.TOKENS || '/tmp/thyron-load/tokens.json'));
if (!data.tokens) throw new Error('tokens.json has no tokens: sign them with seed.ts or add the identity provider\'s tokens (see README)');

// Only these statuses count as success; anything else is an error for the error-rate threshold.
http.setResponseCallback(http.expectedStatuses(200, 201, 202));

/**
 * Thresholds from specification 20: NFR-PF-01 (interactive reads), NFR-PF-02
 * (interactive writes), NFR-PF-04 (analytics reads), NFR-PF-05 (asynchronous
 * submissions), NFR-AV-01 (99.9%: at most 0.1% failed requests). Latency
 * targets are server-side at the gateway; k6 measures from the client, so a
 * run from far away adds network time.
 */
export const THRESHOLDS = {
  http_req_failed: ['rate<0.001'],
  checks: ['rate>0.999'],
  'http_req_duration{class:read}': ['p(50)<80', 'p(95)<250', 'p(99)<600'],
  'http_req_duration{class:write}': ['p(50)<150', 'p(95)<400', 'p(99)<1000'],
  'http_req_duration{class:analytics}': ['p(50)<400', 'p(95)<1500', 'p(99)<3000'],
  'http_req_duration{class:async}': ['p(50)<150', 'p(95)<400', 'p(99)<1000'],
};

/** Only the thresholds of the classes a script sends. */
export function thresholdsFor(...classes) {
  const out = { http_req_failed: THRESHOLDS.http_req_failed, checks: THRESHOLDS.checks };
  for (const c of classes) out[`http_req_duration{class:${c}}`] = THRESHOLDS[`http_req_duration{class:${c}}`];
  return out;
}

export function pick(list) {
  return list[Math.floor(Math.random() * list.length)];
}

/** The token of this virtual user in a population (dashboard, authors, publishers, reviewers). */
export function tokenOf(population) {
  const list = data.tokens[population];
  return list[(__VU - 1) % list.length];
}

export function params(token, cls, name, extra = {}) {
  return {
    headers: { Authorization: `Bearer ${token}`, 'X-Workspace-Id': data.workspace_id, 'Content-Type': 'application/json', ...(extra.headers || {}) },
    tags: { class: cls, name },
  };
}

export function get(path, token, cls, name) {
  const r = http.get(`${BASE_URL}${path}`, params(token, cls, name || path.split('?')[0]));
  check(r, { [`${name || path} 200`]: (x) => x.status === 200 });
  return r;
}

export function post(path, body, token, cls, name, headers = {}) {
  return http.post(`${BASE_URL}${path}`, JSON.stringify(body), params(token, cls, name || path, { headers }));
}

/** An Idempotency-Key unique to this virtual user and iteration. */
export function idempotencyKey(tag) {
  return `load-${tag}-${__VU}-${__ITER}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/** `n` distinct accounts at random. */
export function accounts(n) {
  const out = new Set();
  while (out.size < n) out.add(pick(data.accounts));
  return [...out];
}

/** Queues one publishing request; checks the 202 acknowledgement. */
export function enqueue(token, n, tag) {
  const item = pick(data.items);
  const key = idempotencyKey(tag);
  const body = { content_version_id: item.version_id, account_ids: accounts(n), approval_reference: item.approval_id };
  const r = post('/api/v1/publishing/jobs', body, token, 'async', 'POST /api/v1/publishing/jobs', { 'Idempotency-Key': key });
  check(r, {
    'publishing request acknowledged (202)': (x) => x.status === 202,
    'one job per account': (x) => x.status === 202 && x.json('data.job_ids').length === n,
  });
  return { r, key, body };
}
