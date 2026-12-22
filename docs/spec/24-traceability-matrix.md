# 24 — Traceability matrix

[← Specification index](README.md)

| Field | Value |
|---|---|
| Document ID | THY-SPEC-24 |
| Version | 1.0 |
| Status | Draft for owner approval |
| Classification | Confidential — internal |
| Owner | THYRON product owner |
| Last updated | 2026-12-22 |

---

## 1. Purpose

This matrix shows, for each binding requirement, four things:
1. where the requirement comes from;
2. where it is specified;
3. where it is implemented;
4. how it is proven.

A requirement with no test is not complete. A release gate ([13 §9](13-acceptance-tests.md)) passes only when every row it depends on has a passing test.

Status values:
- **Enforced:** implemented in the database or the service code and covered by an automated test that passes in CI.
- **Specified:** designed and contracted, but its application code is not written yet.
- **Open:** waiting for an owner decision.

## 2. Architecture principles (source F §1.1)

| # | Principle | Specified in | Implemented in | Proven by | Related NFR / threat / risk | Status |
|---|---|---|---|---|---|---|
| P1 | Global-by-design | [02](02-platform-architecture.md), [10](10-deployment-infrastructure.md) | `global.*`, `national.*` (0002) | F-001; NFR-SC-07 test plan | NFR-SC-07, NFR-LC-* | Specified |
| P2 | Country-independent application logic | [02 §3–8](02-platform-architecture.md) | Jurisdiction profiles and the activation gate (0002) | `03_commercial_rules.sql` (activation gate) | NFR-LC-01; RSK-002 | Enforced (gate) / Specified |
| P3 | Multi-tenant isolation | [06 §5](06-database-schema.md), [08](08-security.md) | Forced RLS and composite keys (0008) | `01_tenant_isolation.sql`; S-001 | NFR-SE-02, NFR-SE-03; THR-010–012; RSK-017 | Enforced |
| P4 | Configurable organisational hierarchy | [02 §7](02-platform-architecture.md), [ADR R-09](adr/README.md), [ADR-0027](adr/0027-tenant-management-and-membership-authority.md) | `organisation.unit_levels`, `units` with a hierarchy trigger (0003); structure changed by the tenant owner only (0015); `GET /organisations/{id}/hierarchy` | `11_tenant_management.sql`; core-api `tenants.test.ts`; F-013 | — | Enforced |
| P5 | Modular service activation | [02 §9.4, §11](02-platform-architecture.md) | `module_entitlements` and `security.module_enabled()` (0004), checked in the publishing and collection triggers | `02_publishing_controls.sql`, `03_commercial_rules.sql`, `04_intelligence_controls.sql`; C-004, C-005 | THR-060 | Enforced |
| P6 | Independent service boundaries | [02 §10](02-platform-architecture.md), [05](05-technical-architecture.md) | One schema per domain (0001); events through the outbox (0007) | Contract tests (M1) | NFR-MT-03 | Specified |
| P7 | Hybrid deployment | [10](10-deployment-infrastructure.md) | `deployment_registrations` with a model-to-mode check (0004) | C-009 | NFR-DR-04, NFR-DRS-*; THR-056 | Enforced (registration) / Specified |
| P8 | Provider-independent AI orchestration | [03](03-ai-agent-system.md), [05 §1.1](05-technical-architecture.md), [ADR-0029](adr/0029-ai-orchestration-and-content-studio.md) | `ai.tasks.model_provider`, `model_name`, `model_region` (0005, 0017); `LlmProvider` gateway with a provider adapter, model from configuration (`services/core-api/src/ai`) | `13_ai_orchestration.sql`; core-api `ai.test.ts` (unit and integration) | NFR-PO-06; RSK-005 | Enforced |
| P9 | API-first integration | [07](07-api-contracts.md) | [OpenAPI contract](../../packages/contracts/openapi/thyron-api-v1.yaml) | Contract validation in CI | NFR-MT-03 | Specified |
| P10 | Transparent account ownership and communications governance | [04](04-accounts-connectors-publishing.md), [09](09-governance-compliance.md) | Ownership verification, vault-only tokens, campaign attribution and sponsor disclosure (0005) | `02_publishing_controls.sql`; F-006, F-007 | THR-020–023; RSK-008 | Enforced |
| P11 | Auditable AI and publishing operations | [08 §7](08-security.md), [03](03-ai-agent-system.md) | Hash-chained audit (0007); append-only AI logs and approvals (0005) | `05_audit_and_outbox.sql`; S-008 | NFR-SE-07; THR-004, THR-013 | Enforced |
| P12 | Proprietary intellectual property | [15](15-intellectual-property.md), [11 §10](11-commercial-architecture.md) | Licence restrictions in contracts (0004) | Legal review | RSK-023, RSK-024 | Specified |

## 3. Safeguards and governance (sources A, C, E)

| Requirement | Source | Specified in | Implemented in | Proven by | Status |
|---|---|---|---|---|---|
| No publication without human approval of the exact version | A, C §7.5 | [09 §1](09-governance-compliance.md), [ADR-0030](adr/0030-editorial-governance.md) | `editorial.check_approval`, `publishing.check_job` (0005); only the approved latest version of an approved or published item (0018) | S-004; `02_publishing_controls.sql`, `14_editorial_governance.sql` | Enforced |
| Two-person rule for approvals | C | [08](08-security.md), [ADR-0030](adr/0030-editorial-governance.md) | `editorial.check_approval`: neither the author nor, for an AI draft, its requester decides (0018) | `02_publishing_controls.sql`, `14_editorial_governance.sql`; `editorial.test.ts` | Enforced |
| AI agents never publish | A, C, F | [03](03-ai-agent-system.md) | `global.ai_agents.may_publish CHECK = false` (0002); no token access | `02_publishing_controls.sql` | Enforced |
| AI-generated content is disclosed | A §7 B | [09](09-governance-compliance.md) | CHECK on `content.versions`, `media_assets`; the worker's versions always marked AI-generated and tied to their task (0017) | `02_publishing_controls.sql`, `13_ai_orchestration.sql`; F-008 | Enforced |
| AI tools fixed by THYRON and checked at every step; a tool the model asks for and its agent lacks is refused and logged, whatever the material says | S-005, S-010; 08 §6 | [ADR-0029](adr/0029-ai-orchestration-and-content-studio.md), [08 §6](08-security.md) | Migration 0017 (`record_step`, `tool_permitted`, worker-only version and sub-task rules); untrusted material in marked blocks; schema-checked output | `13_ai_orchestration.sql`; core-api `ai.test.ts` | Enforced |
| AI budgets and kill switches: task and monthly token budgets; customer suspension, agent and task-type switches stop new and running work; execution only in the country's AI processing regions | 08 §6; 03 §3 | [ADR-0029](adr/0029-ai-orchestration-and-content-studio.md) | Migration 0017 (`check_task`, `stopped_reason`, `set_ai_suspension`, `record_step`) | `13_ai_orchestration.sql`; core-api `ai.test.ts` | Enforced |
| Editorial decisions only by a person holding `approval.decide`, answering an open review of the item's latest version, on the exact text (SHA-256), with every source verified and a reason for any refusal | C §3.5; F-009; 09 §1 B | [ADR-0018](adr/0018-approvals-record-decisions-review-requests-are-separate.md), [ADR-0030](adr/0030-editorial-governance.md) | `editorial.check_review_request`, `editorial.check_approval`, `identity.actor_has_permission`, `content.sources_open` (0018) | F-009; `14_editorial_governance.sql`; `editorial.test.ts` | Enforced |
| A content item's status changes only through the editorial workflow, each change recorded with who and why | 09 §1 B (provenance) | [ADR-0030](adr/0030-editorial-governance.md) | `content.move_item`, `content.status_by_move_only`, append-only `content.status_history` (0018) | `14_editorial_governance.sql`, `13_ai_orchestration.sql`; `editorial.test.ts` | Enforced |
| Correction and withdrawal procedures: a reason and a public notice; a correction reopens content for review; a withdrawal, by `approval.decide`, is final and cancels queued publishing | A §7 B; 09 §1 B | [ADR-0030](adr/0030-editorial-governance.md) | `editorial.corrections`, `editorial.withdrawals` and their triggers (0018) | `14_editorial_governance.sql`; `editorial.test.ts` | Enforced |
| Paid political or advocacy content carries sponsor disclosure | C, E | [09 §3](09-governance-compliance.md) | CHECK on `publishing.campaigns` | `02_publishing_controls.sql` | Enforced |
| Emergency stop for publishing | Editor (23) | [23](23-operations.md) | `publishing_suspended` on tenant and account (0003, 0005); queued jobs held at each attempt (0019) | `02_publishing_controls.sql`, `15_publishing_engine.sql`; `publishing.test.ts` | Enforced |
| Publishing jobs enter a controlled queue: queued only by `publishing.create`, moved only by the worker's functions, the gate checked again at each attempt and the platform's and customer's rate limits respected | F-010; 04 §8.1 | [ADR-0031](adr/0031-publishing-engine.md) | Migration 0019 (`check_job_request`, `check_job_change`, `gate_reason`, `rate_ok`, `next_job`, `start_attempt`) | F-010; `15_publishing_engine.sql`; core-api `publishing.test.ts` | Enforced |
| No duplicate publication: one committed attempt at a time with the job's idempotency key; an ambiguous result reconciled against the platform before any retry | 04 §8.1; A scale | [ADR-0031](adr/0031-publishing-engine.md) | Migration 0019 (`finish_attempt`, `reconcile`, `publishing.reconciliations`); connector `findPublication` | `15_publishing_engine.sql`; core-api `publishing.test.ts` (unit and integration) | Enforced |
| The platform's result recorded once; a withdrawn item's posts taken down where the platform allows | F-011; 09 §1 B | [ADR-0031](adr/0031-publishing-engine.md), [ADR-0030](adr/0030-editorial-governance.md) | Migration 0019 (`record_receipt`, `check_receipt_change`, `record_takedown`, `follow_withdrawal`) | F-011; `15_publishing_engine.sql`; core-api `publishing.test.ts` | Enforced |
| Lawful authorisation for intelligence work | E §15 | [19](19-intelligence-modules.md), [09](09-governance-compliance.md) | `intelligence.check_collection_task`, CHECKs on cases and authorisations (0006) | I-001–I-007 | Enforced |
| Legal authorisations recorded by an authorisation officer, verified by a second person, never edited (a renewal is a new one), revoked with a reason, expired by the worker; dependent collection stopped or paused | 19 §8 | [ADR-0032](adr/0032-monitoring-and-analytics.md), [19 §8](19-intelligence-modules.md) | Migration 0020 (`check_authorisation`, `follow_authorisation`, `run_maintenance`) | `16_monitoring_analytics.sql`; `monitoring.test.ts` | Enforced |
| Collection tasks created as drafts by authority and activated only under a covering authorisation; observations and alerts written only by the worker; ALR-09 when person-level collection passes the authorisation's volume threshold | 19 §2, §8; I-015 | [ADR-0032](adr/0032-monitoring-and-analytics.md) | Migration 0020 (`check_task_authority`, `query_problem`, `record_observation`, `raise_alert`, `check_alert_change`) | I-015; `16_monitoring_analytics.sql`; `monitoring.test.ts` | Enforced |
| Analytics reports hold only aggregates of the workspace's own data, from a fixed catalogue, built by the worker; metrics never per person and null, never zero, when not reported | F-012; NFR-PR-02 | [ADR-0032](adr/0032-monitoring-and-analytics.md), [07 §3.7](07-api-contracts.md) | Migration 0020 (`check_report`, `build_report`, `record_metric`); `AnalyticsController` | F-012; `16_monitoring_analytics.sql`; `monitoring.test.ts` | Enforced |
| Human review of consequential findings | E §15 | [19](19-intelligence-modules.md), [ADR-0033](adr/0033-cases-evidence-and-court-export.md) | CHECK on `intelligence.findings`; `check_finding` (0021): written by contributors, released by a second person recorded by the database, never edited after release, withdrawn with a reason | I-008, I-012; `17_cases_evidence.sql`; `cases.test.ts` | Enforced |
| Need-to-know case access | E | [19](19-intelligence-modules.md), [08](08-security.md), [ADR-0033](adr/0033-cases-evidence-and-court-export.md) | Restrictive policies with `has_case_access` (0008); grants by the lead or a `manage` holder, never to oneself, at enforced levels, revoked with a reason (0021) | I-009; `17_cases_evidence.sql`; `cases.test.ts` | Enforced |
| Evidence chain of custody | E | [19](19-intelligence-modules.md), [ADR-0033](adr/0033-cases-evidence-and-court-export.md) | Immutable evidence; hash-chained custody (0006); custody by authority with the session's actor, seal, disposal and legal-hold rules; write-once object store; integrity failures declared as SEV2 incidents (0021) | I-010, I-011; RSK-021; `17_cases_evidence.sql`; `cases.test.ts` | Enforced |
| Cases opened by authority under an active authorisation, suspended when it is revoked or expires, closed with a reason and archived as final | 19 §4; I-007 | [ADR-0033](adr/0033-cases-evidence-and-court-export.md) | `check_case`, `follow_authorisation` (0021) | I-007; `17_cases_evidence.sql`; `cases.test.ts` | Enforced |
| Court exports verifiable on a clean machine: every item re-hashed, an `exported` custody event each, chains verified, manifest hashed and recorded | 19 §6; I-016 | [ADR-0033](adr/0033-cases-evidence-and-court-export.md) | `intelligence.case_exports`, `check_export` (0021); `verify_case_export.py` | I-016; `17_cases_evidence.sql`; `cases.test.ts` | Enforced |
| AI summaries of observations: topic-level collection only, personal data left out unless anonymised, observations as untrusted material, requested tools refused | THR-070; I-014 | [ADR-0033](adr/0033-cases-evidence-and-court-export.md), [ADR-0029](adr/0029-ai-orchestration-and-content-studio.md) | `observation_summary`, `check_summary_input` (0021); runner material | I-014; `cases.test.ts` | Enforced |
| No individual voter or persuasion profiling | E §15 | [20](20-non-functional-requirements.md), [22](22-data-governance.md), [ADR-0032](adr/0032-monitoring-and-analytics.md) | No such data type exists; analytics hold aggregates only (0007); a closed collection-query vocabulary and a fixed report catalogue, metrics never per person (0020) | I-018; THR-084; `16_monitoring_analytics.sql`; `monitoring.test.ts` | Enforced |
| Political organisations: enhanced vetting; no intelligence or evidence modules | Owner D-13 | [ADR-0023](adr/0023-political-organisations-as-customers.md), [19](19-intelligence-modules.md) | Migration 0009 | `06_customer_category_rules.sql` | Enforced |
| Own-mention add-on for political organisations: off by default, THYRON admin switch, extra charge, own approved terms only, including coverage of the organisation's own published communications | Owner D-14 and instruction of 2026-12-21 | [ADR-0023](adr/0023-political-organisations-as-customers.md), [19 §1.3](19-intelligence-modules.md) | Migrations 0011, 0012 | `08_own_mention_addon.sql` | Enforced |
| Sign-in: OIDC access tokens verified (signature against the issuer's keys, issuer, audience, expiry, asymmetric algorithms only); multi-factor sign-in required; tenant taken from the token, workspace checked against memberships | F §1.1; 08 §1 | [08](08-security.md), [ADR-0024](adr/0024-core-api-modular-monolith.md) | `services/core-api` (`TokenVerifier`, `AuthGuard`); `identity.resolve_principal` (0010) | S-002; `core-api` unit and integration tests | Enforced |
| Global administrators have no automatic access to customer content or credentials | F §1.1; [02 §1.1](02-platform-architecture.md) | [ADR-0025](adr/0025-global-control-plane-staff-access.md) | Migration 0013 (`thyron_platform_admin` privileges); separate staff identity provider and database login in `services/core-api` | `09_global_control_plane.sql`; core-api `global.test.ts` | Enforced |
| Add-on switch only for an eligible, vetted customer; approvals never edited, revocation final | Owner D-14 | [ADR-0023](adr/0023-political-organisations-as-customers.md) | Migration 0013 (`check_addon_approval`) | `09_global_control_plane.sql`; core-api `global.test.ts` | Enforced |
| National environments configured independently; a national administrator reaches only its own country | F-001; F §1.2 | [ADR-0026](adr/0026-national-configuration-engine.md), [02 §1.2](02-platform-architecture.md) | Migration 0014 (`thyron_national_admin`, `own_environment` policies, column grants); `services/core-api` national API | `10_national_configuration.sql`; core-api `national.test.ts` | Enforced |
| Every configuration change versioned with its reason, immutable, and the whole package recoverable | F §1.2 | [ADR-0026](adr/0026-national-configuration-engine.md) | Migration 0014 (`record_configuration_version`, `configuration_package`, `require_change_reason`) | `10_national_configuration.sql`; core-api `national.test.ts` | Enforced |
| Jurisdiction rules approved by a second person naming qualified counsel; activation and legally restricted modules wait for approved rules | F §1.2; 09 §2 | [ADR-0026](adr/0026-national-configuration-engine.md), [09](09-governance-compliance.md) | Migration 0014 (`check_profile_change`, activation gate, `check_service_availability`) | `10_national_configuration.sql`; core-api `national.test.ts` | Enforced |
| Memberships only from accepted invitations; grant authority checked from the caller's own memberships; no self-grant; the last owner stays | S-007; F §1.3 | [ADR-0027](adr/0027-tenant-management-and-membership-authority.md), [08](08-security.md) | Migration 0015 (`check_invitation`, `check_membership_change`, `actor_may_grant`, `accept_invitation`); token stored as SHA-256 only | `11_tenant_management.sql`; core-api `tenants.test.ts`, `invitation-token.test.ts`; S-007 | Enforced |
| Customers onboarded only by THYRON super administrators; the country fixed; going live only in an active national environment | F-002; F §1.3 | [ADR-0027](adr/0027-tenant-management-and-membership-authority.md) | Migration 0015 (`onboard_tenant`, `check_tenant_lifecycle`) | `11_tenant_management.sql`; core-api `tenants.test.ts`; F-002 | Enforced |
| Commercial records written only by THYRON commercial administration, which cannot read customer content or users; customers read their own | ADR-0025; E | [ADR-0027](adr/0027-tenant-management-and-membership-authority.md) | Migration 0015 (`thyron_commercial_admin`, revoked application writes) | `03_commercial_rules.sql`, `11_tenant_management.sql`; core-api `tenants.test.ts` | Enforced |
| Official accounts registered only by a tenant owner or a client administrator of the workspace with the communications module; ownership only from recorded verifications; connection only with verified ownership, an active authorisation and a platform available globally and nationally | F-006, F-007; 04 §1–2 | [ADR-0028](adr/0028-account-control-plane-and-credential-vault.md), [04](04-accounts-connectors-publishing.md) | Migration 0016 (`check_account`, `apply_verification`, `check_authorisation`, column grants); core-api accounts API with OAuth 2.0 and PKCE | `12_account_control_plane.sql`; core-api `accounts.test.ts`; F-006, F-007 | Enforced |
| Platform tokens only in the credential vault, never in the database, a response, a log or the browser; revocation stops access at once | S-003; 08 §5 | [ADR-0028](adr/0028-account-control-plane-and-credential-vault.md), [08 §5](08-security.md) | Migration 0016 (`follow_authorisation`, vault references only); `CredentialVault` (KV v2), in-memory refused in production | `12_account_control_plane.sql`, `02_publishing_controls.sql`; core-api `accounts.test.ts` (unit and integration); S-003 | Enforced |
| Tokens and secrets never written to logs | 08; 20 | [08](08-security.md) | `packages/observability` (two-layer redaction); core-api access log omits headers, query strings and bodies | S-006; observability tests; core-api integration test | Enforced |
| Data subject requests within 30 days | Editor (22) | [22](22-data-governance.md), [ADR-0034](adr/0034-incidents-and-compliance-operations.md) | CHECK on `compliance.data_subject_requests` (0007); `check_dsr` (0022): due within 30 days, identity verified before work, one extension with a reason to at most 90 days, a response or a refusal reason | NFR-PR-03; `18_incidents_compliance.sql`; `incidents-compliance.test.ts` | Enforced (deadline and workflow) / Specified (subject search, erasure and export jobs) |
| Retention and legal hold | E | [22](22-data-governance.md), [ADR-0032](adr/0032-monitoring-and-analytics.md) | `retention_policies`, `legal_holds`, `observations.retention_until`; retention from the tenant's policy and the worker's round deleting or anonymising expired observations unless held (`retention_for`, `run_maintenance`, 0020); holds with a checked scope, placed and released once with a reason by the compliance officer, retention policies never retroactive or changed (0022, [ADR-0034](adr/0034-incidents-and-compliance-operations.md)) | I-013; `16_monitoring_analytics.sql`, `18_incidents_compliance.sql`; `monitoring.test.ts`, `incidents-compliance.test.ts` | Enforced |
| Incident management: declared by a coordinator, a commander with incident authority, changes by the commander or a coordinator with a reason, a log written by the database, SEV1 and SEV2 closed only with a review date within 5 or 10 business days | 19 §7; I-017 | [ADR-0034](adr/0034-incidents-and-compliance-operations.md) | `check_incident`, `log_incident`, `check_incident_action` (0022) | I-017; `18_incidents_compliance.sql`; `incidents-compliance.test.ts` | Enforced |
| The audit log read and verified only by holders of `audit.read`, within the tenant's chain, the reading itself audited; a broken chain announced to operations | 08 §7; NFR-SE-07 | [ADR-0034](adr/0034-incidents-and-compliance-operations.md) | `read_audit_events`, `verify_tenant_audit_chain` (0022) | `18_incidents_compliance.sql`; `incidents-compliance.test.ts` | Enforced |
| Compliance cases opened, owned and closed with an outcome by the compliance officer, never deleted | 22 §5; F | [ADR-0034](adr/0034-incidents-and-compliance-operations.md) | `check_compliance_case` (0022) | `18_incidents_compliance.sql`; `incidents-compliance.test.ts` | Enforced |

## 4. Commercial rules (source E)

| Requirement | E section | Implemented in | Proven by | Status |
|---|---|---|---|---|
| Subscriptions of 12, 36 or 60 months | 4.1 | `licence_term_rules` CHECK | C-001; `03_commercial_rules.sql` | Enforced |
| Perpetual licences never expire | 4.2, 17 | `licence_term_rules` CHECK | C-002; `03_commercial_rules.sql` | Enforced |
| Maintenance at 18–22% | 4.2 | `commercial.maintenance_periods` | C-003 (application) | Specified |
| Board approval for exclusive, transferable or perpetual national licences | 16 | `commercial.check_licence_approval` | `03_commercial_rules.sql` | Enforced |
| Milestone invoices need acceptance | 9.4 | `billing.check_milestone_acceptance` | C-007; `03_commercial_rules.sql` | Enforced |
| Module use limited to the licence | 6 | `security.module_enabled` | C-004, C-005 | Enforced |
| Modules activated per customer or workspace under an active licence and the country's availability; deactivation immediate | 6; F-004, F-005 | `check_module_entitlement`, `security.module_enabled` (0015); `POST /global/entitlements` | F-004, F-005; `11_tenant_management.sql`; core-api `tenants.test.ts` | Enforced |
| Usage limits and alerts | 4.3 | `usage_limits`, `usage_records`, view `usage_status` | C-006 | Specified |
| Deployment registration | 3, 17 | `deployment_registrations` | C-009; `03_commercial_rules.sql` | Enforced |
| Data export on termination | 10.2 | `data_export_requests` | C-010; NFR-PO-03 | Specified |
| Renewal alerts | 4.1 | `renewal_alerts` | C-011 | Specified |
| Pricing catalogue | 5 | — | — | Open (R-03, R-12) |

## 5. Coverage summary

| Area | Requirements | Enforced and tested | Specified only | Open |
|---|---:|---:|---:|---:|
| Architecture principles (section 2) | 12 | 6 | 6 | 0 |
| Safeguards (section 3) | 44 | 43 | 1 | 0 |
| Commercial (section 4) | 12 | 7 | 4 | 1 |
| **Total** | **68** | **56** | **11** | **1** |

Rows whose status is split (for example "Enforced (gate) / Specified") are counted as specified until the application part passes. The specified-only rows are delivered in milestones M1–M12 ([12 §3](12-roadmap.md)). Each row moves to Enforced when its test passes in CI.
