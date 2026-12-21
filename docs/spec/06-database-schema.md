# 06 — Database architecture and schema

[← Specification index](README.md)

---

## 1. Principles (source C)

PostgreSQL is the primary transactional database.

Use UUID primary keys, UTC timestamps, explicit foreign keys and tenant-aware constraints.

Every record carries an appropriate tenant identifier and access policy (source A).

---

## 2. Schema namespaces (source C)

| Schema | Responsibility |
|---|---|
| global | Platform-wide configuration |
| national | Country environments |
| identity | Users, roles and permissions |
| agency | Agency and client management (to become `organisation`, see R-09) |
| accounts | Social account connections |
| content | Content and media metadata |
| ai | AI tasks and execution records |
| editorial | Reviews and approvals |
| publishing | Publishing jobs and receipts |
| intelligence | Public sources and monitoring |
| analytics | Metrics and reporting |
| compliance | Rules, incidents and audit |
| billing | Subscriptions and invoices |
| commercial | Contracts, licences, entitlements and milestones (editor's addition, section 6) |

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

Editor's note: the entity names and relationship labels are from source C; which entity each label joins is reconstructed and should be checked.

---

## 4. Essential tables (source C)

### 4.1 Global and national configuration

| Table | Important fields |
|---|---|
| countries | id, iso_code, name, status |
| national_environments | id, country_id, configuration, status |
| country_rules | id, country_id, rule_type, version |
| service_modules | id, code, version, enabled |
| module_entitlements | tenant_id, module_id, limits |

### 4.2 Agency and tenant management

| Table | Important fields |
|---|---|
| agencies | id, name, status |
| clients | id, agency_id, legal_name |
| workspaces | id, client_id, name |
| users | id, email, identity_provider |
| memberships | user_id, workspace_id, role_id |
| roles | id, name, permissions |
| invitations | id, workspace_id, status |

### 4.3 Account management

| Table | Important fields |
|---|---|
| social_platforms | id, code, capabilities |
| social_accounts | id, tenant_id, platform_id |
| account_ownership | account_id, verified_by, verified_at |
| account_authorisations | account_id, token_reference, expiry |
| account_permissions | account_id, scopes |
| account_health | account_id, status, checked_at |

### 4.4 Content and AI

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

### 4.5 Publishing and analytics

| Table | Important fields |
|---|---|
| publishing_jobs | id, content_version_id, account_id |
| publishing_attempts | id, job_id, attempt, result |
| publishing_receipts | id, job_id, external_post_id |
| analytics_snapshots | id, account_id, metric_date |
| engagement_metrics | snapshot_id, metric, value |
| monitoring_sources | id, tenant_id, source_type |
| monitoring_events | id, source_id, event_type |

### 4.6 Compliance and billing

| Table | Important fields |
|---|---|
| audit_events | id, tenant_id, actor_id, action |
| compliance_cases | id, tenant_id, case_type, status |
| policy_decisions | id, resource_id, rule_version |
| data_retention_policies | tenant_id, data_type, retention |
| subscriptions | id, tenant_id, plan_id |
| invoices | id, subscription_id, amount |

---

## 5. Configurable organisation hierarchy (editor's proposal, R-09)

To support the configurable hierarchy required by source D ([02, section 7](02-platform-architecture.md#7-configurable-institutional-hierarchy-source-d)), the fixed `agencies → clients → workspaces` tables are proposed to become:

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

## 6. Commercial, licensing and contract tables (GAP)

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

## 7. Tenant isolation (source C)

All tenant-owned tables must enforce tenant isolation.

Use:

- PostgreSQL Row-Level Security.
- Tenant-aware repository access.
- Composite foreign keys where appropriate.
- Explicit tenant context propagation.
- Cross-tenant access tests.
- Separate encryption key boundaries where required.

Do not trust a `tenant_id` supplied by the browser. Derive tenant permissions from authenticated membership and validate them on the server.

---

## 8. Database performance (source C)

For 1,000+ accounts:

- PostgreSQL primary with high availability.
- Read replicas for reporting workloads.
- Time partitioning for analytics and audit events.
- Redis for short-lived caching.
- OpenSearch for full-text monitoring.
- pgvector for authorised document retrieval.
- S3-compatible object storage for media.

Do not place large video files directly in PostgreSQL.
