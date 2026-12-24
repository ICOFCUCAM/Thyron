# Metrics used by the THYRON alert rules and SLOs

Every metric named in `rules/*.yaml` and `slos/slos.yaml` is listed here, with
its type, its labels and whether it exists. `check_monitoring.py` refuses a
rule that names a metric missing from this file.

## What exists today

**The hybrid link (`services/hybrid-link`, M14) and, since M15, core-api's
queue, region and residency series ("Regions and autoscaling" below) are
the Prometheus metrics emitted so far** (the link's gateway on `/metrics`, its agent as a text
file; core-api on its metrics port; see the sections below). The others are written against the names below so that the code, the
exporters and the rules can be built to one contract; until a metric is
emitted, the alerts that use it stay silent. Gate G-10 ("Production
monitoring operational") cannot be signed off until the metrics its alerts
need are emitted in the deployment (release-evidence/README.md).

What does exist:

| Signal | Where | Use for the metrics below |
|---|---|---|
| OpenTelemetry traces: HTTP server spans and PostgreSQL client spans, service name per process, exported over OTLP when `OTEL_EXPORTER_OTLP_ENDPOINT` is set | `packages/observability/src/tracing.ts` | No metric exporter is configured. Adding an OTLP metric exporter (or a collector span-metrics connector) gives `http_server_request_duration_seconds` |
| Structured JSON logs with two layers of secret redaction | `packages/observability/src/logger.ts` | Log-derived counters (`thyron_log_*`) |
| Health probes `/health/live` and `/health/ready` (database ping) | `services/core-api/src/health/health.controller.ts` | Kubernetes probes; a blackbox probe of the public API gives `probe_success` |
| Deployment heartbeats with numbers under fixed names: `availability_pct`, `p95_latency_ms`, `error_rate_pct`, `queue_depth`, `publishing_backlog`, `outbox_lag_seconds`, `cpu_pct`, `memory_pct`, `disk_pct`, `active_tenants`, `open_incidents` | `global.deployment_heartbeats`, `global.deployment_health` (migration 0013) | `thyron_deployment_heartbeat_timestamp_seconds`; these numbers are a summary for the global control plane, not a substitute for the series below |
| Queue and job state in the database | `publishing.jobs` (status, `next_attempt_at`, `updated_at`; lease 15 minutes in `publishing.next_job`, migration 0019), `events.outbox` (`occurred_at`, `published_at`, migration 0007), `commercial.data_export_requests` (`status`, `due_at`, migration 0023) | Gauges read by a SQL exporter, or emitted by the workers |
| Integrity checks | `compliance.verify_audit_chain`, `compliance.verify_tenant_audit_chain` (on demand, through the compliance API), `intelligence.verify_custody_chain`; events `compliance.audit_chain.broken` and `intelligence.evidence.integrity_failed` in `events.outbox` | `thyron_audit_chain_*`, `thyron_custody_verifications_total`, `thyron_events_emitted_total` |
| Licence standing | `commercial.licence_standing(term_start, term_end)`: `in_term`, `in_grace`, `ended`, `not_started` (migration 0024) | `thyron_licence_*` |
| Registered locations | `commercial.deployment_registrations` (`data_storage_locations`, `processing_locations`, `backup_locations`, `access_locations`, `ai_processing_locations`, migration 0023) | `thyron_deployment_registered_location_info` |
| Backup restoration check | `database/scripts/verify-restore.sh`, run in CI by `database/tests/restore_check.sh` | `thyron_restore_check_*` once it runs on a schedule in each deployment |

Built in M18 (migration 0038): the outbox relay (`services/core-api/src/events/relay.ts`, in-process subscribers and an optional message-broker adapter) and its dead-letter table `events.dead_letters`, the notification service, and the scheduled retention and authorisation expiry jobs. Not built, so their metrics have no source yet: a scheduled daily audit-chain verification job (NFR-SE-07), the
LLM provider gateway's residency routing metrics, the cloud inventory of
resource locations, the log scanner for secret patterns, the backup monitor,
and a provider for notification e-mail (an adapter interface only).

## Labels for many countries

One control plane watches deployments in many countries, so every THYRON
series carries labels that say where it comes from. They are added once, at
the source, never computed in a rule:

| Label | Meaning | Set by |
|---|---|---|
| `deployment_id` | `global.deployments.code` of the deployment (stable and unique; not the UUID) | The deployment's collector: Prometheus `external_labels` or the OpenTelemetry resource attribute `thyron.deployment_id` |
| `region` | `global.deployments.region`, the cloud region code of the deployment's primary region | Collector, as above |
| `deployment_mode` | `shared_cloud`, `dedicated_cloud`, `private` or `hybrid` | Collector, as above |
| `national_environment` | ISO 3166-1 code of the national environment's country (`global.countries.iso_code` of `national.environments.country_id`), e.g. `US`, `GH` | The application, from the request's or job's tenant context. A shared-cloud deployment serving several countries emits one series per country. Never derived from a client header |
| `tenant_id` | `organisation.tenants.id`, only on the few series that must name a customer (volume anomaly, AI budget, licences, exports). Never a customer name | The application or exporter |
| `licence_id` | `commercial.licences.id` | Commercial exporter |

Series about shared infrastructure (database, backups, certificates, the
outbox relay, log scanning) carry `deployment_id` and `region` but not
`national_environment`, because they serve every country of the deployment.
`check_monitoring.py` enforces both rules: every aggregation in a rule keeps
`deployment_id`, and keeps `national_environment` whenever a metric it reads
has that label. Label cardinality stays bounded: at most 50 national
environments per control plane (NFR-SC-07).

Times in alerts, runbooks and timestamps are UTC.

## Catalogue

Status: **to be emitted** (named here, not emitted by any component yet) or
**third-party** (emitted by a standard exporter that the deployment must
install; the name is that exporter's).

| Metric | Type | Labels | Status | Source and notes |
|---|---|---|---|---|
| `http_server_request_duration_seconds` | histogram | `service`, `http_request_method`, `http_route`, `http_response_status_code`, `api_class`, `deployment_id`, `region`, `deployment_mode`, `national_environment` | to be emitted | OpenTelemetry stable HTTP semantic convention `http.server.request.duration`, from `@opentelemetry/instrumentation-http` once `packages/observability` configures a metric reader. `api_class` (`interactive_read`, `interactive_write`, `search`, `analytics`, `async_submission`, `authentication`) is a THYRON attribute set per route. Buckets must include 0.08, 0.15, 0.2, 0.25, 0.3, 0.4, 0.5, 0.6, 0.8, 1, 1.2, 1.5, 2, 3 s |
| `probe_success` | gauge | `job`, `instance`, `probe_location`, `deployment_id`, `region` | third-party | Prometheus blackbox exporter, HTTP probe of `/health/ready` through the public endpoint every 60 s from 3 locations (NFR-AV-01) |
| `probe_ssl_earliest_cert_expiry` | gauge | `job`, `instance`, `deployment_id`, `region` | third-party | Blackbox exporter, same probes |
| `certmanager_certificate_expiration_timestamp_seconds` | gauge | `name`, `namespace`, `deployment_id`, `region` | third-party | cert-manager, where it manages the deployment's certificates |
| `kube_deployment_status_replicas_available` | gauge | `namespace`, `deployment`, `deployment_id`, `region` | third-party | kube-state-metrics |
| `up` | gauge | `job`, `instance`, `deployment_id`, `region` | third-party | Prometheus scrape status |
| `pg_replication_lag_seconds` | gauge | `instance`, `deployment_id`, `region` | third-party | postgres_exporter (name of recent versions; on a managed database use the provider's replica-lag metric relabelled to this name) |
| `kyverno_policy_results_total` | counter | `policy_name`, `rule_name`, `rule_result` (`pass`, `fail`, `warn`, `error`, `skip`), `resource_namespace`, `resource_kind`, `deployment_id`, `region` | third-party | Kyverno (1.12 or later), where the image signature admission component is installed (M15; THY-MON-28). Verify the name against the installed Kyverno version's metrics; relabel if it differs |
| `thyron_slo_objective` | gauge | `slo`, `deployment_id`, `region` | to be emitted | Configuration exporter: the contracted objective per deployment (0.999, 0.9995, 0.9999) |
| `thyron_rpo_target_seconds` | gauge | `deployment_id`, `region` | to be emitted | Configuration exporter: contracted RPO (3,600 shared cloud, 900 dedicated) |
| `thyron_publishing_start_delay_seconds` | histogram | `platform`, `deployment_id`, `region`, `national_environment` | to be emitted | Publishing worker, at each first attempt: now minus `COALESCE(scheduled_at, created_at)`. Buckets 5, 15, 30, 60, 120, 180, 300, 600, 1800 s |
| `thyron_publishing_job_outcomes_total` | counter | `outcome` (`completed`, `failed`, `ambiguous`, `cancelled`), `platform`, `error_code`, `deployment_id`, `region`, `national_environment` | to be emitted | Publishing worker, when `finish_attempt` or `reconcile` records a result |
| `thyron_publishing_duplicate_publications_total` | counter | `platform`, `deployment_id`, `region`, `national_environment` | to be emitted | Publishing worker or receipt check: more than one external post for one job or idempotency key |
| `thyron_publishing_jobs` | gauge | `status` (`queued`, `started`, `ambiguous`), `deployment_id`, `region`, `national_environment` | to be emitted | SQL exporter over `publishing.jobs` (as the worker role) or the worker |
| `thyron_publishing_operations_total` | counter | `tenant_id`, `platform`, `deployment_id`, `region`, `national_environment` | to be emitted | Publishing worker, per account-level publishing operation (ALR-08) |
| `thyron_connector_requests_total` | counter | `platform`, `operation`, `outcome` (`success`, `error`, `rate_limited`), `deployment_id`, `region`, `national_environment` | to be emitted | Connector layer (`services/core-api/src/accounts/connectors.ts`) |
| `thyron_account_tokens_expiring` | gauge | `within` (`7d`), `platform`, `deployment_id`, `region`, `national_environment` | to be emitted | SQL exporter: active accounts whose authorisation expires within 7 days (ALR-11) |
| `thyron_queue_depth` | gauge | `queue` (`publishing`, `ai_tasks`, `takedowns`, `monitoring`, `data_exports`), `deployment_id`, `region` | emitted | Workers (M15), every `QUEUE_METRICS_INTERVAL_MS` from `security.queue_depths()` (migration 0031): due items waiting, summed over the deployment's countries; every queue is published, at 0 when empty. Every worker replica publishes the same value, so read it with `max`. The worker autoscaler's External metric (infra/k8s/platform/prometheus-adapter) |
| `thyron_queue_oldest_age_seconds` | gauge | `queue`, `deployment_id`, `region`, `national_environment` | emitted | Workers (M15), as above: age of the oldest due item since it fell due, per country. Not published for `takedowns` (a takedown request records no request time) or for an empty queue |
| `thyron_ai_task_queue_latency_seconds` | histogram | `task_type`, `deployment_id`, `region`, `national_environment` | to be emitted | AI worker, QUEUED to EXECUTING (NFR-PF-09). Buckets 1, 2, 5, 10, 20, 30, 60 s |
| `thyron_worker_lease_expired_total` | counter | `queue`, `deployment_id`, `region` | to be emitted | Publishing worker, when `publishing.next_job` returns a job still `started` (taken back after the 15-minute lease) |
| `thyron_worker_leases_overdue` | gauge | `queue`, `deployment_id`, `region` | to be emitted | SQL exporter: started jobs whose lease has passed and that no worker has taken back yet |
| `thyron_dead_letter_messages_total` | counter | `stream` (`outbox`), `consumer`, `deployment_id`, `region` | emitted | Outbox relay (M18), when an event is set aside after `RELAY_MAX_ATTEMPTS`; `consumer` is the subscriber that failed last |
| `thyron_outbox_oldest_unpublished_age_seconds` | gauge | `deployment_id`, `region` | emitted | Outbox relay (M18), each round from `events.relay_health()`: age of the oldest event neither delivered nor dead-lettered |
| `thyron_outbox_pending_events` | gauge | `deployment_id`, `region` | emitted | Outbox relay (M18): events not yet delivered, including those waiting for a retry |
| `thyron_outbox_retrying_events` | gauge | `deployment_id`, `region` | emitted | Outbox relay (M18): events waiting for their next attempt (exponential back-off) |
| `thyron_outbox_deliveries_total` | counter | `outcome` (`delivered`, `retry`, `dead_lettered`), `deployment_id`, `region` | emitted | Outbox relay (M18), per delivery attempt |
| `thyron_dead_letters_open` | gauge | `deployment_id`, `region` | emitted | Outbox relay (M18): dead letters neither replayed nor discarded (THY-MON-47) |
| `thyron_event_delivery_lag_seconds` | histogram | `consumer` (`relay`), `deployment_id`, `region` | emitted | Outbox relay (M18), outbox commit to delivery to every subscriber (NFR-PF-10). Buckets 0.1, 0.25, 0.5, 1, 2, 5, 10, 30, 60 s. No `event_type` label (bounded cardinality) |
| `thyron_scheduled_job_last_success_timestamp_seconds` | gauge | `job` (`retention`, `authorisation_expiry`, `email`), `deployment_id`, `region` | emitted | Core API scheduled operations (M18, `services/core-api/src/compliance/operations.runner.ts`) at each completed run (THY-MON-46) |
| `thyron_scheduled_job_failures_total` | counter | `job`, `deployment_id`, `region` | emitted | As above, per failed run |
| `thyron_notification_emails_total` | counter | `outcome` (`sent`, `failed`), `deployment_id`, `region` | emitted | Notification e-mail dispatch (M18), only where an e-mail adapter is configured |
| `thyron_notification_emails_pending` | gauge | `deployment_id`, `region` | emitted | As above: e-mails waiting to be sent |
| `thyron_notification_emails_failed_24h` | gauge | `deployment_id`, `region` | emitted | As above: e-mails given up (five failed attempts, or refused by the provider) in the last 24 hours (THY-MON-45) |
| `thyron_notification_emails_undelivered_24h` | gauge | `deployment_id`, `region` | emitted | As above: e-mails the provider reported bounced, failed, suppressed or canceled in the last 24 hours (M19, delivery reports) |
| `thyron_notification_email_events_total` | counter | `result` (`recorded`, `duplicate`, `stale`, `unknown`, `ignored`, `refused`), `deployment_id`, `region` | emitted | Delivery reports received from the e-mail provider's signed webhooks (M19); `refused` is a request whose signature, timestamp or form failed |
| `thyron_events_emitted_total` | counter | `event_type`, `deployment_id`, `region`, `national_environment` | emitted | Outbox relay (M18), per event delivered (`national_environment` not yet set by the relay) |
| `thyron_audit_chain_verifications_total` | counter | `result` (`intact`, `broken`), `deployment_id`, `region`, `national_environment` | to be emitted | Daily audit-chain verification job (not built) and the compliance API's verification |
| `thyron_audit_chain_last_verified_timestamp_seconds` | gauge | `deployment_id`, `region` | to be emitted | Daily verification job, at each complete run |
| `thyron_custody_verifications_total` | counter | `result` (`intact`, `broken`), `deployment_id`, `region`, `national_environment` | to be emitted | Calls of `intelligence.verify_custody_chain` |
| `thyron_log_rls_errors_total` | counter | `service`, `deployment_id`, `region` | to be emitted | Log pipeline metric filter: error log lines with SQLSTATE 42501 or "row-level security" (ALR-06) |
| `thyron_log_secret_pattern_matches_total` | counter | `service`, `pattern`, `deployment_id`, `region` | to be emitted | Log scanner (NFR-SE-04, ALR-07); `pattern` is the rule name, never the match |
| `thyron_intelligence_authorisation_threshold_exceeded_total` | counter | `module`, `deployment_id`, `region`, `national_environment` | to be emitted | Monitoring worker, when the maintenance round raises ALR-09 (migration 0020) |
| `thyron_backup_runs_total` | counter | `backup_kind` (`wal_archive`, `full`, `vault_snapshot`), `result` (`succeeded`, `failed`), `deployment_id`, `region` | to be emitted | Backup monitor (provider events or the backup job) |
| `thyron_backup_last_success_timestamp_seconds` | gauge | `backup_kind`, `deployment_id`, `region` | to be emitted | Backup monitor; for WAL archiving, the time of the newest archived segment (or the database's latest restorable time) |
| `thyron_restore_check_last_result` | gauge | `check` (`sample_restore`, `verify_restore`, `scheduled_restore`), `environment`, `deployment_id`, `region` | emitted | Scheduled restore verification (`verify-restore.sh`): 1 passed, 0 failed. `scheduled_restore` (M22) is the daily restore test into a scratch database (`infra/migrate/restore-test.sh`, recorded in `operations.reliability_runs`), exported by the core API's reliability worker |
| `thyron_restore_check_last_success_timestamp_seconds` | gauge | `check`, `environment`, `deployment_id`, `region` | emitted | As above |
| `thyron_deployment_registered_location_info` | gauge | `kind` (`data_storage`, `processing`, `backup`, `access`, `ai_processing`), `location`, `deployment_id`, `national_environment` | to be emitted | Commercial exporter over active `commercial.deployment_registrations`, value 1 |
| `thyron_observed_resource_location_info` | gauge | `kind`, `location`, `resource_type`, `deployment_id` | to be emitted | Cloud inventory exporter (not built): where the deployment's storage, compute and backups actually are, value 1 |
| `thyron_ai_gateway_requests_total` | counter | `provider`, `provider_region`, `outcome` (`allowed`, `blocked_residency`, `error`), `result` (`served`, `outage`, `failed`, `refused`, `not_permitted`), `deployment_id`, `region`, `national_environment` | emitted | AI worker (M19), one per provider of the chain asked or passed over for each model call (`services/core-api/src/ai/providers-config.ts`): `allowed` sent and served, `error` sent and not served, `blocked_residency` never sent because the provider's region is not permitted for the country and registration; `result` says why (THY-MON-13, THY-MON-48) |
| `thyron_ai_provider_fallback_served_total` | counter | `provider`, `provider_region`, `deployment_id`, `region`, `national_environment` | emitted | AI worker (M19): calls served by a provider after an earlier one of the chain was out |
| `thyron_ai_provider_unavailable_total` | counter | `reason` (`providers_unavailable`, `no_permitted_provider`), `deployment_id`, `region`, `national_environment` | emitted | AI worker (M19): calls that failed closed because no permitted provider could serve them (THY-MON-49) |
| `thyron_live_stream_delivery_lag_seconds` | histogram | `deployment_id`, `region` | emitted | Live stream subscriber of the outbox relay (M21, `services/core-api/src/intelligence/live.ts`): from a change to alerts, observations, incidents or cases to its record for the live streams. Buckets 0.5, 1, 2, 5, 10, 30, 60, 300 s (THY-MON-50) |
| `thyron_live_streams_open` | gauge | `deployment_id`, `region` | emitted | API process (M21): live streams open on this replica (THY-MON-50) |
| `thyron_intel_enrichment_runs_total` | counter | `stage` (`observation`, `entities_ai`, `cluster`, `coordination`, `watchlist`, `saved_search`, `translation`, `credibility`, `escalation`), `outcome` (`success`, `failure`), `deployment_id`, `region` | emitted | Enrichment worker (M21, `services/core-api/src/intelligence/enrichment.runner.ts`), per step (THY-MON-51); `entities_ai` failures fall back to rules |
| `thyron_intel_enrichment_pending` | gauge | `deployment_id`, `region` | emitted | Enrichment worker (M21), each round: observations waiting in `intelligence.enrichment_queue` |
| `thyron_intel_enrichment_failed_items` | gauge | `deployment_id`, `region` | emitted | As above: observations set aside after five failed attempts (THY-MON-51) |
| `thyron_intel_enrichment_oldest_pending_seconds` | gauge | `deployment_id`, `region` | emitted | As above: age of the oldest waiting observation (THY-MON-51) |
| `thyron_ai_budget_exhausted_total` | counter | `metric` (`tokens`, `cost`), `enforcement` (`soft`, `hard`), `deployment_id`, `region`, `national_environment` | emitted | AI worker (M21, migration 0053): a workspace's AI budget reached its monthly limit, once per budget and month (`ai.note_budget_thresholds`); with `hard`, new AI work in the workspace is refused until next month (THY-MON-56) |
| `thyron_ai_evaluation_runs_total` | counter | `agent`, `status` (`passed`, `failed`, `error`), `regression` (`true`, `false`), `deployment_id`, `region` | emitted | AI worker (M21, migration 0052): evaluation runs of a prompt version of the library, by result; `regression` when a quality, bias or safety pass rate fell below the released version's |
| `thyron_ai_evaluation_release_blocked` | gauge | `agent`, `deployment_id`, `region` | emitted | AI worker (M21): 1 when the latest evaluation of the agent's prompt version failed or regressed, so the database refuses its release; 0 when it passed (THY-MON-57) |
| `thyron_web_capture_runs_total` | counter | `outcome` (`captured`, `refused`, `failed`), `deployment_id`, `region` | emitted | Forensic web-capture worker (M21, `services/core-api/src/capture-worker.ts`), one per capture finished; refusals are the site's robots rules or terms, or the egress policy (THY-MON-52) |
| `thyron_web_capture_worker_errors_total` | counter | `deployment_id`, `region` | emitted | As above: rounds that raised an error (THY-MON-52) |
| `thyron_web_capture_queued` | gauge | `deployment_id`, `region` | emitted | As above, every round: captures waiting or in progress (`intelligence.web_capture_health()`) |
| `thyron_web_capture_oldest_queued_seconds` | gauge | `deployment_id`, `region` | emitted | As above: age of the oldest capture waiting (THY-MON-52) |
| `thyron_web_capture_failed_24h` | gauge | `deployment_id`, `region` | emitted | As above: captures failed in the last 24 hours |
| `thyron_web_capture_captured_24h` | gauge | `deployment_id`, `region` | emitted | As above: captures completed in the last 24 hours |
| `thyron_web_capture_worker_last_run_timestamp_seconds` | gauge | `deployment_id`, `region` | emitted | As above: when the worker last completed a round (THY-MON-52) |
| `thyron_evidence_verifications_total` | counter | `outcome` (`intact`, `chain_broken`, `object_mismatch`, `unreadable`), `deployment_id`, `region` | emitted | Core API (M21): `POST /intelligence/evidence/{id}/verification` (THY-MON-53) |
| `thyron_evidence_integrity_failures_total` | counter | `deployment_id`, `region` | emitted | Core API (M21): an evidence object read for the viewer, redaction, an export or a verification did not match its registered hash; the integrity incident is declared too (THY-MON-53, THY-MON-09) |
| `thyron_case_webhook_deliveries_total` | counter | `outcome` (`delivered`, `retry`, `given_up`), `deployment_id`, `region` | emitted | Case webhook dispatcher (M21, `case-webhooks.ts`): signed deliveries of case events to customers' systems |
| `thyron_media_jobs_waiting` | gauge | `deployment_id`, `region` | emitted | Studio worker (M21, `services/core-api/src/studio/studio.runner.ts`), each round: media jobs queued or running (`content.media_queue_stats`, migration 0048) (THY-MON-54) |
| `thyron_media_oldest_waiting_seconds` | gauge | `deployment_id`, `region` | emitted | As above: age of the oldest media job not yet done (THY-MON-54) |
| `thyron_media_jobs_failed_24h` | gauge | `deployment_id`, `region` | emitted | As above: media rejected after processing failed in the last 24 hours |
| `thyron_media_processed_total` | counter | `outcome` (`ready`, `rejected`, `failed` (will be retried)), `deployment_id`, `region` | emitted | As above, per media job processed |
| `thyron_studio_sample_timestamp_seconds` | gauge | `deployment_id`, `region` | emitted | As above: when the worker last read its queues (THY-MON-54) |
| `thyron_accounts_needing_attention` | gauge | `deployment_id`, `region` | emitted | As above: active accounts marked as needing attention after a failed token refresh (`accounts.token_refresh_stats`, migration 0050) |
| `thyron_tokens_expiring_unrefreshed` | gauge | `deployment_id`, `region` | emitted | As above: active authorisations expiring within `TOKEN_REFRESH_WINDOW_SECONDS` not refreshed (THY-MON-55) |
| `thyron_token_refresh_total` | counter | `outcome` (`refreshed`, `failed` (retried), `refused` (the platform refused: the customer reconnects)), `deployment_id`, `region` | emitted | As above, per scheduled refresh attempt; never carries a token (THY-MON-55) |
| `thyron_ai_spend_budget_ratio` | gauge | `tenant_id`, `deployment_id`, `region`, `national_environment` | to be emitted | AI worker or SQL exporter: spend in the budget period divided by the budget (ALR-15) |
| `thyron_webhook_deliveries_due` | gauge | `deployment_id`, `region` | emitted | Integrations runner (M21, `services/core-api/src/integrations/runner.ts`, `events.webhook_health()`): webhook deliveries due and not delivered (THY-MON-58) |
| `thyron_webhook_oldest_due_seconds` | gauge | `deployment_id`, `region` | emitted | Integrations runner (M21): age of the oldest due webhook delivery (THY-MON-58) |
| `thyron_webhook_failed_24h` | gauge | `deployment_id`, `region` | emitted | Integrations runner (M21): webhook deliveries given up in the last 24 hours |
| `thyron_webhook_attempts_total` | counter | `outcome` (`delivered`, `retry`, `failed`, `refused`), `deployment_id`, `region` | emitted | Integrations runner (M21): webhook delivery attempts |
| `thyron_push_attempts_total` | counter | `outcome` (`sent`, `retry`, `gone`, `rejected`), `deployment_id`, `region` | emitted | Integrations runner (M21): Web Push attempts (no payload content is ever recorded) |
| `thyron_push_pending` | gauge | `deployment_id`, `region` | emitted | Integrations runner (M21): Web Push deliveries waiting |
| `thyron_identity_federation_failures_total` | counter | `kind` (`sso`, `scim`, `scim_unauthorised`, `session`), `deployment_id`, `region` | emitted | core-api (M21, `services/core-api/src/integrations/federation.controller.ts`): single sign-on or SCIM changes the identity broker did not apply, SCIM calls with a revoked or unknown token, and, from M22, a session revoked in the security centre that the broker did not end (THY-MON-59) |
| `thyron_sign_in_risk_total` | counter | `risk` (`new_device`, `unusual_country`), `deployment_id`, `region` | emitted | core-api (M22, `services/core-api/src/trust/sign-in.ts`, `identity.record_sign_in`): sign-ins that needed a step-up because risk-based sign-in is on for the country (THY-MON-60) |
| `thyron_session_revocations_total` | counter | `by` (`self`, `overseer`), `what` (`session`, `device`), `deployment_id`, `region` | emitted | core-api (M22, `services/core-api/src/trust/security-centre.controller.ts`): sessions and devices revoked in the security centre (THY-MON-60) |
| `thyron_audit_chain_exports_total` | counter | `result` (`intact`, `broken`, `error`), `deployment_id`, `region` | emitted | core-api (M22, `services/core-api/src/trust/trust.controller.ts`): customer audit-chain exports by the server's own check of the export (THY-MON-61) |
| `thyron_key_service_up` | gauge | `key_service` (`vault_transit`, `simulator`), `deployment_id`, `region` | emitted | core-api (M22, `services/core-api/src/keys/key-health.ts`), every `KEY_SERVICE_HEALTH_INTERVAL_MS` where a key service is configured: 1 when the key service of customer-managed keys answers its health check, 0 when not (THY-MON-62) |
| `thyron_key_service_last_check_timestamp_seconds` | gauge | `key_service`, `deployment_id`, `region` | emitted | As above: when the key service was last checked |
| `thyron_control_evidence_age_seconds` | gauge | `mechanism`, `deployment_id`, `region` | emitted | Control evidence runner (M22, `services/core-api/src/assurance/control-evidence.runner.ts`), control plane only: age of each mechanism's latest evidence in `global.control_evidence` (THY-MON-63) |
| `thyron_control_evidence_max_age_seconds` | gauge | `mechanism`, `deployment_id`, `region` | emitted | As above: `global.control_mechanisms.max_age_hours` in seconds (THY-MON-63) |
| `thyron_control_evidence_never_collected` | gauge | `mechanism`, `deployment_id`, `region` | emitted | As above: 1 for a mechanism with no evidence at all (THY-MON-63) |
| `thyron_control_evidence_status` | gauge | `mechanism`, `status` (`collected`, `attention`, `missing`), `deployment_id`, `region` | emitted | As above: 1 for the status of each mechanism's latest evidence |
| `thyron_identity_federation_failures_total` | counter | `kind` (`sso`, `scim`, `scim_unauthorised`), `deployment_id`, `region` | emitted | core-api (M21, `services/core-api/src/integrations/federation.controller.ts`): single sign-on or SCIM changes the identity broker did not apply, and SCIM calls with a revoked or unknown token (THY-MON-59) |
| `thyron_invoice_generation_failures_total` | counter | `reason` (`country_config_missing`, `currency_not_configured`, `unexpected`), `deployment_id`, `region` | emitted | core-api (M22, `services/core-api/src/global/finance.controller.ts`, `src/success/invoice-failures.ts`): invoices that could not be issued; refusals of the request itself are not counted (THY-MON-68) |
| `thyron_sandbox_reset_failures_total` | counter | `deployment_id`, `region` | emitted | core-api (M22, `services/core-api/src/success/success.controller.ts`): training sandbox resets that failed with a server error (THY-MON-69) |
| `thyron_deployment_heartbeat_timestamp_seconds` | gauge | `deployment_status`, `deployment_id`, `region` | to be emitted | Global control plane exporter over `global.deployment_health` (`reported_at`) |
| `thyron_licence_standing` | gauge | `standing` (`in_term`, `in_grace`, `ended`, `not_started`), `licence_model`, `licence_id`, `deployment_id`, `national_environment` | emitted | Global control plane (M18), the contract-lifecycle check's every round, from `commercial.lifecycle_snapshot()` (migration 0035): `commercial.licence_standing(term_start, term_end)` per active licence, value 1 for its standing; `national_environment` is the customer's country code |
| `thyron_licence_term_end_timestamp_seconds` | gauge | `licence_id`, `deployment_id`, `national_environment` | emitted | As above: `term_end`, the start of the UTC day (subscriptions only; perpetual licences have none) |
| `thyron_licence_grace_end_timestamp_seconds` | gauge | `licence_id`, `deployment_id`, `national_environment` | emitted | As above: `term_end + commercial.licence_grace_days()` |
| `thyron_licence_maintenance_end_timestamp_seconds` | gauge | `maintenance_standing` (`current`, `lapsed`, `none`), `licence_id`, `deployment_id`, `national_environment` | emitted | As above: the end of a perpetual licence's latest maintenance period (exclusive), C-003 |
| `thyron_licence_renewal_alerts_open` | gauge | `licence_id`, `deployment_id`, `national_environment` | emitted | As above: renewal alerts open or acknowledged, not yet renewed or lapsed (C-011) |
| `thyron_commercial_lifecycle_last_run_timestamp_seconds` | gauge | `deployment_id`, `region` | emitted | As above: when the check last ran, from any control-plane region (`global.commercial_lifecycle_runs`) |
| `thyron_commercial_lifecycle_checks_total` | counter | `status` (`ran`, `replica`, `busy`, `recent`), `deployment_id`, `region` | emitted | As above: rounds by outcome |
| `thyron_commercial_lifecycle_failures_total` | counter | `deployment_id`, `region` | emitted | As above: rounds that failed |
| `thyron_data_export_overdue_requests` | gauge | `tenant_id`, `deployment_id`, `region`, `national_environment` | to be emitted | Commercial exporter: requests in `requested` or `in_progress` with `due_at < now()` |

### Regions and autoscaling (M15)

Emitted by core-api on its metrics port (`METRICS_PORT`, 9464; the network
policy `allow-metrics-scrape` admits the observability namespace only) by
the API and worker pods, in addition to the queue series above. The
collector adds `deployment_id`, `region` and `deployment_mode`. The global
control plane runs in several regions under one `deployment_id` (its code),
each region's collector setting its own `region`.

|---|---|---|---|---|
| `thyron_plane_info` | gauge | `plane` (`data`, `control`), `home_region`, `deployment_id`, `region` | emitted | Every core-api process with `THYRON_PLANE` set, value 1 |
| `thyron_control_plane_regions` | gauge | `deployment_id`, `region` | emitted | Control-plane processes: how many regions `CONTROL_PLANE_REGIONS` lists |
| `thyron_residency_refusals_total` | counter | `reason` (`other_region`, `other_deployment`, `unplaced`, `control_plane`), `deployment_id`, `region` | emitted | API: customer requests answered 421 because this plane is not the tenant's home (`src/region/residency.ts`) |
| `thyron_api_rate_limited_total` | counter | `deployment_id`, `region` | emitted | API (M18): customer requests answered 429 `request.rate_limited` because the tenant passed its licence's requests per minute (`src/commercial/capacity.ts`). No tenant label (cardinality); the tenant is in the request log |
| `thyron_residency_tenants_elsewhere` | gauge | `deployment_id`, `region` | emitted | Workers of a data plane, from `security.residency_summary()`: tenants in this database homed in another region or on another deployment |
| `thyron_residency_tenants_unplaced` | gauge | `deployment_id`, `region` | emitted | As above: tenants whose national environment has no data region (no data plane serves them) |
| `thyron_queue_sample_timestamp_seconds` | gauge | `deployment_id`, `region` | emitted | Workers: when the queue depths were last read |
| `thyron_queue_sample_failures_total` | counter | `deployment_id`, `region` | emitted | Workers: failed reads of the queue depths |
| `thyron_worker_draining` | gauge | `deployment_id`, `region` | emitted | 1 once a process has begun to shut down and takes no new work (scale-down, rollout) |
| `thyron_partner_certifications_expiring` | gauge | `deployment_id`, `region` | emitted | Global control plane (M16), the partner-expiry check's every round, from `global.partner_programme_health()` (migration 0032): partner certifications that expire within `PARTNER_EXPIRY_NOTICE_DAYS` |
| `thyron_partner_certifications_overdue` | gauge | `deployment_id`, `region` | emitted | As above: certifications past their expiry date not yet marked expired (the check has not run) |
| `thyron_partner_arrangements_cover_gaps` | gauge | `deployment_id`, `region` | emitted | As above: live support arrangements whose partner lacks the certified cover they need (`global.partner_cover_gaps`) |
| `thyron_partner_expiry_last_run_timestamp_seconds` | gauge | `deployment_id`, `region` | emitted | As above: when the check last ran, from any control-plane region (`global.partner_expiry_runs`) |
| `thyron_partner_expiry_checks_total` | counter | `status` (`ran`, `replica`, `busy`, `recent`), `deployment_id`, `region` | emitted | As above: rounds by outcome; `ran` in one region per interval, the others `recent`, `busy` or `replica` |
| `thyron_partner_expiry_failures_total` | counter | `deployment_id`, `region` | emitted | As above: rounds that failed |
| `kube_horizontalpodautoscaler_status_current_replicas` | gauge | `namespace`, `horizontalpodautoscaler`, `deployment_id`, `region` | third-party | kube-state-metrics |
| `kube_horizontalpodautoscaler_spec_max_replicas` | gauge | `namespace`, `horizontalpodautoscaler`, `deployment_id`, `region` | third-party | kube-state-metrics |

### Production infrastructure (M16)

The edge's origins are probed like the public API (blackbox exporter, HTTP
probe of `/health/ready` every 60 s from 3 locations), under job
`thyron-edge-origins`, one target per origin of
`infra/terraform/deployments/edge/example/routing.yaml`, with the labels
`plane` (`control` or `data`), `region` and `deployment_id` set from that
file; `probe_success` above is the series. The provider's own health-check
status (on AWS, Route 53 `HealthCheckStatus`) may be relabelled to the same
series instead.

|---|---|---|---|---|
| `pg_replication_is_replica` | gauge | `instance`, `deployment_id`, `region` | third-party | postgres_exporter (1 when `pg_is_in_recovery()`), one exporter per control-plane region's database, writer and replicas alike (THY-MON-30) |
| `aggregator_unavailable_apiservice` | gauge | `name`, `deployment_id`, `region` | third-party | kube-apiserver: 1 while an aggregated API (here `v1beta1.external.metrics.k8s.io`, the Prometheus adapter) is unavailable (THY-MON-31) |

### Public-information collectors (M17)

Emitted by core-api's collector worker (`src/intelligence/collectors/collector.service.ts`, migration 0034) after every run. `collector_type` is `feed`, `web_page` or `platform_api`; `national_environment` is the tenant's environment. No series names a tenant, source or URL.

|---|---|---|---|---|
| `thyron_collector_runs_total` | counter | `collector_type`, `outcome` (`collected`, `not_modified`, `refused`, `failed`), `deployment_id`, `region`, `national_environment` | emitted | One per run of a source (THY-MON-34) |
| `thyron_collector_refusals_total` | counter | `collector_type`, `reason` (`host_not_allowed`, `scheme_not_allowed`, `port_not_allowed`, `private_address`, `redirect_not_allowed`, `too_many_redirects`, `robots_disallowed`, `robots_unreachable`, `access_denied`, `rate_limited`, `oversize`, `content_type`, `no_platform_adapter`), `deployment_id`, `region`, `national_environment` | emitted | Refused runs by reason (THY-MON-35) |
| `thyron_collector_failures_total` | counter | `collector_type`, `reason` (`http_error`, `timeout`, `network_error`, `parse_error`, `storage_error`, `internal_error`), `deployment_id`, `region`, `national_environment` | emitted | Failed runs by reason (diagnosis of THY-MON-34) |
| `thyron_collector_items_total` | counter | `collector_type`, `result` (`new`, `duplicate`, `unmatched`), `deployment_id`, `region`, `national_environment` | emitted | Items read: new observations, already collected for every matching task, or matching no active task |
| `thyron_collector_bytes_total` | counter | `collector_type`, `deployment_id`, `region`, `national_environment` | emitted | Bytes received, robots.txt included |
| `thyron_collector_last_success_timestamp_seconds` | gauge | `collector_type`, `deployment_id`, `region`, `national_environment` | emitted | When a run last collected or found the source unchanged |

### Performance and scale (M22)

Emitted by core-api (metrics port). Page-speed series come from THYRON's own beacon (`POST /api/rum/beacon`, off unless `RUM_ENABLED`; never with Do Not Track or Global Privacy Control): `app` is one of the four applications, `country` an ISO 3166-1 alpha-2 code from the edge's header named by `RUM_COUNTRY_HEADER` or `unknown`, never derived from an address. No series names a person, a page, a tenant or an address. Broker series exist only where `EVENT_BROKER` is not `none`.

|---|---|---|---|---|
| `thyron_rum_timing_seconds` | histogram | `app`, `country`, `timing` (`ttfb`, `fcp`, `lcp`, `load`, `inp`, `route`), `nav` (`load`, `route`), `deployment_id`, `region` | emitted | Page speed in real browsers (THY-MON-64); `route` is a screen change inside the application |
| `thyron_rum_layout_shift` | histogram | `app`, `country`, `deployment_id`, `region` | emitted | Cumulative layout shift of a page load |
| `thyron_rum_beacons_total` | counter | `outcome` (`recorded`, `opted_out`, `foreign_origin`, `country_not_enabled`, `rate_limited`, `invalid`), `deployment_id`, `region` | emitted | Beacons received; only `recorded` adds to the histograms |
| `thyron_read_queries_total` | counter | `target` (`primary`, `replica`, `primary_fallback`), `deployment_id`, `region` | emitted | Read-only dashboard and analytics transactions, by where they ran |
| `thyron_read_replica_failures_total` | counter | `deployment_id`, `region` | emitted | Reads the replica could not answer; the primary answered |
| `thyron_read_replica_lag_seconds` | gauge | `deployment_id`, `region` | emitted | Replay lag of the read replica as last read by the API (over `READ_REPLICA_MAX_LAG_SECONDS`, reads go to the primary) |
| `thyron_dashboard_cache_requests_total` | counter | `cache` (aggregate name), `outcome` (`hit`, `miss`; a request that waits for one already computing counts as a hit), `deployment_id`, `region` | emitted | Per-tenant dashboard aggregate cache (`DASHBOARD_CACHE_TTL_SECONDS`) |
| `thyron_broker_publish_seconds` | histogram | `broker` (`nats`), `deployment_id`, `region` | emitted | Time from publishing one event to the broker's acknowledgement |
| `thyron_broker_publish_lag_seconds` | histogram | `broker`, `deployment_id`, `region` | emitted | Outbox commit to the broker's acknowledgement (THY-MON-65) |
| `thyron_broker_publish_failures_total` | counter | `broker`, `deployment_id`, `region` | emitted | Publications refused or not acknowledged; the relay retries them (THY-MON-65) |
### Reliability and operations (M22)

Emitted by the core API's reliability worker (`services/core-api/src/reliability/reliability.runner.ts`)
from `operations.reliability_runs` (migration 0066), the support tickets
(0068) and the status page (0067). `deployment_id` and `region` come from the
collector's external labels of the deployment whose database holds the
runs; `environment` is the environment the run tested (`development`,
`staging`, `production`), as recorded by the tool that ran it. No label
carries customer content: values are check names, priorities, editions and
outcomes.

|---|---|---|---|---|
| `thyron_chaos_test_last_result` | gauge | `experiment` (`pod_loss`, `node_loss`, `zone_loss`, `database_failover`), `environment`, `deployment_id`, `region` | emitted | `infra/tools/chaos.py`: 1 the service stayed within its steady state, 0 it did not |
| `thyron_chaos_test_last_success_timestamp_seconds` | gauge | `experiment`, `environment`, `deployment_id`, `region` | emitted | As above |
| `thyron_synthetic_journey_last_result` | gauge | `journey` (`sign_in`, `dashboard`, `alert`, `incident`, `case`, `publish_approval`, `website`), `environment`, `deployment_id`, `region` | emitted | `tests/e2e/synthetic/journeys.mjs`: 1 passed, 0 failed |
| `thyron_synthetic_journey_last_success_timestamp_seconds` | gauge | `journey`, `environment`, `deployment_id`, `region` | emitted | As above |
| `thyron_synthetic_journey_last_run_timestamp_seconds` | gauge | `journey`, `environment`, `deployment_id`, `region` | emitted | When the journey last finished, whatever its result (THY-MON-66 staleness) |
| `thyron_synthetic_journey_runs_30d` | gauge | `journey`, `environment`, `deployment_id`, `region` | emitted | Runs in 30 days, aborted runs excluded (the synthetic-journeys SLO) |
| `thyron_synthetic_journey_passed_30d` | gauge | `journey`, `environment`, `deployment_id`, `region` | emitted | Passed runs in 30 days |
| `thyron_canary_analysis_last_result` | gauge | `analysis` (`canary_analysis`, `post_promotion`), `environment`, `deployment_id`, `region` | emitted | `infra/tools/canary.py`: 1 promoted, 0 rolled back |
| `thyron_canary_analysis_last_success_timestamp_seconds` | gauge | `analysis`, `environment`, `deployment_id`, `region` | emitted | As above |
| `thyron_support_tickets_open` | gauge | `priority` (`sev1`..`sev4`), `deployment_id`, `region` | emitted | Open support tickets |
| `thyron_support_tickets_response_overdue` | gauge | `priority`, `deployment_id`, `region` | emitted | Open tickets past their first-response time |
| `thyron_support_tickets_breached_30d` | gauge | `priority`, `deployment_id`, `region` | emitted | Tickets that breached a response or update time in 30 days |
| `thyron_edition_availability_objective` | gauge | `edition`, `status` (`placeholder`, `approved`), `deployment_id`, `region` | emitted | The availability objective in force per edition; a placeholder is never published |
| `thyron_status_emails_total` | counter | `outcome` (`sent`, `failed`), `deployment_id`, `region` | emitted | Status-page e-mails handed to the e-mail adapter |
| `thyron_status_publications_total` | counter | `outcome` (`published`, `failed`), `deployment_id`, `region` | emitted | Publications of the status feed to its host |
| `thyron_status_page_last_published_timestamp_seconds` | gauge | `deployment_id`, `region` | emitted | When the status feed was last published |

### Hybrid link

Emitted by `services/hybrid-link` (spec 10 §2, ADR-0035). The gateway runs
in Plane A and serves `/metrics` on its metrics port (9464) to the
observability namespace only; Plane B's agent listens on nothing, so it
writes its series to `<state>/agent.prom` (Prometheus text format, for a
node-exporter textfile collector or the customer's own agent) and reports
the essentials to Plane A in its heartbeat. On series about one Plane B
deployment, the gateway sets `deployment_id` to that deployment's code; the
gateway's own series get `deployment_id` and `region` of Plane A from the
collector's external labels. No label carries customer content: values are
deployment codes, operation names and enumerations.

|---|---|---|---|---|
| `thyron_link_requests_total` | counter | `deployment_id` (Plane B, or `unidentified`), `operation` (`heartbeat`, `metrics`, `cancellation_list`, `release_index`, `release_file`, `unknown`), `outcome` (`ok`, `refused_operation`, `refused_schema`, `refused_deployment_mismatch`, `refused_not_allowed`, `refused_revoked`, `refused_expired`, `refused_identity_mismatch`, `refused_certificate`, `rate_limited`, `not_available`, `control_plane_unavailable`, `error`) | emitted | Gateway, per request |
| `thyron_link_handshake_failures_total` | counter | `reason` (`no_certificate`, `untrusted`, `revoked`, `expired`, `wrong_purpose`, `crl_invalid`, `protocol`, `other`), `deployment_id`, `region` | emitted | Gateway, per refused TLS connection (Plane A labels from the collector) |
| `thyron_link_last_contact_timestamp_seconds` | gauge | `deployment_id` | emitted | Gateway: last accepted request from the Plane B deployment |
| `thyron_link_client_certificate_expiry_timestamp_seconds` | gauge | `deployment_id` | emitted | Gateway: `notAfter` of the client certificate the deployment last connected with (rotation, ALR-14) |
| `thyron_link_reported_cancellation_list_sequence` | gauge | `deployment_id` | emitted | Gateway, from the heartbeat: the highest cancellation list Plane B has verified and accepted |
| `thyron_link_served_cancellation_list_sequence` | gauge | `deployment_id`, `region` | emitted | Gateway: the list it serves (Plane A labels from the collector) |
| `thyron_link_reported_licence_standing` | gauge | `deployment_id`, `standing` (`in_term`, `in_grace`, `ended`, `not_started`, `cancelled`, `unknown`) | emitted | Gateway, from the heartbeat; value 1 for the reported standing |
| `thyron_link_location_drift` | gauge | `deployment_id`, `kind` (`data_storage`, `processing`, `backup`, `ai_processing`) | emitted | Gateway: 1 when the heartbeat reports a location outside the deployment's registered locations (recorded in the CA allow-list) |
| `thyron_link_reported_offline_seconds` | gauge | `deployment_id` | emitted | Gateway, from the heartbeat: how long the agent was cut off before contact returned |
| `thyron_link_crl_next_update_timestamp_seconds` | gauge | `deployment_id`, `region` | emitted | Gateway: `nextUpdate` of the CRL in use; after it every link connection is refused |
| `thyron_link_trust_reload_failures_total` | counter | `deployment_id`, `region` | emitted | Gateway: a new CA certificate, CRL, allow-list or server certificate was refused and the previous one kept |
| `thyron_link_agent_last_success_timestamp_seconds` | gauge | `deployment_id`, `operation` (`heartbeat`, `cancellation_list`, `release_index`) | emitted | Agent text file, Plane B |
| `thyron_link_agent_consecutive_failures` | gauge | `deployment_id` | emitted | Agent text file |
| `thyron_link_agent_cancellation_list_sequence` | gauge | `deployment_id` | emitted | Agent text file: the verified list the platform reads |
| `thyron_link_agent_certificate_expiry_timestamp_seconds` | gauge | `deployment_id` | emitted | Agent text file |
| `thyron_link_agent_updates_awaiting_approval` | gauge | `deployment_id` | emitted | Agent text file: verified releases downloaded, not installed |
| `thyron_link_agent_refused_total` | counter | `deployment_id`, `kind` (`cancellation_list`, `release_index`, `release`), `reason` | emitted | Agent text file: documents from Plane A that failed verification |

The commercial exporter must run as THYRON commercial administration
(`thyron_commercial_admin`), the only role that reads licences and
registrations; platform staff cannot read them (migration 0013,
`09_global_control_plane.sql`). It exports identifiers and dates only.
