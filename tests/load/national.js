// National-scale load test (M22 workstream C, review item 226; specification 20 §15.6).
// One run is one national environment at its projected peak, from its profile
// (national/profiles/<code>.json); there is no default country, and a profile
// with a missing value is refused. Every scenario runs at the same time, at
// fixed arrival rates (SCALE multiplies them all: 1 is the projection, below 1
// a reduced rehearsal that the launch gate does not accept):
//   sign_in     what the portal loads after a person signs in (who am I, workspaces, notifications, language packs)
//   dashboards  the dashboard's panels (analytics totals, observation summary, accounts, publishing)
//   search      full-text search over the environment's observations (NFR-PF-03)
//   live        open live streams of alerts and observations (server-sent events), held for STREAM_SECONDS
//   co_editing  co-editors of drafts: presence heartbeats and changes (prepared by national-seed.ts prepare-coedit)
//   publishing  publishing submissions (NFR-PF-05)
//
//   k6 run -e PROFILE=tests/load/national/profiles/<code>.json -e TOKENS=… -e COEDIT=… -e BASE_URL=… \
//     -e SCALE=1 -e RESULT=national-result.json tests/load/national.js
// Then: python3 -I tests/load/national/gate.py --profile … --result national-result.json --report …
import http from 'k6/http';
import { check, sleep } from 'k6';
import { Counter, Trend } from 'k6/metrics';
import { BASE_URL, data, enqueue, get, params, pick, THRESHOLDS } from './lib/common.js';

if (!__ENV.PROFILE) throw new Error('PROFILE is required: the national environment\'s profile (tests/load/national/profiles/<code>.json); there is no default country');
const PROFILE_PATH = __ENV.PROFILE;
const profile = JSON.parse(open(PROFILE_PATH));
const missing = [];
(function walk(node, path) {
  for (const [k, v] of Object.entries(node)) {
    if (k.startsWith('$')) continue;
    if (v === null) missing.push(path + k);
    else if (typeof v === 'object' && !Array.isArray(v)) walk(v, `${path}${k}.`);
  }
})(profile, '');
if (missing.length) throw new Error(`the profile ${PROFILE_PATH} has no value for ${missing.join(', ')}`);

const SCALE = Number(__ENV.SCALE || 1);
if (!(SCALE > 0 && SCALE <= 10)) throw new Error('SCALE must be a number above 0 and at most 10');
const STREAM_SECONDS = Number(__ENV.STREAM_SECONDS || 30);
const coedit = __ENV.COEDIT ? JSON.parse(open(__ENV.COEDIT)) : null;
const terms = (data.national && data.national.search_terms) || null;
if (!terms) throw new Error('tokens.json has no national.search_terms: run national-seed.ts seed first');
const RAMP = `${profile.run.ramp_minutes}m`;
const STEADY = `${profile.run.steady_minutes}m`;

/** A per-minute rate as k6 arrival rates: whole iterations per time unit, at least one per minute. */
function rate(perMinute) {
  const r = perMinute * SCALE;
  return r >= 60 ? { rate: Math.round(r / 60), timeUnit: '1s' } : { rate: Math.max(1, Math.round(r)), timeUnit: '1m' };
}
function arrival(exec, perMinute, vus) {
  const r = rate(perMinute);
  return {
    executor: 'ramping-arrival-rate', exec, startRate: 0, timeUnit: r.timeUnit,
    preAllocatedVUs: vus, maxVUs: vus * 4,
    stages: [{ duration: RAMP, target: r.rate }, { duration: STEADY, target: r.rate }],
  };
}

const streams = Math.max(1, Math.round(profile.peak.concurrent_live_streams * SCALE));
export const options = {
  scenarios: {
    sign_in: arrival('signIn', profile.peak.sign_ins_per_minute, 20),
    dashboards: arrival('dashboard', profile.peak.dashboard_views_per_minute, 50),
    search: arrival('search', profile.peak.searches_per_minute, 30),
    live: {
      executor: 'ramping-vus', exec: 'live', startVUs: 0,
      stages: [{ duration: RAMP, target: streams }, { duration: STEADY, target: streams }], gracefulRampDown: `${STREAM_SECONDS + 10}s`,
    },
    ...(coedit ? { co_editing: arrival('coEdit', profile.peak.co_edit_updates_per_minute, 30) } : {}),
    publishing: arrival('publish', profile.peak.publishing_requests_per_minute, 20),
  },
  thresholds: {
    ...THRESHOLDS,
    // NFR-PF-03 search.
    'http_req_duration{class:search}': ['p(50)<300', 'p(95)<800', 'p(99)<2000'],
    // A live stream opens (headers and the first event) within a second; it then stays open.
    'http_req_waiting{class:stream}': ['p(95)<1000'],
    // The whole session after sign-in, four reads in parallel.
    session_ready_ms: ['p(95)<1000'],
    coedit_rejected: ['count==0'],
    // Every scenario ran (gate.py G6).
    ...Object.fromEntries(['sign_in', 'dashboards', 'search', 'live', 'publishing', ...(coedit ? ['co_editing'] : [])]
      .map((sc) => [`iterations{scenario:${sc}}`, ['count>0']])),
  },
  summaryTrendStats: ['avg', 'min', 'med', 'p(90)', 'p(95)', 'p(99)', 'max', 'count'],
};

const sessionReady = new Trend('session_ready_ms', true);
const coeditRejected = new Counter('coedit_rejected');
const tokenOf = (population) => data.tokens[population][(__VU - 1) % data.tokens[population].length];

export function signIn() {
  const t = tokenOf('dashboard');
  const t0 = Date.now();
  const rs = http.batch([
    ['GET', `${BASE_URL}/api/v1/identity/me`, null, params(t, 'read', 'sign-in: GET /api/v1/identity/me')],
    ['GET', `${BASE_URL}/api/v1/workspaces?limit=100`, null, params(t, 'read', 'sign-in: GET /api/v1/workspaces')],
    ['GET', `${BASE_URL}/api/v1/notifications/summary`, null, params(t, 'read', 'sign-in: GET /api/v1/notifications/summary')],
    ['GET', `${BASE_URL}/api/v1/global/language-packs?limit=100`, null, params(t, 'read', 'sign-in: GET /api/v1/global/language-packs')],
  ]);
  sessionReady.add(Date.now() - t0);
  for (const r of rs) check(r, { 'session read 200': (x) => x.status === 200 });
}

export function dashboard() {
  const t = tokenOf('dashboard');
  const rs = http.batch([
    ['GET', `${BASE_URL}/api/v1/analytics/overview?period=last_30_days`, null, params(t, 'analytics', 'GET /api/v1/analytics/overview')],
    ['GET', `${BASE_URL}/api/v1/intelligence/observations/summary`, null, params(t, 'analytics', 'GET /api/v1/intelligence/observations/summary')],
    ['GET', `${BASE_URL}/api/v1/accounts/summary`, null, params(t, 'read', 'GET /api/v1/accounts/summary')],
    ['GET', `${BASE_URL}/api/v1/publishing/jobs?limit=50`, null, params(t, 'read', 'GET /api/v1/publishing/jobs')],
  ]);
  for (const r of rs) check(r, { 'dashboard panel 200': (x) => x.status === 200 });
}

export function search() {
  const t = tokenOf('dashboard');
  const q = Math.random() < 0.3 ? `${pick(terms)} ${pick(terms)}` : pick(terms);
  const r = http.get(`${BASE_URL}/api/v1/search?q=${encodeURIComponent(q)}&limit=20`, params(t, 'search', 'GET /api/v1/search'));
  check(r, { 'search 200': (x) => x.status === 200 });
}

export function live() {
  const t = tokenOf('dashboard');
  // The server closes each stream after LIVE_MAX_SECONDS (set it to STREAM_SECONDS for the run); the client then reconnects.
  const p = params(t, 'stream', 'GET /api/v1/intelligence/stream');
  p.headers.Accept = 'text/event-stream';
  p.timeout = `${STREAM_SECONDS + 15}s`;
  const r = http.get(`${BASE_URL}/api/v1/intelligence/stream?kinds=alert,observation`, p);
  check(r, { 'live stream opened': (x) => x.status === 200 && String(x.body).startsWith('retry:') });
  sleep(Math.random());
}

export function coEdit() {
  const t = tokenOf('authors');
  const item = coedit.items[(__VU + __ITER) % coedit.items.length];
  const clientId = `load-${__VU}-${item.id.slice(0, 8)}`;
  const pr = http.put(`${BASE_URL}/api/v1/content/${item.id}/draft/presence`, JSON.stringify({ client_id: clientId, cursor: { block_id: item.block_id, offset: 0 } }),
    params(t, 'write', 'PUT /api/v1/content/:id/draft/presence'));
  check(pr, { 'presence 200': (x) => x.status === 200 });
  const update = item.updates[__ITER % item.updates.length];
  const ur = http.post(`${BASE_URL}/api/v1/content/${item.id}/draft/updates`, JSON.stringify({ client_id: clientId, update }),
    params(t, 'write', 'POST /api/v1/content/:id/draft/updates'));
  if (ur.status !== 201) coeditRejected.add(1);
  check(ur, { 'draft change stored (201)': (x) => x.status === 201 });
  if (__ITER % 10 === 0) get(`/api/v1/content/${item.id}/draft`, t, 'read', 'GET /api/v1/content/:id/draft');
}

export function publish() {
  enqueue(tokenOf('publishers'), 1 + Math.floor(Math.random() * 3), 'national');
}

/** The run's result for gate.py: what was asked (profile, scale, rates) and what k6 measured, thresholds included. */
export function handleSummary(summary) {
  const out = {
    kind: 'thyron-national-load-result', version: 1,
    national_environment: profile.national_environment, profile: PROFILE_PATH, scale: SCALE,
    ramp_minutes: profile.run.ramp_minutes, steady_minutes: profile.run.steady_minutes, stream_seconds: STREAM_SECONDS,
    co_editing: !!coedit, base_url: BASE_URL, finished_at: new Date().toISOString(),
    state: summary.state, metrics: summary.metrics,
  };
  const failed = Object.entries(summary.metrics).flatMap(([m, v]) => Object.entries(v.thresholds || {}).filter(([, t]) => !t.ok).map(([t]) => `${m} ${t}`));
  const line = `national ${profile.national_environment} at scale ${SCALE}: ${failed.length ? `thresholds failed: ${failed.join('; ')}` : 'every threshold passed'}\n`;
  return { stdout: line, [__ENV.RESULT || 'national-result.json']: JSON.stringify(out, null, 2) };
}
