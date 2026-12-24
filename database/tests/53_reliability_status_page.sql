-- Acceptance (migrations 0066 and 0067; M22 workstream D, D-45): reliability
-- results recorded only by their runners with a closed vocabulary and never
-- edited, a database failover never recorded for production, the summary the
-- metrics read; service levels per edition seeded as placeholders and
-- published only by a second super administrator; the status page: staff
-- publish incidents, drafts stay invisible, updates are append-only and are
-- e-mailed only to confirmed subscribers of the affected components, double
-- opt-in with hashed tokens, the feed holds no person, component health is
-- automated from the synthetic journeys.
BEGIN;
INSERT INTO global.platform_operators (id, external_identity_id, display_name, kind, role_code, status) VALUES
  ('99999999-0000-0000-0000-000000005301', 'staff|sa53a', 'Super Admin A 53', 'human', 'platform_super_admin', 'active'),
  ('99999999-0000-0000-0000-000000005302', 'staff|sa53b', 'Super Admin B 53', 'human', 'platform_super_admin', 'active'),
  ('99999999-0000-0000-0000-000000005303', 'staff|op53', 'Operator 53', 'human', 'platform_operator', 'active');
CREATE ROLE thyron_test_reliability53 LOGIN IN ROLE thyron_reliability;

-- ================================================================ 1. reliability runs
SET LOCAL ROLE thyron_app;
SELECT test.fails($$SELECT operations.record_reliability_run('restore_test', 'scheduled_restore', 'production', NULL, 'passed', now() - interval '5 minutes', now(), '{}', NULL, 'restore-test', NULL)$$,
  '42501', 'the application cannot record a reliability result');
RESET ROLE;
SET LOCAL SESSION AUTHORIZATION thyron_test_reliability53;
SELECT test.ok(operations.record_reliability_run('restore_test', 'scheduled_restore', 'production', 'shared-cloud-prod', 'passed', now() - interval '20 minutes',
  now() - interval '1 minute', '{"restore_seconds": 812, "tables": 412}', 'RESTORE VERIFIED', 'restore-test', '1.4.0') IS NOT NULL,
  'the restore test records its result with the reliability login');
SELECT test.fails($$SELECT operations.record_reliability_run('chaos', 'database_failover', 'production', NULL, 'passed', now() - interval '5 minutes', now(), '{}', NULL, 'chaos', NULL)$$,
  '23514', 'a database failover is never recorded for production [operations.staging_only]');
SELECT test.fails($$SELECT operations.record_reliability_run('chaos', 'meteor_strike', 'staging', NULL, 'passed', now() - interval '5 minutes', now(), '{}', NULL, 'chaos', NULL)$$,
  '23514', 'an unknown check is refused [operations.check_unknown]');
SELECT test.fails($$SELECT operations.record_reliability_run('chaos', 'pod_loss', 'staging', NULL, 'passed', now() - interval '5 minutes', now(), '{"who": "a person"}', NULL, 'chaos', NULL)$$,
  '23514', 'measurements are numbers only [operations.measurement_invalid]');
SELECT test.ok(operations.record_reliability_run('chaos', 'database_failover', 'staging', NULL, 'passed', now() - interval '6 minutes', now() - interval '2 minutes',
  '{"recovery_seconds": 41}', NULL, 'chaos', NULL) IS NOT NULL, 'a database failover in staging is recorded');
SELECT test.ok(operations.record_reliability_run('chaos', 'pod_loss', 'staging', NULL, 'failed', now() - interval '3 minutes', now() - interval '2 minutes',
  '{"recovery_seconds": 300}', 'replicas not ready within the objective', 'chaos', NULL) IS NOT NULL, 'a failed chaos test is recorded');
SELECT test.ok(operations.record_reliability_run('synthetic', j, 'production', NULL, CASE WHEN j = 'case' THEN 'failed' ELSE 'passed' END, now() - interval '2 minutes',
  now() - interval '1 minute', '{"total_ms": 4200}', NULL, 'synthetic', NULL) IS NOT NULL, 'synthetic journey ' || j || ' recorded')
  FROM unnest(ARRAY['sign_in', 'dashboard', 'alert', 'incident', 'case', 'publish_approval', 'website']) j;
SELECT test.fails($$SELECT * FROM operations.reliability_runs$$, '42501', 'the reliability login reads nothing');
RESET SESSION AUTHORIZATION;
SELECT test.fails($$UPDATE operations.reliability_runs SET result = 'passed'$$, '42501', 'a recorded result is never changed, even by the superuser');
SELECT test.fails($$DELETE FROM operations.reliability_runs$$, '42501', 'nor deleted');

SET LOCAL ROLE thyron_platform_admin;
SELECT set_config('app.actor_id', '99999999-0000-0000-0000-000000005303', true);
SELECT test.ok((SELECT count(*) FROM operations.reliability_runs) = 10, 'platform staff read the history');
SELECT test.ok((SELECT last_result FROM operations.reliability_summary() WHERE kind = 'chaos' AND check_name = 'pod_loss') = 'failed'
                 AND (SELECT last_success_at IS NULL FROM operations.reliability_summary() WHERE kind = 'chaos' AND check_name = 'pod_loss'),
  'the summary gives each check''s latest result and last success');
SELECT test.ok((SELECT runs_30d = 1 AND passed_30d = 1 FROM operations.reliability_summary() WHERE kind = 'restore_test'),
  'and its 30-day record');
SELECT test.ok((SELECT count(*) FROM global.staff_notifications WHERE kind = 'reliability.run_failed' AND operator_id = '99999999-0000-0000-0000-000000005303') = 2,
  'each failed run notifies the platform staff');
RESET ROLE;
SET LOCAL ROLE thyron_national_admin;
SELECT test.fails($$SELECT * FROM operations.reliability_runs$$, '42501', 'a national administrator does not read them');
RESET ROLE;

-- ================================================================ 2. service levels per edition
SET LOCAL ROLE thyron_platform_admin;
SELECT set_config('app.actor_id', '99999999-0000-0000-0000-000000005301', true);
SELECT test.ok((SELECT count(*) FROM operations.edition_service_levels WHERE status = 'placeholder') = 5,
  'every edition starts with a placeholder service level');
SELECT test.ok((operations.current_service_level('national')).status = 'placeholder', 'the placeholder runs the internal timers until one is approved');
SELECT test.fails($$SELECT operations.propose_service_level('national', 0.9995, '{"sev1": 15, "sev2": 30, "sev3": 120}', '{}', '24x7', NULL, 'owner''s figures')$$,
  '23514', 'a proposal gives a response time for every severity');
SELECT test.fails($$SELECT operations.propose_service_level('national', 0.9995, '{"sev1": 15, "sev2": 30, "sev3": 120, "sev4": 1440}', '{}', '24x7', NULL, '')$$,
  '23514', 'a proposal gives its reason [operations.reason_required]');
SELECT set_config('test.sl', operations.propose_service_level('national', 0.9995, '{"sev1": 10, "sev2": 30, "sev3": 120, "sev4": 1440}', '{"sev1": 15}', '24x7',
  'Owner approved figures for the first national contracts', 'owner decision D-45')::text, true);
SELECT test.fails($$SELECT operations.propose_service_level('national', 0.999, '{"sev1": 10, "sev2": 30, "sev3": 120, "sev4": 1440}', '{}', '24x7', NULL, 'second')$$,
  '23514', 'one proposal at a time per edition [operations.proposal_open]');
SELECT test.fails($$SELECT operations.decide_service_level(current_setting('test.sl')::uuid, true, 'approving my own')$$,
  '42501', 'the proposer cannot approve it [global.two_person_rule]');
SELECT set_config('app.actor_id', '99999999-0000-0000-0000-000000005303', true);
SELECT test.fails($$SELECT operations.decide_service_level(current_setting('test.sl')::uuid, true, 'an operator')$$,
  '42501', 'an operator cannot approve service levels');
SELECT set_config('app.actor_id', '99999999-0000-0000-0000-000000005302', true);
SELECT test.ok(operations.decide_service_level(current_setting('test.sl')::uuid, true, 'confirmed with the owner') = 'approved',
  'a second super administrator approves (publishes) it');
SELECT test.ok((operations.current_service_level('national')).id = current_setting('test.sl')::uuid
                 AND ((operations.current_service_level('national')).response_minutes ->> 'sev1')::int = 10,
  'the approved level is now in force');
SELECT test.ok((SELECT status FROM operations.edition_service_levels WHERE edition = 'national' AND version = 1) = 'placeholder',
  'the placeholder stays as it was');
SELECT test.fails($$UPDATE operations.edition_service_levels SET availability_objective = 0.95$$, '42501', 'staff change levels only through the functions');
RESET ROLE;
SET LOCAL ROLE thyron_app;
SELECT test.fails($$SELECT * FROM operations.edition_service_levels$$, '42501', 'customers do not read the configuration');
RESET ROLE;

-- ================================================================ 3. the status page
SET LOCAL ROLE thyron_platform_admin;
SELECT set_config('app.actor_id', '99999999-0000-0000-0000-000000005303', true);
SELECT test.fails($$SELECT status.open_incident('major', 'investigating', '{reactor}', '{"en": "Down"}', '{"en": "Looking"}', true)$$,
  '23514', 'an incident names known components [status.component_unknown]');
SELECT test.fails($$SELECT status.open_incident('major', 'investigating', '{cases}', '{"de": "Ausfall"}', '{"en": "Looking"}', true)$$,
  '23514', 'text is in English, French or Arabic only');
SELECT set_config('test.draft', status.open_incident('minor', 'investigating', '{cases}', '{"en": "Slow case search", "fr": "Recherche lente"}',
  '{"en": "We are looking into slow case search."}', false)::text, true);
RESET ROLE;
SET LOCAL ROLE thyron_worker;
SELECT set_config('app.tenant_id', '', true);
SELECT test.ok(status.subscribe(gen_random_uuid(), 'Watcher@Example.TEST', 'fr', NULL, encode(sha256('tok-53-a'), 'hex')) = 'pending_confirmation', 'a person subscribes');
SELECT test.ok(status.subscribe(gen_random_uuid(), 'cases@example.test', 'ar', '{cases}', encode(sha256('tok-53-b'), 'hex')) = 'pending_confirmation', 'another for cases only');
SELECT test.ok(status.subscribe(gen_random_uuid(), 'api@example.test', 'en', '{api}', encode(sha256('tok-53-c'), 'hex')) = 'pending_confirmation', 'a third for the API only');
SELECT test.ok(status.subscribe('53530000-0000-0000-0000-00000000000d', 'never@example.test', 'en', NULL, encode(sha256('tok-53-d'), 'hex')) = 'pending_confirmation', 'a fourth never confirms');
SELECT test.fails($$SELECT status.subscribe(gen_random_uuid(), 'x@example.test', 'de', NULL, encode(sha256('tok-53-e'), 'hex'))$$, '23514', 'a subscriber chooses en, fr or ar');
SELECT test.ok(status.confirm_subscription(encode(sha256('tok-53-a'), 'hex')) AND status.confirm_subscription(encode(sha256('tok-53-b'), 'hex'))
                 AND status.confirm_subscription(encode(sha256('tok-53-c'), 'hex')), 'three confirm with their link');
SELECT test.ok(NOT status.confirm_subscription(encode(sha256('forged'), 'hex')), 'a forged link confirms nothing');
SELECT test.ok(status.subscribe(gen_random_uuid(), 'watcher@example.test', 'en', NULL, encode(sha256('tok-53-f'), 'hex')) = 'already_subscribed',
  'subscribing again does not change a confirmed subscription');
CREATE TEMP TABLE claimed53 ON COMMIT DROP AS SELECT * FROM status.claim_emails(50);
SELECT test.ok((SELECT count(*) FROM claimed53 WHERE kind = 'status.subscription_confirm') = 4, 'each subscription sent one confirmation');
SELECT test.ok((SELECT subscriber_id FROM claimed53 WHERE email = 'never@example.test') = '53530000-0000-0000-0000-00000000000d',
  'the e-mail names the subscription the API chose, from which its link is derived');
SELECT test.ok((SELECT count(*) FROM status.claim_emails(50)) = 0, 'claimed e-mails are leased');
SELECT test.ok(jsonb_array_length(status.feed() -> 'incidents') = 0, 'a draft is not on the page');
RESET ROLE;
SET LOCAL ROLE thyron_platform_admin;
SELECT set_config('app.actor_id', '99999999-0000-0000-0000-000000005303', true);
SELECT status.publish_incident(current_setting('test.draft')::uuid);
SELECT test.fails($$SELECT status.publish_incident(current_setting('test.draft')::uuid)$$, '23514', 'publishing twice is refused [status.not_draft]');
SELECT status.post_update(current_setting('test.draft')::uuid, 'identified', '{"en": "An index was rebuilt.", "ar": "تمت إعادة بناء فهرس."}');
SELECT test.fails($$UPDATE status.incident_updates SET message = '{"en": "nothing happened"}'$$, '42501', 'updates are never edited');
SELECT test.ok((SELECT confirmed = 3 AND pending = 1 AND emails_pending = 8 FROM status.subscriber_counts()), 'staff see counts of subscribers and e-mails, never who');
SELECT test.fails($$SELECT * FROM status.subscribers$$, '42501', 'staff do not read the subscribers');
RESET ROLE;
SET LOCAL ROLE thyron_worker;
SELECT set_config('app.tenant_id', '', true);
SELECT test.ok((SELECT count(*) FROM status.claim_emails(50) WHERE kind = 'status.incident_update') = 4,
  'the two updates go to the two confirmed subscribers of the cases component, not to the API''s nor to the unconfirmed one');
SELECT test.ok((SELECT f -> 'incidents' -> 0 ->> 'reference' LIKE 'THY-%' AND jsonb_array_length(f -> 'incidents' -> 0 -> 'updates') = 2
                   AND (SELECT c ->> 'status' FROM jsonb_array_elements(f -> 'components') c WHERE c ->> 'code' = 'cases') = 'degraded'
                   AND (SELECT c ->> 'automated_status' FROM jsonb_array_elements(f -> 'components') c WHERE c ->> 'code' = 'cases') = 'unknown'
                   AND f::text NOT LIKE '%@%' AND f::text NOT LIKE '%99999999%'
                  FROM status.feed() f), 'the published incident is on the page with its updates, the open incident shows its component degraded, and the page names no person');
SELECT test.ok(status.refresh_component_health() = 7, 'component health is refreshed from the journeys');
SELECT test.ok((SELECT jsonb_object_agg(c ->> 'code', c ->> 'automated_status') FROM jsonb_array_elements(status.feed() -> 'components') c)
                 = '{"api": "operational", "cases": "outage", "alerts": "operational", "website": "operational", "incidents": "operational", "publishing": "operational", "web_application": "operational"}'::jsonb,
  'a failing journey makes its component an outage, the others are operational');
SELECT test.ok(status.unsubscribe(encode(sha256('tok-53-b'), 'hex')), 'a subscriber unsubscribes with the same link');
RESET ROLE;
SET LOCAL ROLE thyron_platform_admin;
SELECT set_config('app.actor_id', '99999999-0000-0000-0000-000000005303', true);
SELECT status.post_update(current_setting('test.draft')::uuid, 'resolved', '{"en": "Resolved."}');
SELECT test.fails($$SELECT status.post_update(current_setting('test.draft')::uuid, 'monitoring', '{"en": "again"}')$$,
  '23514', 'an ended incident takes no more updates [status.incident_closed]');
SELECT status.override_component('website', 'maintenance', 'Planned hosting move');
RESET ROLE;
SET LOCAL ROLE thyron_worker;
SELECT set_config('app.tenant_id', '', true);
SELECT test.ok((SELECT count(*) FROM status.claim_emails(50) WHERE kind = 'status.incident_update') = 1, 'the unsubscribed person gets no more e-mail');
SELECT test.ok((SELECT c ->> 'status' FROM jsonb_array_elements(status.feed() -> 'components') c WHERE c ->> 'code' = 'website') = 'maintenance',
  'a staff override is what the page shows');
RESET ROLE;
SET LOCAL ROLE thyron_app;
SELECT test.fails($$SELECT status.feed()$$, '42501', 'the customer application does not call the status functions');
SELECT test.fails($$SELECT * FROM status.incidents$$, '42501', 'nor read the tables');
RESET ROLE;
ROLLBACK;
DROP ROLE IF EXISTS thyron_test_reliability53;
