# 23 — Operations

[← Specification index](README.md)

| Field | Value |
|---|---|
| Document ID | THY-SPEC-23 |
| Version | 1.0 |
| Status | Draft for owner approval |
| Classification | Confidential — internal |
| Owner | THYRON product owner |
| Last updated | 2026-12-21 |

---

## 1. Environments

Separate development, staging and production environments are required (source C). THYRON standard adds the following detail.

| Environment | Purpose | Data | Access | Deployed by |
|---|---|---|---|---|
| Local | Developer workstation | Synthetic seeds only | Developer | Developer |
| Development (shared) | Integration of merged work | Synthetic | Engineering | CI on every merge to main |
| Staging | Release candidate testing, load, chaos and DR tests | Synthetic or anonymised; never production credentials (source C rule 7) | Engineering, QA | CI on release tag |
| Production — shared cloud | Multi-tenant SaaS | Customer | Just-in-time only | Release pipeline after change approval |
| Production — dedicated | One customer per environment | Customer | Just-in-time only | Release pipeline, scheduled with customer |
| Production — private | Customer-operated | Customer | Customer staff; THYRON only on invitation | Customer, using THYRON release packages |
| Production — hybrid | Cloud plane by THYRON, private plane by customer | Split per deployment registration | As each plane | Coordinated release |
| Production — sovereign | In-jurisdiction | Customer | In-jurisdiction cleared staff if contracted | Customer change board |

Platform sandbox accounts (test pages and channels) are used for connector testing in staging; real customer accounts are never connected outside production.

---

## 2. Release management

| Topic | Standard |
|---|---|
| Versioning | Semantic versioning `MAJOR.MINOR.PATCH` for the platform; API versioned by path (`/api/v1`); event schemas versioned per event |
| Release cadence | Shared cloud: weekly minor/patch releases; security patches as needed. Dedicated, private, sovereign: monthly or customer-scheduled |
| Change classes | **Standard** (pre-approved, low risk, e.g. patch); **Normal** (change approval by engineering lead and product owner); **Emergency** (security or SEV1 fix, approved by on-call lead, reviewed within 2 business days) |
| Change approval | Normal changes need: passing CI, migration review, security review if touching identity, RLS, vault or AI tools, rollback plan (source C rule 9) |
| Deployment method | Blue-green or rolling deployments (source C); database migrations are backward compatible for one release (expand–contract) |
| Feature flags | Per tenant, linked to module entitlements; new risky behaviour ships dark first |
| Rollback | Application: redeploy previous image within 15 min. Database: forward-fix preferred; down-migrations tested for every release; point-in-time restore as last resort |
| Release notes | Published to customers 5 business days before minor releases on dedicated deployments; same day for shared cloud |
| Freeze periods | Customer-declared freeze windows (for example election periods or national events) block non-emergency changes for that customer's environments |
| Image supply chain (M15) | Release images are built by `.github/workflows/release-images.yml` from a version tag: base images pinned by digest, a second build must give the same digest, an SPDX SBOM and SLSA v1 provenance per image, cosign signatures and attestations with a key in a key management service. The image attestation is signed offline at the key ceremony with the `image` key before the bundle is built. A release without signed images is not complete. Not yet run on GitHub Actions; Wankong Inc holds the signing keys (D-37), and its named key holders and the HSM are still to be chosen (`packages/release-tools/KEY-CEREMONY.md`) |
| Independent testing (M15) | External penetration tests before launch, at least every 12 months and for each major release ([programme](../certification/penetration-testing.md)). Findings are fixed within NFR-SE-05's times (critical 72 h, high 14 days, medium 60 days) and retested within 30 days; release gate G-03 blocks a release while a critical or high finding is past its SLA or no test is recent enough. No test has been run yet |

---

## 3. Monitoring and alerting

### 3.1 Golden signals

Every service reports latency, traffic, errors and saturation through OpenTelemetry to Prometheus and Grafana (source F).

### 3.2 Key alerts

| Alert ID | Condition | Severity | Routed to |
|---|---|---|---|
| ALR-01 | API availability below 99.9% over rolling 1 h | SEV2 (SEV1 if < 95%) | On-call engineer |
| ALR-02 | p95 interactive latency > 2× target for 10 min | SEV3 | On-call engineer |
| ALR-03 | Publishing queue delay p95 > 5 min | SEV2 | On-call engineer |
| ALR-04 | Dead-letter queue receives any message | SEV3 | Owning team |
| ALR-05 | Audit hash-chain verification failure | SEV2 | Security on-call |
| ALR-06 | Any query error "row-level security" in production logs above baseline | SEV2 | Security on-call |
| ALR-07 | Secret pattern detected in logs | SEV2 | Security on-call |
| ALR-08 | Publishing volume per tenant > 3× 30-day average within 1 h | SEV2 | Security on-call and compliance |
| ALR-09 | Intelligence collection volume above authorisation threshold (21 THR-083) | SEV2 | Compliance |
| ALR-10 | Platform connector error rate > 5% for 15 min | SEV3 | Integration team |
| ALR-11 | Token expiry within 7 days for active accounts | Notice | Customer and agency operator |
| ALR-12 | Database replication lag > 30 s | SEV2 | On-call engineer |
| ALR-13 | Backup job failed | SEV2 | On-call engineer |
| ALR-14 | Certificate expiry within 14 days | SEV3 | Platform team |
| ALR-15 | AI spend per tenant > 90% of budget | Notice | Customer administrator |

Alerts added with the multi-region control plane and queue-based autoscaling (M15; rule file `infra/monitoring/rules/regions.yaml`, runbooks in `docs/runbooks`):

| Alert ID | Condition | Severity | Routed to |
|---|---|---|---|
| THY-MON-22 | The global control plane runs in fewer regions than it lists, for 5 min | SEV2 | On-call engineer |
| THY-MON-23 | A data plane's database holds tenants homed in another region or on another deployment, for 15 min | SEV2 | Compliance; security on-call informed |
| THY-MON-24 | Customer requests refused because they reached a plane that is not the tenant's home (or the control plane), in the last 15 min | SEV3 | On-call engineer |
| THY-MON-25 | Queue depths not read for more than 2 min, or workers at their maximum while a queue holds more than twice their number, for 15 min | SEV3 | On-call engineer |
| THY-MON-26 | Partner certifications expiring within the notice period, or past their date and not yet expired, for 1 h (M16) | Notice | Commercial administration |
| THY-MON-27 | Live partner support arrangements without the certified cover they need, for 15 min (M16) | SEV3 | Commercial administration |
| THY-MON-29 | An origin of the edge (a control-plane region or a data plane) fails its `/health/ready` check from every probe location, for 5 min (M16) | SEV2 | On-call engineer |
| THY-MON-30 | The global control plane's databases report no writer, or more than one, for 2 min (M16) | SEV2 | On-call engineer |
| THY-MON-31 | The External metrics API (Prometheus adapter) is unavailable, so workers scale on CPU and memory only, for 10 min (M16) | SEV3 | On-call engineer |
| THY-MON-34 | More than half of a collector type's runs in a national environment failed in the last hour, at least three, for 30 min (M17) | SEV3 | Integration engineering |
| THY-MON-35 | A public-information collector was refused (robots.txt, terms, egress policy, limits or the source itself) in the last hour (M17) | Notice | Compliance |

Alerts added with performance and scale (M22; rule file `infra/monitoring/rules/performance-scale.yaml`, runbooks `docs/runbooks/page-load-above-budget.md` and `docs/runbooks/broker-publish-lag.md`):

| Alert ID | Condition | Severity | Routed to |
|---|---|---|---|
| THY-MON-64 | Real browsers report the 75th percentile of first contentful paint of an application in a country above 2 s (NFR-PF-11) over 30 min, with at least 50 page loads, for 30 min; only where page-speed measurement is switched on | Notice | On-call engineer (web engineering informed) |
| THY-MON-65 | The message broker's 95th percentile lag from outbox commit to acknowledgement is over 10 s, or more than 10 publishes failed in 10 min, for 10 min; only where a broker is switched on | SEV3 | On-call engineer |

Alerts added with customer success and commercial (M22 workstream E; rule file `infra/monitoring/rules/customer-success.yaml`, runbooks in `docs/runbooks`):

| Alert ID | Condition | Severity | Routed to |
|---|---|---|---|
| THY-MON-68 | An invoice could not be generated in the last hour: no approved country configuration, a currency it does not allow, or an unexpected failure (`thyron_invoice_generation_failures_total`) | SEV3 | Commercial administration |
| THY-MON-69 | A training sandbox reset failed with a server error in the last hour (`thyron_sandbox_reset_failures_total`) | SEV3 | On-call engineer |

---

## 4. On-call

| Rota | Coverage | Size | Escalation |
|---|---|---|---|
| Platform on-call | 24/7 | Primary and secondary, weekly rotation, minimum 6 engineers in rota | Engineering lead → CTO |
| Security on-call | 24/7 | Primary, weekly rotation | Security lead → CISO |
| Compliance duty | Business hours, 24/7 for SEV1 misuse | Named officer | Compliance lead → legal counsel |

Pages must be acknowledged within 5 minutes (SEV1) or 15 minutes (SEV2). Alert quality target: ≤ 10% non-actionable pages (NFR-OB-05).

---

## 5. Incident management

### 5.1 Severity definitions

| Severity | Definition | Examples | Response (24/7 tiers) | Customer update interval |
|---|---|---|---|---|
| SEV1 | Critical: platform or core function unavailable for many customers; confirmed security breach; unauthorised publication | API down; cross-tenant data exposure; compromised account publishing | 15 min | Every 30 min |
| SEV2 | Major: a core function degraded, or a single large customer down; suspected security incident | Publishing delayed > 30 min; audit chain break | 1 h | Every 2 h |
| SEV3 | Minor: non-core function impaired, workaround exists | One connector failing; report generation slow | 4 h | Daily |
| SEV4 | Low: cosmetic or question | UI defect | 1 business day | On resolution |

Response times per support tier are in [20, section 14](20-non-functional-requirements.md#14-supportability).

### 5.2 Roles

| Role | Responsibility |
|---|---|
| Incident commander | Owns the incident, decisions and timeline |
| Technical lead | Diagnosis and fix |
| Communications lead | Customer and status-page updates |
| Security lead | Joins every security incident; evidence preservation |
| Compliance officer | Joins misuse and data-protection incidents; regulator notification assessment |
| Scribe | Timeline in the incident record |

### 5.3 Customer and regulator notification

- Customers affected by SEV1 or SEV2 are notified within 1 hour of declaration.
- Personal-data breaches: THYRON as processor notifies the customer without undue delay and within 24 hours of confirmation, so the customer can meet its own statutory deadlines (for example 72 hours under GDPR); as controller THYRON notifies the regulator itself.
- Notification content: what happened, data and accounts affected, actions taken, actions required by the customer, next update time.

### 5.4 Post-incident review

Required for every SEV1 and SEV2, within 5 business days: timeline, root cause, contributing factors, what went well, actions with owners and due dates. Blameless format. Customer-facing summary for SEV1 within 10 business days.

---

## 6. Security incident and account-compromise runbook

Based on source A §7 F (account compromise procedures, emergency publication suspension, token revocation, incident investigation, client notification, evidence preservation).

| Step | Action | Who | Target time |
|---|---|---|---|
| 1 | Declare incident (SEV1 if unauthorised publication) | Anyone; on-call confirms | Immediately |
| 2 | **Emergency publication suspension**: set the tenant (or affected accounts) to `publishing_suspended`; queued jobs held, not deleted | On-call or customer administrator | ≤ 10 min |
| 3 | **Token revocation**: revoke affected platform authorisations in the vault and at the platform; mark accounts `revoked` | On-call | ≤ 15 min |
| 4 | Contain identity: force sign-out, disable compromised users, rotate service credentials if implicated | Security lead | ≤ 30 min |
| 5 | **Evidence preservation**: snapshot relevant audit events, logs and job records; verify audit hash chain; record custody | Security lead | ≤ 1 h, before any clean-up |
| 6 | Withdraw unauthorised posts where the platform supports it (source A layer 5) | Customer with on-call support | ≤ 1 h |
| 7 | **Client notification** per 5.3 | Communications lead | ≤ 1 h |
| 8 | Investigate root cause | Technical and security leads | Ongoing |
| 9 | Restore: reconnect accounts with fresh authorisation and ownership re-verification; lift suspension with customer approval | Customer and on-call | After containment |
| 10 | Post-incident review | Incident commander | ≤ 5 business days |

AI kill switch: on-call can stop all agent execution platform-wide (≤ 60 s) or per tenant (≤ 10 s) (NFR-SE-12). Misuse kill switch: compliance can suspend a tenant's publishing, AI or intelligence modules (21 §7).

---

## 7. Backup and disaster recovery

| Item | Procedure | Cadence |
|---|---|---|
| Database backup | Continuous WAL archiving plus daily full backup, encrypted, copied to a second region (shared cloud) | Continuous / daily |
| Object storage | Versioning and cross-region replication; object lock for Legal-evidential objects | Continuous |
| Event streams | JetStream replicated across 3 nodes; streams are rebuildable from the outbox | Continuous |
| Vault | Encrypted snapshots, separate keys | Hourly |
| Sample restore | Restore one tenant's data to an isolated environment and verify checksums | Monthly |
| Full DR test | Fail over shared cloud to secondary region; measure RTO/RPO against NFR-DR-01 | Twice a year |
| Control-plane region loss test (M15) | Take one control-plane region out; check the edge stops sending staff there and the others keep serving them, promote the replica of a healthy region with `infra/tools/control_plane_failover.py` if the writer was there (M16), check exactly one writer remains (THY-MON-30), and rebuild the region's database as a replica before it returns to the edge (runbook `control-plane-region-down.md`) | Twice a year |
| Dedicated and sovereign DR test | As contracted; minimum quarterly, customer may witness | Quarterly |
| DR test report | Results, measured RTO/RPO, issues and actions | After each test |

---

## 8. Capacity management

- Monthly capacity review against the scale stages in [20, section 4](20-non-functional-requirements.md#4-scalability).
- Headroom rule: keep at least 40% spare capacity on API, workers and database at peak.
- Scale triggers: CPU > 70% sustained 15 min, queue depth > 2× worker count, database connections > 70% of pool.
- As built (M15): the worker autoscaler acts on the queue-depth trigger itself, per queue (publishing, AI tasks, takedowns, monitoring collection, data exports), and on CPU (70%) and memory (80%). It runs 2 to 20 workers, adds up to 4 (or doubles) a minute, and removes one every 2 minutes only after 10 minutes below target; a worker being removed takes no new work and finishes the job in hand (up to 150 s). THY-MON-25 fires when it cannot keep up. Raising the maximum needs a check of the database's connection budget.
- Before signing a contract that would exceed the current stage (for example more than 1,000 accounts), run the next stage's load test.
- Platform API quotas tracked per connector; quota increase requests raised 60 days before forecast need.

### 8.1 Performance and scale switches (M22)

Each is set per national environment, in its configuration; none is on by default and none has a default country. Details and the data collected: [20, section 15](20-non-functional-requirements.md#15-performance-and-scale-as-built-m22).

| Switch | Where | Default | What it does | Decide |
|---|---|---|---|---|
| `RUM_ENABLED`, `THYRON_RUM_ENABLED` | core-api; web image | off | Page-speed beacons from THYRON's applications into Prometheus histograms by application and country; no cookie, no personal data; Do Not Track and Global Privacy Control respected | Owner, per environment (privacy notice updated first) |
| `RUM_COUNTRY_HEADER`, `RUM_COUNTRIES` | core-api | none (country `unknown`) | The edge's country header, and the countries counted | Operations, with the edge provider of the environment |
| `DATABASE_READ_URL`, `READ_REPLICA_MAX_LAG_SECONDS` | core-api; `read_replicas` in the AWS PostgreSQL module | no replica (0) | Read-only aggregates on a replica, back to the writer when it is down or late | Capacity review (NFR-SC-03) |
| `DASHBOARD_CACHE_TTL_SECONDS` | core-api | 0 in code; 15 s in the base Kubernetes configuration | Per-tenant, per-role cache of dashboard aggregates | Operations; at most 300 s |
| `EVENT_BROKER=nats`, `NATS_*` | core-api; component `infra/k8s/components/nats-jetstream` | `none` (in-process) | Outbox events published to NATS JetStream as well, de-duplicated by event id | Owner (broker choice), then operations |

Before a national environment launches, run the national-scale load test with its profile at scale 1 on staging, fill in `tests/load/national/REPORT-TEMPLATE.md`, and keep the gate's verdict (`tests/load/national/gate.py`) with the release's evidence. The web workflow fails a change that breaks the bundle-size or page-timing budgets of `tools/perf/budgets.json`; raise a budget only with a measurement and the reason.

---

## 9. Managed-services operating model

Aligned with the managed-services catalogue in source E §8. Staffing figures are planning guidance for pricing, not contractual commitments.

| Service (source E §8) | Coverage | Indicative staffing (THYRON standard) | Scope boundary |
|---|---|---|---|
| Technical platform operations | Business hours | 1–2 FTE shared across customers | Platform health, releases, configuration |
| Extended-hours support | 07:00–22:00, 7 days | 3–4 FTE rota | Support tickets, account health |
| 24/7 platform operations | 24/7 | 6–8 FTE rota (minimum for 24/7 cover) | As above, continuous |
| Public-source intelligence operations | Agreed hours | 2–6 analysts plus 1 team lead | Lawful sources, defined purposes, authorisation and audit (source E §8) |
| Digital incident management support | Agreed hours, on-call option | 2–4 incident specialists | Coordination support; customer retains decisions |
| National managed operations | 24/7, named team | 10–40 FTE depending on scope | Contracted scope only; no unlimited analysis or investigations (source E §8) |

Managed services are separately contracted, with clear responsibility for content, account ownership, approvals and publishing (source C). THYRON staff acting for a customer use the customer's workspace with their own named accounts; every action is attributed to them in the audit trail.

---

### 9.1 Customer success operations (M22)

Commercial administration runs the guided pilot (criteria measured from product data, the pilot review report), reads
each customer's health score and the renewal and expansion insights, and prepares quarterly business reviews from the
customer's own records; each read of a customer's figures is in the staff audit trail. Customers train in their own
training sandbox (example data only; never published, metered or billed) and in the academy. Invoices are issued only
under a country's approved invoicing configuration, approved by a second person on the word of counsel and an
accountant; a failure to issue one raises THY-MON-68.


## 10. RACI

R = responsible, A = accountable, C = consulted, I = informed.

| Activity | Product owner | Engineering lead | Platform on-call | Security lead | Compliance officer | Customer administrator | Account manager |
|---|---|---|---|---|---|---|---|
| Release approval (normal change) | A | R | I | C | I | I | I |
| Emergency change | I | A | R | C | I | I | I |
| SEV1 incident | I | A | R | C | C | I | C |
| Security incident | I | C | R | A | C | I | I |
| Account-compromise response | I | C | R | A | I | R | C |
| Emergency publication suspension | I | I | R | A | C | R | I |
| Misuse investigation and tenant suspension | C | I | I | C | A/R | I | C |
| Customer notification | C | C | I | C | C | I | A/R |
| DR test | I | A | R | C | I | I | I |
| Data subject request (processor role) | I | I | I | I | C | A/R | I |
| Customer exit and data export | C | R | I | C | C | C | A |
| Legal authorisation review for intelligence modules | C | I | I | C | A/R | R | I |
| Capacity review | C | A/R | C | I | I | I | I |

---

## 11. Reliability operations (M22)

Added by M22 workstream D. Additive to sections 5–8; the owner decisions and switches are listed at the end.

**Zero-downtime deployment.** Every Deployment declares a readiness probe, `minReadySeconds` and `progressDeadlineSeconds` and rolls with `maxUnavailable: 0` (policy check R1, R2 in `infra/tools/check_policies.py`). `infra/tools/rollout.sh` can run a canary phase: `infra/tools/canary.py` compares the canary's error ratio and latency with the stable pods against the SLO burn rate in Prometheus (`THYRON_CANARY_PROMETHEUS_URL`) and rolls back automatically when the burn exceeds the threshold; a script rather than a progressive-delivery controller keeps one less component in every deployment mode, including air-gapped ones. Destructive migrations (drops, renames, type changes) must carry `-- thyron:destructive <reason>` and follow expand/contract over two releases (`infra/tools/check_migrations.py`, in CI).

**Active–active control plane.** `infra/regions/control-plane.yaml` lists the regions; only stateless components (API, web, worker readers) run active–active, with health-based routing; the database keeps one writer. A second region is configured but `enabled: false` until the owner decides. `infra/tools/regions.py failover` refuses a disabled target and documents the order: fence the writer, promote, re-point, verify.

**Chaos tests.** `infra/tools/chaos.py` removes a pod, drains a node, cordons a zone or fails the database over, in staging only; production needs `--allow-production` and `THYRON_CHAOS_ALLOW_PRODUCTION=true` together, and the scheduled workflow always passes `--environment staging`. Results are recorded as reliability runs (metrics and staff console, Reliability). Alert THY-MON-67 fires when a failover test fails.

**Restore tests.** A CronJob (suspended until enabled) restores the latest backup into a scratch database `thyron_restore_scheduled_<time>`, compares fingerprints, records the run and always drops the scratch database. THY-MON-11 also fires when no scheduled restore passed for 2 days. History in the staff console.

**Synthetic journeys.** Playwright journeys (sign-in, dashboard, alert, incident, case, publish approval, website) run every 15 minutes from `.github/workflows/synthetic.yml` with a dedicated account whose credentials come from secrets. SLO `synthetic-journeys` (99.9 %, 30 days, NFR-AV-05); alert THY-MON-66.

**Service levels.** Per edition, versioned. The values in the database are placeholders: they drive internal timers only and are never shown to customers. A super administrator proposes a level and a second approves it; only then do the client portal's monthly reports and ticket due times show it.

**Status page.** `apps/status`, hosted apart from the product: automated component health from the synthetic journeys, incidents and maintenance published by staff in en, fr and ar, 90 days of history, e-mail subscriptions with double opt-in through the e-mail adapter. Nothing is published until hosting is configured (`STATUS_PAGE_ENABLED`, `STATUS_PAGE_URL`, `STATUS_PUBLISH_URL`).

**Support tickets.** Customers open tickets from the client portal; staff work them in the staff console with priority (P1–P4 mapping SEV1–SEV4 of section 5), response and update timers from the edition's level, assignment, escalation and links to status-page incidents. Every change is an event and audited; internal notes are never shown to the customer.

**Release notes.** `tools/release-notes/generate.py` builds notes from `changelog.d` fragments and commit subjects; French and Arabic are machine-assisted and marked awaiting review when the AI gateway is configured, otherwise "translation pending".

**Owner switches (all off by default).** `STATUS_PAGE_ENABLED`, `STATUS_PAGE_URL`, `STATUS_PUBLISH_URL`/`STATUS_PUBLISH_TOKEN`, `STATUS_LINK_SECRET`; service-level values (two-person approval); region-b `enabled`; `THYRON_CHAOS_ALLOW_PRODUCTION`; the restore-test CronJob `suspend`; `THYRON_CANARY_PROMETHEUS_URL`, `THYRON_CANARY_ENVIRONMENT`; the synthetic workflow variables and secrets; `THYRON_RELEASE_NOTES_AI_URL`/`TOKEN`.
