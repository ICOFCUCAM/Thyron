// Mixed API traffic at the reference load (specification 20 §4.1): dashboard
// reads, content writes, publishing submissions and readiness probes at fixed
// arrival rates, so latency is measured at a known throughput (thresholds
// NFR-PF-01, -02, -04, -05; error rate NFR-AV-01).
//   k6 run -e BASE_URL=… -e TOKENS=… tests/load/mixed-api.js
// RATE_SCALE multiplies every rate (default 1); DURATION (default 5m);
// ANALYTICS=false leaves out the analytics scenario (diagnosis only).
import { check } from 'k6';
import { data, DURATION, enqueue, get, pick, post, thresholdsFor, tokenOf } from './lib/common.js';

const S = Number(__ENV.RATE_SCALE || 1);
const rate = (n) => Math.max(1, Math.round(n * S));
const scenario = (exec, perSecond, vus) => ({
  executor: 'constant-arrival-rate', exec, rate: rate(perSecond), timeUnit: '1s', duration: DURATION,
  preAllocatedVUs: Math.ceil(vus * S), maxVUs: Math.ceil(vus * S * 4),
});

const WITH_ANALYTICS = __ENV.ANALYTICS !== 'false';

export const options = {
  scenarios: {
    reads: scenario('reads', 40, 40),
    ...(WITH_ANALYTICS ? { analytics: scenario('analytics', 10, 20) } : {}),
    writes: scenario('writes', 5, 10),
    publishing: scenario('publishing', 2, 5),
    probes: scenario('probes', 1, 2),
  },
  thresholds: thresholdsFor('read', 'write', 'async', ...(WITH_ANALYTICS ? ['analytics'] : [])),
};

const READS = ['/api/v1/accounts?limit=50', '/api/v1/accounts/summary', '/api/v1/publishing/jobs?limit=50', '/api/v1/publishing/campaigns?limit=50',
  '/api/v1/analytics/reports?limit=50'];
const ANALYTICS = ['/api/v1/analytics/overview?period=last_30_days', '/api/v1/analytics/accounts?period=last_30_days&limit=50',
  '/api/v1/analytics/content?period=last_30_days&limit=50', '/api/v1/analytics/overview?period=last_7_days'];

export function reads() {
  const path = pick(READS);
  get(path, tokenOf('dashboard'), 'read', `GET ${path.split('?')[0]}`);
  // An author's view of content (analysts do not read content).
  if (Math.random() < 0.25) get('/api/v1/content?limit=50', tokenOf('authors'), 'read', 'GET /api/v1/content');
}

export function analytics() {
  const path = pick(ANALYTICS);
  get(path, tokenOf('dashboard'), 'analytics', `GET ${path.split('?')[0]}`);
}

export function writes() {
  const t = tokenOf('authors');
  const r = post('/api/v1/content', { workspace_id: data.workspace_id, content_type: 'public_announcement', responsible_organisation_id: data.organisation_id,
    language: 'en', title: 'Load test draft', body: `Synthetic draft written at ${new Date().toISOString()} by the load test.` }, t, 'write', 'POST /api/v1/content');
  check(r, { 'content created (201)': (x) => x.status === 201 });
  if (r.status === 201 && Math.random() < 0.3) {
    const v = post(`/api/v1/content/${r.json('data.id')}/versions`, { language: 'en', title: 'Load test draft', body: 'Revised synthetic draft.' },
      t, 'write', 'POST /api/v1/content/:id/versions');
    check(v, { 'version created (201)': (x) => x.status === 201 });
  }
}

export function publishing() {
  enqueue(tokenOf('publishers'), 1 + Math.floor(Math.random() * 5), 'mixed');
}

export function probes() {
  get('/health/ready', tokenOf('dashboard'), 'probe', 'GET /health/ready');
}
