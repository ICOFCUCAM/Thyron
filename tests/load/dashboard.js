// Dashboard reads by 100 concurrent users (specification 13 §5, NFR-SC-01;
// thresholds NFR-PF-01 and NFR-PF-04). Each virtual user is one signed-in
// analyst who opens the dashboard (the overview and its panels, loaded in
// parallel as the web application does), pages through the account list and
// the account analytics, then reads for a while before the next refresh.
//   k6 run -e BASE_URL=… -e TOKENS=… tests/load/dashboard.js
// VUS (default 100), DURATION (default 5m), THINK_SECONDS (default 3);
// ANALYTICS=false leaves out the analytics routes, to separate their cost
// from the other reads when diagnosing (a real run keeps them).
import http from 'k6/http';
import { check, sleep } from 'k6';
import { BASE_URL, DURATION, get, params, thresholdsFor, tokenOf } from './lib/common.js';

const VUS = Number(__ENV.VUS || 100);
const THINK = Number(__ENV.THINK_SECONDS || 3);
const ANALYTICS = __ENV.ANALYTICS !== 'false';

export const options = {
  scenarios: {
    dashboard: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: [{ duration: __ENV.RAMP || '1m', target: VUS }, { duration: DURATION, target: VUS }, { duration: '30s', target: 0 }],
      gracefulRampDown: '30s',
    },
  },
  thresholds: thresholdsFor('read', ...(ANALYTICS ? ['analytics'] : [])),
};

export default function () {
  const t = tokenOf('dashboard');
  const panels = http.batch([
    ...(ANALYTICS ? [['GET', `${BASE_URL}/api/v1/analytics/overview?period=last_30_days`, null, params(t, 'analytics', 'GET /api/v1/analytics/overview')]] : []),
    ['GET', `${BASE_URL}/api/v1/accounts/summary`, null, params(t, 'read', 'GET /api/v1/accounts/summary')],
    ['GET', `${BASE_URL}/api/v1/publishing/jobs?limit=50`, null, params(t, 'read', 'GET /api/v1/publishing/jobs')],
    ['GET', `${BASE_URL}/api/v1/publishing/campaigns?limit=50`, null, params(t, 'read', 'GET /api/v1/publishing/campaigns')],
    ['GET', `${BASE_URL}/api/v1/analytics/reports?limit=50`, null, params(t, 'read', 'GET /api/v1/analytics/reports')],
  ]);
  for (const r of panels) check(r, { 'dashboard panel 200': (x) => x.status === 200 });

  // The account list, a few pages of 50 (1,000 accounts in the workspace).
  let cursor = null;
  for (let page = 0; page < 3; page++) {
    const r = get(`/api/v1/accounts?limit=50${cursor ? `&after=${cursor}` : ''}`, t, 'read', 'GET /api/v1/accounts');
    cursor = r.status === 200 ? r.json('meta.next_cursor') : null;
    if (!cursor) break;
  }
  if (!ANALYTICS) { sleep(THINK * (0.5 + Math.random())); return; }
  // Account analytics over 30 days, first page; then one account in detail.
  const a = get('/api/v1/analytics/accounts?period=last_30_days&limit=50', t, 'analytics', 'GET /api/v1/analytics/accounts');
  const first = a.status === 200 ? a.json('data.0.account_id') : null;
  if (first) get(`/api/v1/analytics/accounts/${first}?period=last_30_days`, t, 'analytics', 'GET /api/v1/analytics/accounts/:id');
  get('/api/v1/analytics/content?period=last_30_days&limit=50', t, 'analytics', 'GET /api/v1/analytics/content');
  sleep(THINK * (0.5 + Math.random()));
}
