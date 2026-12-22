# Reliability drills (M11)

The reliability criteria of [specification 13 §6](../../docs/spec/13-acceptance-tests.md) that need real infrastructure, as drills to run in **staging** ([specification 23 §1](../../docs/spec/23-operations.md): load, chaos and DR tests run there, with synthetic or anonymised data and never production credentials). The criteria that the code alone can show are automated in this folder ([README.md](README.md)).

Each drill records: date, environment and release, who ran it, the measured figures, pass or fail against the target, and actions with owners. Keep the record with the DR test report ([specification 23 §7](../../docs/spec/23-operations.md)).

## Before every drill

1. Announce the drill to the on-call rota; silence only the alerts the drill is expected to raise, and note which.
2. Seed the environment with the load-test data (`tests/load/seed.ts`, 1,000 accounts) and run a steady background load at the reference level: `k6 run tests/load/mixed-api.js` (see [tests/load/README.md](../load/README.md)), with the platform simulators, never real platform accounts.
3. Queue a known set of publishing jobs before the fault (for example 200, with Idempotency-Keys recorded), and keep queueing during it. Record every 202 acknowledgement's job ids: these are the **acknowledged jobs** that must not be lost.
4. Record the baseline: API error rate and p95 latency, publishing queue depth and age, outbox lag, replication lag.

## After every drill: invariants

Run against the database after recovery. All must hold.

```sql
-- No acknowledged job lost (NFR-RL-01): every acknowledged job exists and has ended or is still queued for a reason.
SELECT status, count(*) FROM publishing.jobs WHERE id = ANY(:acknowledged_ids) GROUP BY status;
-- No duplicate publication (NFR-RL-02): one receipt per job, and at the platform simulator one post per idempotency key.
SELECT job_id FROM publishing.receipts GROUP BY job_id HAVING count(*) > 1;           -- expect no rows
-- No attempt left open longer than the lease after recovery (jobs taken again).
SELECT id FROM publishing.jobs WHERE status = 'started' AND updated_at < now() - interval '20 minutes';  -- expect no rows
-- No AI task left executing by a dead worker (see RELIABILITY GAP in ai-worker.test.ts: expect rows until fixed).
SELECT id FROM ai.tasks WHERE status = 'executing' AND updated_at < now() - interval '1 hour';
-- Outbox: events committed before the fault are still there (RPO); delivery lag once a relay exists (NFR-PF-10).
SELECT count(*) FILTER (WHERE published_at IS NULL), max(now() - occurred_at) FILTER (WHERE published_at IS NULL) FROM events.outbox;
```

And at the platform simulator: number of posts per idempotency key is exactly 1 for every completed job and 0 for every failed job whose attempts were all refusals.

## D-1 Database failover (NFR-RL-03; §6 database failover)

Target: standby promoted in ≤ 60 s; no committed transaction lost in synchronous mode; API back within the availability budget.

1. Confirm replication is healthy and synchronous where contracted (lag < 1 s; ALR-12 quiet).
2. Under the background load, stop the primary hard (power off the instance or kill the postgres process; not a clean switchover).
3. Measure: time to promotion; time until the API answers 2xx again; requests failed during the gap (k6 output).
4. Check that core-api reconnects without a restart (the pools re-dial; idle-client errors are logged, not fatal) and that the publishing and AI workers resume.
5. Check the invariants. A job whose attempt was in flight at the moment of failover is either completed or `started`; a `started` job is taken again after its 15-minute lease and reconciled with the platform's lookup — never re-posted blindly. Measure how long such jobs took to complete (expected: lease + 1 minute, beyond NFR-PF-07: see the lease gap in `publishing-faults.test.ts`).
6. Compare the last committed transaction on the old primary (from its WAL, once recovered) with the new primary: zero lost in synchronous mode; record the loss window otherwise (RPO).

## D-2 Redis recovery (§6 Redis recovery)

The current code uses no Redis: the publishing, AI and monitoring queues and the outbox are all in PostgreSQL, so a Redis outage cannot lose an acknowledged job today. Run this drill once a Redis-backed component (cache, rate limiter or queue) is introduced:

1. Under load, stop the Redis primary; then restore it empty (simulating loss of its data).
2. Expect: the API degrades only where Redis is used (cache misses, rate limiting falling back to the database limits in `global.platform_rate_limits`); no acknowledged job lost; no duplicate post.
3. Record the time to recovery and the error rate during the outage.

## D-3 Network interruption (§6 network interruption)

1. **Worker to database**: drop traffic from the worker hosts to the database for 2 minutes (security group or `iptables -j DROP`, not REJECT, so connections hang), then restore. Expect: claims in progress are rolled back by the database when the connections die; jobs whose platform call completed but whose result could not be recorded stay `started` and are reconciled after the lease (automated equivalent: `publishing-faults.test.ts`, worker termination).
2. **Worker to platform**: drop traffic from the workers to the platform simulator mid-publish. Expect: the connector's timeout fires (30 s), the attempt is recorded `ambiguous`, and the job completes through the platform's lookup with one post (automated equivalent: the timeout test in `publishing-faults.test.ts`).
3. **API to identity provider (JWKS)**: block the JWKS endpoint. Expect: already-cached keys keep verifying tokens; no request is accepted with an unverified token.
4. Check the invariants.

## D-4 Partial infrastructure outage (NFR-AV-06, NFR-AV-07; §6 partial outage)

1. Take down one non-database component at a time: one API replica, all publishing worker replicas, the object store used for evidence and reports, the AI provider (block its host), one platform simulator.
2. Expect for each: approved publishing requests are still acknowledged (202) and queued, or explicitly refused — never silently lost (NFR-AV-06); other platforms' jobs keep completing (NFR-AV-07, automated equivalent in `publishing-faults.test.ts`); the error rate of unaffected routes stays within baseline + 0.1 percentage points.
3. Restore and check the invariants; queued jobs drain within the publishing queue alert threshold (ALR-03, p95 delay ≤ 5 min).

## D-5 Disaster recovery: RTO 4 h, RPO 1 h (NFR-DR-01)

Depends on the M10 work: the restore verification script `database/scripts/verify-restore.sh` and the infrastructure in `infra/`. Twice a year for shared cloud, quarterly for dedicated and sovereign deployments ([specification 23 §7](../../docs/spec/23-operations.md)).

1. Note the time T0 and the last committed transaction (for example the newest `events.outbox.occurred_at` and `compliance.audit_events` entry).
2. Declare the primary region lost. Restore the database into the secondary region from the daily full backup plus archived WAL (point in time as late as possible), the vault from its hourly snapshot, and object storage from its replica.
3. Run `database/scripts/verify-restore.sh` against the restored database: migrations at the expected version, row counts and checksums, audit hash chain verified.
4. Bring up core-api and workers against it; run the k6 smoke (`tests/load/README.md`) and the invariants.
5. Measure RTO = time from T0 until the API serves customers again (target ≤ 4 h) and RPO = T0 minus the time of the newest restored transaction (target ≤ 1 h). Record both in the DR test report.
6. Publishing after restore: jobs restored as `started` are taken again after the lease and reconciled; jobs completed after the restore point but before the loss may be repeated unless the platform's lookup finds them by idempotency key — check the platform simulator for duplicates and record any.

## D-6 Token expiration in a live environment (NFR-RL-06)

1. Connect a platform sandbox account, then revoke its token at the platform.
2. Queue a job for it. Expect: the job fails with `publishing.authorisation_invalid`, one platform call, no retry (automated in `publishing-faults.test.ts`).
3. Expected but not yet implemented (RELIABILITY GAP): an alert and an account health change within 5 minutes. Until fixed, measure how long until the next scheduled health check marks the account.
