# ADR-0036: Security and scale validation: a tenant-isolation suite generated from the schema, load and reliability tests, and the faults they found (M11)

[← ADR index](README.md)

| Field | Value |
|---|---|
| Status | Accepted (owner decision D-24, 2026-12-22; implemented in M11) |
| Date | 2026-12-22 |
| Reconciliation item | — |
| Deciders | THYRON owner (D-24), on THYRON engineering's proposal |

## Context

Milestone M11 ([12](../12-roadmap.md)) validates security and scale before launch, as [13 §4–§6](../13-acceptance-tests.md) requires. It covers four things: the tenant-isolation suite, load tests with k6, reliability under failure, and disaster recovery. Earlier milestones each tested their own tables and routes. Nothing yet proved that isolation holds for every table and every route together, or that the platform keeps its promises under load and when parts fail.

The work was built in parallel on two branches and merged after review. Every suite passes on the merged code.

## Decision

1. **The isolation suite is generated from the schema, not written by hand** (`database/tests/20_isolation_suite.sql`).
   - **It finds its subjects itself.** Every table with a tenant column must be under forced row-level security. Every table without one must be a listed platform catalogue, and each catalogue on the list has its reason recorded.
   - **What it checks for each table:**
     - another tenant's rows can't be read or written;
     - another workspace's rows can't be read or written, where workspaces apply;
     - no change can move a row into another tenant.
   - **Functions that run with their owner's rights** are listed, and none may be callable by everyone.
   - **Scale:** 71 tables, with 5,418 checks in all.
   - **New tables are covered automatically.** A table added later is tested, or the suite fails.
2. **The API is checked route by route** (`isolation.test.ts`, `security-acceptance.test.ts`, `route-guards.test.ts`).
   - Every customer route in the contract is called with another tenant's identifiers. Each call must be refused, and leak nothing.
   - Every route must declare the roles that may use it, matching the contract.
   - A route added to the contract without a mapping makes the test fail.
3. **Load tests use k6** (`tests/load/`).
   - **The scenarios:** a dashboard, a mixed API workload, and a burst of publishing.
   - **The pass marks** are the NFR targets ([20](../20-non-functional-requirements.md)).
   - **What CI does:** it checks that the scripts compile.
   - **Where capacity is measured:** against staging, not in CI. A capacity figure from a shared build machine would be misleading.
4. **Reliability is tested by injecting faults into real workers** (`tests/reliability/`, 20 tests, run in CI). The tests cover:
   - **Concurrency:** 500 jobs drained by 100 concurrent workers, each job started once and posted once.
   - **Failures and timeouts:**
     - a worker killed while holding a job;
     - a timeout after the platform had already posted;
     - repeated 5xx errors;
     - one platform's outage, which must not hold back the others;
     - a refused token.
   - **Duplicates:** identical requests arriving at the same moment.
   - **Events:** handed over and processed exactly once, using a reference relay and consumer written in the tests.
5. **A fault the tests find is fixed in a migration, and its test then runs.** Four faults were found and fixed:
   - **Cross-country package read** (migration 0025). A national administrator could read another country's whole configuration package, through a function that ran with its owner's rights. The API already blocked this route, so nothing leaked through it.
   - **Slow analytics** (migration 0026). Analytics per account and per content item scanned all of a workspace's metrics. At only 10 users, 95% of responses took up to 6–15 seconds, against NFR-PF-04. Indexes now serve these lookups.
   - **Concurrent receipts** (migration 0026). When two workers finished jobs for the same item at once, the record of a real post was rolled back.
   - **Retry waits** (migration 0026). Retries were meant to wait 1, 2, 4 and 8 minutes, but every retry waited 1 second.
6. **Faults not yet fixed stay in the suite as skipped tests**, each with its reason:
   - a fixed 15-minute publishing lease, with no heartbeat;
   - no token refresh, and no change to account health, when a platform refuses a token (NFR-RL-06);
   - no lease for AI tasks, so a task whose worker died stays executing;
   - no outbox relay, event consumers or dead-letter queue (NFR-PF-10, NFR-RL-05).

## Consequences

- **The release gate "Tenant isolation tests passed"** has automated evidence on every change.
- **The gate "1,000-account load test completed"** still needs a run against staging, once the staging environment exists.
- **The gate "Disaster recovery test passed"** needs the drills in `tests/reliability/DRILLS.md`: database failover, network interruption and a full restore against RTO 4 h and RPO 1 h. They run on real infrastructure. The restore check itself (`restore_check.sh`, ADR-0035) already runs in CI.
- **External penetration testing** is still to be commissioned. It can't be done by the team that built the system.
- **The four open faults in decision 6** must be fixed before launch, or accepted by the owner as known limits.

## Alternatives considered

- **A hand-written isolation test for each table.** Rejected: a new table would go untested without anyone noticing.
- **Load tests in CI.** Rejected for capacity figures, which a shared machine distorts. Kept for compiling the scripts.
- **Fixing the faults on the testing branches.** Rejected: test work and fixes are reviewed separately, and each fix comes with its own migration.

## References

- [`20_isolation_suite.sql`](../../../database/tests/20_isolation_suite.sql), [`0025_national_package_access.sql`](../../../database/migrations/0025_national_package_access.sql), [`0026_publishing_and_analytics_fixes.sql`](../../../database/migrations/0026_publishing_and_analytics_fixes.sql)
- [`tests/load/README.md`](../../../tests/load/README.md), [`tests/reliability/README.md`](../../../tests/reliability/README.md), [`tests/reliability/DRILLS.md`](../../../tests/reliability/DRILLS.md)
- [13 §4–§6](../13-acceptance-tests.md), [20](../20-non-functional-requirements.md), [23](../23-operations.md)
