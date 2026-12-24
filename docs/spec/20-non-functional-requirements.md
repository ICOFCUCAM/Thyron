# 20 — Non-functional requirements

[← Specification index](README.md)

| Field | Value |
|---|---|
| Document ID | THY-SPEC-20 |
| Version | 1.0 |
| Status | Draft for owner approval |
| Classification | Confidential — internal |
| Owner | THYRON product owner |
| Last updated | 2026-12-21 |

---

## 1. Purpose and conventions

This document sets the measurable quality requirements for THYRON: availability, performance, scale, reliability, security, privacy, accessibility, localisation, residency, observability, maintainability, portability and supportability. Functional behaviour is in documents 02–10; acceptance tests are in [13](13-acceptance-tests.md).

Each requirement has:

- **ID**: `NFR-<area>-<nn>`. IDs never change meaning; a retired requirement keeps its ID and is marked "Retired".
- **Statement**: what must be true.
- **Measure**: how it is quantified.
- **Target**: the value that must be met.
- **Verification**: how compliance is shown (test, monitoring, audit, review).

Source tags: (source A/B/C/D/E/F) where the requirement comes from the owner's material; "THYRON standard" where it is new.

Targets for dedicated, private and sovereign deployments may be varied by contract (source C), but never below the floor stated here without written approval recorded in the [decisions log](17-decisions-log.md).

---

## 2. Availability and service levels

### 2.1 Service availability by deployment model and edition

Availability is measured monthly at the public API gateway and web application, excluding announced maintenance windows (maximum 4 hours a month, announced at least 5 business days ahead, scheduled outside the customer's local business hours).

| ID | Statement | Measure | Target | Verification |
|---|---|---|---|---|
| NFR-AV-01 | The shared-cloud API is available to customers (source C) | Successful requests ÷ valid requests, monthly | ≥ 99.9% (≤ 43 min 49 s downtime a month) | Synthetic probes every 60 s from 3 regions; SLO dashboard |
| NFR-AV-02 | The dedicated-cloud (vendor-operated) API is available | As NFR-AV-01 | ≥ 99.95% (≤ 21 min 54 s a month) | As NFR-AV-01; monthly SLA report |
| NFR-AV-03 | National and Sovereign editions on vendor-operated infrastructure are available | As NFR-AV-01 | ≥ 99.95%; 99.99% available as a contracted option with active-active design | Monthly SLA report to customer |
| NFR-AV-04 | Customer-operated deployments ship with an architecture capable of the contracted target | Reference architecture review | Capable of ≥ 99.9% when deployed per THYRON reference design | Deployment acceptance review (THYRON standard) |
| NFR-AV-05 | The web application is available | Successful page loads of authenticated dashboard, monthly | ≥ 99.9% | Synthetic browser checks (Playwright) every 5 min |
| NFR-AV-06 | The publishing pipeline accepts and queues approved jobs during a partial outage | Jobs accepted while any single non-database component is down | 100% of approved jobs queued or explicitly rejected; none silently lost (source C, F) | Chaos test in staging each quarter |
| NFR-AV-07 | An outage of one social platform does not affect other platforms or other services (source A) | Error rate of other connectors during a simulated provider outage | No increase above baseline + 0.1 percentage points | Fault-injection test per release |

### 2.2 Edition service levels

| Edition (source E) | Availability | Support coverage | Maintenance window | Service credit basis (THYRON standard) |
|---|---|---|---|---|
| Agency | 99.9% | Business hours | Standard | 5% of monthly fee per 0.1% below target, capped at 25% |
| Enterprise | 99.9% (99.95% dedicated) | Extended hours, 24/7 for SEV1 | Agreed | As Agency, capped at 30% |
| Institutional | 99.95% | Extended hours, 24/7 for SEV1 | Agreed | Contractual |
| National | 99.95% (99.99% option) | 24/7 | Agreed, change-board approved | Contractual |
| Sovereign | Contractual, minimum 99.95% | 24/7, in-jurisdiction staff option | Customer-controlled | Contractual |

---

## 3. Performance

Latency is measured server-side at the API gateway, excluding client network time, under the reference load in section 4.1.

### 3.1 API latency by request class

| ID | API class | Examples | p50 | p95 | p99 | Verification |
|---|---|---|---|---|---|---|
| NFR-PF-01 | Interactive reads | `GET /content`, `GET /accounts`, `GET /publishing/jobs/:id` | ≤ 80 ms | ≤ 250 ms | ≤ 600 ms | k6 load test per release (source F); production SLO |
| NFR-PF-02 | Interactive writes | `POST /content`, `POST /content/:id/versions`, `POST /memberships` | ≤ 150 ms | ≤ 400 ms | ≤ 1,000 ms | As above |
| NFR-PF-03 | Search | Full-text search over content and monitoring events | ≤ 300 ms | ≤ 800 ms | ≤ 2,000 ms | As above |
| NFR-PF-04 | Analytics reads | `GET /analytics/overview`, `GET /analytics/accounts` (30-day range) | ≤ 400 ms | ≤ 1,500 ms | ≤ 3,000 ms | As above |
| NFR-PF-05 | Asynchronous submissions | `POST /publishing/jobs`, `POST /analytics/reports`, AI task creation | ≤ 150 ms to acknowledge (202) | ≤ 400 ms | ≤ 1,000 ms | As above |
| NFR-PF-06 | Authentication | OIDC token exchange and session refresh | ≤ 200 ms | ≤ 500 ms | ≤ 1,200 ms | As above |

### 3.2 Pipeline performance

| ID | Statement | Measure | Target | Verification |
|---|---|---|---|---|
| NFR-PF-07 | Scheduled publications start on time | Delay between `scheduled_at` and first platform API call | p95 ≤ 60 s; p99 ≤ 180 s, unless a platform rate limit applies | Queue latency metric; load test |
| NFR-PF-08 | Publishing throughput meets the source planning figure (source A) | Account-level publishing operations completed per day | ≥ 3,000 a day at 1,000 accounts; burst ≥ 300 in any 5-minute window, within platform limits | Load test with platform simulators |
| NFR-PF-09 | Queue latency for interactive AI tasks | Time from `QUEUED` to `EXECUTING` | p95 ≤ 10 s at 500 queued tasks (source C, F) | Queue metrics; load test |
| NFR-PF-10 | Event delivery between services | Time from outbox commit to consumer acknowledgement | p95 ≤ 2 s; p99 ≤ 10 s | Event lag metric |
| NFR-PF-11 | Dashboard first contentful paint | Time to first contentful paint, authenticated dashboard, 4G profile | ≤ 2.0 s p75 | Lighthouse CI per release |
| NFR-PF-12 | Monitoring ingestion freshness | Time from public item availability to searchable in THYRON | p95 ≤ 5 min for subscribed sources, subject to source API limits | Freshness metric per source |

---

## 4. Scalability

### 4.1 Reference load (sources C and F)

| Dimension | Launch target | Verification |
|---|---|---|
| Account records | 1,000 | Load test M11 |
| Concurrent dashboard users | 100 | Load test M11 |
| Concurrent queued worker tasks | 500 | Load test M11 |
| Concurrent publishing workers | 100 | Load test M11 |

### 4.2 Growth path to 10,000 accounts (THYRON standard)

| ID | Stage | Accounts | Dashboard users | Queued tasks | Architectural change required | Verification |
|---|---|---|---|---|---|---|
| NFR-SC-01 | Launch | 1,000 | 100 | 500 | None: modular monolith plus workers (source C, F) | Load test M11 |
| NFR-SC-02 | Growth 1 | 2,500 | 250 | 1,250 | Horizontal scaling of API and workers only | Load test before contract that exceeds 1,000 |
| NFR-SC-03 | Growth 2 | 5,000 | 500 | 2,500 | Read replicas for analytics; publishing service extracted to its own deployment | Load test; capacity review |
| NFR-SC-04 | Growth 3 | 10,000 | 1,000 | 5,000 | Partitioned audit and analytics tables; per-tenant queue sharding; dedicated OpenSearch cluster | Load test; architecture review |
| NFR-SC-05 | Linear cost | Infrastructure cost per connected account | Must not rise by more than 10% between stages | FinOps report per quarter |
| NFR-SC-06 | Tenant scale | Number of tenants per shared-cloud cluster | ≥ 500 tenants without per-tenant schema or database | Load test with synthetic tenants |
| NFR-SC-07 | National environments | Number of national environments per global control plane | ≥ 50 without code change (source D, F) | Configuration test with 50 synthetic countries |

---

## 5. Reliability and disaster recovery

### 5.1 RTO and RPO by deployment model

| ID | Deployment model | RTO | RPO | Backup frequency | Backup retention | Restore test cadence | Source |
|---|---|---|---|---|---|---|---|
| NFR-DR-01 | Shared cloud | 4 h | 1 h | Continuous WAL archiving; daily full | 35 days | Monthly sample restore; full DR test twice a year | Source C (RTO/RPO), THYRON standard (cadence) |
| NFR-DR-02 | Dedicated cloud | 2 h (contractual) | 15 min | Continuous WAL; daily full | 35 days, extendable | Quarterly | THYRON standard |
| NFR-DR-03 | Private (customer-operated) | Per customer design; reference design 4 h | Reference design 1 h | Reference design as NFR-DR-01 | Customer policy | Customer, with THYRON runbook | THYRON standard |
| NFR-DR-04 | Hybrid | Cloud plane 4 h; private plane per customer | Cloud plane 1 h | As each plane | As each plane | Quarterly joint test | THYRON standard |
| NFR-DR-05 | Sovereign | Contractual, reference 1 h with standby site | 5 min with synchronous standby option | Continuous | Contractual | Quarterly, witnessed by customer | THYRON standard |

### 5.2 Reliability requirements

| ID | Statement | Measure | Target | Verification |
|---|---|---|---|---|
| NFR-RL-01 | No acknowledged queue job is lost (source C, F) | Jobs acknowledged ÷ jobs completed or explicitly failed | 100% | Reliability tests: worker kill, Redis failover |
| NFR-RL-02 | No duplicate public publication from retries (source C, F) | Duplicate external posts per 10,000 jobs | 0 | Idempotency test with injected timeouts |
| NFR-RL-03 | Database failover is automatic | Time to promote standby | ≤ 60 s; zero committed transactions lost in synchronous mode | Quarterly failover drill |
| NFR-RL-04 | Events are delivered at least once and processed effectively once | Duplicate side effects after replay | 0 | Event replay test (source C) |
| NFR-RL-05 | Poison events do not block a stream | Messages moved to dead-letter after retry limit | Retry limit 5 with exponential back-off; dead-letter alert within 5 min (source F) | Test with malformed event |
| NFR-RL-06 | Token expiry does not cause silent failure | Jobs failing for expired tokens without alert | 0; alert and account health change within 5 min | Token expiry test |
| NFR-RL-07 | Backups are encrypted and restorable | Successful verified restores ÷ scheduled tests | 100%, with checksum verification | Restore test log (source C) |

---

## 6. Security

| ID | Statement | Measure | Target | Verification |
|---|---|---|---|---|
| NFR-SE-01 | All interactive users authenticate with MFA or passkeys (source A, F) | Share of interactive sessions with MFA | 100%; no exceptions for administrators | Identity provider report; S-002 |
| NFR-SE-02 | Tenant isolation holds at the database layer | Cross-tenant rows returned in isolation test suite | 0 (source C: 100% test cases passed) | Database test suite every build; S-001 |
| NFR-SE-03 | RLS cannot be bypassed by the application | Tenant-owned tables without FORCE RLS | 0; application roles are never table owners | Migration lint check every build |
| NFR-SE-04 | Secrets never appear in logs or AI prompts (source C, F) | Secret-pattern matches in log and prompt samples | 0 | Automated log scanning daily; S-006 |
| NFR-SE-05 | Critical and high vulnerabilities are fixed promptly | Time from disclosure to fix in production | Critical ≤ 72 h; High ≤ 14 days; Medium ≤ 60 days | Dependency and image scanning (source F); vulnerability register |
| NFR-SE-06 | Independent penetration testing | Tests per year and before launch | Before M12 and at least annually; after each major release | Pen test report (source F) |
| NFR-SE-07 | Audit records are tamper-evident | Hash-chain verification failures | 0; any break raises SEV2 within 15 min | Daily chain verification job; S-008 |
| NFR-SE-08 | Encryption in transit and at rest | Endpoints accepting TLS < 1.2; unencrypted data stores | 0 and 0; TLS 1.3 preferred | Configuration scan per release |
| NFR-SE-09 | Privileged access is time-bound | Standing production administrator accounts | 0; just-in-time access ≤ 4 h, approved and logged | Access review monthly |
| NFR-SE-10 | Session security | Idle timeout / absolute timeout | 30 min idle; 12 h absolute; 15 min idle for administrators | Configuration test |
| NFR-SE-11 | API rate limiting protects the platform | Requests per tenant per minute before throttling | Default 1,200 a minute per tenant, 120 a minute per user for writes; configurable per contract | Load test |
| NFR-SE-12 | AI kill switch | Time from activation to all agent execution stopped | ≤ 60 s platform-wide; ≤ 10 s per tenant (source C, F) | Drill each quarter |
| NFR-SE-13 | A revoked customer key makes protected data unreadable to everyone, THYRON staff included (M22) | Protected objects readable while the tenant's key is revoked; key operations without a second person | 0 and 0; readable again only after the customer restores the key and a restore is approved; unwrapped data keys cached ≤ `KEY_CACHE_TTL_SECONDS` | Integration test `keys-assurance.test.ts`; database test 49 |
| NFR-SE-14 | Control evidence is current (M22) | Mechanisms whose latest evidence is older than its `max_age_hours`, or never collected | 0 outside an explained gap; THY-MON-63 after 1 hour | Control evidence runner; alert THY-MON-63 |
| NFR-SE-15 | The key service of customer-managed keys answers (M22) | Minutes with `thyron_key_service_up` = 0 | Alert after 5 minutes (THY-MON-62, SEV2) | Key service health check every `KEY_SERVICE_HEALTH_INTERVAL_MS` |

---

## 7. Privacy

| ID | Statement | Measure | Target | Verification |
|---|---|---|---|---|
| NFR-PR-01 | Data minimisation by design (source A, E) | Personal-data fields without a documented purpose | 0 | Data inventory review per release ([22](22-data-governance.md)) |
| NFR-PR-02 | No profiling of individual voters and no psychological persuasion profiles (source A) | Features or fields that score or segment individual members of the public | 0 | Design review gate; quarterly audit |
| NFR-PR-03 | Data subject requests answered on time | Days from verified request to completion | ≤ 30 days (or shorter statutory period) | DSR workflow metrics |
| NFR-PR-04 | Retention enforced automatically | Records past retention and not under legal hold | 0 after the nightly purge job | Purge job report |
| NFR-PR-05 | Customer data not used to train general-purpose models (source E §10.4) | Training jobs using customer data without contractual permission | 0 | Provider contracts; AI gateway configuration audit |

---

## 8. Accessibility

| ID | Statement | Measure | Target | Verification |
|---|---|---|---|---|
| NFR-AC-01 | Web interfaces conform to WCAG 2.2 Level AA | Automated and manual audit findings at AA level | 0 open AA failures at release | axe-core in CI; manual audit before M12 and annually |
| NFR-AC-02 | Generated public content supports accessibility (source C) | Images published without alternative text; videos without captions | 0 for images; captions for 100% of videos where the platform supports them | Editorial checklist; publishing pre-flight check |
| NFR-AC-03 | Keyboard and screen-reader operation | Core journeys completable by keyboard only and with NVDA/VoiceOver | 100% of core journeys | Manual test per release |

---

## 9. Localisation and multilingual operation

| ID | Statement | Measure | Target | Verification |
|---|---|---|---|---|
| NFR-LC-01 | No user-visible string hard-coded in application logic (source D, F) | Strings outside translation catalogues | 0 | Lint rule in CI |
| NFR-LC-02 | Interface languages at launch | Complete catalogues | English (en-US, en-GB), French, Norwegian Bokmål; further languages via language packs without code change. For each launch country, the languages its counsel requires (for Uganda: English as `en-UG` and possibly Swahili, UG-7.3). Status 2026-12-23: the applications ship English, French and Arabic catalogues; Norwegian Bokmål and Swahili are not yet written | Catalogue completeness check |
| NFR-LC-03 | Right-to-left scripts supported | Arabic and Hebrew layouts render correctly | All core screens mirrored correctly | Visual regression tests in RTL |
| NFR-LC-04 | Content language tagged | Content versions without a BCP 47 language tag | 0 (F's `content.versions.language` is mandatory) | Database constraint |
| NFR-LC-05 | Time zones, dates, numbers and currency follow the national environment (source F) | Formatting defects in locale tests | 0 | Locale test suite |
| NFR-LC-06 | Unicode throughout | Data stores and APIs not UTF-8 | 0 | Configuration check |

---

## 10. Data residency

| ID | Statement | Measure | Target | Verification |
|---|---|---|---|---|
| NFR-DRS-01 | Storage, processing, backup and AI-processing locations are recorded per deployment (source C, E) | Deployments without a complete deployment registration | 0 | Commercial-system test C-009 |
| NFR-DRS-02 | Data stays in the registered region | Objects or rows found outside the registered region | 0 | Quarterly residency audit; cloud policy guardrails |
| NFR-DRS-03 | AI processing respects residency | AI requests routed to a provider region not permitted for the tenant | 0; requests blocked at the LLM Provider Gateway | Gateway policy test |
| NFR-DRS-04 | Hosting option within each launch country's permitted locations, starting with the first launch country chosen by the owner (currently Uganda, [D-32](17-decisions-log.md)); no country is a default. Source C asked for a US-hosted option for a US launch; that is one instance of this requirement | Availability of a deployment whose data, processing, backup and AI locations are all within the country's national configuration (for Uganda: an in-country location, or another location only if Ugandan counsel confirms it, UG-2.4 to UG-2.6) | Available before that country's national environment is activated | Deployment acceptance; the deployment contract's plan-time checks; `commercial.residency_violation` / `commercial.transfer_mechanism_required` |

---

## 11. Observability

| ID | Statement | Measure | Target | Verification |
|---|---|---|---|---|
| NFR-OB-01 | Every request is traceable end to end | Requests without a correlation ID across API, events and workers | 0 (source C, F) | Trace sampling audit |
| NFR-OB-02 | Telemetry standard | Services emitting OpenTelemetry traces, metrics and logs | 100% (source F) | Service onboarding checklist |
| NFR-OB-03 | SLO dashboards exist for every NFR with a numeric target | NFRs without a dashboard or report | 0 by M11 | Review |
| NFR-OB-04 | Log retention | Operational logs retained | 30 days hot, 1 year archived; audit events per [22](22-data-governance.md) | Configuration check |
| NFR-OB-05 | Alert quality | Pages that are not actionable | ≤ 10% per month | On-call review ([23](23-operations.md)) |

---

## 12. Maintainability

| ID | Statement | Measure | Target | Verification |
|---|---|---|---|---|
| NFR-MT-01 | Automated test coverage | Line coverage for domain modules | ≥ 80%; 100% of permission and isolation rules have tests | CI report |
| NFR-MT-02 | Every database change is a versioned migration (source C) | Manual production schema changes | 0 | Drift detection job |
| NFR-MT-03 | API contracts documented before implementation (source C) | Endpoints in production without OpenAPI definition | 0 | Contract test in CI |
| NFR-MT-04 | Every release has a rollback procedure (source C) | Releases without tested rollback | 0 | Release checklist |
| NFR-MT-05 | Architecture decisions recorded | Significant decisions without an ADR | 0 | Review |
| NFR-MT-06 | Supported dependency versions | Runtime components past vendor end of life | 0 | Quarterly dependency review |
| NFR-MT-07 | Build reproducibility | Builds without software bill of materials (SBOM) | 0; signed images | Supply-chain check (source C) |

---

## 13. Portability and exit

| ID | Statement | Measure | Target | Verification |
|---|---|---|---|---|
| NFR-PO-01 | Customer data is exportable (source C, E) | Data categories not covered by export | 0 | C-010 |
| NFR-PO-02 | Export formats | Format per data category | Structured records: JSON Lines and CSV; documents and media: original files with SHA-256 manifest; audit events: JSON Lines with hash chain; evidence: original files plus chain-of-custody record | Export test |
| NFR-PO-03 | Export timeline on termination | Days from request to complete export | ≤ 30 days; ≤ 10 business days for workspaces under 1 TB | Exit test per release |
| NFR-PO-04 | Deletion after exit | Days from export confirmation to deletion, outside legal hold | ≤ 30 days for live data; backups expire within the backup retention period | Deletion certificate |
| NFR-PO-05 | Infrastructure portability | Deployment on at least two cloud providers and on-premises Kubernetes | Supported from M10 (source C, F) | Deployment test per model |
| NFR-PO-06 | AI provider portability (source F principle 8) | Core features failing when the primary AI provider is replaced | 0 core features; quality regression measured | Provider switch test per major release |

---

## 14. Supportability

Support tiers align with the managed-services catalogue in source E §8.

| ID | Tier | Coverage | SEV1 response | SEV2 response | SEV3 response | SEV4 response | Update interval SEV1 |
|---|---|---|---|---|---|---|---|
| NFR-SU-01 | Standard (included in licence) | Business hours, Mon–Fri, customer time zone | 1 h (24/7 for platform outage) | 4 business h | 1 business day | 3 business days | Every 1 h |
| NFR-SU-02 | Extended-hours support (E §8) | 07:00–22:00 customer time, 7 days | 30 min | 2 h | 8 h | 2 business days | Every 30 min |
| NFR-SU-03 | 24/7 platform operations (E §8) | 24/7/365 | 15 min | 1 h | 4 h | 1 business day | Every 30 min |
| NFR-SU-04 | National managed operations (E §8) | 24/7/365, named team, optional in-jurisdiction staff | 15 min | 30 min | 2 h | 1 business day | Every 15 min |

Severity definitions are in [23](23-operations.md), section 5.

| ID | Statement | Measure | Target | Verification |
|---|---|---|---|---|
| NFR-SU-05 | Response times met | Tickets meeting response target, monthly | ≥ 95% | Support report |
| NFR-SU-06 | No unlimited service promises (source E §8) | Contracts promising unlimited analysis, investigations or human support | 0 | Commercial approval checklist |
| NFR-SU-07 | Support response and update timers are measured per ticket (M22) | Tickets with a response timer from the edition's approved level; breaches recorded | 100% of tickets; placeholders internal only | `database/tests/54_support_tickets.sql`; monthly service-level report |
| NFR-SU-08 | Customers can see service status without signing in (M22) | Public status page with automated health and published incidents, en/fr/ar | Available when hosting is configured | `apps/status` tests; staff console, Status page |

### M22 verification notes

- NFR-AV-05: the synthetic journeys (`tests/e2e/synthetic/journeys.mjs`) measure it as SLO `synthetic-journeys` (0.999 over 30 days, `infra/monitoring/rules/slos.yaml`); the scheduled workflow runs every 15 minutes, not every 5, to stay within hosted-runner limits; a deployment that needs 5 minutes runs the same script from its own scheduler.
- Restore and failover are tested on a schedule (spec 23 §11): restore tests daily into a scratch database; chaos tests in staging only (pod loss on working days, node and zone loss weekly, a database failover monthly).

---

## 15. Performance and scale as built (M22)

Added with milestone M22 workstream C (review items 216–220 and 226). The targets of sections 3 and 4 are unchanged; this section records how they are enforced and measured, and the switches that a national environment sets. Every switch below is off, or zero, unless the environment's configuration says otherwise; none has a default country.

### 15.1 Web performance budgets

| ID | Statement | Measure | Target | Verification |
|---|---|---|---|---|
| NFR-PF-13 | The web applications load only what the first screen needs | Gzip size of the entry script with its static imports, the initial style sheets, and the largest screen chunk, per application | Within `tools/perf/budgets.json` (client portal 300 / 15 / 50 kB, agency portal 190 / 15 / 25, global administration 240 / 15 / 50, partner portal 130 / 14 / 25) | `tools/perf/check-bundles.mjs` in the web workflow; fails the build |
| NFR-PF-14 | The first page of each application paints in under a second and a half on a good mobile connection | First contentful paint and readiness of the sign-in page, cold and warm cache, median of 3, Chromium throttled to 9 / 3 Mbit/s, 60 ms, CPU 4× | Within `tools/perf/budgets.json` (cold first paint 1,200–1,500 ms by application; warm 1,000 ms) | `tools/perf/page-timing.mjs` in the web workflow, on the built applications served by the production web server image |
| NFR-PF-15 | Hashed assets are cached for a year; nothing else is | `Cache-Control` of `/assets/*` answers and of everything else | `public, max-age=31536000, immutable` for 200, 206 and 304 answers of hashed assets and `no-store` for any other answer under `/assets/` (a missing chunk is never cached); `no-cache` (revalidate) for `index.html`, the manifest and the service worker; `no-store` for `config.json`; pre-compressed (`gzip_static`) with `Vary: Accept-Encoding` | `infra/web/test_web_server.py` |

How: route-level code splitting (`lazyScreen` in `packages/ui`, one chunk per screen in each application's `src/app/screens.ts`), prefetch of the likely next screen when a link is hovered, focused or touched (skipped when the browser asks to save data), charts in their screens' chunks and the world map as its own chunk. The partner portal has a single screen and is not split. Measured on 2026-12-24 (median of 5, throttled as above, sign-in page): entry script client portal 413.2 → 290.9 kB gzip, agency portal 201.2 → 179.5, global administration 296.8 → 232.0; bytes of a cold visit client portal 626 → 469 kB; cold first paint client portal 1,140 → 1,040 ms, agency portal 968 → 880, global administration 964 → 876, but the unchanged partner portal also moved by 100 ms (896 → 796), so these timing gains are within run-to-run noise; every application paints its first page in about 1.0 s cold and 0.35 s warm under this throttling on an idle machine (1.0–1.45 s cold and 0.35–0.65 s warm in later runs on the same, busier machine; the budgets leave little headroom for a slow CI runner) (screenshot `docs/audit/2026-12-24/m22/c-page-speed-before-after.png`). The largest remaining cost is the message catalogues of all three languages in the entry script (about 40% of the client portal's); loading only the active language is the next step. Signed-in screens are measured by the page-speed beacon (15.2), not in CI.

### 15.2 Real-user page speed by country

THYRON's own beacon, no third party. Off by default; a national environment switches it on with `RUM_ENABLED=true` (core-api) and `THYRON_RUM_ENABLED=true` (web image, which writes `"rum": true` into `config.json`). Both are needed.

- **Collected, per page load or route change:** the application (one of the four), whether it was a full load or a route change, the route pattern of the application's own table (never the address, its parameters or identifiers), and the timings: time to first byte, first contentful paint, largest contentful paint, load, interaction to next paint and layout shift. The country is the two-letter code that the edge puts in the header named by `RUM_COUNTRY_HEADER`; without that header the country is `unknown`. `RUM_COUNTRIES`, when set, keeps only those countries' beacons.
- **Not collected:** no cookie, no token, no identifier of the person, the device, the tenant or the session; no IP address (the beacon's access log records the path and status only); no page address. Nothing is stored: each beacon adds to Prometheus histograms (`thyron_rum_timing_seconds`, `thyron_rum_layout_shift`, `thyron_rum_beacons_total`) by application, country, timing and navigation kind.
- **Refused:** a browser with Do Not Track or Global Privacy Control set sends nothing, and the API drops such a beacon if one arrives; beacons from an origin not in `WEB_ALLOWED_ORIGINS`, over 2 kB, or above `RUM_MAX_BEACONS_PER_SECOND` are dropped and counted by reason. At most 30 route-change beacons per page load.
- **Seen in:** the Grafana dashboard `infra/monitoring/dashboards/speed.json`; alert THY-MON-64 when the 75th percentile of first contentful paint is above NFR-PF-11's 2 seconds for an application in a country.

### 15.3 Read replicas and cached aggregates

- `DATABASE_READ_URL` (optional) gives core-api a pool on a read replica for read-only aggregates (analytics overview, observation summary). Each read runs in the same tenant and workspace context as on the writer (forced row-level security on the replica). When the replica cannot be reached or lags more than `READ_REPLICA_MAX_LAG_SECONDS`, the read goes to the writer. Infrastructure: `read_replicas` of the AWS PostgreSQL module, 0 by default.
- `DASHBOARD_CACHE_TTL_SECONDS` (0 = off, at most 300) keeps those aggregates in the process for a few seconds. The key is the tenant, workspace, scope, roles and person of the request, and the query's parameters, so an answer is never served to another tenant, workspace or role; entitlements and permissions are checked on every request before the cache. The base Kubernetes configuration sets 15 seconds.
- Measured locally (15.6): with 600,000 observations, 600 dashboard views a minute were answered from the cache 99% of the time.

### 15.4 Search at national volume

Migration 0063: the full-text match now reaches the GIN index under row-level security (it did not: see the migration's header); the search API is unchanged. Database test 51 checks the plan and that the results equal M21's on 40,000 documents.

Planned, not built: **retention-aware partitioning** of `intelligence.observations` and `intelligence.search_documents` by month of `observed_at` / `occurred_at`, so that the end of a retention period drops a partition instead of deleting rows, and date-bounded searches read only their months. It is needed before an environment holds about 50 million observations, or when retention deletion takes longer than its window. Steps: new partitioned tables with the same columns, policies and triggers; copy in batches; switch names in one transaction; then `retention_until` decides which partitions to drop. Primary keys must include the partition column, which changes the `(kind, object_id)` key of search documents; that is the design decision to take first.

Measured locally (15.6): a single common word that matches 10% of 600,000 documents takes about 0.3 s, because every match is ranked; rarer words and phrases take 10–150 ms. Ranking only the newest matches of very common words is the next step if a national run shows it.

### 15.5 Message broker

The outbox relay delivers each event in-process (unchanged) and, with `EVENT_BROKER=nats`, also publishes it to NATS JetStream (`NATS_URL`, `tls://` in production; stream `NATS_STREAM`; subject `NATS_SUBJECT_PREFIX.<event type>`). Delivery is at least once; the effect is exactly once because JetStream drops a repeated event id within `NATS_DUPLICATE_WINDOW_SECONDS` and consumers are idempotent on the event id. When the broker does not acknowledge, the relay retries and finally dead-letters the event, as for any subscriber. The Kubernetes component `infra/k8s/components/nats-jetstream` (three nodes) is not in any overlay by default. Only NATS is built; a Kafka adapter is not. Alert THY-MON-65 watches the lag from commit to acknowledgement against NFR-PF-10.

### 15.6 National-scale load tests

`tests/load/national.js` (k6) runs, at the same time, sign-in session reads, dashboards, search, live streams, co-editing and publishing submissions at the arrival rates of one national environment's profile (`tests/load/national/profiles/<code>.json`, copied from `TEMPLATE.json`; a profile with a missing value is refused; there is no default country). `tests/load/national-seed.ts` adds the profile's observations (per day × retention days) and the co-editors' drafts. `tests/load/national/gate.py` decides launch readiness from the run's result and the filled-in report (`REPORT-TEMPLATE.md`): projected volume (scale 1 or more), the profile's steady duration, every threshold, at most 0.1% errors, every scenario, no placeholder left. A reduced run never passes the gate. The reduced local run of 2026-12-24 is recorded in `tests/load/README.md`.
