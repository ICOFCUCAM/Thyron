# 04 — Controls evidence index

[← Legal review pack](README.md)

Each control, where it is enforced and the evidence for it in the repository. For counsel and auditors. Factual; not legal advice and not a statement that any control satisfies any law.

**How to read it.** *Layer*: DB = a database rule (trigger, CHECK, row-level security, grant) that holds whatever the application does; API = the core API; Infra = Terraform or Kubernetes policy; Tool = a standalone tool. *Status*: **Built** = implemented and covered by the named automated test; **Partial** = built with a named gap; **Specified** = in `docs/spec` only. Database tests run on every change in CI through [`database/tests/run.sh`](../../database/tests/run.sh); API tests are in `services/core-api/test`.

Paths: migrations in [`database/migrations/`](../../database/migrations/), database tests in [`database/tests/`](../../database/tests/), API tests in [`services/core-api/test/`](../../services/core-api/test/), ADRs in [`docs/spec/adr/`](../spec/adr/README.md).

## 1. Isolation, identity and access

| ID | Control | Layer | Migration | Test | ADR / spec | Status |
|---|---|---|---|---|---|---|
| C-01 | Forced row-level security on every tenant table; non-owner application roles; context fails closed | DB | 0001, 0008 | `01_tenant_isolation.sql`; `20_isolation_suite.sql` (generated over every table with `tenant_id`); `integration/isolation.test.ts` | [ADR-0020](../spec/adr/0020-forced-row-level-security.md) | Built |
| C-02 | Memberships only from accepted invitations with verified e-mail and multi-factor sign-in; token stored as SHA-256 | DB, API | 0015 | `11_tenant_management.sql`; `integration/tenants.test.ts`; `unit/invitation-token.test.ts` | [ADR-0027](../spec/adr/0027-tenant-management-and-membership-authority.md) | Built |
| C-03 | Grant authority checked in the database; no self-grant; last owner protected; token role claims ignored | DB, API | 0015 | `11_tenant_management.sql`; `integration/security-acceptance.test.ts` (S-007) | ADR-0027 | Built |
| C-04 | Authentication required on every route; revoked or suspended principals refused at once | API | 0010 | `07_principal_resolution.sql`; `integration/security-acceptance.test.ts` (S-002, S-003); `unit/token-verifier.test.ts` | [08 §1](../spec/08-security.md) | Built |
| C-05 | THYRON staff separate identity provider; staff roles without access to customer content, users, accounts, cases, licences, audit | DB, API | 0013 | `09_global_control_plane.sql`; `integration/global.test.ts` | [ADR-0025](../spec/adr/0025-global-control-plane-staff-access.md) | Built |
| C-06 | National administrators confined to one environment, including the configuration package | DB | 0014, 0025 | `10_national_configuration.sql`; `integration/national.test.ts` | [ADR-0026](../spec/adr/0026-national-configuration-engine.md) | Built |
| C-07 | Commercial administrators keep commercial records only | DB | 0015 | `11_tenant_management.sql` | ADR-0027 decision 5 | Built |
| C-08 | Just-in-time privileged access ≤ 4 h, approved and logged | — | 0023 (records `vendor_access` only) | — | NFR-SE-09 ([20 §6](../spec/20-non-functional-requirements.md)) | Specified |

## 2. Customer categories and modules

| ID | Control | Layer | Migration | Test | ADR / spec | Status |
|---|---|---|---|---|---|---|
| C-09 | Module use needs an active licence, national availability, a live customer and a module not withdrawn | DB | 0009, 0015 | `04_intelligence_controls.sql` (I-005); `11_tenant_management.sql` | ADR-0027 decision 6 | Built |
| C-10 | Political organisations barred from intelligence and evidence modules; enhanced vetting before going live | DB | 0009 | `06_customer_category_rules.sql` | [ADR-0023](../spec/adr/0023-political-organisations-as-customers.md); D-13 | Built |
| C-11 | Own-mention add-on: off by default, staff switch, own approved terms only, candidate names need a consent reference, second-person approval of terms | DB | 0011, 0012 | `08_own_mention_addon.sql` | ADR-0023; D-14, D-14a | Built |
| C-12 | Customer vetting with sanctions screening and intended-use statement | — | — | — | [21 §7](../spec/21-threat-model.md) programme control 1; RSK-013 | Specified |

## 3. Accounts, content, editorial and publishing

| ID | Control | Layer | Migration | Test | ADR / spec | Status |
|---|---|---|---|---|---|---|
| C-13 | Account lifecycle in the database; ownership only from append-only verifications; connection only with verified ownership and active authorisation | DB | 0016 | `12_account_control_plane.sql`; `integration/accounts.test.ts` | [ADR-0028](../spec/adr/0028-account-control-plane-and-credential-vault.md) | Built |
| C-14 | Platform tokens only in the vault; OAuth with PKCE; in-memory vault refused in production; tokens never in logs or prompts | API, DB | 0005, 0016 | `12_account_control_plane.sql`; `unit/accounts.test.ts`; `unit/config.test.ts`; S-006 log redaction in [`logger.test.ts`](../../packages/observability/test/logger.test.ts) | ADR-0028 | Built |
| C-15 | Approval on the exact text by a holder of `approval.decide`, never the author or AI requester, sources verified | DB | 0005, 0018 | `02_publishing_controls.sql`; `14_editorial_governance.sql`; `integration/editorial.test.ts` | [ADR-0030](../spec/adr/0030-editorial-governance.md) | Built |
| C-16 | Corrections with public notice; final withdrawal cancels jobs; takedown where the platform allows | DB, API | 0018, 0019 | `14_editorial_governance.sql`; `15_publishing_engine.sql` | ADR-0030; [ADR-0031](../spec/adr/0031-publishing-engine.md) | Built |
| C-17 | No duplicate publication; gate re-checked at each attempt; kill switches; rate limits | DB, API | 0019 | `15_publishing_engine.sql`; `integration/publishing.test.ts`; `unit/publishing.test.ts` | ADR-0031 | Built |
| C-18 | Attribution on every post; sponsor disclosure required for paid campaigns; AI disclosure on AI drafts | DB, API | 0005, 0019 | `15_publishing_engine.sql`; `integration/publishing.test.ts` | ADR-0031 decision 10; [09 §1 B–C](../spec/09-governance-compliance.md) | Built |
| C-19 | Jurisdiction-specific election, political-advertising and campaign-finance checks against content | — | 0002 (profile storage only) | — | [09 §3](../spec/09-governance-compliance.md) | Specified |

## 4. AI

| ID | Control | Layer | Migration | Test | ADR / spec | Status |
|---|---|---|---|---|---|---|
| C-20 | Catalogued task types only; agent chosen by the database | DB | 0017 | `13_ai_orchestration.sql`; `integration/ai.test.ts` | [ADR-0029](../spec/adr/0029-ai-orchestration-and-content-studio.md) | Built |
| C-21 | Tools fixed per agent and checked at every step; prompt injection cannot change tools; no agent publishes | DB, API | 0002, 0017 | `13_ai_orchestration.sql`; `integration/security-acceptance.test.ts` (S-005, S-010) | ADR-0029 | Built |
| C-22 | AI runs only in a region the national environment allows for AI processing | DB | 0014, 0017 | `13_ai_orchestration.sql` | ADR-0029 decision 2 | Built (checks the configured region) |
| C-23 | Budgets and kill switches (tenant, agent, task type) | DB | 0017 | `13_ai_orchestration.sql` | ADR-0029 decisions 4–5 | Built |
| C-24 | Observation summaries exclude named-individual tasks and un-anonymised personal data; evidence originals never sent to a provider | DB, API | 0021 | `integration/cases.test.ts` (I-014) | [ADR-0033](../spec/adr/0033-cases-evidence-and-court-export.md) decision 9 | Built |
| C-25 | Metadata-only AI logging option; AI-log retention | — | — | — | [22 §4, §8](../spec/22-data-governance.md) | Specified |

## 5. Monitoring, authorisations, cases and evidence

| ID | Control | Layer | Migration | Test | ADR / spec | Status |
|---|---|---|---|---|---|---|
| C-26 | Person-level and `crime_intel` collection only under an active, verified, covering authorisation within its period | DB | 0006, 0020 | `04_intelligence_controls.sql` (I-001–I-004); `16_monitoring_analytics.sql` | [ADR-0032](../spec/adr/0032-monitoring-and-analytics.md); [19 G-3, G-4](../spec/19-intelligence-modules.md) | Built |
| C-27 | Two-person rule for authorisations; never edited; revocation stops tasks; expiry by the worker | DB | 0006, 0020 | `04_intelligence_controls.sql` (I-006); `16_monitoring_analytics.sql` | ADR-0032 decision 1 | Built |
| C-28 | Authorisation-requiring modules available only under an approved `intelligence_law` profile; environment activation needs an approved `data_protection` profile; profile approval by a second person naming counsel | DB | 0014 | `10_national_configuration.sql` | ADR-0026 decisions 4–5 | Built |
| C-29 | Closed query vocabulary; no voter, persuasion or person report | DB, API | 0020 | `16_monitoring_analytics.sql` (I-018); `integration/monitoring.test.ts` | ADR-0032 decisions 3, 7 | Built |
| C-30 | Volume threshold per authorisation raises ALR-09 | DB | 0020 | `16_monitoring_analytics.sql` (I-015) | ADR-0032 decision 4 | Built |
| C-31 | Observation retention with deletion or anonymisation, respecting legal holds | DB, worker | 0020, 0022 | `16_monitoring_analytics.sql` (I-013); `18_incidents_compliance.sql` | ADR-0032 decision 6 | Built (observations only) |
| C-32 | Need-to-know case access by level; "not found" without access | DB | 0006, 0008, 0021 | `04_intelligence_controls.sql` (I-009); `17_cases_evidence.sql` | ADR-0033 decision 2 | Built |
| C-33 | Second-person release of consequential findings, reviewer recorded by the database | DB | 0006, 0021 | `04_intelligence_controls.sql` (I-008, I-012); `17_cases_evidence.sql` | ADR-0033 decision 3 | Built |
| C-34 | Evidence immutable after intake; hash-chained custody; mismatch refused and declared as SEV2 incident; disposal blocked by legal hold | DB, API | 0006, 0021 | `04_intelligence_controls.sql` (I-010, I-011); `17_cases_evidence.sql`; `integration/cases.test.ts` | ADR-0033 decisions 4–6 | Built |
| C-35 | Evidence stored write-once | API, Infra | — | `integration/cases.test.ts`; `unit/cases.test.ts` | ADR-0033 decision 7; [ADR-0035](../spec/adr/0035-hybrid-infrastructure-and-sovereign-delivery.md) | Partial: exclusive, read-only files on a file system; object-locked bucket provisioned but not yet used by the API |
| C-36 | Court export verifiable on a clean machine | API, Tool | 0021 | `integration/cases.test.ts` (I-016); [`verify_case_export.py`](../../packages/contracts/tools/verify_case_export.py) | ADR-0033 decision 8 | Built |
| C-37 | Export package signed with the tenant's key; nightly chain verification | — | — | — | [19 §6](../spec/19-intelligence-modules.md) steps 5–6 | Specified |

## 6. Incidents, audit and compliance operations

| ID | Control | Layer | Migration | Test | ADR / spec | Status |
|---|---|---|---|---|---|---|
| C-38 | Audit log append-only and hash-chained; tampering detected; chain verified on restore | DB, Tool | 0007 | `05_audit_and_outbox.sql` (S-008); `restore_check.sh` | [08 §7](../spec/08-security.md); ADR-0035 decision 9 | Built |
| C-39 | Audit read only by `audit.read` within the tenant; readings audited | DB | 0022 | `18_incidents_compliance.sql`; `integration/incidents-compliance.test.ts` | [ADR-0034](../spec/adr/0034-incidents-and-compliance-operations.md) decision 3 | Built |
| C-40 | Incident authority, database-written log, review before SEV1/SEV2 closure | DB | 0006, 0022 | `04_intelligence_controls.sql`; `18_incidents_compliance.sql` (I-017) | ADR-0034 decisions 1–2 | Built |
| C-41 | DSR deadlines (30 days; one extension to ≤ 90 days), identity verification before work | DB | 0007, 0022 | `18_incidents_compliance.sql` | ADR-0034 decision 5; NFR-PR-03 | Built (records and deadlines only) |
| C-42 | DSR search by subject identifiers; erasure and export jobs | — | — | — | [22 §5](../spec/22-data-governance.md) steps 3, 5 | Specified |
| C-43 | Legal holds with checked scope; released once with a reason | DB | 0022 | `18_incidents_compliance.sql` | ADR-0034 decision 6 | Built |
| C-44 | Retention policies by the compliance officer, never retroactive, never changed | DB | 0022 | `18_incidents_compliance.sql` | ADR-0034 decision 7 | Built |
| C-45 | Retention rounds for classes other than observations; per-class minimum and maximum periods | — | — | — | [22 §4](../spec/22-data-governance.md) | Specified |

## 7. Residency, deployment, export and licensing

| ID | Control | Layer | Migration | Test | ADR / spec | Status |
|---|---|---|---|---|---|---|
| C-46 | Deployment locations validated before build; policy check that the stack's registration matches the table | Infra | — | [`infra/tools/test_check_policies.py`](../../infra/tools/test_check_policies.py) | ADR-0035 decision 1 | Built (Terraform validation against the AWS provider not yet run, per ADR-0035) |
| C-47 | Registrations checked against residency, keys and access; sovereign = dedicated or private with customer keys; no standing access for customer-operated, hybrid, sovereign | DB | 0023 | `19_deployments_portability.sql`; `integration/deployments-portability.test.ts` | ADR-0035 decision 2 | Built |
| C-48 | Residency fixed after activation | DB | 0014 | `10_national_configuration.sql` | ADR-0026 decision 5 | Built |
| C-49 | Complete customer export with verified manifest; 30-day deletion clock from confirmed receipt | DB, worker | 0023 | `19_deployments_portability.sql`; `integration/deployments-portability.test.ts`; `unit/portability.test.ts` | ADR-0035 decision 3 | Built |
| C-50 | Verified deletion with certificate; cryptographic erasure of tenant keys | — | — | — | [22 §7, §9](../spec/22-data-governance.md) | Specified |
| C-51 | 30-day licence grace in the platform | DB | 0024 | `21_licence_grace.sql` | ADR-0035 decision 5 | Built |
| C-52 | Signed releases, licence files and cancellation lists; HSM signing | Tool | — | `packages/release-tools/test/`: [`bundle.test.ts`](../../packages/release-tools/test/bundle.test.ts), [`licence.test.ts`](../../packages/release-tools/test/licence.test.ts), [`signing-and-cancellation.test.ts`](../../packages/release-tools/test/signing-and-cancellation.test.ts), [`keys.test.ts`](../../packages/release-tools/test/keys.test.ts) | ADR-0035 decisions 4–7 | Built (HSM product not chosen) |
| C-53 | On-site sovereignty report | Tool | — | [`site.test.ts`](../../packages/release-tools/test/site.test.ts) | ADR-0035 decision 8 | Built |
| C-54 | Backups proven by restore | Tool | — | `restore_check.sh` | ADR-0035 decision 9 | Built (object storage and vault not covered) |

## 8. Accessibility

| ID | Control | Layer | Migration | Test | ADR / spec | Status |
|---|---|---|---|---|---|---|
| C-55 | WCAG 2.2 AA for web interfaces; keyboard and screen-reader operation | — | — | — | NFR-AC-01, -03 ([20 §8](../spec/20-non-functional-requirements.md)) | Specified (no web interface exists yet) |
| C-56 | Alternative text and captions for published media | — | — | — | NFR-AC-02 | Specified (posts are text only as built) |
