# Reliability tests (M11)

Automated tests of the reliability acceptance criteria in [specification 13 §5 and §6](../../docs/spec/13-acceptance-tests.md) and the reliability requirements NFR-RL-01 to NFR-RL-06 in [specification 20 §5.2](../../docs/spec/20-non-functional-requirements.md), against PostgreSQL 16 and the real core-api code: the publishing worker (`services/core-api/src/publishing/runner.ts`), the AI worker (`services/core-api/src/ai/runner.ts`), the real `OAuthConnector` and the transactional outbox. The social platform is a fake HTTP server with injected faults (`support.ts`), on the same contract as the fake in `services/core-api/test/integration/publishing.test.ts`.

Criteria that need infrastructure (database failover, Redis recovery, network interruption, partial outage, the RTO/RPO drill) are a checklist in [DRILLS.md](DRILLS.md).

## Running

From the repository root, with a PostgreSQL superuser in the libpq variables (as for `database/tests/run.sh` and the core-api integration tests):

```sh
export PGHOST=localhost PGPORT=5432 PGUSER=postgres PGPASSWORD=postgres
export THYRON_API_TEST_DB=thyron_api_test_rel     # recreated by every test file; never a database you need
npx tsc -p tests/reliability/tsconfig.json        # type-check
npx jest -c tests/reliability/jest.config.js --runInBand
```

`--runInBand` is required: each file recreates the database named by `THYRON_API_TEST_DB` through the integration harness (`services/core-api/test/integration/harness.ts`). A run takes about 40 seconds locally. The tests open at most about 30 connections at a time.

The suite is a standalone jest project (its own `jest.config.js` and `tsconfig.json`), using the root's jest and ts-jest and importing the core-api harness and sources directly. It was chosen over a third project in `services/core-api/package.json` so that the core-api package, its `npm test` and its `npm run test:integration` are unchanged, and over a new workspace package so that `package.json` and `package-lock.json` are unchanged.

## What is tested

| File | Criterion | Tests |
|---|---|---|
| `queue-concurrency.test.ts` | §5 500 queued tasks, 100 publishing workers; queue recovery (NFR-RL-01) | 500 jobs, 100 concurrent `PublishingRunner`s over a 20-connection pool: each job started once, one platform call, one receipt, sent by one worker; 200 jobs acknowledged while 20 workers drain are all completed; a burst of one item to 200 accounts is recovered, with no duplicate, through the lease and reconciliation |
| `publishing-faults.test.ts` | §5 publication idempotency (NFR-RL-02); §6 worker termination, platform API outage (NFR-AV-07), token expiration (NFR-RL-06), failed scheduled publication | concurrent retries of one request make one job and one post; a connector timeout after the platform posted is reconciled, never re-sent, even with four workers; a worker killed while holding a claim (`pg_terminate_backend`) releases the job untouched; a worker that dies after the platform call is reclaimed after the 15-minute lease and reconciled to one post; repeated 503s are retried then failed with nothing posted; repeated 500s are never re-sent blindly and fail as unreconciled after a day; one platform's outage does not hold back another's jobs; a refused or missing token fails the job cleanly with no retry; a scheduled job waits for its time and its failure is reported in the job, the outbox, the failed-jobs listing and the analytics overview |
| `ai-worker.test.ts` | §6 worker termination for the AI queue | a task whose worker died mid-call is not run twice; 12 tasks claimed by 6 concurrent workers each run once |
| `events.test.ts` | §6 event replay, duplicate event handling (NFR-RL-04) | an event commits with its change and a refused change leaves none; two reference relays share the outbox and hand each event over once; triple delivery has one effect through `events.processed_events`; a replay has no effect; a duplicated publishing event cannot cause a second post |

`events.test.ts` first uses a reference relay and consumer written in the test, on the database's contract (`thyron_relay` grants, `events.processed_events`); its last test runs the production outbox relay (`services/core-api/src/events/relay.ts`, M18) and checks that every event the application wrote is delivered and marked published. Retries, back-off, dead letters and replay are tested in `services/core-api/test/integration/platform-operations.test.ts` and `database/tests/29_platform_operations.sql`.

## Reliability gaps

Each gap is a test that asserts the required behaviour, marked `it.skip` with a `RELIABILITY GAP:` comment that explains the cause and the expected fix. Each was confirmed to fail when unskipped. Unskip a test once its gap is fixed.

| Test | Gap |
|---|---|
| `queue-concurrency.test.ts` — jobs of one item for many accounts | Concurrent workers recording jobs of the same item race in `publishing.record_receipt`: the second `content.move_item(…, 'published')` fails, the recorded result of a post the platform made is rolled back, and the job waits out the 15-minute lease |
| `publishing-faults.test.ts` — lease within the scheduling target | The lease is a fixed 15 minutes with no heartbeat, beyond NFR-PF-07 (p95 60 s) |
| `publishing-faults.test.ts` — backoff 1, 2, 4, 8 minutes | `publishing.finish_attempt` uses `GREATEST(NULL, 1)` = 1, so without a Retry-After every retry waits 1 second |
| `publishing-faults.test.ts` — token refusal and account health | The worker neither refreshes the token nor records the account's health (NFR-RL-06) |
| `ai-worker.test.ts` — task left executing | No lease or sweeper for AI tasks: a task whose worker died stays `executing` for ever |
| `events.test.ts` — production delivery | No outbox relay, no consumers, no dead-letter (NFR-PF-10, NFR-RL-05) |
