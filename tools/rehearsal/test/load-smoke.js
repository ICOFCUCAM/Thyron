// A short read load for the rehearsal's local-stack run (test/local-stack.ts):
// it shows the load step's plumbing (k6 started, thresholds, summary kept
// with the evidence) in seconds. It is not the 1,000-account load test of
// release gate G-07: a rehearsal of a real environment runs tests/load
// (multi-country.js by default) against that environment's synthetic tenants.
//   k6 run -e BASE_URL=… -e TOKENS=…/tokens.json tools/rehearsal/test/load-smoke.js
// tokens.json: {"workspace_id": "…", "tokens": ["…", …]}
import http from 'k6/http';
import { check } from 'k6';
import { thresholdsFor } from '../../../tests/load/lib/common.js';

const BASE_URL = __ENV.BASE_URL.replace(/\/$/, '');
const data = JSON.parse(open(__ENV.TOKENS));

export const options = {
  scenarios: { reads: { executor: 'constant-arrival-rate', rate: Number(__ENV.RATE || 10), timeUnit: '1s', duration: __ENV.DURATION || '10s', preAllocatedVUs: 5, maxVUs: 20 } },
  thresholds: thresholdsFor('read'),
};

export default function () {
  const token = data.tokens[Math.floor(Math.random() * data.tokens.length)];
  const headers = { Authorization: `Bearer ${token}`, 'X-Workspace-Id': data.workspace_id };
  const r = http.get(`${BASE_URL}/api/v1/content?limit=20`, { headers, tags: { class: 'read' } });
  check(r, { 'content list 200': (x) => x.status === 200 });
}
