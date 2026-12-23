# THYRON — platform gap audit (specs 01–10 and 19 against the build)

Audit date 2026-12-23. Read-only audit of `/home/user/Thyron` (main checkout, not the agents' worktrees).
Status values: BUILT+TESTED · BUILT-UNTESTED · PARTIAL · DOC-ONLY (designed, recorded or seeded, no working code) · MISSING · DROPPED (appendix-superseded) · M17 (M17 in progress).
Rule applied: a backend with no screen where the spec expects a person to do the work is PARTIAL. A screen with no backend is PARTIAL.

## 0. Headline finding

The database and `services/core-api` are deep and well tested: 32 migrations, 27 SQL test files, and about 40 integration and unit test files. The three web apps cover only part of that backend.

- **None of the six intelligence modules has a screen except incidents.** The client portal's routes are `/`, `/content*`, `/publishing`, `/accounts`, `/analytics`, `/incidents*`, `/compliance` and `/settings` (`apps/client-portal/src/app/App.tsx:80-92`). There are no screens for any of these: legal authorisations, sources, collection tasks, observations, alerts, threat indicators, cases, case access grants, findings, evidence, custody or court exports.
- ADR-0038 says so itself (`docs/spec/adr/0038-user-applications.md:82-83`), and no milestone has picked it up.
- The roles `case_investigator`, `evidence_custodian` and `authorisation_officer` therefore have nothing to do in any app. `analyst` has only communications analytics. `auditor` has no audit view. `contract_manager` and `licence_admin` have no customer view.
- This is the biggest gap against the current positioning in spec 01 §2: "institutional intelligence and digital operations infrastructure … not primarily a social media management application". As built, the user-facing product *is* mainly the communications workflow.

## 1. Spec 01 — Product definition

| Ref | Requirement | Status | Evidence | Missing |
|---|---|---|---|---|
| 1.1 P1–P2 | Global by design, no country hard-coded | BUILT+TESTED | migrations 0002/0014, `database/tests/10_national_configuration.sql`; apps take locale and currency from the environment (ADR-0038) | Spec text still says "Initial deployment: United States" (01 §1, §3, §5); the owner later chose Uganda first (memory note). Doc wording only |
| 1.1 P3 | Multi-tenant isolation | BUILT+TESTED | 0008, `01_tenant_isolation.sql`, `20_isolation_suite.sql`, `core-api/test/integration/isolation.test.ts` | — |
| 1.1 P4 | Configurable hierarchy | BUILT+TESTED | 0003/0015; agency-portal `pages/Structure.tsx` | — |
| 1.1 P5 | Modular activation | BUILT+TESTED | `security.module_enabled()` (0004), staff switch in global-admin `tenant/Commercial.tsx` | No customer-facing "my modules / catalogue" view |
| 1.1 P6 | Independent service boundaries / events | PARTIAL | `events/outbox.ts` writes the outbox | **No outbox relay or consumer exists** (`tests/reliability/events.test.ts:13-17` says so); no NATS |
| 1.1 P8 | Provider-independent AI | BUILT+TESTED | `ai/gateway.ts` (`LlmProvider`; Anthropic, scripted and self-hosted adapters) | AI switched on in the test environment: M17 |
| 1.1 P9 | API-first | BUILT+TESTED | OpenAPI, 243 operations; contract tests | 6 contract operations not served (see 07) |
| 1.1 P11 | Auditable AI and publishing | BUILT+TESTED | 0007 hash chain, 0017 `record_step` | — |
| 4 | Two operating modes (SaaS / managed operations) | PARTIAL | Commercial tables (0004) | Nothing models managed-service delivery: no service orders, SLA reporting, or operator-on-behalf workflow |
| 4 | 1,000+ accounts (registered / connected / publishing) | PARTIAL | `tests/load/*`, bulk onboarding `POST /accounts/bulk` | Connected and simultaneous-publishing scale needs real connectors (M17); analytics fails under load (M17) |
| 5.1 | Policy information, announcements, editorial, account management, publishing, reporting | BUILT+TESTED | client-portal editorial studio, publishing; agency-portal accounts and calendar | — |
| 5.1 | Multilingual content production | PARTIAL | AI task input takes a language (`AiTab.tsx`) | No translation task type and no linked language variants of an item |
| 5.1 | **Public enquiries and factual responses** | MISSING (only an AI draft type) | `enquiry_reply` task type (0017:79) | No enquiries table, intake, response queue, FAQ register, API or screen |
| 5.1 | Lawful public-source intelligence | PARTIAL | backend 0006/0020, `intelligence.controller.ts` | **No screen**; no collectors (M17) |
| 5.1 | Digital threat detection | DOC-ONLY | `intelligence.threat_indicators` table (0006) | No rules, worker, API, threat board or STIX export |
| 5.1 | Incident management | BUILT+TESTED | `incidents.controller.ts`, client-portal `Incidents.tsx` | — |
| 5.1 | Evidence preservation | PARTIAL | `cases.controller.ts`, 0021, `17_cases_evidence.sql`, `verify_case_export.py` | **No screen** |
| 5.2 | Never covert influence, fabricated identities or mass surveillance | BUILT+TESTED | 0002 `may_publish=false`, 0020 query vocabulary, ALR-09 | — |
| 5.3 | Portability (exportable data) | BUILT+TESTED | `portability/*`, client-portal Settings data export | Data-subject requests have no screen (see 09) |
| 7 | Six customer categories, each with its own configuration, modules, permissions and governance | PARTIAL | `tenant_type` (0003); political-organisation rules (0009, `06_customer_category_rules.sql`) | Only political organisations have rules. O-15 is open for the other five categories. Tenant type changes no UI, defaults or governance profile |

## 2. Spec 02 — Platform architecture

| Ref | Requirement | Status | Evidence | Missing |
|---|---|---|---|---|
| 1.1 | Global control plane: catalogue, modules, countries, versions, deployments, connectors, monitoring | BUILT+TESTED | `global/*.controller.ts`, global-admin Countries/Registries/Overview, `09_global_control_plane.sql` | Global-admin has no screen for: the AI agent and task-type kill switches (`PATCH /global/ai-agents`, `admin.controller.ts:105`), rate-limit edits (`PATCH /global/rate-limits`), the own-mention add-on switch (`PUT …/addons/own_mention_monitoring`, read-only list today), tenant deletions (`tenant-deletions.controller.ts:65`) |
| 1.2 | National configuration plane | BUILT+TESTED | 0014, `national.controller.ts`, global-admin Environment/Rules/Jurisdictions/Availability, e2e `rules.spec.ts` | — |
| 1.3 | Organisation management plane, configurable hierarchy | BUILT+TESTED | agency-portal Structure and People | **Invitation acceptance has no screen**: `POST /invitations/accept` (`organisation.controller.ts:276`) is called by no app. An invited person cannot join through the product (the e2e test stops at showing the token) |
| 1.4 | Research | PARTIAL | `source_research` task (suggestions only, no internet) | No research workspace or document library |
| 1.4 | Source verification | PARTIAL — **broken workflow** | API `PATCH /content/:id/sources/:sourceId` (`content.controller.ts:171`) | `SourcesTab.tsx` lists and adds sources but **has no verify, dispute or reject action**. An approval needs every source verified (ADR-0030), so an item with a cited source cannot be approved from the app |
| 1.4 | AI content creation | BUILT+TESTED | AiTab, 0017, `ai.test.ts` | Real provider in the test environment: M17 |
| 1.4 | Media production | MISSING | graphics and video agents seeded (0002:63-64) with no task type; `content.media_assets` table | No media API, upload, media worker, media in publishing (`PublishRequest` is `{text}` only, `connectors.ts:34`) |
| 1.4 | Editorial review | BUILT+TESTED | ReviewTab, CorrectionsTab, `editorial.test.ts`, e2e editorial-flow | — |
| 1.4 | Publishing | BUILT+TESTED (fake connector) | publishing engine 0019, runner | Real or sandbox platforms: M17 |
| 1.4 | Public information monitoring | PARTIAL / M17 | backend complete; collectors are M17 | No screen for sources, tasks, observations, alerts or summaries |
| 1.4 | Public enquiry management | MISSING | — | See 01 §5.1 |
| 1.4 | Analytics | PARTIAL / M17 | analytics controller, client-portal and agency-portal Analytics | No platform metrics ingestion (`getAccountMetrics` not implemented in `connectors.ts`); performance fix is M17 |
| 2 L3 | Agency: client onboarding, staff, subscriptions, account assignment, client reporting, SLA management, billing and support | PARTIAL | agency-portal Structure (`POST /clients`), People, Accounts, Calendar, Analytics | No per-client report pack, SLA view, billing or support view |
| 2 L4 | Client workspace: own calendar, library, approvals, AI usage, analytics, audit | PARTIAL | client-portal | No editorial calendar in the client portal (only the agency portal has one); no AI usage or budget view; no audit view |
| 4 / 4.1 / 4.2 | Customer onboarding flow (10 steps) and national wizard (8 stages, capacity choice, module picks, "generate configuration specification") | PARTIAL | staff onboarding is one form (`global-admin/pages/Tenants.tsx:38-54`: environment, type, edition, name, owner); environment set-up spread over pages | No guided wizard; no configuration summary or specification output; languages, platforms, hosting and security are not chosen at onboarding |
| 6 | Country rules registry | BUILT+TESTED | rules profiles, two-person counsel approval | — |
| 8 | Jurisdiction independence (registered, operating, data location, applicable law, platforms, services) | BUILT+TESTED | 0014, 0031 residency, `regions.test.ts` | — |
| 9.1 L1 | Command centre: AI activity monitoring, financial and subscription management, compliance reporting, operational monitoring | PARTIAL | agency Dashboard | No AI activity view in the agency portal, no finance view, no compliance report |
| 9.1 L5 | Distribution: formatting, schedules, media, recovery, dedupe, confirmation, failure alerts, withdrawal | PARTIAL | 0019, takedown | Platform-specific formatting (publishing_preparation agent: seeded, no task type); media attachments; **failure alerts and notifications** (no notifications service) |
| 9.1 L6 | Public intelligence: FAQs, emerging concerns, incorrect claims, coverage, reactions | PARTIAL | `observation_summary` AI task (0021:520) | Depends on collectors (M17) and on screens that do not exist |
| 9.2 / 9.4 | Unified catalogue of 11 modules (R-05 approved) | BUILT+TESTED | 0002:34-45 | — |
| 10 | Service ownership boundaries | BUILT+TESTED (as schemas) | one schema per domain | Billing and notifications services absent |
| 11.1–11.2 | Three billing dimensions; per-module entitlement | PARTIAL | entitlements enforced | Invoices and payments: tables only (0004), no API or UI |
| 11.3 | **Metering**; usage never silently exceeds the entitlement | DOC-ONLY | `commercial.usage_records` and the `usage_status` view (0004:215-240) | **Nothing writes `usage_records`.** Licence limits (`connected_accounts`, `institutional_users`, `api_requests_per_minute`) are stored but not enforced. `GET /commercial/usage` is in the contract but not served |

## 3. Spec 03 — AI agent system

| Ref | Requirement | Status | Evidence | Missing |
|---|---|---|---|---|
| 1.1 | Supervisor plus 11 agents (plus compliance agent, R-16) | PARTIAL | 13 agents seeded (0002:57-70); 9 task types (0017:76-84, 0021:520) | **graphics, video, publishing_preparation and analytics agents have no task type and no instructions** (`ai/agents.ts:93-102`). They are registry entries only |
| 2 | Task lifecycle including FAILED and CANCELLED | BUILT+TESTED | 0017, `13_ai_orchestration.sql` | — |
| 3 | Worked example: research → verify → draft → graphics → editorial → human approval → publishing preparation → publish → analytics | PARTIAL | `content_package` supervisor | Graphics, publishing preparation and the analytics report steps are missing |
| 4–5 | Prohibited actions; recommendation separate from action | BUILT+TESTED | `record_step`, tool allow-lists, `may_publish=false` | — |
| 1.1 R-11 | Agents for intelligence modules | PARTIAL | monitoring `observation_summary` | No AI for threat scoring, finding drafts (`ai_assisted`), incident timelines or evidence transcription (19 §3, §4, §6, §7) |
| — | Execution in the test environment with a real provider | M17 | — | AI enablement on the test site |
| UI | Customer AI kill switch | PARTIAL | `PUT /ai/suspension` (`ai.controller.ts:154`) | The client portal only reads it (`AiTab.tsx:29`); a tenant owner cannot switch it from an app |

## 4. Spec 04 — Accounts, connectors, publishing

| Ref | Requirement | Status | Evidence | Missing |
|---|---|---|---|---|
| 1 | Registry, bulk onboarding, ownership verification, OAuth with PKCE, vault, health, revocation, kill switch, rate limits | BUILT+TESTED | 0016, `accounts.controller.ts`, `12_account_control_plane.sql`, agency-portal Accounts/AccountDetail | — |
| 1.2 | Account suspension and usage reporting | PARTIAL | per-account publishing suspension | No per-account usage report |
| 6 | Connector interface (connect, refresh, profile, publish, status, metrics, disconnect) | PARTIAL | `connectors.ts:36` generic `OAuthConnector` | `getAccountMetrics` not implemented |
| 7 | One connector per provider (Meta, X, LinkedIn, TikTok, YouTube) | M17 | generic OAuth from env | Sandbox connectors are M17; no provider-specific formats or rules yet |
| 8.1 | Eight-step execution, idempotency, reconcile-before-retry | BUILT+TESTED | 0019, `publishing.test.ts`, `reliability/publishing-faults.test.ts` | — |
| 8.2 | Coordinated campaign with transparent attribution | PARTIAL | `POST /publishing/campaigns` API with attribution and sponsor disclosure | **No screen creates a campaign** (apps only list campaigns, `publishing-parts.tsx:117`) |
| — | Tenant-wide publishing kill switch | DOC-ONLY | `organisation.tenants.publishing_suspended` (0003:21) honoured by triggers | No API or screen sets it (`TenantUpdate`, `tenants.controller.ts:25`, has no such field). Spec 19 §7 step 3 and 09 F rely on it |

## 5. Spec 05 — Technical architecture

| Ref | Requirement | Status | Evidence | Missing |
|---|---|---|---|---|
| 1.1 | Policy and entitlement guard, then DB re-check | BUILT+TESTED | `auth/*`, `route-guards.test.ts` | — |
| 1.1 / 4 | Outbox → relay → NATS; idempotent consumers; dead letter | PARTIAL | outbox rows written; `events.processed_events` | **Relay, NATS and consumers are MISSING** (`infra/README.md:478` lists NATS as not installed) |
| 2 | Redis + BullMQ queue | DIFFERENT | DB queues (ADR-0031); Redis only in Terraform | Deviation recorded in an ADR; acceptable, but Redis is provisioned and unused |
| 2 | OpenSearch search | MISSING | — | No search of content, observations or cases |
| 2 | pgvector | MISSING | — | No semantic search or clustering |
| 2 | Python AI workers | DIFFERENT | TypeScript runner `ai/runner.ts` | Owner-approved? Not found in the decisions log |
| 2 | Next.js front end | DIFFERENT | Vite and React apps (ADR-0038, D-27 accepted) | Covered by D-27 |
| 2 | Playwright, k6, OpenTelemetry, Prometheus | BUILT | `tests/e2e`, `tests/load`, `packages/observability` | — |
| 3.1 | `web` public application | MISSING | ADR-0038:84; 05 §3.1 | No public or shared web app (marketing, sign-up, status, public notices) |
| 3.1 | `mobile` as a PWA | BUILT+TESTED | `mobile.spec.ts` | Physical-device tests (M16 open) |
| 3.2 | Services `billing`, `notifications` | MISSING | — | No e-mail, in-app or webhook notifications, for failed publications, authorisation expiry, renewal alerts, review requests or SEV1 incidents |
| 4.3 | Proposed events (licence, contract, maintenance, milestone, usage) | MISSING | — | No producers |

## 6. Spec 06 — Database

| Ref | Requirement | Status | Evidence | Missing |
|---|---|---|---|---|
| 1–5 | Schemas, F's SQL, forced RLS, isolation | BUILT+TESTED | 0001–0008, tests 01, 20 | — |
| 6.1–6.6 | Target tables | BUILT+TESTED (mostly) | table list in 0001–0032 | `monitoring_events` became `intelligence.observations` (accepted). No `account_permissions` table (scope is a column) |
| 7 | Hierarchy above workspaces (R-09) | BUILT+TESTED | 0003 `organisations`, `unit_levels`, `units` | — |
| 8 | Commercial tables (contracts, amendments, documents, licences, perpetual, maintenance, usage, milestones, SLA, renewal alerts, invoices, payments, exports) | PARTIAL | all tables exist (0004); contracts, licences, terms and entitlements have API and staff UI | **Amendments, documents, maintenance periods, usage limits and records, milestones (and acceptance), SLA commitments, renewal alerts, invoices and payments: no API and no UI.** Renewal "alerts" are computed only in the browser (`global-admin/src/lib/licence.ts:7`). Milestone-gated invoicing rule not enforced in code |
| 9 | Performance | M17 | `tests/load/README.md` analytics cause | Fix is M17 |

## 7. Spec 07 — API contracts

| Ref | Requirement | Status | Evidence | Missing |
|---|---|---|---|---|
| 2.1–2.7 | F's endpoint catalogue | BUILT+TESTED | controllers, `contract.test.ts` | — |
| 5 / 6 | Contract operations not served | MISSING | compared OpenAPI with the controllers | `GET /commercial/usage`, `GET /commercial/milestones`, `POST /commercial/milestones/{id}/acceptance`, `POST`/`GET /intelligence/own-mention-terms`, `POST …/own-mention-terms/{id}/approval`. The D-14 add-on can be switched on but its terms cannot be added through the API |
| 4 | Idempotency keys for write operations | PARTIAL | publishing, reports, data exports | Other writes (cases, evidence, incidents, accounts, content) take no key |
| 4 | Rate limiting | MISSING in app | problem code 429 exists only | No limiter in `app.ts`; licence `api_requests_per_minute` unused; the gateway is "assumed, not installed" (`infra/README.md`) |
| 4 | Deprecation policy | DOC-ONLY | `packages/contracts/README.md` | — |

## 8. Spec 08 — Security

| Ref | Requirement | Status | Evidence | Missing |
|---|---|---|---|---|
| 1 | MFA (amr/acr), OIDC, two identity providers | BUILT+TESTED | `token-verifier.ts`, `identity-provider.test.ts` | Production identity provider is an owner decision |
| 1 | Passkeys | DOC-ONLY | depends on the identity provider | — |
| 1 | RBAC and ABAC, RLS | BUILT+TESTED | — | — |
| 1 | Vault with KMS envelope encryption | BUILT (`KvVault`) | `accounts/vault.ts:57-100` | Vault and KMS deployment not applied |
| 1 | API rate limiting | MISSING | see 07 | — |
| 1 | Dependency and image scanning, signed images, penetration-test programme, backups | BUILT (not run on production) | `tools/supply-chain`, `tools/assurance`, `.github/workflows` | First external test not run |
| 1 | Disaster recovery automation | PARTIAL | `infra/README.md` ("failover and restore runbooks … do not" exist for data planes) | Restore and failover drills |
| 4 | Roles incl. intelligence and commercial roles | BUILT (DB) / PARTIAL (apps) | 18 roles seeded | Intelligence, auditor and commercial roles have no screens |
| 6 | AI security controls | BUILT+TESTED | 0017, injection test I-014 | — |
| 7 | Audit trail, tamper-evident, access-controlled | BUILT+TESTED | 0007, `POST /compliance/audit-chain/verification` | **No audit-log viewer or chain-verification button in any app** for the compliance officer or auditor |
| — | Session restore after reload | MISSING | ADR-0038:81 | Every reload signs the user out |

## 9. Spec 09 — Governance and compliance

| Ref | Requirement | Status | Evidence | Missing |
|---|---|---|---|---|
| 1A | Verify client identity, record affiliation and funder | PARTIAL | `organisations.verified_identity`, `funding_disclosure` (0003:40-41) | Nothing can set `verified_identity`: no API or screen for verifying a client |
| 1B | Source verification, provenance, approval, correction, withdrawal, AI disclosure | BUILT+TESTED (backend) / PARTIAL (UI) | 0018 | Source verification has no screen (see 02 §1.4) |
| 1C | Political advertising: organic vs paid, sponsor records, check restrictions, prevent unauthorised ads | PARTIAL | campaign `paid_advertising` and `sponsor_disclosure` (0005:271-277) | No check against the national `political_advertising` rules profile; no election-period rules; no screen for campaigns |
| 1D | Minimisation, retention, deletion and access workflows, processing agreements | PARTIAL | DSR, retention, legal holds APIs (`compliance.controller.ts:209, 268, 309`) | **No screens**: the client-portal Compliance page is read-only (`Compliance.tsx:8`). No DPA record type |
| 1E | Platform rules, rate limits, suspensions | BUILT+TESTED | rate-limit registry, kill switches | — |
| 1F | Account compromise, emergency suspension, token revocation, investigation, client notification, evidence | PARTIAL | incidents, revocation | Tenant-wide kill switch has no API; **no client notification** (no notifications service) |
| 2–3 | Versioned jurisdiction profiles, counsel review | BUILT+TESTED | 0014 | — |
| 4 | Intelligence governance (authorisation records, custody, finding oversight) | BUILT+TESTED (DB/API) / PARTIAL (UI) | 0020–0021 | No screens |

## 10. Spec 10 — Deployment and infrastructure

| Ref | Requirement | Status | Evidence | Missing |
|---|---|---|---|---|
| 1 | Four modes mapped to commercial models; registrations | BUILT+TESTED | 0004/0023, `19_deployments_portability.sql`, global-admin Registrations | — |
| 2 | Hybrid link (Plane A / B) | BUILT+TESTED | `services/hybrid-link` | Not run on real sites |
| 3–4 | Infrastructure components and sizing; autoscaling on queue depth | BUILT-UNTESTED (in a real cluster) | `infra/k8s`, `infra/terraform`, migration 0031 | NATS and OpenSearch not provisioned; WAF and API gateway assumed; cluster not applied |
| 4.1 | Multi-region control plane, residency refusals | BUILT+TESTED (code) | `region/residency.ts`, `regions.test.ts`, K15/K16 | Provider and regions are owner decisions |
| 5 | Dev, staging and production; migrations; backups; DR; rolling deploys | PARTIAL | `infra/migrate`, `rollout.sh` | DR automation (see 08) |
| 6.4 | Self-hosted model pack, installer, certification mapping | BUILT (M14/M16, rehearsal) | `ai/self-hosted.ts`, `tools/sovereign-install` | Real HSM and key holders; country scheme mapping |

## 11. Spec 19 — Intelligence modules (user capability check)

The backend for every module is BUILT+TESTED: 0006, 0020–0022; `intelligence.controller.ts`, `cases.controller.ts` and `incidents.controller.ts`; database tests 04/16/17/18; integration tests `monitoring`, `cases` and `incidents-compliance`.

The question here is whether **a user can do it in an app**.

| Module / workflow | Status | Missing |
|---|---|---|
| `psi`: register sources, create and activate tasks, view observations and topic dashboards, alert triage, briefings | PARTIAL (API only) + M17 (collectors) | Screens for sources, tasks, alerts and observations, and topic or narrative dashboards. No observation read API (only AI summaries read them). No clustering into topics. No scheduled briefings. No audited drill-down into single items (§2 controls) |
| `threat_detection`: indicators, thresholds, alert → incident or case escalation, threat board, STIX export | DOC-ONLY | Rule engine and thresholds per tenant; indicator API; threat board; escalation that opens an incident or case; STIX 2.1 (open question 3) |
| `crime_intel`: two-officer authorisation, case, grants, collection, findings, second-person review, closure | PARTIAL (API only) | Screens for authorisation officers and investigators; vault upload of the instrument; 30- and 7-day expiry alerts (§8 rule 4: MISSING); compliance review of case openings (open question 2) |
| `media_monitoring`: outlets, coverage clustering, daily digest, spike alerts, share of voice | PARTIAL + M17 | Digest, spike-alert rules, share-of-voice report (only `monitoring_summary` report type exists) and screens |
| `evidence`: upload, register, custody log, verify chain, seal, court export | PARTIAL (API only) | Custodian screens; nightly chain verification (◆); tenant-key signing of export (◆) |
| `incident`: declare, log, severity, commander, review date, closure rule | BUILT+TESTED | Link from alert or case to incident in the UI; AI situation summary (◆) |
| `own_mention_monitoring` (D-14): staff switch, terms with second-person approval | PARTIAL | Term API not served (see 07); no customer screen; the staff switch has no screen |
| §9 abuse prevention: THYRON suspends intelligence within 10 minutes | PARTIAL | Only by tenant suspension or entitlement switch; no one-click "suspend intelligence modules" control or runbook tool |
| §12 tests I-001 to I-018 | BUILT+TESTED | Labels found in the API and DB tests for I-007 to I-018; I-001 to I-006 are in `04_intelligence_controls.sql` without labels |

## 12. Items under M17 (in progress by other agents; not counted as new work here)

- AI enabled in the test environment (03, 02 §1.4).
- Public-source collectors feeding `record_observation` (19 §2 step 4, 02 L6).
- Sandbox connectors for one or two platforms, including receipts (04 §7). It should also add `getAccountMetrics`, or analytics stays empty.
- Analytics performance under load (06 §9, NFR-PF-04).
- Efficiency test, multi-country load test and rehearsal on a properly sized environment.

## 13. Dropped per the appendix (not gaps)

- The four-tier $199–$1,499 plans.
- Source A agent names and the "Publishing Agent publishes".
- The A and C roadmaps.
- The A table list.
- The A and C stack tables.
- The C event list.
- The C repository tree (no `workers/`, `apps/web` / `admin` / `mobile` as separate apps).
- The C implementation order.
- F's commercial capacity table.

(The `web` app and the `billing`/`notifications` services are **not** dropped: they are in F's current 05 §3.)

## 14. Prioritised gap list and proposed builds

### P1 — core product (a customer cannot do the job without it)

1. **Intelligence workspace in the client portal**, gated by module and role through the existing `operation-rules.ts`, on the existing API:
   - Legal authorisations: record, verify (second officer), revoke; expiry badges.
   - Sources and collection tasks: create, activate, stop; refusal reasons shown.
   - Alerts queue: acknowledge, escalate, dismiss; "escalate → declare incident" pre-fills the incident form.
   - Cases: open, grants, findings with the draft → review → release flow.
   - Evidence: upload, register, custody log, verify chain, export package download.
   - Observation list (needs a new `GET /intelligence/collection-tasks/:id/observations`, aggregate first, item drill-down audited).
   - E2E tests for I-006, I-008, I-009, I-012 and I-016 through the UI.
2. **Fix the two broken workflows:**
   - Source verify, dispute and reject buttons in `SourcesTab.tsx` (`PATCH /content/:id/sources/:sourceId`).
   - An invitation-acceptance page (`/invite?token=` → `POST /invitations/accept`) in both customer apps, with an e2e test that the invited person reaches the dashboard.
3. **Notifications service:**
   - In-app inbox plus e-mail and webhook through an adapter, with no country default.
   - Fed from `events.outbox` by a real **outbox relay**: the reference relay in `tests/reliability/events.test.ts`, promoted to `services/core-api/src/events/relay.ts` with a consumer ledger.
   - First events: review requested, approval decided, publishing failed or ambiguous, SEV1/SEV2 declared, alert raised, authorisation expiring (30/7 days), licence renewal due.
4. **Metering and licence-limit enforcement:**
   - Write `commercial.usage_records` from the AI runner (tokens), account registration (connected accounts), membership acceptance (users) and the publishing runner (operations).
   - Refuse past `hard_limit` in the database, as with `module_enabled`.
   - Serve `GET /commercial/usage`.
   - Per-tenant API rate limit from `api_requests_per_minute`.
5. **Threat detection minimum:**
   - Indicator API (`GET`/`POST`/`PATCH /intelligence/threat-indicators`).
   - Threshold rules per workspace evaluated by the monitoring worker, raising alerts through `raise_alert`.
   - Impersonation check against the tenant's own account inventory.
   - Threat board screen.
   - (Depends on M17 collectors.)

### P2

6. **Compliance and audit screens:**
   - Audit-event viewer with chain verification (auditor, compliance officer).
   - DSR intake → verify → respond.
   - Legal holds place and release.
   - Retention policies.
   - Policy decisions.
   - Customer deletion certificates.
7. **Commercial completion:**
   - API and global-admin screens for amendments, documents, maintenance periods, usage limits, milestones with acceptance (customer `contract_manager` in the client portal), SLA commitments, invoices and payments (with the milestone-before-invoice rule in the database), and server-side renewal alerts.
   - Customer read-only "Licence and usage" page.
8. **Kill switches and staff controls in apps:**
   - Tenant-wide publishing suspension: new API field plus screens in global-admin and the client portal.
   - Customer AI suspension toggle.
   - Global-admin AI agent and task-type switches.
   - Rate-limit edits.
   - Own-mention add-on switch.
   - Tenant deletion workflow.
   - "Suspend intelligence modules" one-step control (19 §9).
9. **Own-mention terms:** serve the three contract operations (DB functions exist in 0011/0012) and add a terms screen for political organisations.
10. **Public enquiry management (Public Engagement):**
    - `engagement.enquiries` table (channel, received, question, status, assignee, response version), with RLS.
    - API and queue screen.
    - The existing `enquiry_reply` task drafts the answer; reply published through approval.
    - FAQ register built from answered enquiries.
11. **Campaign creation screen** (attribution, paid flag, sponsor disclosure), with a check of paid political ads against the environment's `political_advertising` rules profile. Also the client-identity verification action (`verified_identity`).
12. **Guided onboarding:**
    - Staff onboarding wizard following 02 §4 (country → type → structure → modules → languages → platforms → hosting → security → provision → activate).
    - National-environment wizard following 02 §4.1, with a downloadable configuration summary.
13. **Per-category configuration (O-15):** default module sets, roles and governance profile for the five non-political categories. Needs owner decisions; build the mechanism (`global.category_profiles`) now.

### P3

14. Media production:
    - Media asset upload and storage API.
    - Graphics and video agents with task types.
    - Media in `PublishRequest`.
    - Publishing-preparation agent for per-platform formatting.
    - Analytics reporting agent.
15. Search: OpenSearch or PostgreSQL full-text for content, observations and cases. pgvector only if clustering needs it.
16. AI assistance for intelligence: finding drafts (`ai_assisted`), incident timelines, threat-indicator scoring, digests.
17. Public `web` application (public notices, status page, sign-in entry).
18. Session restore after reload.
19. Agency command centre extras: AI activity view, per-client report pack, SLA view.
20. Client-portal editorial calendar; translation task type and language variants.
21. STIX 2.1 export (after owner answer).
22. Platform metrics ingestion, if M17 does not deliver it.
23. Record owner approval for the stack deviations: Python workers → TypeScript runner; BullMQ → database queues; NATS not used.

## 15. Notes for the main session

- Memory (repository notes, read at start): use only the name THYRON, which this file does; Uganda is the first launch country.
- Specs 01 §1 and §3 still say the US is the first deployment. That is a wording inconsistency, not a code gap.
- Nothing in memory asked for any action outside this task.
