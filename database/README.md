# THYRON database

PostgreSQL 16 schema for the THYRON platform, written as ordered migrations,
with a test suite that proves the security rules hold in the database itself
(not only in application code). Design: [specification 06](../docs/spec/06-database-schema.md).

## Migrations

| File | Contents |
|---|---|
| `0001_roles_schemas_security.sql` | Roles (`thyron_owner`, `thyron_app`, `thyron_worker`, `thyron_auditor`, `thyron_relay`), 17 schemas, session-context functions, shared triggers |
| `0002_global_national.sql` | Countries, product versions, module catalogue (11 modules), AI agent catalogue (13 agents, none may publish), platforms, national environments, jurisdictions and versioned jurisdiction profiles |
| `0003_identity_organisation.sql` | Tenants, organisations, configurable unit hierarchy, workspaces, agency client engagements, users, 17 roles, memberships, invitations |
| `0004_commercial_billing.sql` | Contracts, 14 programme documents, licences (subscription 12/36/60 months; perpetual never expires), entitlements, module entitlements, maintenance, deployment registration, usage metering, milestones, SLAs, renewals, data export, invoices, payments |
| `0005_accounts_content_publishing.sql` | Official accounts and ownership verification, vault-referenced authorisations, content assets and immutable versions, AI tasks and logs, reviews, approvals, campaigns, publishing jobs, attempts, receipts |
| `0006_intelligence.sql` | Legal authorisations, sources, collection tasks, observations, indicators, alerts, cases and access grants, findings, evidence, hash-chained custody, incidents |
| `0007_analytics_compliance_events.sql` | Analytics aggregates, hash-chained audit log, compliance cases, policy decisions, retention, legal holds, data subject requests, transactional outbox |
| `0008_rls_grants.sql` | Row-level security on every tenant table (enabled and forced), need-to-know case policies, least-privilege grants |
| `0009_customer_category_rules.sql` | Per-category rules (D-13): political organisations need enhanced vetting and cannot license `psi`, `threat_detection`, `crime_intel`, `media_monitoring` or `evidence` |
| `0010_authentication_principal.sql` | Milestone M1: narrow `thyron_authn` role and `identity.resolve_principal()` so the API can map a signed-in subject to its active memberships before any tenant context exists |
| `0011_political_own_mention_addon.sql` | D-14: `own_mention_monitoring` add-on, off by default. It is switched on per political organisation only by THYRON platform administration (`thyron_platform_admin`), must state its extra charge, and searches only approved own terms |
| `0012_own_communications_coverage.sql` | Owner instruction of 2026-12-21: the add-on also monitors coverage of the organisation's own communications. Term type `own_publication` must name a published content item of the same tenant and workspace |
| `0013_global_control_plane.sql` | M2: THYRON staff (`global.platform_operators`, resolved by `global.resolve_platform_operator`); lifecycle rules for countries, versions and deployments; deployment health reports and the `global.deployment_health` view; add-on switch eligibility; staff privileges limited to the global catalogue, with no access to customer content or credentials |
| `0014_national_configuration_engine.sql` | M3: national administrators bound to one environment (`thyron_national_admin`, row-level security on `app.environment_id`); language packs; residency, transfer and security settings; a reason for every change and one immutable configuration version per committed change (`national.configuration_package`); verification of platform availability; legal basis for modules needing authorisation; the jurisdiction rules registry with second-person approval and supersession; the strengthened activation gate |
| `0015_tenant_management_iam.sql` | M4 ([ADR-0027](../docs/spec/adr/0027-tenant-management-and-membership-authority.md)): customer onboarding by super administrators (`global.onboard_tenant`) and the tenant lifecycle; invitations holding only a token hash, accepted through `identity.accept_invitation` (role `thyron_enrol`); grant authority, no self-grant and the last owner checked on invitations and memberships; organisation structure changed by the tenant owner only; agency clients and engagements; `thyron_commercial_admin` for contracts, licences and module entitlements, which the application role can no longer write; entitlements needing an active licence and national availability; `module_enabled()` also needing a live customer |
| `0016_account_control_plane.sql` | M5 ([ADR-0028](../docs/spec/adr/0028-account-control-plane-and-credential-vault.md)): accounts registered by a tenant owner or a client administrator of the workspace (`identity.actor_manages_workspace`) with the `comms_ops` module (`security.module_enabled_in`); connection-status transitions; connection only with verified ownership, an active authorisation and a platform available globally and nationally; append-only ownership verifications that set the account's ownership; one active authorisation per account holding a vault reference, final revocation taking the account out of the connected state; OAuth consent state (`accounts.oauth_states`, hash only, 15 minutes, used once); health through `accounts.record_health`; the platform rate-limit registry (`global.platform_rate_limits`); application writes limited to named columns |
| `0017_ai_orchestration_content.sql` | M6 ([ADR-0029](../docs/spec/adr/0029-ai-orchestration-and-content-studio.md)): the AI task-type catalogue; the task lifecycle by role (`ai.check_task`), with the agent, requester and budget chosen by the database, execution only by `thyron_worker` in a region of the country's `ai_processing_regions`, review recorded with who and when, cascading cancellation; steps only through `ai.record_step`, which refuses a tool the agent does not hold, tokens beyond the task budget or the monthly hard limit, and any step while a kill switch is on (`ai.stopped_reason`); the customer's suspension (`organisation.set_ai_suspension`) and staff switches for agents and task types; the worker's locked queue (`ai.next_queued_task`); content items, versions numbered by the database and written only by a content role or by the executing task's own agent with `draft.write` (`content.check_version`); sources pending until a person decides (`content.check_source`); `identity.actor_holds_role`; column grants |
| `0018_editorial_governance.sql` | M7 ([ADR-0030](../docs/spec/adr/0030-editorial-governance.md)): an item's status changed only through `content.move_item` and recorded in the append-only `content.status_history`, even the owner unable to write it otherwise; review requests by a content role on the latest version of a draft, one open at a time, cancelled by the requester or a workspace manager; decisions answering an open request, only by a holder of `approval.decide` (`identity.actor_has_permission`), never the author or the requester of an AI draft, on the exact text, with every source verified (`content.sources_open` freezing sources once approved) and a reason for any refusal; `publishing.check_job` also needing the approved latest version of an approved or published item; corrections (`editorial.corrections`) closed by the next approval; final withdrawals (`editorial.withdrawals`) cancelling queued jobs (`editorial.cancel_item_jobs`); `content.archive_item`; the application can no longer update content items |

## Rules the database enforces

- Tenant and workspace isolation by row-level security, **forced** so the table owner is filtered as well; an unset context returns no rows and refuses writes.
- Cross-tenant references are impossible: every child row points at its parent through `(id, tenant_id)`.
- Publishing needs an `approved` decision on the **exact** version text (SHA-256 match), by someone other than the author, on a verified and connected account in the same workspace, with the `comms_ops` module licensed and no kill switch set. Retries cannot publish twice.
- Platform tokens are never stored: only `vault://` references.
- AI-generated content must carry a disclosure label; no AI agent may publish.
- Licences: perpetual licences have no end date; subscriptions run 12, 36 or 60 months; exclusive, transferable or perpetual national licences need board approval; milestone invoices need acceptance.
- Intelligence: collection on individuals, and any module that requires it, needs an active legal authorisation that covers the module, purpose and period, recorded and verified by two different people. Consequential findings need a second-person review. Case material is need-to-know. Evidence is immutable and its custody log is hash-chained.
- Customer categories: political organisations go live only after enhanced vetting and can never license the intelligence or evidence modules (owner decision D-13). A limited own-mention monitoring add-on can be switched on per customer only by THYRON platform administration, is charged extra, and searches only the organisation's own approved terms (D-14).
- Memberships: only from accepted invitations (token hash and the invited, verified address); a tenant owner grants any customer role, a client administrator only workspace roles in its own workspace; nobody grants or changes their own; the last active owner stays; structure changes are the owner's.
- Commercial records: written only by THYRON commercial administration; modules switched on per customer or workspace need an active licence and the country's availability, and stop at once when switched off, withdrawn nationally or when the customer is suspended.
- Audit: append-only, hash-chained per tenant, readable only by the auditor role; edits, deletions and truncation are refused or detected.

## Running the tests

Needs PostgreSQL 16 and a superuser connection (migration 0001 creates roles).

```bash
PGHOST=localhost PGUSER=postgres database/tests/run.sh
```

To create an empty database with all migrations (no fixtures), run `database/scripts/reset-db.sh <name>`.

The script creates `thyron_test` (override with `THYRON_TEST_DB`), applies every migration, loads `tests/fixtures/`, and runs each test file. Each assertion prints `ok …`; the first failure stops the run. CI runs the same script on every change under `database/` (`.github/workflows/database.yml`).
