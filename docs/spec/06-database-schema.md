# 06 — Database architecture and schema

[← Specification index](README.md)

| Field | Value |
|---|---|
| Document ID | THY-SPEC-06 |
| Version | 1.1 |
| Status | Draft for owner approval |
| Classification | Confidential — internal |
| Owner | THYRON product owner |
| Last updated | 2026-12-21 |

---

## 1. Principles (sources C, F)

PostgreSQL is the authoritative transactional database. (Source F)

Use UUID identifiers, foreign keys, tenant-aware constraints, UTC timestamps and database migrations. (Source F)

Use UUID primary keys, UTC timestamps, explicit foreign keys and tenant-aware constraints. (Source C)

Every record carries an appropriate tenant identifier and access policy. (Source A)

---

## 2. Database schemas (source F)

| Schema | Purpose |
|---|---|
| global | Global platform configuration |
| national | Country environments and rules |
| identity | Users, roles and permissions |
| agency | Agencies and client organisations |
| organisation | Configurable organisational structures |
| accounts | Social accounts and authorisations |
| content | Content, sources and media metadata |
| ai | AI tasks and execution records |
| editorial | Reviews and approvals |
| publishing | Publishing jobs and receipts |
| intelligence | Public sources and monitoring |
| analytics | Metrics and reports |
| compliance | Policies, incidents and audits |
| billing | Subscriptions and invoices |
| commercial | Contracts, licences, entitlements and milestones (editor's proposal, section 8) |

Source F's table adds `organisation` to source C's namespaces; the rest are the same. F's SQL does not yet create `intelligence` or `analytics` because no table uses them yet (R-19).

---

## 3. Core relational model (source C)

```mermaid
erDiagram
  COUNTRIES ||--o{ NATIONAL_ENVIRONMENTS : configures
  NATIONAL_ENVIRONMENTS ||--o{ AGENCIES : hosts
  AGENCIES ||--o{ CLIENTS : manages
  CLIENTS ||--o{ WORKSPACES : owns
  WORKSPACES ||--o{ SOCIAL_ACCOUNTS : authorises
  WORKSPACES ||--o{ CONTENT_ASSETS : contains
  CONTENT_ASSETS ||--o{ CONTENT_VERSIONS : versions
  CONTENT_VERSIONS ||--o{ APPROVALS : reviewed_by
  APPROVALS ||--o{ PUBLISHING_JOBS : authorises
  SOCIAL_ACCOUNTS ||--o{ PUBLISHING_JOBS : receives
  PUBLISHING_JOBS ||--o{ PUBLISHING_RESULTS : generates
  CLIENTS ||--o{ SUBSCRIPTIONS : purchases
  WORKSPACES ||--o{ AI_TASKS : requests
  WORKSPACES ||--o{ AUDIT_EVENTS : records
```

Editor's note: the entity names and relationship labels are from source C. Which entity each label joins is reconstructed; the joins match the foreign keys in F's SQL (section 4).

### 3.1 Implemented relational model (migrations 0001–0008)

Source C's model above is kept as written. It has two flaws, and the implemented model replaces it:
- **Agencies are placed above clients for every customer.** Under R-09 / ADR-0003, the tenant is the licensed customer. An agency is one tenant type, and it serves client organisations through engagements.
- **Subscriptions belong to clients.** Under R-10 / ADR-0004, contracts and licences belong to the tenant.

The diagram shows the main entities and their keys. Every child table also carries `tenant_id` and references its parent through `(id, tenant_id)`.

```mermaid
erDiagram
  COUNTRY ||--o{ NATIONAL_ENVIRONMENT : "configured as"
  NATIONAL_ENVIRONMENT ||--o{ JURISDICTION : contains
  JURISDICTION ||--o{ JURISDICTION_PROFILE : "versioned rules (counsel-approved)"
  NATIONAL_ENVIRONMENT ||--o{ TENANT : hosts
  TENANT ||--o{ ORGANISATION : "owns (ministries, subsidiaries, clients)"
  ORGANISATION ||--o{ UNIT : "configurable hierarchy"
  ORGANISATION ||--o{ WORKSPACE : operates
  UNIT |o--o{ WORKSPACE : "optionally scopes"
  TENANT ||--o{ CLIENT_ENGAGEMENT : "agency tenants only"
  ORGANISATION ||--o{ CLIENT_ENGAGEMENT : "is client in"
  TENANT ||--o{ MEMBERSHIP : grants
  USER ||--o{ MEMBERSHIP : holds
  ROLE ||--o{ MEMBERSHIP : "defines (17 roles)"

  TENANT ||--o{ CONTRACT : signs
  CONTRACT ||--o{ LICENCE : grants
  LICENCE ||--o{ MODULE_ENTITLEMENT : "enables modules"
  CONTRACT ||--o{ MILESTONE : "payment gated on acceptance"
  MILESTONE |o--o{ INVOICE : "billed after acceptance"

  WORKSPACE ||--o{ SOCIAL_ACCOUNT : "verified official accounts"
  SOCIAL_ACCOUNT ||--o{ AUTHORISATION : "vault:// token reference"
  WORKSPACE ||--o{ CONTENT_ASSET : contains
  CONTENT_ASSET ||--o{ CONTENT_VERSION : "immutable, SHA-256"
  CONTENT_VERSION ||--o{ APPROVAL : "two-person rule"
  APPROVAL ||--o{ PUBLISHING_JOB : "authorises exact version"
  SOCIAL_ACCOUNT ||--o{ PUBLISHING_JOB : receives
  PUBLISHING_JOB ||--o{ PUBLISHING_ATTEMPT : "retries (idempotent)"
  PUBLISHING_JOB ||--o| PUBLISHING_RECEIPT : confirms
  WORKSPACE ||--o{ AI_TASK : requests
  AI_TASK ||--o{ AI_EXECUTION_LOG : "append-only"

  WORKSPACE ||--o{ LEGAL_AUTHORISATION : "recorded and verified by two people"
  LEGAL_AUTHORISATION |o--o{ COLLECTION_TASK : "required for individuals"
  COLLECTION_TASK ||--o{ OBSERVATION : returns
  LEGAL_AUTHORISATION |o--o{ CASE : "required for crime intelligence"
  CASE ||--o{ CASE_ACCESS_GRANT : "need to know"
  CASE ||--o{ FINDING : "second-person review"
  CASE ||--o{ EVIDENCE_ITEM : "immutable"
  EVIDENCE_ITEM ||--o{ CUSTODY_EVENT : "hash-chained"
  CASE |o--o{ INCIDENT : escalates

  TENANT ||--o{ AUDIT_EVENT : "hash-chained per tenant"
  TENANT ||--o{ OUTBOX_EVENT : "published to NATS"
```

| Rule | Where it is enforced | Tested in |
|---|---|---|
| Tenant and workspace isolation (row-level security enabled and forced; the context fails closed) | `0008_rls_grants.sql` | `database/tests/01_tenant_isolation.sql` |
| No cross-tenant references | Composite foreign keys `(id, tenant_id)` in every migration | `01_tenant_isolation.sql` |
| Approval of the exact version and the two-person rule | `editorial.check_approval()` in 0005 | `02_publishing_controls.sql` |
| Publishing gate (approval, account state, module, kill switch, idempotency) | `publishing.check_job()` in 0005 | `02_publishing_controls.sql` |
| Licence terms, board approval and milestone gating | 0004 | `03_commercial_rules.sql` |
| Lawful authorisation, finding review, need-to-know and custody | 0006 and 0008 | `04_intelligence_controls.sql` |
| Tamper-evident audit and the outbox | 0007 and 0008 | `05_audit_and_outbox.sql` |

The full DDL is in [`database/migrations/`](../../database/migrations/), and how to run it is described in [`database/README.md`](../../database/README.md). F's SQL in section 4 is the starting point; the migrations supersede it where they differ (section 5.3).

---

## 4. Initial SQL implementation (source F)

The following establishes the initial relational foundation.

```sql
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE SCHEMA IF NOT EXISTS global;
CREATE SCHEMA IF NOT EXISTS national;
CREATE SCHEMA IF NOT EXISTS identity;
CREATE SCHEMA IF NOT EXISTS agency;
CREATE SCHEMA IF NOT EXISTS organisation;
CREATE SCHEMA IF NOT EXISTS accounts;
CREATE SCHEMA IF NOT EXISTS content;
CREATE SCHEMA IF NOT EXISTS ai;
CREATE SCHEMA IF NOT EXISTS editorial;
CREATE SCHEMA IF NOT EXISTS publishing;
CREATE SCHEMA IF NOT EXISTS compliance;
CREATE SCHEMA IF NOT EXISTS billing;

CREATE TABLE global.countries (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    iso_code CHAR(2) NOT NULL UNIQUE,
    name TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE national.environments (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    country_id UUID NOT NULL
        REFERENCES global.countries(id),
    name TEXT NOT NULL,
    default_language TEXT NOT NULL,
    default_currency CHAR(3),
    configuration JSONB NOT NULL DEFAULT '{}',
    configuration_version INTEGER NOT NULL DEFAULT 1,
    status TEXT NOT NULL DEFAULT 'pending',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE(country_id, name)
);

CREATE TABLE agency.agencies (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    national_environment_id UUID NOT NULL
        REFERENCES national.environments(id),
    name TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE agency.clients (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    agency_id UUID NOT NULL
        REFERENCES agency.agencies(id),
    legal_name TEXT NOT NULL,
    client_type TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE(id, agency_id)
);

CREATE TABLE organisation.workspaces (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id UUID NOT NULL
        REFERENCES agency.clients(id),
    name TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE organisation.units (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id UUID NOT NULL
        REFERENCES organisation.workspaces(id),
    parent_id UUID,
    name TEXT NOT NULL,
    unit_type TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE(id, workspace_id),
    FOREIGN KEY(parent_id, workspace_id)
        REFERENCES organisation.units(id, workspace_id)
);

CREATE TABLE identity.users (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    external_identity_id TEXT UNIQUE NOT NULL,
    email TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE identity.memberships (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL
        REFERENCES identity.users(id),
    workspace_id UUID NOT NULL
        REFERENCES organisation.workspaces(id),
    role_code TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active',
    UNIQUE(user_id, workspace_id)
);

CREATE TABLE global.service_modules (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    code TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    version TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'available'
);

CREATE TABLE billing.module_entitlements (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id UUID NOT NULL
        REFERENCES organisation.workspaces(id),
    module_id UUID NOT NULL
        REFERENCES global.service_modules(id),
    enabled BOOLEAN NOT NULL DEFAULT false,
    limits JSONB NOT NULL DEFAULT '{}',
    UNIQUE(workspace_id, module_id)
);

CREATE TABLE accounts.platforms (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    code TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    capabilities JSONB NOT NULL DEFAULT '{}'
);

CREATE TABLE accounts.social_accounts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id UUID NOT NULL
        REFERENCES organisation.workspaces(id),
    platform_id UUID NOT NULL
        REFERENCES accounts.platforms(id),
    external_account_id TEXT,
    account_name TEXT NOT NULL,
    account_type TEXT NOT NULL,
    ownership_status TEXT NOT NULL DEFAULT 'pending',
    connection_status TEXT NOT NULL DEFAULT 'disconnected',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE(platform_id, external_account_id)
);

CREATE TABLE content.assets (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id UUID NOT NULL
        REFERENCES organisation.workspaces(id),
    content_type TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'draft',
    created_by UUID REFERENCES identity.users(id),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE content.versions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    asset_id UUID NOT NULL
        REFERENCES content.assets(id),
    version_number INTEGER NOT NULL,
    title TEXT,
    body TEXT,
    language TEXT NOT NULL,
    ai_generated BOOLEAN NOT NULL DEFAULT false,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE(asset_id, version_number)
);

CREATE TABLE content.sources (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    version_id UUID NOT NULL
        REFERENCES content.versions(id),
    source_url TEXT,
    source_title TEXT,
    verification_status TEXT NOT NULL DEFAULT 'pending',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE ai.tasks (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id UUID NOT NULL
        REFERENCES organisation.workspaces(id),
    task_type TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'queued',
    model_provider TEXT,
    usage JSONB NOT NULL DEFAULT '{}',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE editorial.approvals (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    version_id UUID NOT NULL
        REFERENCES content.versions(id),
    reviewer_id UUID NOT NULL
        REFERENCES identity.users(id),
    decision TEXT NOT NULL,
    reviewer_comment TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE publishing.jobs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id UUID NOT NULL
        REFERENCES organisation.workspaces(id),
    version_id UUID NOT NULL
        REFERENCES content.versions(id),
    account_id UUID NOT NULL
        REFERENCES accounts.social_accounts(id),
    approval_id UUID NOT NULL
        REFERENCES editorial.approvals(id),
    status TEXT NOT NULL DEFAULT 'queued',
    scheduled_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE compliance.audit_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id UUID NOT NULL
        REFERENCES organisation.workspaces(id),
    actor_id UUID,
    action TEXT NOT NULL,
    resource_type TEXT NOT NULL,
    resource_id UUID,
    correlation_id UUID,
    event_data JSONB NOT NULL DEFAULT '{}',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

This is the initial schema baseline, not the complete production migration. Before deployment, add composite tenant-aware foreign keys to all workspace-owned relationships, account authorisation and credential references, publication attempts and receipts, subscription records, retention metadata, and complete audit controls. (Source F)

**Verified (editor, 2026-12-21):** the script above was run unchanged on PostgreSQL 16 and created all 19 tables without error.

---

## 5. Tenant isolation

### 5.1 Row-Level Security (source F)

Every tenant-owned record must be protected by PostgreSQL Row-Level Security.

Example:

```sql
ALTER TABLE content.assets
ENABLE ROW LEVEL SECURITY;

CREATE POLICY tenant_content_isolation
ON content.assets
USING (
    workspace_id = current_setting(
        'app.workspace_id'
    )::uuid
)
WITH CHECK (
    workspace_id = current_setting(
        'app.workspace_id'
    )::uuid
);
```

Set tenant context transactionally from authenticated server-side membership. Never trust browser-supplied workspace identifiers as proof of access.

Production policies must also cover INSERT, UPDATE, DELETE and background worker operations.

### 5.2 Isolation requirements (source C)

All tenant-owned tables must enforce tenant isolation.

Use:

- PostgreSQL Row-Level Security.
- Tenant-aware repository access.
- Composite foreign keys where appropriate.
- Explicit tenant context propagation.
- Cross-tenant access tests.
- Separate encryption key boundaries where required.

Do not trust a `tenant_id` supplied by the browser. Derive tenant permissions from authenticated membership and validate them on the server.

### 5.3 Verification of the RLS example (editor's test, 2026-12-21)

The policy in 5.1 was tested on PostgreSQL 16 with two workspaces and one asset in each.

| Case | Result |
|---|---|
| Application role (not the table owner), workspace 1 set | Sees only workspace 1's asset ✓ |
| Application role inserts a row for workspace 2 while set to workspace 1 | Rejected: "new row violates row-level security policy" ✓ |
| Application role, no workspace set | Query fails with "unrecognized configuration parameter app.workspace_id" — fails closed, but as an error rather than an empty result |
| Table owner (the role that ran the migration) | Sees both workspaces' assets — **RLS does not apply to the table owner** |

Hardening proposed (R-20):

1. Add `ALTER TABLE … FORCE ROW LEVEL SECURITY;` to every tenant-owned table, so that the owner is also bound.
2. Run the application and workers as a dedicated non-owner role; run migrations as a separate owner role.
3. Use `current_setting('app.workspace_id', true)` so an unset context returns no rows instead of an error, and set the context with `SET LOCAL` inside each transaction.
4. Background workers set the workspace context per job, from the job's stored workspace, never from the job payload alone.
5. Turn the four cases above into automated tests (security test S-001).

---

## 6. Target tables by domain (source C)

The complete target model from Baseline 1.0. Section 4 implements the first part of it; the remaining tables are added by later migrations. Where F renamed a table (for example `national_environments` → `national.environments`, `social_platforms` → `accounts.platforms`, `content_assets` → `content.assets`), F's name governs.

### 6.1 Global and national configuration

| Table | Important fields |
|---|---|
| countries | id, iso_code, name, status |
| national_environments | id, country_id, configuration, status |
| country_rules | id, country_id, rule_type, version |
| service_modules | id, code, version, enabled |
| module_entitlements | tenant_id, module_id, limits |

### 6.2 Agency and tenant management

| Table | Important fields |
|---|---|
| agencies | id, name, status |
| clients | id, agency_id, legal_name |
| workspaces | id, client_id, name |
| users | id, email, identity_provider |
| memberships | user_id, workspace_id, role_id |
| roles | id, name, permissions |
| invitations | id, workspace_id, status |

### 6.3 Account management

| Table | Important fields |
|---|---|
| social_platforms | id, code, capabilities |
| social_accounts | id, tenant_id, platform_id |
| account_ownership | account_id, verified_by, verified_at |
| account_authorisations | account_id, token_reference, expiry |
| account_permissions | account_id, scopes |
| account_health | account_id, status, checked_at |

### 6.4 Content and AI

| Table | Important fields |
|---|---|
| content_assets | id, tenant_id, content_type |
| content_versions | id, asset_id, version, body |
| content_sources | id, asset_id, source_url, citation |
| media_assets | id, storage_key, media_type |
| ai_tasks | id, workspace_id, task_type, status |
| ai_execution_logs | task_id, model, usage, result |
| editorial_reviews | id, content_version_id, reviewer |
| editorial_approvals | id, review_id, decision |

### 6.5 Publishing and analytics

| Table | Important fields |
|---|---|
| publishing_jobs | id, content_version_id, account_id |
| publishing_attempts | id, job_id, attempt, result |
| publishing_receipts | id, job_id, external_post_id |
| analytics_snapshots | id, account_id, metric_date |
| engagement_metrics | snapshot_id, metric, value |
| monitoring_sources | id, tenant_id, source_type |
| monitoring_events | id, source_id, event_type |

### 6.6 Compliance and billing

| Table | Important fields |
|---|---|
| audit_events | id, tenant_id, actor_id, action |
| compliance_cases | id, tenant_id, case_type, status |
| policy_decisions | id, resource_id, rule_version |
| data_retention_policies | tenant_id, data_type, retention |
| subscriptions | id, tenant_id, plan_id |
| invoices | id, subscription_id, amount |

---

---

## 7. Configurable organisation hierarchy (editor's proposal, R-09)

Source F's SQL (section 4) places `organisation.units` inside a workspace, under the fixed `agencies → clients → workspaces` chain. That works for agencies serving clients. For a government or enterprise that is not an agency's client, an alternative is to put the hierarchy above workspaces, so that the configurable levels required by sources D and F ([02, section 7](02-platform-architecture.md#7-configurable-institutional-hierarchy-source-d)) describe the organisation itself:

| Table | Important fields |
|---|---|
| organisation_types | id, code (government, ministry, regulator, public_institution, enterprise, agency, ngo, international_organisation, political_organisation), governance_profile |
| organisations | id, national_environment_id, organisation_type_id, legal_name, status |
| organisation_units | id, organisation_id, parent_unit_id, unit_level, name |
| unit_levels | id, organisation_id, level_order, label (e.g. "Ministry", "Department", "Region") |
| workspaces | id, organisation_unit_id, name |
| client_relationships | id, agency_organisation_id, client_organisation_id, scope, status |

Agencies serving several clients use `client_relationships`; governments and enterprises use `organisation_units` directly.

---

## 8. Commercial, licensing and contract tables (GAP)

Source E, section 17, requires dedicated systems for customer organisations, contracts and amendments, licence entitlements, perpetual licence records, subscription periods, maintenance periods, module activation, deployment registrations, usage limits, invoices and payments, renewal alerts, contract milestones, service-level commitments, and customer data export and termination workflows. It also requires that a perpetual licence is never treated as an ordinary subscription that expires automatically.

Proposed `commercial` schema (editor's proposal):

| Table | Important fields |
|---|---|
| contracts | id, organisation_id, contract_type (msa, licence, sow, dpa, sla, …), status, signed_at, term_start, term_end, total_contract_value |
| contract_amendments | id, contract_id, amendment_no, effective_at, summary |
| contract_documents | id, contract_id, document_type (the 14 schedules in E §9.1), storage_key, version |
| licences | id, contract_id, licence_model (subscription, perpetual), edition, licensed_entity, status |
| licence_entitlements | licence_id, jurisdictions, environments, users, connected_accounts, modules, api_capacity, data_limits, deployment_model, affiliates, partner_rights, audit_rights |
| subscription_periods | id, licence_id, term_months (12, 36, 60), period_start, period_end, renewal_terms |
| perpetual_licences | licence_id, licensed_version_scope, granted_at — no expiry field |
| maintenance_periods | id, licence_id, fee_percentage, period_start, period_end, status |
| module_activations | licence_id, module_code, activated_at, deactivated_at |
| deployment_registrations | id, licence_id, deployment_model (vendor_operated, customer_operated, hybrid), data_storage_location, processing_location, backup_location, access_locations |
| usage_limits | licence_id, metric, contracted_limit, alert_threshold |
| contract_milestones | id, contract_id, name, payment_percentage, acceptance_criteria, accepted_at |
| sla_commitments | id, contract_id, metric, target, measurement_period |
| renewal_alerts | id, licence_id, due_at, status |
| payments | id, invoice_id, amount, currency, received_at |
| data_export_requests | id, organisation_id, requested_at, completed_at, termination_related |

Rule: invoices tied to a milestone may only be issued once `contract_milestones.accepted_at` is set, where the contract makes acceptance a payment condition (E §9.4).

---

---

## 9. Database performance (source C)

For 1,000+ accounts:

- PostgreSQL primary with high availability.
- Read replicas for reporting workloads.
- Time partitioning for analytics and audit events.
- Redis for short-lived caching.
- OpenSearch for full-text monitoring.
- pgvector for authorised document retrieval.
- S3-compatible object storage for media.

Do not place large video files directly in PostgreSQL.

### 9.x Content studio and media (M21, migrations 0048–0050)

`content.media_assets` (extended), `media_renditions`, `media_captions`, `media_jobs`; `content.version_media`; `content.templates`; `content.style_guides`, `style_checks`; `content.drafts`, `draft_updates`, `draft_presence`; `content.comments`; `content.claim_sources`; `content.variant_groups`, `variants`; `publishing.campaign_plans`, `campaign_content`; `accounts.inbox_items`; token refresh columns on `accounts.social_accounts`. All are tenant-scoped with forced row-level security; worker functions run as the owner and restore the caller's tenant context. See specification 04 §9.
