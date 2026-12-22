# 01 — System and data inventory

[← Legal review pack](README.md)

Factual description of what THYRON processes. Not legal advice. Every statement cites its source; "spec" means `docs/spec`, "migration" means `database/migrations`. Line numbers refer to the repository at the commit that adds this pack.

---

## 1. The system in brief

| Aspect | Fact | Source |
|---|---|---|
| What it is | A proprietary platform for institutional intelligence and digital operations: monitoring of public media and platforms, cases and evidence, incident response, publishing through customers' own verified official accounts, audit and compliance records | [00 §1](../spec/00-executive-summary.md) |
| Customers | Eight `tenant_type` values: `government`, `public_institution`, `regulator`, `enterprise`, `agency`, `ngo`, `international_organisation`, `political_organisation` (the six categories of owner decision D-12, with regulators and international organisations separated) | [`0003_identity_organisation.sql`](../../database/migrations/0003_identity_organisation.sql) line 11; [17 D-12](../spec/17-decisions-log.md) |
| Editions | `institutional`, `enterprise`, `agency`, `national`, `sovereign` | `0003` line 11; [11 §2](../spec/11-commercial-architecture.md) |
| Structure | Tenant → organisations → configurable units → workspaces; each tenant belongs to one national environment, which never changes | [ADR-0003](../spec/adr/0003-organisation-hierarchy-above-workspaces.md); [ADR-0027 decision 1](../spec/adr/0027-tenant-management-and-membership-authority.md) |
| Modules | 11 licensable modules, including `comms_ops`, `analytics`, `psi`, `threat_detection`, `crime_intel`, `media_monitoring`, `evidence`, `incident`; plus the political `own_mention_monitoring` add-on | [02 §9.4](../spec/02-platform-architecture.md); [`0002_global_national.sql`](../../database/migrations/0002_global_national.sql); [`0011_political_own_mention_addon.sql`](../../database/migrations/0011_political_own_mention_addon.sql) |
| Built | Database (25 migrations) and core API with workers for M1–M10; M11 security and isolation suites | [12 §3.1](../spec/12-roadmap.md); [database/README.md](../../database/README.md) |
| Not built | Web application and screens; collectors that fetch from news sites and platform APIs; media (graphics and video) agents; notifications service; data subject search, erasure and export jobs; retention rounds other than for observations | [00 §4](../spec/00-executive-summary.md); [ADR-0032](../spec/adr/0032-monitoring-and-analytics.md), [ADR-0029](../spec/adr/0029-ai-orchestration-and-content-studio.md), [ADR-0034](../spec/adr/0034-incidents-and-compliance-operations.md) "Consequences" |

## 2. Where data is stored and processed

### 2.1 Stores

| Store | What it holds | Source |
|---|---|---|
| PostgreSQL 16 (17 schemas, row-level security forced on every tenant table) | All structured records listed in §4 | [00 §4](../spec/00-executive-summary.md); [ADR-0020](../spec/adr/0020-forced-row-level-security.md); [`0008_rls_grants.sql`](../../database/migrations/0008_rls_grants.sql) |
| Object storage | Observation content (`content_ref`), media files (`content.media_assets.storage_key`), contract documents (`commercial.contract_documents.storage_key`); a separate evidence bucket with object lock is provisioned by Terraform | [`0006_intelligence.sql`](../../database/migrations/0006_intelligence.sql) line 115; [`infra/terraform/modules/aws/object-storage/main.tf`](../../infra/terraform/modules/aws/object-storage/main.tf) lines 14–15, 51 |
| Evidence store used by the API | Evidence objects, named by tenant and SHA-256, created exclusively and read-only. **As built, the API writes to a file system directory (`EVIDENCE_STORE_DIR`); the object-locked store is listed as not built** | [ADR-0033 decision 7](../spec/adr/0033-cases-evidence-and-court-export.md); [ADR-0035 "Not built yet"](../spec/adr/0035-hybrid-infrastructure-and-sovereign-delivery.md) |
| Write-once export store | Customer data exports (JSON Lines and evidence files) and their manifests (`worm://` references) | [`0023_deployments_portability.sql`](../../database/migrations/0023_deployments_portability.sql) line 404; [ADR-0035 decision 3](../spec/adr/0035-hybrid-infrastructure-and-sovereign-delivery.md) |
| Credential vault (HashiCorp-Vault-compatible KV v2) | Platform OAuth tokens, PKCE verifiers; the database holds `vault://` references only. The scanned legal-authorisation instrument is also specified to be kept in the vault, with only its reference in the row | [ADR-0028 decision 4](../spec/adr/0028-account-control-plane-and-credential-vault.md); [`0005_accounts_content_publishing.sql`](../../database/migrations/0005_accounts_content_publishing.sql) line 44; [19 §8 rule 2](../spec/19-intelligence-modules.md) |
| Logs and metrics | Application logs with secret redaction; CloudWatch log groups (default retention 400 days in the Terraform module) and a Prometheus workspace | [`packages/observability/src/redact.ts`](../../packages/observability/src/redact.ts); [`infra/terraform/modules/aws/observability/`](../../infra/terraform/modules/aws/observability/variables.tf) |
| Backups | PostgreSQL backups, copied to a second region | [`infra/terraform/environments/prod/providers.tf`](../../infra/terraform/environments/prod/providers.tf); [22 §4](../spec/22-data-governance.md) (35 days default) |

### 2.2 Locations (initial US launch)

| Dimension | Production value in the Terraform environment | Source |
|---|---|---|
| Data storage | `us-east-1` (AWS) | [`infra/terraform/environments/prod/main.tf`](../../infra/terraform/environments/prod/main.tf) |
| Processing | `us-east-1` | same |
| Backups | `us-west-2` | same |
| Administrative access | `us` | same |
| AI processing | `us` | same |

The same locations are the database's deployment registration: storage, processing, backup and access locations are always recorded, AI processing locations once an AI module applies, and every location is checked against the customer's national configuration (residency, prohibited transfers, transfers that need safeguards) ([ADR-0035 decision 2](../spec/adr/0035-hybrid-infrastructure-and-sovereign-delivery.md); [`0023_deployments_portability.sql`](../../database/migrations/0023_deployments_portability.sql)). Each national environment records `data_region`, `processing_regions`, `ai_processing_regions` and `cross_border_transfers` (`prohibited` by default, or `with_safeguards`, `permitted`) ([`0014_national_configuration_engine.sql`](../../database/migrations/0014_national_configuration_engine.sql) lines 105–111). Residency is fixed once an environment has been active (`national.residency_fixed`; [ADR-0026 decision 5](../spec/adr/0026-national-configuration-engine.md)).

Other deployment modes (dedicated cloud, private, hybrid, sovereign) put the data in locations recorded per deployment; see [03 §1–3](03-cross-jurisdiction-issues.md).

### 2.3 Subprocessors and external recipients as configured

The repository names the following; it contains no subprocessor contracts.

| Party | Role in the system | Configured how | Source |
|---|---|---|---|
| Amazon Web Services | Reference infrastructure: network, Kubernetes, PostgreSQL, object storage, KMS keys, Redis, logs | Terraform; first launch in `us-east-1`, backups `us-west-2` | [`infra/README.md`](../../infra/README.md); [ADR-0035 decision 1](../spec/adr/0035-hybrid-infrastructure-and-sovereign-delivery.md) |
| AI model provider: Anthropic (the only adapter built) | Receives the AI task's brief, content item, sources, earlier results and, for observation summaries, observation summaries without personal data | `AI_PROVIDER` is `none` by default; `anthropic` needs a model, a region and a server-side key. No model name is written in code | [`services/core-api/src/config/config.ts`](../../services/core-api/src/config/config.ts) lines 43–53; [ADR-0029 decision 7](../spec/adr/0029-ai-orchestration-and-content-studio.md); [ADR-0033 decision 9](../spec/adr/0033-cases-evidence-and-court-export.md) |
| Credential vault operator | Holds platform tokens | Any HashiCorp-Vault-compatible KV v2 service; the operator is not named | [ADR-0028 decision 4](../spec/adr/0028-account-control-plane-and-credential-vault.md) |
| Identity providers (OIDC) | Authenticate customer users and, separately, THYRON staff; supply e-mail and subject identifiers | Customer and staff issuers are configured; the providers are not named | [ADR-0025 decision 1](../spec/adr/0025-global-control-plane-staff-access.md); [ADR-0027 decision 2](../spec/adr/0027-tenant-management-and-membership-authority.md) |
| Social platforms (integration targets: Meta, X, LinkedIn, TikTok, YouTube) | Receive published posts and OAuth requests; return profile, post ids, metrics | Each connector only from THYRON's official developer registration (`CONNECTOR_<PLATFORM>_*`); none configured in the repository | [04 §7](../spec/04-accounts-connectors-publishing.md); [ADR-0028 decision 7](../spec/adr/0028-account-control-plane-and-credential-vault.md); [ADR-0031 decision 9](../spec/adr/0031-publishing-engine.md) |

Whether each party is a subprocessor, an independent controller or another kind of recipient in a given jurisdiction is a question for counsel ([03 §5](03-cross-jurisdiction-issues.md)).

## 3. Who can access data

| Actor | What they can reach | Source |
|---|---|---|
| Customer users | Only their tenant's rows (forced row-level security), further limited by workspace and role. Memberships come only from accepted invitations, verified e-mail and multi-factor sign-in | [ADR-0020](../spec/adr/0020-forced-row-level-security.md); [ADR-0027 decisions 2–3](../spec/adr/0027-tenant-management-and-membership-authority.md); [`database/tests/20_isolation_suite.sql`](../../database/tests/20_isolation_suite.sql) |
| Case material | Only the case lead and holders of an unexpired, unrevoked grant (`read`, `contribute`, `manage`); others get "not found". Workspace membership is not enough | [ADR-0033 decision 2](../spec/adr/0033-cases-evidence-and-court-export.md); [19 G-6](../spec/19-intelligence-modules.md) |
| Audit log | Only holders of `audit.read` (auditor, compliance officer), within their tenant, through functions that themselves audit each reading | [ADR-0034 decision 3](../spec/adr/0034-incidents-and-compliance-operations.md) |
| THYRON super administrators and platform operators | Global catalogue and customer list; **no privilege on customer content, users, accounts, credential references, cases, licences or audit logs** | [ADR-0025 decision 3](../spec/adr/0025-global-control-plane-staff-access.md); [`0013_global_control_plane.sql`](../../database/migrations/0013_global_control_plane.sql) |
| THYRON national administrators | One national environment's configuration only | [ADR-0026 decision 1](../spec/adr/0026-national-configuration-engine.md); [`0025_national_package_access.sql`](../../database/migrations/0025_national_package_access.sql) |
| THYRON commercial administrators | Contracts, licences, entitlements, milestones, invoices, deployment registrations; customers and workspaces only by name and status; no content, users, accounts, cases or audit | [ADR-0027 decision 5](../spec/adr/0027-tenant-management-and-membership-authority.md) |
| Workers (`thyron_worker`) | Execute AI tasks, publishing, monitoring rounds and exports under each task's tenant context; cross-tenant only in narrowly defined maintenance sessions | [ADR-0029 decision 10](../spec/adr/0029-ai-orchestration-and-content-studio.md); [ADR-0032 decision 6](../spec/adr/0032-monitoring-and-analytics.md) |
| AI agents | Only the tools THYRON fixed per agent; no platform credentials; cannot publish (`may_publish` false for every agent) | [ADR-0029 decision 3](../spec/adr/0029-ai-orchestration-and-content-studio.md); [03 §5](../spec/03-ai-agent-system.md) |
| Infrastructure administrators | Cluster administrator roles are a Terraform input (`cluster_admin_role_arns`). The specification requires just-in-time privileged access of at most 4 hours (NFR-SE-09); the deployment registration records `vendor_access` (`standing`, `just_in_time`, `none`), but **no just-in-time approval workflow was found in the code** | [`infra/terraform/environments/prod/main.tf`](../../infra/terraform/environments/prod/main.tf); [20 §6](../spec/20-non-functional-requirements.md); [`0023_deployments_portability.sql`](../../database/migrations/0023_deployments_portability.sql) line 50 |

## 4. Personal data by data class

The data classes are those of the retention schedule ([22 §4](../spec/22-data-governance.md)), which are also the values a retention policy may name (`compliance.retention_policies.data_class`, [`0022_incidents_compliance.sql`](../../database/migrations/0022_incidents_compliance.sql) line 588). For each class: the tables and the columns that hold or may hold personal data, the source of the data, its purpose, the retention the specification sets and what is enforced as built.

**Retention as built.** Only observations have an automatic retention round (delete, or anonymise, unless a legal hold covers them; [ADR-0032 decision 6](../spec/adr/0032-monitoring-and-analytics.md)). Retention policies can be approved for every class, but "retention rounds for the classes other than `observations`" are not built ([ADR-0034 "Not built yet"](../spec/adr/0034-incidents-and-compliance-operations.md)). The minimum and maximum periods in 22 §4 are not enforced by the database: a policy may run from 1 to 36,500 days for any class (`0022` line 592).

### 4.1 Identity and user accounts (`identity_accounts`)

| Table (migration, line) | Personal-data columns | Source of data | Purpose |
|---|---|---|---|
| `identity.users` (`0003`, 144) | `email`, `display_name`, `external_identity_id`, `mfa_enrolled`, `status` | Customer's identity provider at invitation acceptance | Sign-in and accountability |
| `identity.memberships` (`0003`, 181; `0015`) | `user_id`, `role_code`, `granted_by`, `revoked_by`, times | Tenant owner or client administrator | Authorisation |
| `identity.invitations` (`0003`, 214; `0015` 102–107) | `email`, `invited_by`, `invited_by_operator`, `accepted_by`, `revoked_by`; `token_sha256` (hash only) | Inviter | Enrolment |
| `global.platform_operators` (`0013`, 18) | `display_name`, `external_identity_id` of THYRON staff | THYRON staff identity provider | Staff access |

Legal role per spec: processor for customer users, controller for THYRON staff ([22 §3](../spec/22-data-governance.md)). Retention per spec: life of membership + 90 days, then anonymise ([22 §4](../spec/22-data-governance.md)); not enforced as built.

### 4.2 Organisation and commercial records (`commercial_records`)

| Table (migration, line) | Personal-data columns | Notes |
|---|---|---|
| `organisation.tenants` (`0003`, 11; `0009`) | `legal_name` (organisation); `vetted_by` (free-text name of the THYRON vetter) | Enhanced vetting is required before a political organisation goes live |
| `organisation.organisations` (`0003`, 30) | `legal_name`, `funding_disclosure` | May name individual funders where the customer enters them |
| `commercial.contracts` (`0004`, 5) | `approved_by` (free text) | |
| `commercial.contract_amendments` (`0004`, 27), `commercial.contract_milestones` (`0004`, 243) | `approved_by`, `accepted_by` (free text) | |
| `commercial.platform_addon_approvals` (`0011`, 34) | `approved_by`, `revoked_by` (free text), reasons | The own-mention add-on switch |
| `commercial.data_export_requests` (`0004`, 280; `0023` 397–411) | `requested_by`, `confirmed_by` | |
| `commercial.deployment_registrations` (`0004`, 177; `0023`) | `registered_by` (staff id) | Locations, keys, access mode, transfer mechanism |
| `billing.invoices`, `billing.payments` (`0004`, 295, 333) | None | |

**Spec and code differ.** 22 §3 lists "contact names" (organisation, agency), "billing contacts" and "signatory names". The schema has no contact or billing-contact columns; signatory and approver identities are held as free-text `*_by` columns. Retention per spec: 10 years after contract end ([22 §4](../spec/22-data-governance.md)).

### 4.3 Connected accounts (accounts schema; no own retention class)

| Table (migration, line) | Personal-data columns | Notes |
|---|---|---|
| `accounts.social_accounts` (`0005`, 6; `0016` 83–88) | `account_name`, `public_identity`, `external_account_id`, `registered_by` | Account types are organisational only: `official_page`, `organisation_profile`, `channel`, `professional_account` |
| `accounts.ownership_verifications` (`0005`, 28) | `verified_by`, `evidence_ref` | Methods include `signed_declaration` |
| `accounts.authorisations` (`0005`, 44) | `token_reference` (vault reference; token itself never in the database), `revoked_by` | |
| `accounts.oauth_states` (`0016`, 298) | Hash of state; PKCE verifier reference | Excluded from exports as credential material |

### 4.4 Draft and published content (`draft_content`, `published_content`)

| Table (migration, line) | Personal-data columns | Notes |
|---|---|---|
| `content.assets` (`0005`, 72; `0018`) | `created_by`, `status_changed_by` | |
| `content.versions` (`0005`, 89) | `title`, `body` (free text; may name people), `created_by`, `ai_task_id`, `disclosure_label` | Immutable; SHA-256 of title and body |
| `content.sources` (`0005`, 116; `0017` 497–500) | `source_url`, `source_title`, `publisher`, `added_by`, `verified_by`, `verification_note` | |
| `content.media_assets` (`0005`, 132) | `storage_key` (files may show people) | Media agents not built |
| `content.status_history` (`0018`, 58), `editorial.corrections`, `editorial.withdrawals` (`0018`, 298, 317) | Actor ids, reasons, public notices | Append-only |

Retention per spec: drafts for the life of the workspace; published content records 7 years ([22 §4](../spec/22-data-governance.md)). Not enforced as built.

### 4.5 AI execution logs and usage (`ai_execution_logs`, `ai_usage`)

| Table (migration, line) | Personal-data columns | Notes |
|---|---|---|
| `ai.tasks` (`0005`, 149; `0017` 122–134) | `input` (jsonb up to 64 KB: the brief), `output` (jsonb up to 256 KB), `requested_by`, `reviewed_by`, `review_note`, `cancelled_by`; `model_provider`, `model_name`, `model_region` | Prompts and outputs are stored in the database |
| `ai.execution_logs` (`0005`, 197) | `detail` (jsonb), `tool`, `model`, token counts | One row per step; tools the model asked for and was refused are logged |

Retention per spec: AI execution logs 90 days (configurable to 0, "metadata-only"), usage metadata 7 years ([22 §4, §8](../spec/22-data-governance.md)). **Neither a metadata-only setting nor an AI-log retention round was found in the code.**

### 4.6 Editorial approvals (`editorial_approvals`)

`editorial.review_requests` (`0005`, 216; `0018` 126–131) and `editorial.approvals` (`0005`, 227): `requested_by`, `reviewer_id`, `reviewer_comment`, `cancelled_by`, note. Spec retention 7 years; not enforced as built.

### 4.7 Publishing records (`publishing_records`)

`publishing.campaigns` (`0005`, 265): `name`, `attribution_statement`, `sponsor_disclosure` (required when `paid_advertising`), `created_by`. `publishing.jobs`, `attempts`, `receipts`, `reconciliations` (`0005` 280–347; `0019`): `created_by`, `cancelled_by`, `withdrawn_by`, `external_post_id`, `external_url`, errors. Spec retention 7 years; not enforced as built.

### 4.8 Monitoring events and observations (`monitoring_events`, `observations`)

| Table (migration, line) | Personal-data columns | Notes |
|---|---|---|
| `intelligence.sources` (`0006`, 40) | `name`, `access_terms` | Source types include `public_social_post`, `citizen_submission` and `internal_report` |
| `intelligence.collection_tasks` (`0006`, 57; `0020`) | `query_definition` with `subjects` (named people) **only** when `targets_individuals` and a covering authorisation; `purpose`; actor ids | Closed query vocabulary: `topics`, `keywords`, `languages`, `regions`, `subjects`, `term_ids` (`0020` lines 196–215) |
| `intelligence.observations` (`0006`, 115; `0020` 342) | `content_ref` (object in storage), `summary`, `language`, `contains_personal_data` (always true for person-level tasks), `retention_until` | Written only by the monitoring worker. Collectors are not built |
| `intelligence.own_mention_terms` (`0011`, 125; `0012`) | `term` (may be a candidate's name), `consent_ref` (required for `candidate_name`), `created_by`, `approved_by` | Political add-on only |
| `intelligence.threat_indicators` (`0006`, 136) | `value` (for example a handle or domain), `indicator_type` (includes `threat_to_staff`) | Spec: indicators about individuals only under a case with authorisation ([19 §3](../spec/19-intelligence-modules.md)); not found as a database rule |
| `intelligence.alerts` (`0006`, 154; `0020` 418–423) | `title`, `assigned_to`, `triaged_by`, `note` | |

Retention per spec: monitoring events not about persons 13 months; monitoring data about identifiable persons 90 days unless attached to an authorised case, at most the authorisation's duration + 30 days ([22 §4](../spec/22-data-governance.md)). **As built:** each observation's `retention_until` comes from the tenant's policy for `observations`, or 90 days by default, for every observation whether or not it is about a person; the round deletes or anonymises it unless a legal hold covers it ([ADR-0032 decision 4, 6](../spec/adr/0032-monitoring-and-analytics.md)). The "authorisation + 30 days" ceiling is not enforced.

### 4.9 Legal authorisations (`legal_authorisations`)

`intelligence.legal_authorisations` (`0006`, 13; `0020` 41–48): `reference`, `legal_basis`, `issuing_authority`, `purpose`, `subject_scope` (may describe persons), `document_ref` (vault), `recorded_by`, `verified_by`, `revoked_by`, reasons, `volume_threshold`. Never edited; never deleted ([ADR-0032 decision 1](../spec/adr/0032-monitoring-and-analytics.md)). Spec retention: expiry + 6 years.

### 4.10 Intelligence cases and findings (`intelligence_cases`)

| Table (migration, line) | Personal-data columns |
|---|---|
| `intelligence.cases` (`0006`, 174; `0021` 46–49) | `title`, `case_number`, `classification`, `lead_investigator`, `created_by`, `closed_by`, `status_reason` |
| `intelligence.case_access_grants` (`0006`, 197; `0021` 153–155) | `user_id`, `granted_by`, `revoked_by`, `reason` |
| `intelligence.findings` (`0006`, 235; `0021` 222–227) | `statement` (free text; may concern a person), `confidence`, `consequential`, `ai_assisted`, `created_by`, `reviewed_by`, `withdrawn_by` |
| `intelligence.incidents`, `intelligence.incident_actions` (`0006`, 356, 381; `0022`) | `title`, `commander_id`, `declared_by`, `closed_by`, `description`, `actor_id`; category includes `threat_to_staff`, `data_breach` |

Spec retention: case closure + 6 years; not enforced as built.

### 4.11 Evidence (`evidence`)

| Table (migration, line) | Personal-data columns |
|---|---|
| `intelligence.evidence_items` (`0006`, 257; `0021` 313) | `description`, `storage_ref` (the file), `acquired_by`, `acquisition_method`, `registered_by` |
| `intelligence.custody_events` (`0006`, 285) | `actor_id`, `from_custodian`, `to_custodian`, `reason`, hashes (hash-chained) |
| `intelligence.case_exports` (`0021`, 453) | `purpose`, `bundle` (manifest: case, authorisation, released findings, items with custody logs), `exported_by` |

Spec retention: case closure + 6 years or as proceedings require; disposal refused while a legal hold covers the item ([ADR-0033 decision 5](../spec/adr/0033-cases-evidence-and-court-export.md)).

### 4.12 Audit events (`audit_events`)

`compliance.audit_events` (`0007`, 57): `actor_type`, `actor_id`, `action`, `object_id`, `reason`, `request_id`, `ip_address`, `details` (jsonb). The column `ip_address` exists and the audit SDK accepts it ([`packages/audit-sdk/src/index.ts`](../../packages/audit-sdk/src/index.ts) line 26); **no place in `services/core-api/src` was found that supplies it**. Hash-chained and append-only. Spec retention: 7 years.

### 4.13 Compliance operations (part of `audit_events` and case classes in 22 §4)

| Table (migration, line) | Personal-data columns |
|---|---|
| `compliance.compliance_cases` (`0007`, 147; `0022` 338–341) | `subject_ref`, `description`, `owner_id`, `outcome`; types include `dsr`, `misuse_report`, `legal_request`, `exit` |
| `compliance.data_subject_requests` (`0007`, 207; `0022` 402–407) | `request_type`, `identity_verified`, `verified_by`, `response_ref`, reasons, `completed_by` |
| `compliance.legal_holds` (`0007`, 195) | `reason`, `placed_by`, `released_by`, `scope` |
| `compliance.retention_policies` (`0007`, 183) | `approved_by`, `legal_basis` |
| `compliance.policy_decisions` (`0007`, 168) | `subject_id` |

### 4.14 Analytics

`analytics.reports`, `snapshots`, `metrics` (`0007`, 8–33; `0020`): `requested_by`; report data are counts only, and metrics are accepted by account, content item or platform, never by person ([ADR-0032 decision 7](../spec/adr/0032-monitoring-and-analytics.md)).

### 4.15 Events outbox

`events.outbox` (`0007`, 228): `actor_id`, `payload` (mirrors changed rows). The relay that delivers events is not built ([12 §3.1, M2](../spec/12-roadmap.md)). Excluded from customer exports ([`0023`](../../database/migrations/0023_deployments_portability.sql) line 511).

### 4.16 National configuration (THYRON as controller)

`national.jurisdiction_profiles` (`0002`, 148; `0014`): `reviewed_by` holds the **name of the counsel** who reviewed a profile, `created_by`, `approved_by` (staff). `national.configuration_versions`: `changed_by`, `change_reason`.

## 5. Categories that do not exist in the data model

Stated because counsel may ask whether they exist. Each is a search of the repository, not a guarantee about future code.

| Category | Finding | Source |
|---|---|---|
| Voter, persuasion or individual profile entities | None; the query vocabulary is closed and report types are a fixed catalogue of three aggregates | [ADR-0032 decisions 3, 7](../spec/adr/0032-monitoring-and-analytics.md); [19 G-12](../spec/19-intelligence-modules.md) |
| Biometric identifiers or templates; face recognition | No table, column or code found. Specification 19 §4 says AI "never runs face recognition or biometric identification" (marked ◆, editor's proposal, not a database rule). Evidence files, observation objects and media files may contain images, audio or video of people | [19 §4](../spec/19-intelligence-modules.md); repository search for "biometric", "facial" (2026-12-22) |
| Age, date of birth or minor status | No column found anywhere | Repository search |
| Special categories (health, religion, ethnicity, political opinion) as fields | No dedicated column. Free-text fields (content, observations, findings, case titles, AI inputs) can contain such data | §4 above |
| Government identifiers, financial account numbers | No column found | Repository search |
| Embeddings / vector indexes | Specified (pgvector, tenant-scoped; [22 §8](../spec/22-data-governance.md)); no extension or table found in the migrations | Repository search |

## 6. Data exports and deletion

- **Export** (as built): the tenant owner requests a full export at any time or on exit; the worker reads every table of the customer schemas found from the catalogue, minus listed exclusions (credential material, the outbox, the role catalogue), writes JSON Lines plus original evidence files and a manifest with SHA-256 per file and exact row counts; the database refuses delivery unless the manifest matches ([ADR-0035 decision 3](../spec/adr/0035-hybrid-infrastructure-and-sovereign-delivery.md); [`0023`](../../database/migrations/0023_deployments_portability.sql) lines 505–560).
- **Deletion clock**: the owner's confirmation of receipt starts a 30-day deletion clock (`deletion_due_at`).
- **Not built**: verified deletion after exit with a deletion certificate; CSV and SQL formats ([ADR-0035 "Not built yet"](../spec/adr/0035-hybrid-infrastructure-and-sovereign-delivery.md)); cryptographic erasure of tenant keys is specified ([22 §7](../spec/22-data-governance.md)) and not found in the code.
