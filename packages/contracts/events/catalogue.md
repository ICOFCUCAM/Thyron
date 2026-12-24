# THYRON event catalogue

Every event is carried in the envelope defined by [`event-envelope.schema.json`](event-envelope.schema.json) and written to `events.outbox` in the same transaction as the state change ([migration 0007](../../../database/migrations/0007_analytics_compliance_events.sql)). The outbox relay (M18, `services/core-api/src/events/relay.ts`, migration 0038) delivers each event at least once, in order per aggregate, to the in-process subscribers (the notifications service) and to any message-broker adapter a deployment supplies (none is built in; a broker such as NATS JetStream would receive subject `<event_type>` with the event id as message id). Consumers are idempotent: they record each processed event id in `events.processed_events`. After 5 failed deliveries (exponential back-off) an event is set aside in `events.dead_letters`, raises alert ALR-04 ([specification 23](../../../docs/spec/23-operations.md)) and is replayed or discarded by THYRON staff.

Status values:

- **F**: from the initial catalogue in specification 05 §4.1 (source F). These are baseline events.
- **Proposed**: from specification 05 §4.3. Not yet in F's catalogue; owner approval needed.
- **Editor**: added to cover intelligence and compliance tables in migrations 0006–0007. Owner approval needed.

Payload fields are the minimum for version 1. All ids are UUIDs and all times are RFC 3339 UTC. Payloads never carry tokens or content bodies, and they carry no personal data beyond ids; consumers fetch details through the API under their own authorisation.

## Global and national

| Event | Status | Producer | Consumers | Payload fields |
|---|---|---|---|---|
| `global.country.registered` | F | global-control | national-config, analytics | `country_id`, `iso_code`, `name`, `status` |
| `global.country.status_changed` | Proposed (M2) | global-control | national-config, billing, analytics | `country_id`, `iso_code`, `from`, `to`, `reason` |
| `global.module.updated` | Proposed (M2) | global-control | all services (entitlement cache), billing | `module_code`, `version`, `status` |
| `global.platform.registered` | Proposed (M2) | global-control | accounts, national-config | `platform_id`, `code`, `status` |
| `global.platform.updated` | Proposed (M2) | global-control | accounts (connector availability), publishing | `platform_id`, `code`, `status` |
| `global.rate_limit.changed` | Proposed (M5) | global-control | accounts (connectors), publishing (scheduling) | `platform_id`, `scope`, `operation`, `window_seconds`, `max_requests` |
| `global.version.released` | Proposed (M2) | global-control | deployment pipeline, notifications | `version_id`, `version`, `channel`, `released_at` |
| `global.deployment.registered` | Proposed (M2) | global-control | national-config, operations | `deployment_id`, `code`, `deployment_mode`, `region` |
| `global.deployment.status_changed` | Proposed (M2) | global-control | national-config, notifications, operations | `deployment_id`, `code`, `from`, `to`, `reason` |
| `global.addon.switched` | Proposed (M2, D-14) | global-control | billing (extra charge), intelligence (stop collection when off), compliance | `tenant_id`, `module_code`, `enabled` |
| `national.environment.created` | F | national-config | global-control, billing, analytics | `environment_id`, `country_id`, `name`, `default_language`, `data_region`, `status` |
| `national.configuration.updated` | F | national-config | all services (config cache), compliance | `environment_id`, `configuration_version`, `changed_by`, `change_reason` |
| `national.environment.status_changed` | Proposed (M3) | national-config | global-control, billing, notifications, all services (config cache) | `environment_id`, `country_id`, `from`, `to`, `reason` |
| `national.rules.approved` | Proposed (M3) | national-config | compliance, publishing (rule checks), intelligence (legal basis) | `environment_id`, `jurisdiction_id`, `profile_type`, `version`, `reviewed_by`, `effective_from`, `effective_until` |
| `national.public_source.drafted` | Editor (M17) | national-config | compliance | `public_source_id`, `environment_id`, `code`, `collector_type`, `source_type`, `status` |
| `national.public_source.approved` | Editor (M17) | national-config | intelligence (collectors), compliance | as `drafted`, plus `reason`; also on resumption |
| `national.public_source.suspended` | Editor (M17) | national-config | intelligence (collection stopped on linked sources), compliance | as `approved` |
| `national.public_source.withdrawn` | Editor (M17) | national-config | intelligence (collection stopped on linked sources), compliance | as `approved` |

## Organisation and membership

| Event | Status | Producer | Consumers | Payload fields |
|---|---|---|---|---|
| `agency.created` | F | organisation | billing, notifications, analytics | `tenant_id`, `legal_name`, `edition`, `national_environment_id` |
| `organisation.tenant.onboarded` | Implemented (M4) | core-api (staff) | billing, notifications, analytics | `tenant_id`, `tenant_type`, `edition`, `legal_name`, `national_environment_id`. Emitted for every customer category; for an agency it stands in for `agency.created` (ADR-0027) |
| `organisation.tenant.status_changed` | Implemented (M4) | core-api (staff) | all services (stop or resume work), billing, notifications | `tenant_id`, `from`, `to`, `reason` |
| `client.created` | F; implemented (M4) | organisation | billing, notifications | `organisation_id`, `engagement_id`, `legal_name`, `organisation_type` |
| `workspace.created` | F; implemented (M4) | organisation | accounts, content, analytics | `workspace_id`, `organisation_id`, `unit_id`, `name` |
| `membership.created` | F; implemented (M4) | identity | notifications, compliance | `membership_id`, `user_id`, `role_code`, `workspace_id`, `granted_by`. Emitted when an invitation is accepted |
| `membership.status_changed` | Implemented (M4) | identity | notifications, compliance | `membership_id`, `user_id`, `role_code`, `workspace_id`, `from`, `to` |

## Modules and commercial

| Event | Status | Producer | Consumers | Payload fields |
|---|---|---|---|---|
| `module.activated` | F; implemented (M4) | billing | all services (entitlement cache), analytics | `module_code`, `licence_id`, `workspace_id`, `activated_at` |
| `module.deactivated` | F; implemented (M4) | billing | all services (entitlement cache), intelligence (stop collection), publishing (hold jobs) | `module_code`, `licence_id`, `workspace_id`, `deactivated_at`, `reason` |
| `licence.issued` | Implemented (M4) | billing | identity, notifications, analytics | `licence_id`, `contract_id`, `licence_model`, `edition`, `term_start`, `term_end` |
| `licence.entitlement.changed` | Implemented (M4: licence status changes) | billing | all services (entitlement cache) | `licence_id`, `changed_fields` |
| `commercial.contract.signed` | Implemented (M4) | core-api (staff) | billing, notifications | `contract_id`, `tenant_id`, `approved_by`, `signed_at` |
| `contract.amended` | Implemented (M18) | database (`commercial.apply_due_amendments`, run by the contract-lifecycle check or by staff) | compliance, notifications | `contract_id`, `tenant_id`, `amendment_id`, `amendment_no`, `effective_at`, `changed` |
| `maintenance.period.started` | Implemented (M18) | core-api (staff, commercial) | notifications | `maintenance_period_id`, `licence_id`, `contract_id`, `tenant_id`, `period_start`, `period_end`, `covers`. Emitted when the period is recorded |
| `maintenance.period.expiring` | Implemented (M18) | database (contract-lifecycle check, control plane) | notifications | `renewal_alert_id`, `maintenance_period_id`, `licence_id`, `tenant_id`, `ends_on`, `notice_days`, `days_remaining`. Once per contracted notice window |
| `licence.renewal_due` | Implemented (M18) | database (contract-lifecycle check, control plane) | notifications | `renewal_alert_id`, `licence_id`, `tenant_id`, `contract_id`, `term_end`, `notice_days`, `days_remaining`. Subscription licences, once per contracted notice window |
| `deployment.registered` | Implemented (M10) | core-api (staff, commercial) | billing, compliance | `deployment_registration_id`, `tenant_id`, `licence_id`, `commercial_model`, `technical_mode`, `region`, `status`, `global_deployment_id`, the five location lists, `customer_managed_keys`, `vendor_access` |
| `deployment.status_changed` | Editor (M10) | core-api (staff, commercial) | billing, compliance, operations | `deployment_registration_id`, `tenant_id`, `from`, `to`, `changed_fields`, `reason` |
| `deployment.changed` | Editor (M10) | core-api (staff, commercial) | compliance, operations | `deployment_registration_id`, `tenant_id`, `status`, `changed_fields`, `previous`, `reason` |
| `milestone.accepted` | Implemented (M18) | core-api (customer acceptor, or staff with the customer's signed acceptance) | billing (invoicing), notifications | `milestone_id`, `contract_id`, `tenant_id`, `route`, `accepted_at`, `payment_percentage` |
| `usage.limit.reached` | Proposed | billing (metering) | notifications, ai-orchestrator, publishing | `licence_id`, `metric`, `period`, `contracted_limit`, `used`, `hard_limit` |
| `commercial.value_line.added` | Implemented (M18) | core-api (staff, commercial) | billing, analytics | `contract_id`, `tenant_id`, `category` (amounts stay in the staff audit record) |
| `billing.invoice.issued` | Implemented (M18) | core-api (staff, commercial) | notifications, analytics | `tenant_id`, `contract_id`, `invoice_number` |
| `billing.payment.recorded` | Implemented (M18) | core-api (staff, commercial) | notifications, analytics | `tenant_id`, `invoice_id`, `status` |
| `commercial.pilot.decided` | Implemented (M18) | core-api (staff, commercial) | notifications, analytics | `tenant_id`, `decision`, `successor_contract_id` |

## Partner programme

Platform events (no tenant; `tenant_id` names the customer in the payload where an arrangement has one). Commercial terms never appear: the agreement is named by reference. Implemented in M15 (migration 0030, [docs/partners/PROGRAMME.md](../../../docs/partners/PROGRAMME.md)).

| Event | Status | Producer | Consumers | Payload fields |
|---|---|---|---|---|
| `partner.registered` | Implemented (M15) | core-api (staff, super administrator) | operations | `partner_id`, `code`, `legal_name`, `headquarters_country_id`, `status` |
| `partner.status_changed` | Implemented (M15) | core-api (staff, super administrator) | operations, notifications | `partner_id`, `from`, `to`, `reason` |
| `partner.changed` | Implemented (M15) | core-api (staff, super administrator) | operations | `partner_id`, `changed_fields`, `reason` |
| `partner.agreement.recorded` | Implemented (M15) | core-api (staff, commercial) | billing, operations | `partner_id`, `agreement_reference`, `commercial_terms_status`, `reason` |
| `partner.country.changed` | Implemented (M15) | core-api (staff, super administrator) | national-config, operations | `partner_id`, `country_id`, `from`, `to` |
| `partner.engineer.enrolled` | Implemented (M15) | core-api (staff, super administrator) | operations | `engineer_id`, `partner_id` |
| `partner.engineer.changed` | Implemented (M15) | core-api (staff, super administrator) | operations | `engineer_id`, `partner_id`, `from`, `to`, `reason` |
| `partner.certification.proposed` | Implemented (M15) | core-api (staff, super administrator) | operations | `certification_id`, `partner_id`, `engineer_id`, `scope`, `level`, `support_tiers`, `valid_from`, `expires_on`, `renews_id` |
| `partner.certification.issued` | Implemented (M15) | core-api (staff, second super administrator) | operations, notifications | `certification_id`, `partner_id`, `engineer_id`, `scope`, `from`, `to`, `issued_by`, `level`, `support_tiers`, `expires_on`, `renews_id`, `reason` |
| `partner.certification.status_changed` | Implemented (M15) | core-api (staff, super administrator) | operations, notifications | `certification_id`, `partner_id`, `engineer_id`, `scope`, `from`, `to`, `reason` |
| `partner.certification.expiring` | Implemented (M15) | database (expiry check, worker or super administrator) | notifications, operations | `certification_id`, `partner_id`, `engineer_id`, `scope`, `expires_on`, `days_remaining`, `live_arrangements` |
| `partner.certification.expired` | Implemented (M15) | database (expiry check) | notifications, operations | as `partner.certification.expiring` |
| `partner.support.arranged` | Implemented (M15) | core-api (staff, commercial) | national-config, operations | `arrangement_id`, `partner_id`, `environment_id`, `tenant_id`, `deployment_registration_id`, `scopes`, `support_tier`, `starts_on`, `ends_on`, `status` |
| `partner.support.status_changed` | Implemented (M15) | core-api (staff, commercial) | national-config, notifications, operations | `arrangement_id`, `partner_id`, `environment_id`, `tenant_id`, `from`, `to`, `reason` |
| `partner.support.changed` | Implemented (M15) | core-api (staff, commercial) | operations | `arrangement_id`, `partner_id`, `changed_fields`, `previous`, `reason` |

## Accounts

| Event | Status | Producer | Consumers | Payload fields |
|---|---|---|---|---|
| `account.registered` | F | accounts | notifications, analytics | `account_id`, `workspace_id`, `platform_code`, `account_type` |
| `account.authorised` | F | accounts | publishing, analytics | `account_id`, `scopes`, `expires_at` |
| `account.revoked` | F | accounts | publishing (fail queued jobs), compliance | `account_id`, `revoked_by`, `reason` |
| `account.health.changed` | F | accounts (health worker) | notifications, publishing | `account_id`, `previous_status`, `status`, `detail` |
| `account.disconnected` | Proposed | accounts | publishing, notifications | `account_id`, `connection_status` |
| `account.suspended` | Proposed (M5) | accounts | publishing (hold jobs), compliance, notifications | `account_id`, `publishing_suspended`, `reason`, `suspended_by` |

## Content and editorial

| Event | Status | Producer | Consumers | Payload fields |
|---|---|---|---|---|
| `content.created` | F | content | editorial, analytics | `asset_id`, `workspace_id`, `content_type`, `created_by` |
| `content.version.created` | F | content | editorial, ai-orchestrator | `asset_id`, `version_id`, `version_number`, `content_sha256`, `ai_generated` |
| `content.review.requested` | F | editorial | notifications | `review_request_id`, `version_id`, `requested_by` |
| `content.approved` | F | editorial | publishing, notifications, compliance | `approval_id`, `version_id`, `version_sha256`, `reviewer_id` |
| `content.rejected` | F | editorial | notifications, content | `approval_id`, `version_id`, `decision`, `reviewer_id` |
| `content.source.decided` | Proposed (M6) | content | ai-orchestrator, compliance | `source_id`, `verification_status` |
| `content.review.cancelled` | Proposed (M7) | editorial | notifications | `review_request_id`, `asset_id`, `cancelled_by` |
| `content.correction.opened` | Proposed (M7) | editorial | notifications, publishing | `correction_id`, `asset_id`, `from_status`, `public_notice` |
| `content.withdrawn` | Proposed (M7) | editorial | publishing (take down where supported), notifications, compliance | `withdrawal_id`, `asset_id`, `from_status`, `jobs_cancelled`, `public_notice` |
| `content.archived` | Proposed (M7) | editorial | analytics | `asset_id`, `from_status` |

Implemented in M7 ([ADR-0030](../../../docs/spec/adr/0030-editorial-governance.md)): the core API emits `content.review.requested`, `content.approved` and `content.rejected` (for `rejected` and `changes_requested`) and the four proposed events above as the deciding person, with `asset_id` added to each payload. `content.rejected` is F's name for every decision that is not an approval.

## AI

| Event | Status | Producer | Consumers | Payload fields |
|---|---|---|---|---|
| `ai.task.created` | F | ai-orchestrator | AI workers, billing (metering) | `task_id`, `workspace_id`, `task_type`, `agent_code`, `requested_by` |
| `ai.task.completed` | F | AI workers | content, notifications, billing (metering) | `task_id`, `status`, `output_ref`, `usage` |
| `ai.task.failed` | F | AI workers | notifications, operations | `task_id`, `status`, `error_code` |
| `ai.task.cancelled` | Proposed (M6) | ai-orchestrator | AI workers, notifications | `task_id`, `task_type`, `from` |
| `ai.task.reviewed` | Proposed (M6) | ai-orchestrator | content, notifications | `task_id`, `task_type`, `decision`, `asset_id` |
| `ai.suspension.changed` | Proposed (M6) | ai-orchestrator | AI workers, notifications, operations | `suspended` |
| `ai.provider_choice.changed` | M21 | core API (tenant owner) | AI workers (read at each task's start), operations | `providers` (empty: every offered provider) |
| `ai.budget.threshold_reached` | M21 | AI workers | notifications, operations | `budget_id`, `workspace_id`, `threshold` (`soft` or `limit`), `enforcement`, `metric`, `currency`, `used`, `monthly_limit` |
| `global.ai_provider_config.activated` | M21 | core API (approving super administrator) | AI workers (read at each task's start), operations | `config_id`, `version`, `mode` |
| `global.ai_prompt_version.released` | M21 | core API (approving super administrator) | AI workers (read at each task's start), operations | `agent_code`, `version` |

Implemented in M6 ([ADR-0029](../../../docs/spec/adr/0029-ai-orchestration-and-content-studio.md)): the core API emits `ai.task.created` (adding `asset_id`), `ai.task.cancelled`, `ai.task.reviewed` and `ai.suspension.changed` as the requesting person; the AI worker emits `ai.task.completed`, `ai.task.failed` and `content.version.created` for its drafts as the agent (`actor_type` `ai_agent`, `actor_id` the agent code, adding `agent_code` to the payload). `ai.task.completed` is emitted when the result is ready, with `status` `review_required` or, for a sub-task, `completed`; `output_ref` is null because the output is stored on the task. `error_code` is the problem code at the start of the task's error, such as `ai.stopped` or `ai.budget_exceeded`, else `ai.task_failed`.

## Publishing

| Event | Status | Producer | Consumers | Payload fields |
|---|---|---|---|---|
| `publishing.job.created` | F | publishing | publishing workers, analytics | `job_id`, `version_id`, `account_id`, `approval_id`, `scheduled_at` |
| `publishing.job.started` | F | publishing workers | analytics | `job_id`, `attempt_no` |
| `publishing.job.completed` | F | publishing workers | analytics, notifications, compliance | `job_id`, `account_id`, `version_id`, `external_post_id`, `published_at` |
| `publishing.job.failed` | F | publishing workers | notifications, operations | `job_id`, `attempt_no`, `outcome` (`failed` or `ambiguous`), `error_code` |
| `publishing.job.cancelled` | Proposed (M8) | publishing | publishing workers, notifications | `job_id`, `cancelled_by`, `reason` |
| `publishing.post.removed` | Proposed (M8) | publishing workers | compliance, notifications | `job_id`, `receipt_id`, `external_post_id`, `result` |
| `publishing.post.removal_failed` | Proposed (M8) | publishing workers | notifications, operations | `job_id`, `receipt_id`, `external_post_id`, `result` (`unsupported` or `failed`) |

Implemented in M8 ([ADR-0031](../../../docs/spec/adr/0031-publishing-engine.md)): the core API emits `publishing.job.created` as the requester, once per job, and `publishing.job.cancelled`. The publishing worker emits `publishing.job.started`, `.completed` and `.failed` and the two takedown events as actor `service` (`publishing-worker`). `publishing.job.failed` adds `will_retry`: true when the job was queued again after a retryable failure or is waiting for reconciliation.

## Analytics and compliance

| Event | Status | Producer | Consumers | Payload fields |
|---|---|---|---|---|
| `analytics.snapshot.created` | F | analytics | notifications | `snapshot_id`, `snapshot_type`, `period_start`, `period_end` |
| `analytics.report.ready` | Proposed (M9) | analytics (monitoring worker) | notifications | `report_id`, `status` |
| `analytics.report.failed` | Proposed (M9) | analytics (monitoring worker) | notifications, operations | `report_id`, `status` |
| `compliance.case.opened` | F | compliance | notifications | `compliance_case_id`, `case_type`, `owner_id`, `due_at` |
| `compliance.case.closed` | F | compliance | notifications, analytics | `compliance_case_id`, `case_type`, `closed_at` |
| `compliance.alert.created` | Proposed | compliance | notifications | `policy_decision_id`, `policy_code`, `decision`, `subject_type`, `subject_id` |
| `compliance.audit_chain.broken` | Editor | compliance (verifier) | operations (SEV2, ALR-05), notifications | `chain_id`, `first_broken_seq`, `verified_at` |
| `compliance.dsr.received` | Editor | compliance | notifications | `data_subject_request_id`, `request_type`, `due_at` |
| `compliance.legal_hold.placed` | Editor | compliance | all services holding data (suspend retention deletion) | `legal_hold_id`, `scope` |
| `compliance.legal_hold.released` | Editor | compliance | all services holding data | `legal_hold_id` |
| `compliance.data_export.requested` | Editor (M10) | compliance (core-api) | notifications, operations | `export_id`, `termination_related`, `exit_case_id`, `format`, `requested_at`, `due_at` |
| `compliance.data_export.delivered` | Implemented (M10) | compliance (export worker) | notifications, billing (exit) | `export_id`, `manifest_sha256`, `delivered_at`, `table_count`, `file_count`, `row_count`, `total_bytes`, `termination_related`, `exit_case_id` |
| `compliance.data_export.failed` | Editor (M10) | compliance (export worker) | notifications, operations | `export_id`, `reason`, `termination_related` |
| `compliance.data_export.confirmed` | Editor (M10) | compliance (core-api) | notifications, billing (exit), operations (deletion after exit) | `export_id`, `manifest_sha256`, `confirmed_at`, `termination_related`, `deletion_due_at` |
| `compliance.tenant_deletion.scheduled` | Editor (M14) | compliance (core-api, staff) | operations, billing (exit) | `deletion_id`, `tenant_id`, `export_id`, `deletion_due_at`, `execute_after` |
| `compliance.tenant_deletion.blocked` | Editor (M14) | compliance (deletion worker) | operations, legal | `deletion_id`, `tenant_id`, `legal_holds` (hold ids). Platform event (no tenant): the customer's outbox is itself deleted |
| `compliance.tenant_deletion.started` | Editor (M14) | compliance (deletion worker) | operations | `deletion_id`, `tenant_id`. Platform event |
| `compliance.tenant_deletion.executed` | Editor (M14) | compliance (deletion worker) | operations, key custodians (crypto-erasure step) | `deletion_id`, `tenant_id`, `executed_at`, `deleted_rows`, `objects`. Platform event |
| `compliance.tenant_deletion.key_destruction_recorded` | Editor (M14) | compliance (core-api, staff) | operations | `deletion_id`, `tenant_id`, `outcome`, `destroy_at` |
| `compliance.tenant_deletion.completed` | Editor (M14) | compliance (core-api, staff) | notifications (former owners), operations | `deletion_id`, `tenant_id`, `certificate_sha256`, `completed_at` |

## Intelligence and operations

| Event | Status | Producer | Consumers | Payload fields |
|---|---|---|---|---|
| `intelligence.authorisation.activated` | Editor | intelligence | compliance | `authorisation_id`, `reference`, `permitted_modules`, `valid_until`, `verified_by` |
| `intelligence.authorisation.revoked` | Proposed (M9) | intelligence | compliance, collection workers | `authorisation_id`, `reference`, `revoked_by`, `reason`, `was` (`pending` for a rejection, `active` for a revocation) |
| `intelligence.authorisation.expired` | Editor | intelligence (scheduler) | intelligence (stop dependent collection), compliance, notifications | `authorisation_id`, `reference` |
| `intelligence.collection.started` | Editor | intelligence | collection workers, compliance | `collection_task_id`, `module_code`, `targets_individuals`, `authorisation_id`, `ends_at` |
| `intelligence.collection.stopped` | Editor | intelligence | collection workers, compliance | `collection_task_id`, `status`, `reason` |
| `intelligence.collection.refused` | Proposed (M9; named in 19 §11.2) | intelligence | compliance | `collection_task_id`, `module_code`, `reason` (the problem code) |
| `intelligence.alert.raised` | Editor | intelligence (rules, AI agents) | notifications, incident | `alert_id`, `module_code`, `severity`, `generated_by`, `rule_code`, `indicator_id` (threat rules) |
| `intelligence.source.collection_enabled` | Editor (M17) | intelligence | compliance | `source_id`, `public_source_id`, `collection_enabled`, `reason` |
| `intelligence.source.collection_disabled` | Editor (M17) | intelligence | compliance | as `collection_enabled` |
| `intelligence.alert.escalated` | Editor (M18) | intelligence | notifications, incident | `alert_id`, `severity`, `incident_id`, `case_id` |
| `intelligence.threat_rule.activated` | Editor (M18) | intelligence | compliance | `rule_id`, `rule_code`, `indicator_type`, `severity` |
| `intelligence.threat_rule.retired` | Editor (M18) | intelligence | compliance | `rule_id`, `rule_code`, `reason` |
| `intelligence.threat_indicator.detected` | Editor (M18) | intelligence (monitoring worker) | notifications | `indicator_id`, `rule_code`, `observation_id` |
| `intelligence.live.changed` | Editor (M21) | database (triggers on alerts, observations, incidents, incident actions, cases) | live stream (core-api, every replica) | `kind` (`alert`, `observation`, `incident`, `case`), `change` (`created`, `updated`, `action_logged`), `object_id`; ids and a change type only, the client reads the record through the ordinary endpoints |
| `intelligence.alert.escalation_due` | Editor (M21) | intelligence (escalation worker, `intelligence.run_escalations`) | notifications (rule `alert.on_call`, to the person on call) | `alert_id`, `step_no`, `severity`, `schedule_id`, `policy_id`, `on_call` |
| `intelligence.narrative.proposed` | Editor (M21) | intelligence (clustering worker) | none built in | `cluster_id`, `observations` |
| `intelligence.narrative.reviewed` | Editor (M21) | intelligence | compliance | `cluster_id`, `action` (`confirm`, `rename`, `reject`, `merge`, `split`), `new_cluster_id` (split) |
| `intelligence.coordination.signalled` | Editor (M21) | intelligence (enrichment worker; only where the feature is on and the country permits it) | none built in | `signal_id`, `signal_type`, `sources` (a count) |
| `intelligence.feature.changed` | Editor (M21) | intelligence | compliance | `feature` (`coordinated_activity`, `machine_translation`), `enabled`, `in_effect` |
| `intelligence.threat_indicator.added` | Editor (M18) | intelligence | notifications | `indicator_id`, `indicator_type`, `origin` |
| `intelligence.threat_indicator.status_changed` | Editor (M18) | intelligence | compliance | `indicator_id`, `from`, `to` |
| `intelligence.collector.refused` | Editor (M17) | intelligence (collector worker) | compliance, operations | `source_id`, `public_source_id`, `run_id`, `collector_type`, `reason_code`, `http_status` |
| `intelligence.collector.failed` | Editor (M17) | intelligence (collector worker) | operations | as `refused` |

Implemented in M9 part 1 ([ADR-0032](../../../docs/spec/adr/0032-monitoring-and-analytics.md)): the authorisation, collection and alert events above, and `analytics.report.ready` and `.failed`. The worker's events carry actor `service`, `monitoring-worker`.
| `intelligence.case.opened` | Editor | intelligence | compliance | `case_id`, `case_type`, `classification`, `authorisation_id` |
| `intelligence.finding.released` | Editor | intelligence | notifications, compliance | `finding_id`, `case_id`, `consequential`, `reviewed_by` |
| `intelligence.evidence.registered` | Editor | intelligence | compliance | `evidence_id`, `case_id`, `sha256` |
| `intelligence.evidence.integrity_failed` | Editor | intelligence | incident (declare SEV2), compliance, operations | `evidence_id`, `case_id`, `expected_sha256`, `observed_sha256`, `incident_id` |
| `intelligence.case.status_changed` | Proposed (M9 part 2) | intelligence | compliance | `case_id`, `from`, `to`, `reason` |
| `intelligence.finding.withdrawn` | Proposed (M9 part 2) | intelligence | notifications, compliance | `finding_id`, `case_id`, `from` |
| `intelligence.case.exported` | Proposed (M9 part 2) | intelligence | compliance | `export_id`, `case_id`, `item_count`, `manifest_sha256` |
| `incident.declared` | Editor | intelligence (incident) | notifications, operations | `incident_id`, `severity`, `category`, `commander_id` |
| `incident.severity.changed` | Editor | intelligence (incident) | notifications | `incident_id`, `previous_severity`, `severity` |
| `incident.closed` | Editor | intelligence (incident) | analytics, compliance | `incident_id`, `resolved_at`, `review_due` |

Implemented in M9 part 2 ([ADR-0033](../../../docs/spec/adr/0033-cases-evidence-and-court-export.md)): the case, finding, evidence and export events above. An integrity failure is announced after the refusal, in a transaction of its own, with the incident declared for it.

Implemented in M9 part 3 ([ADR-0034](../../../docs/spec/adr/0034-incidents-and-compliance-operations.md)): the three incident events above, and `compliance.case.opened` and `.closed`, `compliance.dsr.received`, `compliance.legal_hold.placed` and `.released`, and `compliance.audit_chain.broken`. `incident.declared` is announced for incidents people declare; an integrity incident is announced by `intelligence.evidence.integrity_failed`, which names it.

## Platform operations (M18)

| Event | Status | Producer | Consumers | Payload fields |
|---|---|---|---|---|
| `intelligence.authorisation.expiring` | Implemented (M18) | intelligence (scheduled expiry check, worker) | notifications (who recorded and verified it, authorisation officers) | `authorisation_id`, `reference`, `valid_until`, `days_remaining`, `threshold_days` (30 or 7). Once per threshold |
| `organisation.tenant.publishing_suspended` | Implemented (M18) | organisation (tenant owner) or core-api (staff) | publishing (no job queued or started), notifications (tenant owners) | `suspended`, `by_staff` |
| `organisation.tenant.publishing_resumed` | Implemented (M18) | organisation or core-api (staff) | publishing, notifications | `suspended`, `by_staff` |
| `compliance.staff_access.granted` | Implemented (M18) | core-api (staff, second super administrator) | notifications (tenant owners, compliance officers) | `grant_id`, `scopes`, `expires_at`. Tenant event: the customer is told of THYRON staff access (NFR-SE-09) |
| `compliance.dsr.subject_erased` | Implemented (M18) | compliance (core-api) | notifications, analytics | `data_subject_request_id`, `identity_anonymised` |

The notifications service turns these and earlier events into notices by `notifications.rules` (migration 0038): `publishing.job.failed` (outcome `failed` and not retried, or `ambiguous`) for the job's requester; `content.review.requested` for the workspace's deciders; `content.approved` and `content.rejected` for the review's requester; `incident.declared` and `incident.severity.changed` at SEV1 or SEV2 for the incident's responders (always in the application); `intelligence.authorisation.expiring`; `organisation.tenant.publishing_suspended`; `compliance.staff_access.granted`; and, where a commercial producer emits it, `commercial.renewal_alert.raised` (`licence.renewal_due`, for the tenant owner, contract manager and licence administrator). Staff notices (dead letters, access requests and decisions) are written by the database functions themselves (`global.staff_notifications`), not through the outbox.

## Collaboration and integrations (M21)

| Event | Status | Producer | Consumers | Payload fields |
|---|---|---|---|---|
| `collaboration.channel.message_posted` | Implemented (M21) | intelligence (database trigger on a channel message) | notifications (`channel.mentioned` for the people mentioned), webhooks | `message_id`, `incident_id` or `case_id`, `mentions`. Never the message text |
| `organisation.automation.notice` | Rule only (M21) | — | notifications | No outbox event is published: a governed automation's `notify_role` action writes `automation.notice` notices itself (params `rule_id`, `event_type`); the rule is catalogued so the kind has a severity and preferences |
| `integrations.webhook.test` | Implemented (M21) | core-api (a workspace administrator's test delivery) | webhooks (that endpoint only) | `endpoint_id`. Delivered with `origin = test` |

Outbound webhooks (migration 0056) are a general consumer of the outbox: an endpoint subscribes to event types, and each
matching event becomes a signed delivery (Standard Webhooks) with the envelope's `event_id`, `event_type`,
`occurred_at` and payload. See [docs/integrations](../../../docs/integrations/README.md).

## Versioning rules

- Adding an optional payload field keeps `event_version`.
- Removing or renaming a field, or changing its meaning, increments `event_version`. Producers publish both versions for at least one release cycle, and consumers declare which versions they accept.
- Events are facts in the past tense, and they are never edited. A correction is a new event.
