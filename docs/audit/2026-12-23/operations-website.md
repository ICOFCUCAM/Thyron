# THYRON gap audit: specification (00, 13, 14, 17, 18, 20–25) against the build, and the public website

Audit date: 2026-12-23 (UTC). Read-only: nothing in `/home/user/Thyron` was changed.
Scope read: `docs/spec/00, 01, 11, 13, 14, 17, 18, 20, 21, 22, 23, 24, 25`, `docs/BRAND.md`, `database/`, `services/core-api`, `services/hybrid-link`, `apps/*`, `packages/*`, `infra/*`, `tools/*`, `tests/*`, `.github/workflows/*`, `reference/exitos-homepage` and the live site https://thyron.deploypro.us.

Status key: **BUILT+TESTED** (code and an automated test, which I ran and saw pass) · **BUILT-UNTESTED** · **PARTIAL** · **DOC-ONLY** (designed or contracted, no code) · **MISSING** · **NOT-SOFTWARE** (a business, legal or people control) · **M17 in progress** (being built now by the four M17 agents: analytics performance, collectors, social sandbox connectors, AI enablement and the efficiency test).

## 0. What I ran (evidence for "TESTED")

All runs were against my own PostgreSQL 16 cluster on a private port, deleted afterwards.

| Suite | Result |
|---|---|
| `database/tests/run.sh` (32 migrations, 27 test files) | **All pass: 1,556 `ok` checks, 0 failures.** Spec 00 §4 and 13 §10 still say "29 migrations" and "1,403 checks", which is out of date. |
| core-api unit (`jest --selectProjects unit`) | 19 suites, **675 tests pass** |
| core-api integration (`--runInBand`, real DB) | 21 suites, **256 tests pass** (the integration folder has 23 files; `harness.ts` and `contract-routes.ts` are support files) |
| `tests/reliability` | 4 suites: **20 pass, 4 skipped** (the skips are the documented "RELIABILITY GAP" tests) |
| apps vitest | client-portal 34, agency-portal 79, global-admin 50: all pass |
| Not run: Playwright e2e, k6 load, terraform, release-tools/HSM, Python tools | k6 results are taken from `tests/load/README.md` §Results (local machine only) |

---

# Part 1 — Requirement by requirement

## 1.1 Spec 13: acceptance tests

### Functional (13 §3)
| ID | Status | Evidence | Missing |
|---|---|---|---|
| F-001 national environment, two or more countries | BUILT+TESTED | `database/tests/10_national_configuration.sql`; `services/core-api/test/integration/national.test.ts` | — |
| F-002 multiple agencies | BUILT+TESTED | `11_tenant_management.sql`; `tenants.test.ts` | — |
| F-003 multiple clients, isolated | BUILT+TESTED | `11_tenant_management.sql`, `20_isolation_suite.sql`; `isolation.test.ts` | — |
| F-004 / F-005 module on/off | BUILT+TESTED | `11_tenant_management.sql`; `tenants.test.ts`; `POST /api/v1/global/entitlements/:id/switch` | — |
| F-006 / F-007 register and authorise account | BUILT+TESTED (fake platform) | `12_account_control_plane.sql`; `accounts.test.ts` | Real platform connection: **M17 in progress** (sandbox connectors) |
| F-008 AI content, versioned | BUILT+TESTED (scripted model) | `13_ai_orchestration.sql`; `ai.test.ts` | Real provider switched on: **M17 in progress** |
| F-009 approve content | BUILT+TESTED | `14_editorial_governance.sql`; `editorial.test.ts` | — |
| F-010 / F-011 publishing queue and receipt | BUILT+TESTED (fake platform) | `15_publishing_engine.sql`; `publishing.test.ts`; `tests/reliability/*` | A real receipt: **M17 in progress** |
| F-012 analytics report | BUILT+TESTED functionally; **fails NFR-PF-04 under load** | `16_monitoring_analytics.sql`; `monitoring.test.ts`; `tests/load/README.md:112-115` (accounts p95 14.5 s, content p95 6.1 s) | Query fix: **M17 in progress** |
| F-013 different hierarchies | BUILT+TESTED | `11_tenant_management.sql`; `tenants.test.ts` | — |

### Security (13 §4)
| ID | Status | Evidence | Missing |
|---|---|---|---|
| S-001 cross-tenant | BUILT+TESTED | `01_tenant_isolation.sql`, `20_isolation_suite.sql` (generated from the schema), `isolation.test.ts`, `security-acceptance.test.ts` | — |
| S-002 expired authentication | BUILT+TESTED | `test/unit/token-verifier.test.ts`; `security-acceptance.test.ts` | — |
| S-003 revoked token | BUILT+TESTED | `12_account_control_plane.sql`; `accounts.test.ts` | Revocation at the real platform (M17) |
| S-004 unapproved publication | BUILT+TESTED | `02_publishing_controls.sql`, `14_…`, `15_…`; `publishing.test.ts` | — |
| S-005 / S-010 AI tool call and prompt injection | BUILT+TESTED (scripted model) | `13_ai_orchestration.sql`; `ai.test.ts`; `cases.test.ts` (I-014) | Same tests against a real model: **M17 in progress** |
| S-006 secrets not in logs | BUILT+TESTED (tests only) | `packages/observability/test/logger.test.ts`; `api.test.ts` | NFR-SE-04 "daily automated log scanning" in production: **MISSING** (alert rule ALR-07 exists, but no scanner produces its metric) |
| S-007 privilege escalation | BUILT+TESTED | `11_tenant_management.sql`; `security-acceptance.test.ts` | — |
| S-008 audit tampering | BUILT+TESTED | `05_audit_and_outbox.sql`; `incidents-compliance.test.ts` | Scheduled daily chain-verification job in production: PARTIAL (the function exists; there is no scheduler deployment) |
| S-009 backup restore | BUILT+TESTED (CI restore check) | `database/tests/restore_check.sh`; `.github/workflows/database.yml` | Real DR drill: **NOT-SOFTWARE / not done** (`tests/reliability/DRILLS.md`) |

### Scale (13 §5) and reliability (13 §6)
| Item | Status | Evidence | Missing |
|---|---|---|---|
| 1,000 account records; 100 dashboard users | PARTIAL | `tests/load/seed.ts`, `dashboard.js`; passes **only with `ANALYTICS=false`**, on a local machine (`tests/load/README.md:103-113`) | Run on a properly sized environment with analytics on: **M17 in progress** (efficiency test, analytics fix) |
| 500 queued tasks; 100 publishing workers; no lost or duplicate jobs | BUILT+TESTED | `tests/reliability/queue-concurrency.test.ts`, `publishing-faults.test.ts` | 4 skipped gap tests: no lease heartbeat (NFR-PF-07), a dead AI worker's task never retried, no event relay, a refused token does not change account health (NFR-RL-06) |
| 99.9% availability | DOC-ONLY | Rules `infra/monitoring/rules/api.yaml`, `slos/slos.yaml` | No production; synthetic probes are not deployed |
| Event replay and duplicate events | PARTIAL | `tests/reliability/events.test.ts` uses a **reference relay written inside the test**; `services/core-api/src/events/outbox.ts` only writes rows | **MISSING: an outbox relay or NATS publisher in the product.** Events are written and never delivered. The dead-letter path (NFR-RL-05, ALR-04) has nothing behind it |
| Database failover, Redis recovery, network interruption, partial outage | DOC-ONLY | `tests/reliability/DRILLS.md`; `infra/k8s` scripts for failover | Not exercised. Redis and BullMQ are not used anywhere in the code; only `infra/terraform/modules/aws/redis` exists |

### Commercial (13 §7) — the owner's §17 list of required systems
| ID | Status | Evidence | Missing |
|---|---|---|---|
| C-001 subscription 12/36/60 | BUILT+TESTED (DB) | `03_commercial_rules.sql`; `POST /api/v1/global/licences` | — |
| C-002 perpetual never expires | BUILT+TESTED (DB) | `03_commercial_rules.sql:8-30`; `21_licence_grace.sql` | — |
| C-003 perpetual without maintenance keeps the licence but withholds updates and support | **DOC-ONLY** | table `commercial.maintenance_periods` (`0004_commercial_billing.sql:163`) | No rule, API or test ties update or support entitlement to a current maintenance period |
| C-004 / C-005 modules backend-enforced | BUILT+TESTED | `security.module_enabled`; `03_…`, `11_…`; `security-acceptance.test.ts` | — |
| C-006 usage limit alert | **DOC-ONLY** | tables `usage_limits`, `usage_records` (`0004:199,215`) | No metering writer, no alert, no API, no test. `api_requests_per_minute` is stored (`0004:114`, `tenants.controller.ts:46`) but **never enforced** |
| C-007 milestone invoice needs acceptance | BUILT+TESTED (DB only) | `03_commercial_rules.sql:43-61` | **No API or console for milestones, invoices or payments** |
| C-008 amendment effective date | **DOC-ONLY** | table `contract_amendments` (`0004:27`) | No rule, API or test |
| C-009 deployment registration | BUILT+TESTED | `19_deployments_portability.sql`; `deployments-portability.test.ts` | — |
| C-010 export on termination | BUILT+TESTED | same, plus `tenant-deletion.test.ts` and the deletion certificate (`packages/release-tools`) | — |
| C-011 renewal alert | **DOC-ONLY** | table `renewal_alerts` (`0004:271`); the licence-end runbook rules (`infra/monitoring/rules/commercial.yaml`) | Nothing generates a renewal-alert row; no test (`03_commercial_rules.sql` mentions C-011 only in its header) |
| Owner §17 "Invoices and payments", "Service-level commitments", "Contracts and amendments" | DOC-ONLY | tables `billing.invoices`, `billing.payments`, `commercial.sla_commitments` | **No routes exist.** The 66 `/api/v1/global` routes cover contracts, licences, terms and entitlements only; there is nothing for amendments, maintenance, usage, milestones, invoices, payments, SLAs or renewal alerts, and no staff-console page for them (`apps/global-admin/src/pages/`) |
| Pricing catalogue | DOC-ONLY / Open | `24` row "Pricing catalogue: Open (R-03, R-12)" | No price-book table; D-10 says pricing is configuration |

### Intelligence (13 §8)
| ID | Status | Evidence | Missing |
|---|---|---|---|
| I-001…I-012 | BUILT+TESTED (DB) | `04_intelligence_controls.sql` (25 checks; their names match each I-test, but they carry no I-numbers), `17_cases_evidence.sql`; `cases.test.ts` | Label the checks with their I-numbers so they can be traced |
| I-013 retention | BUILT+TESTED for observations only | `0020_monitoring_analytics.sql:528-553`; `monitoring.test.ts` | The other retention classes in 22 §4 (AI logs 90 days, users +90 days, operational logs) have no purge job: see 1.6 |
| I-014 injection in a monitored post | BUILT+TESTED (scripted model) | `cases.test.ts` | Real model: **M17 in progress** |
| I-015 ALR-09 | BUILT+TESTED | `16_…`; `monitoring.test.ts` | Real collectors: **M17 in progress** |
| I-016 court export verified on a clean machine | BUILT+TESTED | `packages/contracts/tools/verify_case_export.py`; `cases.test.ts` | — |
| I-017 SEV1 incident | BUILT+TESTED | `18_incidents_compliance.sql`; `incidents-compliance.test.ts` | — |
| I-018 no voter profile | BUILT+TESTED | `16_…`; `monitoring.test.ts` | — |
| **Customer UI for intelligence** | **MISSING** | `apps/client-portal/src/screens/` has Dashboard, Accounts, Content, Publishing, Analytics, Incidents, Compliance and Settings | There are no screens for cases, evidence and custody, court export, legal authorisations, collection tasks, sources or alerts, although the API for all of them exists (`services/core-api/src/intelligence/*`). Five of the 11 licensable modules (PSI, Threat Detection, Crime Intelligence Support, Media Monitoring, Evidence) cannot be used by a customer without the API |

### Release gates (13 §9)
All 12 checkboxes are unticked, and that is truthful. `tools/release-gates/` reports "missing evidence" because `release-evidence/` holds only a README. G-06 still names the **US as first jurisdiction** (13 §9), which contradicts D-32 (Uganda is first): **doc fix needed**.

## 1.2 Spec 14: repository governance
| Item | Status | Evidence | Gap |
|---|---|---|---|
| F's monorepo tree (`apps/web`, `apps/mobile`, 15 `services/*`, `workers/*`, `packages/shared-types, permissions, platform-connectors, ai-sdk`, `infrastructure/`) | PARTIAL, by decision | One modular monolith `services/core-api` (ADR-0024); workers inside it (`ai/runner.ts`, `publishing/runner.ts`, `intelligence/monitoring.runner.ts`); `infra/` instead of `infrastructure/`; PWA instead of `apps/mobile` (D-29) | 14 §1 was never updated to the tree as built. Not built: **`apps/web`** (public site), `services/billing`, `services/notifications`, a media worker. The tree's `docs/api/security/compliance/operations` folders do not exist |
| Rule 1 service ownership | DOC-ONLY | — | No CODEOWNERS file |
| Rules 2, 3, 4 (migrations, contract first, tests) | BUILT+TESTED | `contracts.yml`; `test/unit/contract.test.ts` (route-to-OpenAPI check) | Line-coverage threshold (NFR-MT-01 ≥ 80%) not configured: there is no `coverageThreshold` |
| Rule 7 no production credentials in dev | BUILT | `tools/dev-idp` for development only; the in-memory vault is refused in production (`accounts/vault.ts`) | — |
| Rule 9 rollback | DOC-ONLY | `docs/runbooks/rollback.md` | Down-migrations "tested for every release" (23 §2): none exist |
| Rule 10 no single AI provider | BUILT+TESTED | `ai/gateway.ts`, `ai/self-hosted.ts`; `self-hosted-ai.test.ts` | — |
| Tools: Jest, Playwright, k6 | BUILT | `tests/e2e`, `tests/load` | — |

## 1.3 Spec 17: decisions, and whether the code reflects each
| # | Reflected? | Evidence / gap |
|---|---|---|
| D-01, D-05, D-07 licensing plus managed services | PARTIAL | Licences and contracts are built; managed-services catalogue, SLAs and invoicing have no code (see C-rows) |
| D-02, D-06, D-11(1) global with national environments | BUILT+TESTED | 0014; `national.test.ts`; 50-country load seed `tests/load/multi-country-seed.ts` |
| **D-03 "US first" against D-32 "Uganda first"** | **CONFLICT** | D-32 (2026-12-23) makes Uganda the first launch country. `tools/pilot/countries/` holds only `us.json`, `gh.json` and a template: **no Uganda country file, pilot file, language pack (0029 is Ghana only) or `docs/legal-review/jurisdictions` entry**. `services/core-api/test/integration/us-pilot.test.ts` is the only pilot test. Spec 00 §3 ("initial deployment is in the United States"), 13 §9 G-06, 17 §2 ("Initial country: United States —") and NFR-DRS-04 still say US |
| D-04, D-11(4), D-23 hybrid and four modes | BUILT+TESTED | `infra/terraform/deployments/{shared_cloud,dedicated_cloud,hybrid,private,edge,control_plane}`; `infra/tools/check_policies.py`; `services/hybrid-link` with tests |
| D-08 name THYRON | BUILT in the product; **broken on the website** | The website presents THYRON as an acquisition exchange (Part 2) |
| D-09 source F baseline | PARTIAL | Stack differs: no Next.js (the apps use Vite and React 19), no NATS, Redis/BullMQ, OpenSearch or pgvector in the code, no Python AI workers. Spec 00 §3 "Stack" still lists all of these |
| D-10 pricing as configuration | MISSING | No price or rate-card tables |
| D-12, D-13 categories, political bar | BUILT+TESTED | 0009; `06_customer_category_rules.sql` |
| D-14, D-14a add-on | BUILT+TESTED | 0011, 0012; `08_own_mention_addon.sql`; `charge_minor` (`0011:65`). Price still open (O-16) |
| D-15 … D-22 (ADR-0027 … 0034) | BUILT+TESTED | Migrations 0015–0022 and their test files all pass (spot-checked in 1.8) |
| D-24 isolation suite, k6, fault injection | BUILT+TESTED | `20_isolation_suite.sql`; `tests/load`; `tests/reliability` |
| D-26 evidence-based gates; contract currency from the country | BUILT+TESTED | `tools/release-gates`; 0027 with `22_contract_currency.sql` |
| D-27 portals on one foundation; staff console internal only | BUILT+TESTED | `packages/web-core`, `packages/ui`; `infra/k8s/components/global-admin`; axe tests (`apps/global-admin/test/a11y.test.tsx`); RTL test `apps/client-portal/test/rtl.test.tsx`. Brand theme still provisional |
| D-28 hybrid link, object lock, verified deletion, self-hosted AI, sovereign kit | BUILT+TESTED | `services/hybrid-link/test/*`; 0028; `self-hosted-ai.test.ts`; `tools/sovereign-install` |
| D-29 multi-region, autoscaling, partners, PWA, signed images, assurance | BUILT+TESTED (locally) | `regions.test.ts`; 0030–0032; `partners.test.ts`; `manifest.webmanifest`; `release-images.yml`; `tools/assurance` |
| D-30, D-31 M16 production readiness | BUILT, not applied | `tools/rehearsal` tests; no real cloud (owner choices pending) |
| D-32 Uganda, test firm, cloud provider | PARTIAL | Nothing for Uganda in code or data, see D-03 |
| D-33 M17 | **M17 in progress** | — |

## 1.4 Spec 18: glossary
NOT-SOFTWARE, apart from three stale entries: "Milestone (M1–M12)" (the build is at M17); "LLM provider gateway… AI workers" (the build has no separate AI workers; the gateway runs in core-api); "Kill switch" covers publishing only (the AI switches from 0017 are missing). The other terms match the code: Admiralty scale (0006/0020), expiring case grants (`0021:31`), WORM evidence (0028).

## 1.5 Spec 20: non-functional requirements — which are measured
| NFR | Status | Evidence / gap |
|---|---|---|
| AV-01…05 availability | DOC-ONLY | SLO and alert rules exist (`infra/monitoring/slos/slos.yaml`, `rules/api.yaml`); no production to measure. Synthetic Playwright probe `tests/e2e/specs/synthetic.spec.ts` exists and is not scheduled |
| AV-06, AV-07 | BUILT+TESTED | `tests/reliability/publishing-faults.test.ts` (one platform's outage does not hold back another) |
| PF-01, 02, 05 | Measured locally, pass | `tests/load/README.md:103-111` (local smoke, "not production capacity") |
| PF-03 search | MISSING | No full-text search route or OpenSearch |
| **PF-04 analytics** | **Measured: FAILS** | `tests/load/README.md:112-115`. **M17 in progress** |
| PF-06 auth | Not measured | — |
| PF-07 scheduled start p95 ≤ 60 s | Gap known | Fixed 15-minute lease with no heartbeat; skipped test in `publishing-faults.test.ts:136` |
| PF-08 3,000 a day, bursts | Partly measured | `publishing-burst.js` passes locally with no worker running |
| PF-09, PF-10, PF-12 | Not measured | No queue-latency, event-lag or freshness metric; PF-10 cannot be met without a relay. PF-12 collectors: **M17 in progress** |
| PF-11 Lighthouse first paint | MISSING | No Lighthouse CI |
| SC-01 … SC-04 | PARTIAL | Launch stage only, locally |
| SC-06, SC-07 (500 tenants, 50 countries) | Measured locally, pass | `tests/load/README.md:92-101`. Traceability row P1 still says "Specified": **update it** |
| SC-05 cost | MISSING | Efficiency report: **M17 in progress** |
| DR-01…05 | DOC-ONLY | `restore_check.sh` only; no drill |
| RL-01, 02, 04 | BUILT+TESTED | reliability suite (RL-04 only with the test's own relay) |
| RL-03 failover | DOC-ONLY | `DRILLS.md` |
| RL-05 dead letter | MISSING | No relay or consumer |
| RL-06 token expiry | Gap known | skipped test `publishing-faults.test.ts:261` |
| RL-07 encrypted restorable backups | PARTIAL | restore check, not encryption |
| SE-01 MFA | BUILT+TESTED | `auth/token-verifier.ts` (amr/acr), `infra/identity/keycloak/make_production_realms.py` |
| SE-02, SE-03 | BUILT+TESTED | `20_isolation_suite.sql` (forced RLS on every tenant table, generated) |
| SE-04 log scanning | PARTIAL | redaction tested; no daily scanner |
| SE-05 vulnerability SLAs | PARTIAL | `npm audit` in `node.yml:43`; pentest register `tools/release-gates/pentest_register.py`; no image scanning job seen |
| SE-06 pen test | NOT-SOFTWARE | firm chosen (D-32), not done |
| SE-07 daily chain verification | PARTIAL | functions plus alert ALR-05; no scheduled job |
| SE-08 TLS | PARTIAL | `infra/web/security-headers.conf.template`; no configuration scan |
| SE-09 just-in-time privileged access | **MISSING** | No JIT or break-glass mechanism for THYRON staff in core-api or infra (matches only in hybrid-link's own agent) |
| SE-10 session timeouts | BUILT+TESTED | `make_production_realms.py:189-213`, `test_make_production_realms.py` |
| **SE-11 API rate limiting per tenant and user** | **MISSING** | No throttling in `services/core-api/src`; licence `api_requests_per_minute` is never enforced; no edge rate limit except in hybrid-link (`link-gateway.yaml:211`). THR-052 and THR-033 rely on it |
| SE-12 AI kill switch ≤ 60 s | BUILT+TESTED (function); drill not done | 0017 `set_ai_suspension`; `ai.test.ts` |
| PR-01 data minimisation inventory | DOC-ONLY | `docs/legal-review/01-system-and-data-inventory.md` |
| PR-02 no voter profiling | BUILT+TESTED | I-018 |
| PR-03 DSR 30 days | BUILT+TESTED (workflow) | 0022 `check_dsr`; subject search, erasure and export jobs MISSING (22 §5 step 3, 5) |
| PR-04 nightly purge | PARTIAL | observations only |
| PR-05 no training | NOT-SOFTWARE | contracts |
| AC-01 WCAG 2.2 AA | PARTIAL | axe in app tests and `tests/e2e/specs/a11y-helper.spec.ts`; no manual audit |
| AC-02 alt text and captions before publishing | Not verified | no publishing pre-flight check for alt text found |
| AC-03 keyboard and screen reader | DOC-ONLY | manual |
| LC-01 no hard-coded strings | PARTIAL | catalogue tests (`apps/client-portal/test/catalogues.test.ts`); no lint rule |
| **LC-02 en-US, en-GB, fr, nb** | **PARTIAL** | Apps ship `en`, `fr`, `ar` (`apps/*/src/messages`); **no Norwegian Bokmål**; no Luganda or Swahili for Uganda |
| LC-03 RTL | BUILT+TESTED | `rtl.test.tsx` (no visual regression) |
| LC-04 BCP 47 tag | BUILT+TESTED | DB constraint |
| LC-05 locale formats | BUILT+TESTED | `packages/web-core/test/locale.test.ts` |
| DRS-01, DRS-03 | BUILT+TESTED | 0023; region checks in `ai` (`ai.test.ts`); `regions.test.ts` |
| DRS-02 audit | NOT-SOFTWARE / DOC-ONLY | — |
| DRS-04 "US-hosted for the US launch" | Stale | D-32 makes Uganda first: needs an in-country or regional hosting requirement for Uganda |
| OB-01 correlation IDs | PARTIAL | `correlation_id` in the outbox and controllers; no end-to-end tracing |
| OB-02 OpenTelemetry | PARTIAL | `packages/observability/src/tracing.ts`; not every service |
| OB-03 dashboards | PARTIAL | `slos.yaml`; `infra/monitoring/check_monitoring.py` with tests |
| MT-01 coverage ≥ 80% | MISSING | no threshold |
| MT-02 drift detection | MISSING | — |
| MT-07 SBOM, signed images | BUILT+TESTED | `packages/release-tools/test/image-attestation.test.ts`, `release-images.yml` |
| PO-01…04 | BUILT+TESTED | C-010, deletion certificate |
| PO-05 two clouds and on-premises | PARTIAL | Terraform modules exist; only the AWS reference module is concrete (`infra/terraform/modules/aws/*`) |
| PO-06 provider switch | BUILT+TESTED | self-hosted adapter tests |
| SU-* support | NOT-SOFTWARE | no ticketing or support system |

## 1.6 Spec 21: threat model — which mitigations exist
| Threat | Status | Evidence / gap |
|---|---|---|
| THR-001 MFA | BUILT+TESTED | token verifier; production realm generator. Sign-in anomaly detection MISSING |
| THR-002 session theft | BUILT | tokens in memory only (D-27), timeouts (SE-10) |
| THR-003, 010, 011, 012, 013, 014 | BUILT+TESTED | 01, 05, 11, 20 tests; worker context from the stored row (`publishing/runner.ts`) |
| THR-015 SQL injection | BUILT | parameterised `pg` queries throughout; no SAST rule in CI |
| THR-020…023 tokens, ownership, revocation | BUILT+TESTED | 0016; `accounts.test.ts`; vault KV v2 |
| THR-030…032 | BUILT+TESTED | 0018/0019 |
| THR-033 mass publishing from a compromised tenant | PARTIAL | kill switch and customer rate limits (`0019:118` `rate_ok`); ALR-08 rule exists; **no per-tenant quota** |
| THR-040…044 | BUILT+TESTED | 0006, 0020, 0021 |
| THR-050 forged NATS events | N/A today | no NATS. Becomes relevant when the relay is built |
| THR-051 poison events | MISSING | no relay or dead-letter queue |
| **THR-052 volumetric attack** | **MISSING** | no WAF, CDN or rate limiting in core-api or infra (edge Terraform has no WAF rule set) |
| THR-053 supply chain | BUILT+TESTED | pinned actions, SBOM, cosign verification (`packages/release-tools`) |
| **THR-054 standing insider access** | **MISSING** | no just-in-time access |
| THR-055 backup exfiltration | DOC-ONLY | — |
| THR-056 residency | BUILT+TESTED | 0023, 0031; `regions.test.ts` |
| THR-060…062 | BUILT+TESTED | 0004, 0015 |
| THR-070, 071 | BUILT+TESTED (scripted model) | `ai.test.ts`, `cases.test.ts`; real model: **M17 in progress** |
| THR-072 output scanning for secrets and personal data | **MISSING** | `services/core-api/src/ai/*` has no output scanner |
| THR-073 hallucination | PARTIAL | `verification` agent is in the catalogue (`0002:60`); sources must be verified by people before approval (0018); no claim-checking implementation |
| THR-074, 076 | NOT-SOFTWARE / policy | — |
| THR-075 runaway cost | BUILT+TESTED | budgets in 0017 |
| THR-080…084 | BUILT+TESTED | ownership verification, no engagement features, closed query vocabulary, no voter entities |
| **THR-085 cases on journalists or opposition figures** | **MISSING** | "second-person approval for cases about public figures" has no field or rule (there is no public-figure marker on cases) |

## 1.7 Spec 22: data governance
| Item | Status | Gap |
|---|---|---|
| §2 classification | DOC-ONLY | No classification column or marker on tables; the legal-evidential marker is implicit (evidence tables) |
| §3 inventory | DOC-ONLY | `docs/legal-review/01-system-and-data-inventory.md` |
| **§4 retention schedule (16 classes)** | **PARTIAL** | Only observations are purged (`0020:528-553`). Not built: user anonymisation after membership end + 90 days; AI execution-log 90-day purge and "metadata-only" option; draft purge; audit partition drop with checkpoint; operational-log expiry; commercial 10-year rule. `compliance.retention_policies` are recorded but drive only observations |
| §5 DSR | PARTIAL | workflow built (0022); subject search and erasure job MISSING |
| §6 residency | BUILT+TESTED | 0023, 0031; support-access-from-outside-jurisdiction restriction partly (partner cover 0030/0032) |
| §7 encryption and keys | PARTIAL | HSM signing keys, customer keys on sovereign registrations (0023); **per-tenant data keys and cryptographic erasure of backups MISSING** |
| §8 AI data use | PARTIAL | region routing built; no pgvector at all (so §8.5 is moot); metadata-only logging option MISSING |
| §9 exit | BUILT+TESTED | export, receipt, 30-day clock, verified deletion with certificate (0028) |

## 1.8 Spec 23: operations
| Item | Status | Evidence / gap |
|---|---|---|
| §1 environments | PARTIAL | test site only (`infra/test-site`); staging and production not provisioned (owner choices pending) |
| §2 release management | BUILT | semantic versions, signed bundles, `release-images.yml`, `rollback.md`; customer freeze windows MISSING (no freeze-period table) |
| §3 alerts ALR-01…15 and THY-MON-01…31 | BUILT+TESTED (config) | every alert ID is present in `infra/monitoring/rules/*.yaml`, with a runbook in `docs/runbooks/`; `check_monitoring.py` tests. Several alerts have no metric source yet: ALR-04 dead letter, ALR-07 secrets in logs, the outbox-relay lag runbook |
| §4 on-call | NOT-SOFTWARE | — |
| §5 incidents | BUILT+TESTED | 0022 for the customer's incidents; THYRON's own platform incidents and a status page MISSING |
| §6 compromise runbook | PARTIAL | suspension, revocation and withdrawal built; "force sign-out of a user" has no API |
| §7 backup and DR | PARTIAL | restore check only; JetStream not present |
| §8 capacity | PARTIAL | queue autoscaling (0031, `prometheus-adapter`) |
| §9 managed services | NOT-SOFTWARE | no service-request or hours-tracking system (supports NFR-SU-06) |

## 1.9 Spec 24: traceability matrix — spot check of 46 rows
Method: for each row, (a) check that the named functions or tables exist in the migration named; (b) check that the named test files exist; (c) run the suites (all passed, section 0). I checked 68 function names (all found, apart from the two noted below).

| Row | Claim | Verdict |
|---|---|---|
| P1 Global-by-design | Specified | **Understated**: 50-country test exists (`multi-country-seed.ts`); can move to Enforced once that run is in CI |
| P2 | Enforced (gate) / Specified | True |
| P3 isolation | Enforced | True (01, 20, `isolation.test.ts`) |
| P4 hierarchy | Enforced | True |
| P5 modules | Enforced | True |
| P6 service boundaries "Contract tests (M1)" | Specified | **Partly stale**: `test/unit/contract.test.ts` and `contracts.yml` exist; event delivery between services is still missing |
| P7 hybrid | Enforced | True (`infra/tools/check_policies.py`, 0023) |
| P8 provider-independent AI | Enforced | True |
| P9 API-first | Specified | **Understated**: OpenAPI validation runs in CI (`contracts.yml:20-22`) and routes are checked against the contract |
| P10, P11 | Enforced | True |
| P12 IP | Specified | True (legal) |
| No publication without approval | Enforced | True (`editorial.check_approval`, `publishing.check_job` in 0005; 0018) |
| Two-person rule | Enforced | True |
| AI never publishes | Enforced | True (`may_publish` 0002) |
| AI disclosed | Enforced | True |
| AI tools checked | Enforced | True (`record_step`, `tool_permitted` 0017) |
| AI budgets and switches | Enforced | True (`set_ai_suspension` 0017) |
| Editorial decisions | Enforced | True (`check_review_request`, `actor_has_permission`, `sources_open` 0018) |
| Status only via workflow | Enforced | True (`move_item`, `status_by_move_only` 0018) |
| Corrections and withdrawals | Enforced | True; note `follow_withdrawal` is defined in 0018 and redefined in 0019 (the matrix names 0019) |
| Sponsor disclosure | Enforced | True |
| Emergency stop | Enforced | True |
| Controlled queue | Enforced | True (`check_job_request`, `gate_reason`, `rate_ok`, `next_job`, `start_attempt` 0019) |
| No duplicate publication | Enforced | True (`finish_attempt`, `reconcile` 0019); 2 related reliability gaps are skipped tests |
| Receipt once, takedown | Enforced | True (`record_receipt`, `record_takedown`) |
| Lawful authorisation | Enforced | True (`check_collection_task` 0006) |
| Authorisations by two people | Enforced | True (`check_authorisation` is in 0016 as well as 0020; `follow_authorisation`, `run_maintenance` 0020) |
| Collection tasks, ALR-09 | Enforced | True (functions in 0020) — **but no real collector exists: M17 in progress** |
| Analytics aggregates | Enforced | True functionally; **performance fails NFR-PF-04**, not stated in the row |
| Findings review | Enforced | True (`check_finding` 0021) |
| Need-to-know | Enforced | True (`has_case_access` first in 0006, redefined in 0008/0021) |
| Custody | Enforced | True (`verify_custody_chain` 0006) |
| Cases | Enforced | True (`check_case` 0021) |
| Court exports | Enforced | True (`check_export`, `verify_case_export.py` is at `packages/contracts/tools/`) |
| AI summaries | Enforced | True (`observation_summary`, `check_summary_input`) |
| No voter profiling | Enforced | True |
| Political organisations | Enforced | True |
| Own-mention add-on | Enforced | True |
| Sign-in | Enforced | True |
| Staff no customer access | Enforced | True (`09_global_control_plane.sql`, `global.test.ts`) |
| National environments | Enforced | True |
| Memberships | Enforced | True (`check_invitation`, `actor_may_grant`, `accept_invitation` 0015) |
| Accounts | Enforced | True (`check_account`, `apply_verification` 0016) |
| Tokens never logged | Enforced | True for tests; no production scanning |
| DSR | Enforced / Specified | True as split |
| Retention and legal hold | Enforced | **Overstated**: true for observations and holds; the 22 §4 schedule for other data classes is not enforced |
| Incidents, audit reading, compliance cases | Enforced | True (0022 functions) |
| C: subscriptions, perpetual, board approval, milestones | Enforced | True (DB); no API for milestones or invoices |
| C: modules activated per workspace | Enforced | **Wrong function name**: the matrix says `check_module_entitlement`; the code has `commercial.check_entitlement` (`0015:521`) |
| C: maintenance, usage, renewal alerts | Specified | True (no code) |
| Coverage summary 59 / 9 / 1 | — | Arithmetic is consistent. Over-claims: retention row; missing from the matrix entirely: rate limiting (SE-11), JIT (SE-09), event relay (P6, RL-04/05), per-tenant keys, invoices, payments, SLAs, amendments |

## 1.10 Spec 25: risk register — software mitigations
| Risk | Mitigation in code? |
|---|---|
| RSK-001 platform API | PARTIAL: connector isolation, rate-limit registry; **real connectors M17 in progress** |
| RSK-002 rules change | BUILT+TESTED (versioned profiles 0014) |
| RSK-003, 004, 009, 010, 011, 018, 023, 024, 026, 029, 030 | NOT-SOFTWARE (RSK-004 concentration metric and RSK-029 FX monitoring have no reporting; contract currency is per country, 0027) |
| RSK-005 AI provider | BUILT+TESTED (self-hosted adapter) |
| RSK-006, RSK-014 misuse | PARTIAL: enforced safeguards; customer vetting only for political organisations (0009); no sanctions or end-user screening record (RSK-013) |
| RSK-007, 017 | BUILT+TESTED |
| RSK-008 | BUILT+TESTED |
| RSK-012 | BUILT+TESTED |
| **RSK-013 export control and sanctions** | **MISSING**: no screening record or gate before contract or tenant activation |
| RSK-015 data protection | PARTIAL: retention automation incomplete (22 §4) |
| RSK-016 false AI content | PARTIAL: human approval and verified sources; no verification-agent run |
| RSK-019 scope | NOT-SOFTWARE |
| RSK-020 platform approvals | NOT-SOFTWARE: no developer registrations yet (M17 open item) |
| RSK-021, 022 | BUILT+TESTED |
| RSK-025 AI cost | PARTIAL: budgets built; usage metering (C-006) missing; efficiency report **M17 in progress** |
| **RSK-027 malicious insider** | **MISSING**: no JIT or dual-approved session access |
| RSK-028 hostile state | PARTIAL: sovereign kit and customer keys; 24/7 monitoring not operational |

## 1.11 Spec 00: executive summary — accuracy
- "29 migrations", "1,403 checks": now 32 migrations and 1,556 passing checks.
- §3 Stack lists Next.js, Python AI workers, pgvector, Redis/BullMQ, NATS JetStream and OpenSearch: none is in the code. The apps use Vite and React; the workers run inside core-api.
- §3 "The initial deployment is in the United States": contradicts D-32 (Uganda).
- §9 "Next steps (M1–M3)": stale (the build is at M17).
- §5 safeguards table: all true (tests pass).

---

# Part 2 — The public website (`reference/exitos-homepage`, live at https://thyron.deploypro.us)

## 2.1 Verdict
**The live site describes a different product.** It is the acquisition-exchange homepage of another product with the name swapped. Every page section, the metadata and the social card present THYRON as "Institutional Acquisition Infrastructure", "The Global Acquisition Exchange", for founders selling companies. A government buyer who searches for THYRON today finds a false description of the company, with untrue commercial claims. This is the most urgent gap in the audit. It is a reputational risk (RSK-014) and a legal risk (misrepresentation; claims about market data and fees).

## 2.2 Untrue or risky content (evidence)
| Where | Content | Problem |
|---|---|---|
| `index.html:6-7`, `og:*`, `twitter:*` | "THYRON — Institutional Acquisition Infrastructure", "the global acquisition exchange… Anonymous until NDA" | Wrong product. Search engines and link previews show it |
| `index.html` og:image:alt; `public/og/exitos-card.png` | "6,309 disclosed acquisitions indexed, 31 curated acquirer mandates, $379.1B transaction value tracked" | Figures from the other product, attributed to THYRON |
| `src/lib/i18n.tsx:25` | "The Global Acquisition Exchange" | Wrong product |
| `src/lib/i18n.tsx:175` (and FR/ES 385, 594) | "THYRON earns 2.5% of headline value at close… minimum $25,000… Traditional bank fees typically run 3–10%" | A pricing claim THYRON never made; it contradicts spec 11 (institutional licensing) |
| `src/lib/i18n.tsx:239` | "Market data… indexed from public filings (SEC EDGAR, Wikidata, press)" | Data-source claim about another product |
| `i18n.tsx:98, 120, 126, 141, 158` | founders, acquirer mandates, NDA checks, buyers | Wrong product |
| `nav.access` "Access the Exchange", `nav.pricing`, links to `/platform`, `/modules`, `/console` | — | Every link returns to the homepage (`src/App.tsx` routes all paths to it): broken navigation |
| `src/lib/email-auth.ts:25-26` | default URL and public anon key of the other product's backend | Not in the built bundle (I checked `dist/`), but it ties the repo to another product's project; remove it |
| Name use | THYRON published on a public site | `docs/BRAND.md` status is "draft, not adopted; the name is not yet cleared" (`NAME-CLEARANCE.md`). Publishing before trademark clearance is RSK-026 |

## 2.3 Brand consistency (`docs/BRAND.md`)
- Positioning should be "Institutional Intelligence Infrastructure"; the site says "Institutional Acquisition Infrastructure".
- Voice: "calm, precise… claims specific and verifiable". The site's counters, "The cost of running blind" and "Real intelligence. Real counterparties." are the other product's sales voice.
- The tagline "Intelligence Before Impact" is in the header and footer (correct). The core idea (Understand, Establish, Coordinate), the five editions and the module catalogue are absent.
- The visuals (boardroom video, exchange map, gold and serif "ledger" style) belong to the other product. The palette and typography are still open decisions in BRAND.md. The apps use `packages/ui/src/themes/provisional.css`, so the site and the product do not share a theme.

## 2.4 Information architecture for an institutional buyer
A procurement officer expects the pages below. The current site has **one page**, so none of them exists:

| Expected | Present? |
|---|---|
| Platform overview (the five planes; understand, act, communicate, prove) | No |
| Editions (Institutional, Enterprise, Agency, National, Sovereign) | No |
| Deployment models (vendor-operated, customer-operated, hybrid) and sovereign deployment | No |
| Modules / capabilities (11 modules) | No |
| Trust, security and compliance (RLS isolation, audit chain, two-person rules, residency, certifications in progress, pen-testing programme) | No |
| Responsible use / acceptable use (what THYRON never does, 01 §5.2; political-organisation rules D-13) | No |
| Partners (certified-partner programme, D-29) | No |
| Procurement / contact (RFP and RFI contact, contract documents 11 §9.1, pilots 11 §14.4) | No |
| Legal: privacy notice, terms of use, accessibility statement, cookie notice, imprint/legal entity, `security.txt`, vulnerability disclosure | **No.** `/privacy`, `/terms`, `/robots.txt`, `/sitemap.xml` and `/.well-known/security.txt` all return the homepage HTML with status 200 (soft 404s) |

## 2.5 Accessibility (WCAG 2.2 AA basics)
Good: skip link (`MarketingChrome.tsx:198`), reduced-motion handling in 11 places, a muted decorative video with `aria-hidden`, `document.documentElement.lang` set per locale (`i18n.tsx:696`).
Gaps: static `lang="en"` in the HTML until JavaScript runs; very small text (`text-[11px]` links, `Landing.tsx:521,564`); no automated axe or contrast check for the site (the apps have one); content is rendered only by JavaScript (nothing without it); a live clock and count-up animations need a pause control (WCAG 2.2.2) unless reduced motion is set; there is no accessibility statement.

## 2.6 Performance
- JavaScript 773 KB and CSS 69 KB, served **uncompressed** (no `content-encoding` on the live assets; nginx has no `gzip`/`brotli`).
- A 2.8 MB background video (`public/media/boardroom-loop.*`), and four Google font families.
- Single-page app, rendered on the client only: poor first paint for search engines and slow networks. The site should be static HTML, which matters for buyers on government networks.
- The assets' cache headers are correct (immutable, one year).

## 2.7 SEO and metadata
Wrong title, description and social card; a canonical address on a temporary host (`thyron.deploypro.us`); no `robots.txt`, `sitemap.xml` or `hreflang`; no structured data (Organization); one URL for everything, so no indexable pages; links that lead back to the homepage.

## 2.8 i18n readiness (global platform, no country default)
- Languages EN, FR and ES with a client-side switch: good start. No RTL (the product supports Arabic), no `hreflang`, no per-locale URLs.
- Content is US-centred: USD prices and SEC EDGAR. For THYRON the site should be country-neutral (memory note: global platform, no default country), with Uganda shown as the first launch country only if the owner wants it public.
- Strings are in one 700-line TypeScript file (`src/lib/i18n.tsx`), not in catalogues a translator can work on.

## 2.9 Security headers (`reference/exitos-homepage/nginx.conf`, and the live response)
- **nginx inheritance bug:** `location /` and `location /assets/` each have their own `add_header`, so the server-level `Referrer-Policy` and `X-Frame-Options` are **not sent**. Live response headers for `/`: only `cache-control` and `x-content-type-options` (checked with curl, 2026-12-23).
- Missing: `Strict-Transport-Security`, `Content-Security-Policy` (with `frame-ancestors 'none'`), `Permissions-Policy`, `Cross-Origin-Opener-Policy`, a `security.txt`.
- The product already has a stricter template, `infra/web/security-headers.conf.template` (with `infra/web/test_web_server.py`). The site should reuse it through `include` inside every location.
- Google Fonts sends visitors' IP addresses to a third party. That is a known data-protection issue in the EU, and it conflicts with the privacy posture the site should demonstrate. Self-host the fonts.

## 2.10 Proposed site architecture (`apps/web`, the folder spec 14 §1 already reserves)
Static, pre-rendered (Vite SSG or Astro), no tracking, self-hosted fonts, headers from `infra/web`, one locale per URL (`/en/`, `/fr/`, `/ar/`…) with `hreflang`, text in JSON catalogues, axe and Lighthouse in CI, links checked in CI, and every claim traced to a spec section (a `claims.json` that a test checks against the spec).

| Page | Purpose | Content source |
|---|---|---|
| `/` Home | What THYRON is, the four verbs, the five editions, what it never does, procurement call to action | 00 §1, 01 §1.2 and §5.2, BRAND core idea and tagline |
| `/platform` | Five planes, national environments, tenancy, AI gateway with human approval | 00 §3, 02, 03 (no internal names) |
| `/modules` (+ one page per module) | 11 modules: what each does, its safeguards, which editions | 19, 02 §9.4, 11 §6 (no prices unless the owner approves) |
| `/editions` | Institutional, Enterprise, Agency, National, Sovereign: who each is for | 11 §2, BRAND |
| `/deployment` | Vendor-operated, customer-operated, hybrid; residency; how hybrid relates to sovereignty (11 §3.3 caveat) | 11 §3, 10 |
| `/sovereign` | Sovereign and national deployment, in-country AI, offline install, customer keys | 11 §5.5, ADR-0039, 22 §7 |
| `/trust` (security, compliance, assurance) | Isolation, audit chain, two-person rules, evidence custody, the pen-test programme, ISO 27001 / SOC 2 **readiness** (not certification) | 08, 21 (summary), `docs/certification/*` |
| `/responsible-use` | Acceptable use, prohibited uses, political-organisation rules, lawful authorisation, customer vetting | 01 §5.2, 09, 19, D-13/D-14, 11 §15 |
| `/data` (data governance) | Customer data ownership, residency, retention, exit and verified deletion, no training on customer data | 11 §10, 22 |
| `/partners` | Certified-partner programme, systems integrators | ADR-0040, 11 §14.2 |
| `/procurement` | How to buy: pilots, contract documents, durations (1/3/5 years), milestones, RFP contact form (no backend until a privacy notice exists) | 11 §9, §14 |
| `/company` | Legal entity, name origin (only if the owner approves publishing it) | BRAND (open decision), O-10 |
| `/legal/privacy`, `/legal/terms`, `/legal/cookies`, `/legal/accessibility`, `/.well-known/security.txt`, `/security/disclosure` | Required legal pages | Written by counsel; the accessibility statement from the axe and manual audits |
| `404` | A real 404 status | — |

Claims rule for every page: only what the build and tests prove (sections 0–1 above), labelled "planned" where the spec says so. The site must not claim certifications, availability figures or customers that do not exist yet.

---

# Prioritised gap list and proposed builds

## P1 (before anyone is sent to the site, or before a pilot)
1. **Take the acquisition-exchange content off the live site.** Build: replace it at once with a single truthful holding page (THYRON, tagline, a one-paragraph description from 00 §1, "what THYRON never does", a contact address, privacy notice), correct metadata and social card, `noindex` until the name is cleared. Remove the vendored engines and the other product's backend defaults from the repo copy. Ask the owner whether the name may be public before trademark clearance (RSK-026).
2. **Fix the site's security headers.** Build: `include` the `infra/web` security-headers template in every location; add HSTS, CSP, Permissions-Policy, gzip; real 404s; self-hosted fonts.
3. **Outbox relay and consumer (events are written and never delivered).** Build: a relay worker in core-api on the existing `thyron_relay` grants with `events.processed_events`, retry limit 5 with back-off, a dead-letter table and a metric for ALR-04; unskip `events.test.ts:174`.
4. **API rate limiting (NFR-SE-11, THR-052, THR-033).** Build: a per-tenant and per-user token bucket in core-api, enforcing the licence's `api_requests_per_minute` with 429 and `Retry-After`; edge limits in the edge Terraform; tests for both.
5. **Uganda as the first launch country (D-32).** Build: `tools/pilot/countries/ug.json`, a pilot file, a language-pack migration (English, Swahili, Luganda as in 0029 for Ghana), a `docs/legal-review/jurisdictions/ug` pack, a pilot integration test; change spec 00 §3, 13 §9 G-06, 17 §2 and NFR-DRS-04 from US to Uganda (with owner approval).
6. **Reliability gaps that lose or delay work:** lease heartbeat (PF-07), dead AI-worker task recovery, the race in `record_receipt` for one item to many accounts, a refused token changing account health (RL-06). Build: one migration plus runner changes each; unskip the four tests.
7. M17 (in progress, not to be duplicated): analytics query fix (PF-04), collectors, sandbox connectors, AI enablement, efficiency test.

## P2 (before a commercial contract is signed in the platform)
8. **Commercial operations API and console (owner §17):** amendments with effective dates (C-008), maintenance periods gating updates and support (C-003), usage metering and alerts (C-006), renewal-alert generator (C-011), milestones, invoices, payments, SLA commitments. Build: migration rules plus `/api/v1/global/...` routes, staff-console pages under `apps/global-admin/src/pages/`, tests C-003/006/008/011 in `03_commercial_rules.sql` and `tenants.test.ts`; then tick G-11.
9. **Customer screens for the intelligence modules:** cases, grants, findings review, evidence and custody, court export, authorisations (two-person), sources, collection tasks, alerts. Build: client-portal screens on the existing API, with axe and RTL tests.
10. **Retention schedule for all classes (22 §4, NFR-PR-04):** a nightly purge per class driven by `compliance.retention_policies`, AI-log purge and a metadata-only option, user anonymisation, a summary audit event per tenant; fix the traceability row.
11. **Just-in-time privileged access (NFR-SE-09, THR-054, RSK-027):** time-bound, dual-approved staff grants with an audit trail and expiry, enforced by the staff database role.
12. **DSR tooling:** subject search across schemas, erasure job, JSON Lines export (22 §5).
13. **New public website** per 2.10 in `apps/web`, with legal pages by counsel and CI checks (axe, Lighthouse for PF-11, links, claim registry).
14. **Public-figure marker and second approval for cases (THR-085); AI output scanning for secrets and personal data (THR-072); sanctions and end-user screening record before activation (RSK-013).**
15. **Documentation truthfulness:** spec 00 (counts, stack, next steps), 13 §10 counts, 14 §1 tree as built, 18 stale entries, 24 (function name `check_entitlement`, P1/P6/P9 understated, retention overstated, add the missing rows: rate limiting, JIT, relay, keys, billing).

## P3 (before scale and certification)
16. Norwegian Bokmål and en-GB catalogues (NFR-LC-02) and a lint rule for hard-coded strings (LC-01).
17. Coverage threshold (MT-01), migration drift detection (MT-02), tested down-migrations (23 §2), CODEOWNERS (14 rule 1), SAST rule (THR-015), image vulnerability scanning (SE-05).
18. Per-tenant data keys and cryptographic erasure of backups (22 §7).
19. Scheduled jobs in the cluster for the audit-chain verification (SE-07) and the log secret scanner (SE-04, ALR-07); synthetic probes (AV-01, AV-05) scheduled.
20. Full-text search (PF-03) or remove it from the NFRs; a decision on NATS, Redis, OpenSearch and pgvector (keep, or record an ADR that the stack changed).
21. Customer freeze windows (23 §2), a platform status page and THYRON's own incident records (23 §5), force sign-out API (23 §6).
22. A second concrete cloud module (PO-05) once the provider is confirmed.
23. NOT-SOFTWARE items for the owner: DR drill, pen test (Opalava), legal sign-offs per jurisdiction, platform developer registrations, trademark clearance, legal entity.

---
Memory used: the user's memory notes say THYRON is a global platform with no default country, Uganda was chosen as the first launch country on 2026-12-23, and the old working name must never be written. I applied all three. Nothing in memory asked for any action outside this task.
