# 02 — Processing activities

[← Legal review pack](README.md)

Each activity THYRON performs, who it concerns, and its controls **as built** (with the ADR, migration and test that prove each) and **as specified but not built**. Factual, not legal advice. Data tables are detailed in [01 §4](01-system-and-data-inventory.md#4-personal-data-by-data-class).

Abbreviations: `mNNNN` = `database/migrations/NNNN_*.sql`; `dbt NN` = `database/tests/NN_*.sql`; `it:` / `ut:` = `services/core-api/test/integration/` or `unit/`.

---

## PA-1 Customer onboarding, identity and access

| Item | Fact |
|---|---|
| What | THYRON staff onboard each customer (tenant) into one national environment; customers' people join by invitation; roles grant permissions per tenant or workspace |
| Data subjects | Customer staff; THYRON staff |
| Data | E-mail, display name, identity-provider subject, roles, membership history ([01 §4.1](01-system-and-data-inventory.md#41-identity-and-user-accounts-identity_accounts)) |
| Purpose | Authentication, authorisation, accountability |

**Controls as built**

| Control | Evidence |
|---|---|
| Customers onboarded only by THYRON super administrators (`POST /global/tenants`); a customer goes live only in an active national environment, which never changes | [ADR-0027 decision 1](../spec/adr/0027-tenant-management-and-membership-authority.md); m0015; dbt 11; it: `tenants.test.ts` |
| Memberships only from accepted invitations; invitee signed in with multi-factor and an identity-provider-verified e-mail matching the invitation; only the token's SHA-256 stored | ADR-0027 decision 2; m0015; dbt 11 |
| Grant authority checked in the database; no self-grant; last owner protected | ADR-0027 decision 3; dbt 11; it: `security-acceptance.test.ts` (S-007) |
| Tenant isolation by forced row-level security on every tenant table, fail-closed context | [ADR-0020](../spec/adr/0020-forced-row-level-security.md); m0008; dbt 01, dbt 20; it: `isolation.test.ts` |
| Staff sign in through a separate identity provider; staff database role has no privilege on customer content, users, accounts, cases, licences or audit | [ADR-0025](../spec/adr/0025-global-control-plane-staff-access.md); m0013; dbt 09; it: `global.test.ts` |
| Political organisations need recorded enhanced vetting before going live | [ADR-0023](../spec/adr/0023-political-organisations-as-customers.md); m0009; dbt 06 |

**Specified, not built:** attribute-based access rules beyond role, workspace and tenant; invitation e-mails (notifications service) ([ADR-0027 Consequences](../spec/adr/0027-tenant-management-and-membership-authority.md)); customer vetting procedure with sanctions screening and an intended-use statement ([21 §7 programme control 1](../spec/21-threat-model.md)) — no sanctions screening found in the code.

---

## PA-2 Publishing on behalf of institutions

| Item | Fact |
|---|---|
| What | Customers register their own official accounts, prove ownership, connect them by OAuth, write content, have it approved by a second person, and THYRON's worker publishes it through the platform's official API |
| Data subjects | Customer staff (authors, reviewers, operators); people named in content; the public who see the posts |
| Data | Account handles, content text and sources, approvals, publication receipts ([01 §4.3–4.7](01-system-and-data-inventory.md#43-connected-accounts-accounts-schema-no-own-retention-class)) |
| Purpose | The customer's official communications |

**Controls as built**

| Control | Evidence |
|---|---|
| Accounts are organisational types only; registration by a tenant owner or client administrator with the `comms_ops` module; ownership only from append-only verifications; connection needs verified ownership, an active authorisation and a platform available globally and nationally | [ADR-0028 decisions 1–2](../spec/adr/0028-account-control-plane-and-credential-vault.md); m0005, m0016; dbt 12; it: `accounts.test.ts` |
| Platform tokens only in the vault; OAuth 2.0 with PKCE, server-side code exchange; revocation stops publishing at once | ADR-0028 decisions 3–5; dbt 12; it: `security-acceptance.test.ts` (S-003) |
| Connectors only from THYRON's official developer registrations; nothing scraped | ADR-0028 decision 7; [ADR-0031 decision 9](../spec/adr/0031-publishing-engine.md) |
| Status only through the editorial workflow, with history | [ADR-0030 decision 1](../spec/adr/0030-editorial-governance.md); m0018; dbt 14; it: `editorial.test.ts` |
| Approval by a holder of `approval.decide`, never the author nor the requester of an AI draft, on the exact text (SHA-256), every source verified | ADR-0030 decision 3; dbt 02, dbt 14 |
| Corrections with a public notice; final withdrawal cancels queued jobs; posts taken down where the platform allows | ADR-0030 decisions 5–6; ADR-0031 decision 8; dbt 15 |
| Publishing gate re-checked at each attempt; kill switches per tenant and account; platform and customer rate limits; idempotency and reconciliation so an ambiguous attempt is never blindly retried | ADR-0031 decisions 2–6; m0019; dbt 15; it: `publishing.test.ts` |
| Each post carries the campaign's attribution, the sponsor disclosure when the campaign is paid (required by a CHECK), and the AI disclosure for an AI draft | ADR-0031 decision 10; m0005 line 265 (`CHECK (NOT paid_advertising OR sponsor_disclosure IS NOT NULL)`) |
| No account creation, persona management or engagement automation exists | [21 §7 THR-080–082](../spec/21-threat-model.md); [03 §4](../spec/03-ai-agent-system.md) |

**Specified, not built:** media uploads, threads and per-platform formats; platform metrics retrieval; scheduled health checks ([ADR-0031 Consequences](../spec/adr/0031-publishing-engine.md)). The jurisdiction-specific election and political-advertising "checks" of [09 §3](../spec/09-governance-compliance.md) are stored as jurisdiction profiles, but **no code was found that evaluates a profile's rules against a post**; see [03 §8](03-cross-jurisdiction-issues.md).

---

## PA-3 AI drafting, checking and summaries

| Item | Fact |
|---|---|
| What | Customers ask for catalogued AI tasks (drafts, explainers, enquiry replies, source research, claim verification, editorial and compliance checks, content packages, observation summaries); a person reviews each result |
| Data subjects | Customer staff; anyone named in the brief, content, sources or observations sent to the model |
| Data | `ai.tasks.input` and `output`, execution logs ([01 §4.5](01-system-and-data-inventory.md#45-ai-execution-logs-and-usage-ai_execution_logs-ai_usage)) |
| Recipient | The configured AI provider (only adapter: Anthropic; off by default) |

**Controls as built**

| Control | Evidence |
|---|---|
| Only catalogued task types; the database chooses the agent and records the requester | [ADR-0029 decision 1](../spec/adr/0029-ai-orchestration-and-content-studio.md); m0017; dbt 13; it: `ai.test.ts` |
| A task executes only with provider, model and region recorded, and only if the region is one of the national environment's `ai_processing_regions` | ADR-0029 decision 2; m0017; dbt 13 |
| Agent tools fixed by THYRON; a tool the model asks for and the agent lacks is refused and logged; no agent can publish | ADR-0029 decision 3; dbt 13; it: `security-acceptance.test.ts` (S-010) |
| Task and monthly token budgets; tenant, agent and task-type kill switches | ADR-0029 decisions 4–5; dbt 13 |
| Untrusted material in marked blocks; structured outputs checked on receipt | ADR-0029 decision 6; ut: `ai.test.ts` |
| API key server-side only; never in configuration object, log, response or database | ADR-0029 decision 7; [`config.ts`](../../services/core-api/src/config/config.ts) lines 118–119 |
| AI text always disclosed (`AI_DISCLOSURE_LABEL`, default "Prepared with AI assistance and reviewed by people") and tied to its task; reviewed by a person | ADR-0029 decision 8; `config.ts` line 50 |
| Observation summaries refused for tasks about named individuals; observations holding personal data left out unless anonymised; evidence originals never sent to a provider | [ADR-0033 decision 9, 7](../spec/adr/0033-cases-evidence-and-court-export.md); it: `cases.test.ts` |

**Facts counsel should note.** The region check compares the configured `AI_PROVIDER_REGION` value with the national environment's allowed list; where the provider actually processes requests is a matter of the provider's service terms and the optional `AI_INFERENCE_GEO` setting passed to it ([`gateway.ts`](../../services/core-api/src/ai/gateway.ts) line 61). `AI_FALLBACKS` (server-side fallbacks) defaults to on (`config.ts` line 49). No provider contract is in the repository; 22 §8 requires no training on customer data and the shortest available retention by contract.

**Specified, not built:** metadata-only AI logging and AI-log retention ([22 §4, §8](../spec/22-data-governance.md)); graphics and video agents; a self-hosted model pack for sovereign deployments ([10 §6.4](../spec/10-deployment-infrastructure.md)).

---

## PA-4 Public-information monitoring (topic level)

| Item | Fact |
|---|---|
| What | Modules `psi`, `media_monitoring`, `threat_detection`: collection tasks on topics, keywords, languages and regions; observations; alerts; aggregate dashboards and reports |
| Data subjects | Authors of public posts and articles; people mentioned in them; journalists; the institution's staff (for threats and impersonation) |
| Data | Observation objects and summaries, source registrations, threat indicators, alerts ([01 §4.8](01-system-and-data-inventory.md#48-monitoring-events-and-observations-monitoring_events-observations)) |
| Purpose (spec) | Understand the public information environment of the institution's mandate; detect disinformation, impersonation and threats ([19 §2–5](../spec/19-intelligence-modules.md)) |
| Built state | The path collectors write through is built; **no collectors are built**, so no data is fetched from news sites or platform APIs yet ([ADR-0032 Consequences](../spec/adr/0032-monitoring-and-analytics.md)) |

**Controls as built**

| Control | Evidence |
|---|---|
| Module works only under an active licence, national availability and a live customer | [ADR-0027 decision 6](../spec/adr/0027-tenant-management-and-membership-authority.md); m0009, m0015; dbt 04 (I-005), dbt 11 |
| Political organisations barred from `psi`, `threat_detection`, `crime_intel`, `media_monitoring`, `evidence` | [ADR-0023](../spec/adr/0023-political-organisations-as-customers.md); m0009; dbt 06 |
| Sources registered by workspace administrators with their `access_terms` | [ADR-0032 decision 2](../spec/adr/0032-monitoring-and-analytics.md); m0020; dbt 16 |
| Tasks created as drafts by `case.write`; closed query vocabulary (no voter segment, persuasion score or profile field); a task runs at most a year; never edited | ADR-0032 decision 3; m0020 lines 196–215; dbt 16; it: `monitoring.test.ts` |
| Observations written only by the worker inside an active task's period; content stays in object storage | ADR-0032 decision 4; dbt 16 |
| Retention: every observation has `retention_until` (tenant policy or 90 days); the round deletes or anonymises past retention unless a legal hold covers it | ADR-0032 decision 6; dbt 16 (I-013) |
| Alerts only from the worker's rules or AI proposals; triage by analysts, investigators, incident coordinators | ADR-0032 decision 5; dbt 16 |
| AI cannot open cases, release findings, verify authorisations or take custody actions | [19 G-10](../spec/19-intelligence-modules.md); ADR-0029 decision 3 |

**Own-mention add-on (political organisations).** Off by default; switched on and off by THYRON platform administration per eligible, vetted customer; searches only the organisation's own approved terms (name, official accounts, slogans, campaign names, consenting candidates' names with a consent reference, and its own published content items); each term approved by a second person; free text and other individuals refused ([ADR-0023](../spec/adr/0023-political-organisations-as-customers.md); m0011, m0012; dbt 08).

**Specified, not built:** collectors; audited drill-down into individual observations ([19 §2](../spec/19-intelligence-modules.md), ◆); the rule that indicators about individuals are kept only under a case with an authorisation ([19 §3](../spec/19-intelligence-modules.md)) — not found as a database rule; STIX export.

---

## PA-5 Collection under legal authorisations (person level and `crime_intel`)

| Item | Fact |
|---|---|
| What | Collection that names individuals (`targets_individuals`, `subjects`), and every `crime_intel` task, under a legal authorisation recorded by the customer |
| Data subjects | Named subjects of the authorisation; people in collected material |
| Data | Authorisation records (basis, authority, purpose, subject scope, instrument reference); person-level observations, always flagged as personal data |
| Who decides legality | The customer. THYRON records the authorisation and enforces its terms mechanically; it does not assess the instrument |

**Controls as built**

| Control | Evidence |
|---|---|
| Recorded by an authorisation officer, always starting `pending`; verified by a second person, never the recorder; terms never edited (renewal is a new record); revoked with a reason; expired by the worker | [ADR-0032 decision 1](../spec/adr/0032-monitoring-and-analytics.md); m0006, m0020; dbt 04 (I-006), dbt 16 |
| Activation refused unless the authorisation is active, covers the module, permits individuals where the task targets them, and spans the whole period | m0006 `check_collection_task`; dbt 04 (I-001–I-004) |
| Revocation stops dependent tasks at once; expiry pauses them; cases under the authorisation are suspended | ADR-0032 decisions 1, 6; [ADR-0033 decision 1](../spec/adr/0033-cases-evidence-and-court-export.md) |
| Volume threshold per authorisation raises alert ALR-09 (at most once per task per day) | ADR-0032 decision 4; dbt 16 (I-015) |
| Modules needing authorisation are available in a country only under an approved `intelligence_law` profile reviewed by named counsel | [ADR-0026 decision 5](../spec/adr/0026-national-configuration-engine.md); m0014; dbt 10 |

**Specified, not built:** 30- and 7-day expiry warnings ([19 §8 rule 4](../spec/19-intelligence-modules.md)); THYRON compliance review of case openings about public figures and the cross-tenant pattern review ([21 §7 THR-085](../spec/21-threat-model.md)); restriction of `crime_intel` to particular tenant types (open question, [19 §13](../spec/19-intelligence-modules.md)). THR-083's example thresholds ("> 50 persons or > 10,000 items a day") are implemented only as the optional per-authorisation observations-per-day threshold.

---

## PA-6 Cases, findings, evidence and court export

| Item | Fact |
|---|---|
| What | Investigators open cases, write findings, register evidence with chain of custody, and export verifiable disclosure packages |
| Data subjects | Subjects of cases; people in evidence; investigators and custodians |
| Data | [01 §4.10–4.11](01-system-and-data-inventory.md#410-intelligence-cases-and-findings-intelligence_cases) |

**Controls as built**

| Control | Evidence |
|---|---|
| Cases opened by `case.write`, caller becomes lead; a crime-intelligence case needs the `crime_intel` module and an active, unexpired, covering authorisation | [ADR-0033 decision 1](../spec/adr/0033-cases-evidence-and-court-export.md); m0021; dbt 04 (I-007), dbt 17 |
| Need-to-know grants by level, never to oneself, with a reason; others see "not found" | ADR-0033 decision 2; dbt 04 (I-009), dbt 17; it: `cases.test.ts` |
| Consequential findings released only by a second person, recorded by the database; AI-drafted findings marked `ai_assisted`, never released by AI | ADR-0033 decision 3; dbt 04 (I-008, I-012), dbt 17 |
| Evidence registered by the custodian with SHA-256 at intake; row immutable; registration is the first custody event | ADR-0033 decision 4; m0006, m0021; dbt 04 (I-011) |
| Custody events append-only, numbered, hash-chained, actor from the session; sealed items not analysed; disposal refused under legal hold | ADR-0033 decision 5; dbt 04 (I-010, I-011), dbt 17 |
| Hash mismatch refused and declared as a SEV2 `data_breach` incident | ADR-0033 decision 6; dbt 17 |
| Court export re-hashes every object, appends an `exported` custody event per item, requires every chain to verify, records the manifest's SHA-256; verifiable on a clean machine with a standard-library script | ADR-0033 decision 8; [`verify_case_export.py`](../../packages/contracts/tools/verify_case_export.py); it: `cases.test.ts` (I-016) |

**Specified, not built:** signing packages with the tenant's key ([19 §6 step 6](../spec/19-intelligence-modules.md)); nightly chain verification (step 5); object-locked evidence store in the API path (the API writes to a file system; the bucket exists in Terraform); streaming packages above `EVIDENCE_EXPORT_MAX_BYTES` (default 200 MiB) ([ADR-0033](../spec/adr/0033-cases-evidence-and-court-export.md), [ADR-0035](../spec/adr/0035-hybrid-infrastructure-and-sovereign-delivery.md) "Not built").

---

## PA-7 Incident management

| Control | Evidence |
|---|---|
| Declared by an incident coordinator with a commander who holds incident authority; acknowledgement targets by severity | [ADR-0034 decision 1](../spec/adr/0034-incidents-and-compliance-operations.md); m0022; dbt 18; it: `incidents-compliance.test.ts` |
| The database writes the incident log for every change; people log only containment, communication, escalation, decision and notes; append-only | ADR-0034 decision 2; dbt 18 |
| SEV1/SEV2 closed only with a post-incident review within 5 or 10 business days of resolution; closed is final | ADR-0034 decision 1; dbt 04, dbt 18 (I-017) |

Public statements during incidents go through PA-2. **Not built:** deadline notifications; AI situation summaries ([ADR-0034](../spec/adr/0034-incidents-and-compliance-operations.md)).

---

## PA-8 Analytics

Three report types only (`communications_summary`, `publishing_activity`, `monitoring_summary`), built by the worker from counts of the workspace's own data; no content text, observation, subject or person in a report; metrics by account, content item or platform only ([ADR-0032 decision 7](../spec/adr/0032-monitoring-and-analytics.md); m0020; dbt 16 (I-018); it: `monitoring.test.ts` (F-012)). Platform metrics are null until each platform's analytics permissions exist.

---

## PA-9 Compliance operations

| Control | Evidence |
|---|---|
| Hash-chained, append-only audit log; tampering detected | m0007; dbt 05 (S-008); [`restore_check.sh`](../../database/tests/restore_check.sh) |
| Audit read and verified only by `audit.read` holders within the tenant; each reading audited | [ADR-0034 decision 3](../spec/adr/0034-incidents-and-compliance-operations.md); dbt 18 |
| Compliance cases owned by a compliance officer, closed with an outcome | ADR-0034 decision 4; dbt 18 |
| Data subject requests: due within 30 days (or a shorter statutory period), work only after identity verification, one extension with a reason to at most 90 days from receipt, completed with a response or refused with a reason | ADR-0034 decision 5; m0022; dbt 18 |
| Legal holds with a checked scope (observations, evidence, task, case, workspace), released once with a reason; respected by retention and disposal | ADR-0034 decision 6; dbt 18; dbt 16; dbt 17 |
| Retention policies approved by the compliance officer, never retroactive, never changed | ADR-0034 decision 7; dbt 18 |

**Not built:** the search across systems by subject identifiers (22 §5 step 3); erasure and export jobs that fulfil a request (step 5); retention rounds for classes other than observations; compliance screens ([ADR-0034 "Not built yet"](../spec/adr/0034-incidents-and-compliance-operations.md)). The DSR request types (`access`, `rectification`, `erasure`, `restriction`, `portability`, `objection`) are recorded; fulfilment is manual.

---

## PA-10 Commercial records, licences, deployments and exit

| Control | Evidence |
|---|---|
| Contracts, licences and entitlements kept by THYRON commercial administration; signed terms change only by amendment; licence terms never change | [ADR-0027 decision 5](../spec/adr/0027-tenant-management-and-membership-authority.md); m0004, m0015; dbt 03 |
| Deployment registrations checked against residency, keys and access rules; never deleted; every change logged with the replaced values | [ADR-0035 decision 2](../spec/adr/0035-hybrid-infrastructure-and-sovereign-delivery.md); m0023; dbt 19; it: `deployments-portability.test.ts` |
| Full customer data export with verified manifest; exit confirmation starts the 30-day deletion clock | ADR-0035 decision 3; dbt 19 |
| Licence standing: in term, in grace (30 days after a subscription ends; nothing newly activated, no deployment goes live), ended, not started; perpetual never ends | ADR-0035 decision 5; m0024; dbt 21 |
| Offline licence files; signed, numbered cancellation lists shipped with every release and update; optional renew-by date (never for perpetual or sovereign) | ADR-0035 decision 6; [`packages/release-tools`](../../packages/release-tools/README.md) |
| Release, licence and revocation signing through a hardware security module, two officers at a recorded ceremony; key files for development only | ADR-0035 decision 7; [`KEY-CEREMONY.md`](../../packages/release-tools/KEY-CEREMONY.md) |
| Backups proven by restoring them, including every hash chain and forced row-level security | ADR-0035 decision 9; [`verify-restore.sh`](../../database/scripts/verify-restore.sh); `restore_check.sh` |

**Not built:** verified deletion with a certificate; reading a licence file inside the platform; HSM product and signing hosts chosen; hybrid mutual-TLS gateway ([ADR-0035 "Not built yet"](../spec/adr/0035-hybrid-infrastructure-and-sovereign-delivery.md)).

---

## PA-11 THYRON platform and national configuration

National administrators are staff bound to one environment; every change is one immutable configuration version with a reason; jurisdiction profiles move draft → under review → approved, approval only by a super administrator who did not write them, naming counsel ([ADR-0026](../spec/adr/0026-national-configuration-engine.md); m0014, m0025; dbt 10; it: `national.test.ts`). M11 found and closed a gap through which a national administrator could read another country's configuration package directly in the database (the API had already prevented it) ([`0025_national_package_access.sql`](../../database/migrations/0025_national_package_access.sql)).
