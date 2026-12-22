// Publishing enqueue bursts (NFR-PF-05: 202 acknowledgement p95 ≤ 400 ms;
// NFR-PF-08: bursts of ≥ 300 operations in 5 minutes; NFR-RL-02: a retried
// request creates nothing new). Publishing operators submit approved items
// for 1 to ACCOUNTS_PER_JOB accounts at a rising, then falling, arrival rate;
// a share of requests is sent twice with the same Idempotency-Key, as a
// client retrying after a timeout would, and must return the same jobs.
//   k6 run -e BASE_URL=… -e TOKENS=… tests/load/publishing-burst.js
// BURST_RATE requests/s at the peak (default 20), PEAK (default 30s),
// ACCOUNTS_PER_JOB (default 5), RETRY_SHARE (default 0.1).
import { check } from 'k6';
import { Counter } from 'k6/metrics';
import { enqueue, post, thresholdsFor, tokenOf } from './lib/common.js';

const PEAK = Number(__ENV.BURST_RATE || 20);
const MAX_ACCOUNTS = Number(__ENV.ACCOUNTS_PER_JOB || 5);
const RETRY_SHARE = Number(__ENV.RETRY_SHARE || 0.1);
const jobsQueued = new Counter('publishing_jobs_queued');
const replayMismatch = new Counter('publishing_replay_mismatch');

export const options = {
  scenarios: {
    burst: {
      executor: 'ramping-arrival-rate', startRate: 1, timeUnit: '1s', preAllocatedVUs: Math.max(10, PEAK), maxVUs: PEAK * 4,
      stages: [{ duration: '10s', target: PEAK }, { duration: __ENV.PEAK || '30s', target: PEAK }, { duration: '10s', target: 1 }],
    },
  },
  thresholds: { ...thresholdsFor('async'), publishing_replay_mismatch: ['count==0'] },
};

export default function () {
  const t = tokenOf('publishers');
  const n = 1 + Math.floor(Math.random() * MAX_ACCOUNTS);
  const { r, key, body } = enqueue(t, n, 'burst');
  if (r.status === 202) jobsQueued.add(n);
  if (r.status === 202 && Math.random() < RETRY_SHARE) {
    const again = post('/api/v1/publishing/jobs', body, t, 'async', 'POST /api/v1/publishing/jobs (retry)', { 'Idempotency-Key': key });
    const same = again.status === 202 && JSON.stringify(again.json('data.job_ids')) === JSON.stringify(r.json('data.job_ids'));
    if (!same) replayMismatch.add(1);
    check(again, { 'a retried request returns the same jobs': () => same });
  }
}
