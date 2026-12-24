-- Milestone M22, workstream E (migrations 0070 and 0071): the training
-- sandbox (example data only, isolated from real records, left out of every
-- measurement, never publishing, connecting accounts, running AI or
-- collecting, so never billed); the training academy (published versions
-- only, the answer key hidden, certificates with a verification code, the
-- partner track); invoices localised per country and refused without an
-- approved country configuration; the customer's billing view.
BEGIN;
-- ---------------------------------------------------------------- fixtures (as the superuser)
INSERT INTO global.platform_operators (id, external_identity_id, display_name, kind, role_code, status) VALUES
  ('99999999-0000-0000-0000-000000005601', 'staff|fin56a', 'Fin Recorder', 'human', 'commercial_admin', 'active'),
  ('99999999-0000-0000-0000-000000005602', 'staff|fin56b', 'Fin Approver', 'human', 'commercial_admin', 'active');
INSERT INTO identity.users (id, external_identity_id, email, display_name) VALUES
  ('11111111-0000-0000-0000-000000005601', 'idp|owner56', 'owner56@a.test', 'Amina Owner'),
  ('11111111-0000-0000-0000-000000005602', 'idp|trainee56', 'trainee56@a.test', 'Tariq Trainee'),
  ('22222222-0000-0000-0000-000000005601', 'idp|owner56b', 'owner56@b.test', 'Owner B56');
INSERT INTO identity.memberships (tenant_id, user_id, workspace_id, role_code) VALUES
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000005601', NULL, 'tenant_owner'),
  ('b0000000-0000-0000-0000-000000000000', '22222222-0000-0000-0000-000000005601', NULL, 'tenant_owner');

-- ================================================================ the sandbox
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000005601', 'tenant');
SELECT test.fails($$SELECT organisation.create_sandbox('a0000000-0000-0000-0000-0000000000a1', 'fr', 'Europe/Paris', 1)$$, '23514',
  'off by default: the sandbox needs the country''s training_sandbox switch [sandbox.not_enabled]');
SELECT test.fails($$INSERT INTO organisation.academy_progress (tenant_id, user_id, course_version_id) VALUES ('a0000000-0000-0000-0000-000000000000',
  '11111111-0000-0000-0000-000000005601', '7a0c0000-0000-4000-8000-0000000000e1')$$, '23514', 'and the academy its training_academy switch [academy.not_enabled]');
RESET ROLE;
UPDATE national.environments SET configuration = configuration || '{"feature_switches": {"training_sandbox": true, "training_academy": true}}'
 WHERE id = 'e0000000-0000-0000-0000-000000000001';
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000000001', 'tenant');
SELECT test.fails($$SELECT organisation.create_sandbox('a0000000-0000-0000-0000-0000000000a1', 'fr', 'Africa/Kampala', 1)$$, '42501', 'only the tenant owner opens the sandbox');
RESET ROLE;
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000005601', 'tenant');
SELECT test.fails($$SELECT organisation.create_sandbox('a0000000-0000-0000-0000-0000000000a1', NULL, 'Europe/Paris', 1)$$, '23514', 'the trainer chooses the language: none is assumed');
SELECT test.fails($$SELECT organisation.create_sandbox('a0000000-0000-0000-0000-0000000000a1', 'fr', 'Mars/Olympus', 1)$$, '23514', 'and a real time zone');
CREATE TEMP TABLE sbx56 AS SELECT * FROM organisation.create_sandbox('a0000000-0000-0000-0000-0000000000a1', 'fr', 'Europe/Paris', 42);
GRANT SELECT ON sbx56 TO PUBLIC;
SELECT test.ok((SELECT language = 'fr' AND time_zone = 'Europe/Paris' AND generation = 1 AND status = 'active' FROM sbx56), 'the sandbox keeps the trainer''s choices');
SELECT test.ok(organisation.is_sandbox_workspace((SELECT workspace_id FROM sbx56)) AND NOT organisation.is_sandbox_workspace('a0000000-0000-0000-0000-00000000a001'),
  'its workspace is a sandbox; the real ones are not');
SELECT test.fails($$SELECT organisation.create_sandbox('a0000000-0000-0000-0000-0000000000a1', 'fr', 'Europe/Paris', 1)$$, '23505', 'one sandbox per customer: reset it instead');
RESET ROLE;
-- A trainee joins the sandbox workspace as an incident coordinator (a commander for the example incidents).
INSERT INTO identity.memberships (tenant_id, user_id, workspace_id, role_code)
SELECT 'a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000005602', workspace_id, 'incident_coordinator' FROM sbx56;
CREATE TEMP TABLE ds56 (d jsonb);
INSERT INTO ds56 VALUES ($j${"synthetic": true, "label": "Exemple :", "language": "fr", "time_zone": "Europe/Paris", "generator": "test",
  "organisations": ["Ministère de l'Exemple de Valombre"], "places": ["Valombre"],
  "sources": [{"name": "Exemple : Gazette de Valombre", "source_type": "news_media", "access_terms": "Données d'exemple générées pour la formation", "reliability": "B"}],
  "alerts": [{"title": "Exemple : rumeur sur le pont de Valombre", "severity": "medium", "module_code": "media_monitoring", "minutes_ago": 30}],
  "incidents": [{"title": "Exemple : coupure du site de Valombre", "severity": "SEV3", "category": "service_outage"}],
  "content": [{"title": "Exemple : communiqué sur les travaux", "body": "Texte d'exemple.", "content_type": "press_release"}]}$j$);
GRANT SELECT ON ds56 TO PUBLIC;
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000005601', 'tenant');
SELECT test.fails($$SELECT organisation.load_sandbox_dataset((SELECT id FROM sbx56), (SELECT d - 'label' FROM ds56))$$, '23514', 'a dataset without its example label is refused');
SELECT test.fails($$SELECT organisation.load_sandbox_dataset((SELECT id FROM sbx56), (SELECT jsonb_set(d, '{sources,0,name}', '"Gazette de Valombre"') FROM ds56))$$, '23514',
  'and so is any row without it');
SELECT test.fails($$SELECT organisation.load_sandbox_dataset((SELECT id FROM sbx56), (SELECT jsonb_set(d, '{synthetic}', 'false') FROM ds56))$$, '23514', 'a dataset is synthetic');
SELECT test.ok((SELECT organisation.load_sandbox_dataset((SELECT id FROM sbx56), (SELECT d FROM ds56))) = '{"alerts": 1, "content": 1, "sources": 1, "incidents": 1}'::jsonb,
  'the example dataset is loaded into the sandbox');
SELECT test.fails($$SELECT organisation.load_sandbox_dataset((SELECT id FROM sbx56), (SELECT d FROM ds56))$$, '23514', 'once: new data needs a reset');
SELECT test.ok((SELECT count(*) FROM organisation.sandbox_records) = 4
  AND (SELECT count(*) FROM intelligence.alerts a WHERE a.workspace_id = (SELECT workspace_id FROM sbx56) AND a.title LIKE 'Exemple :%') = 1
  AND (SELECT count(*) FROM intelligence.sources s WHERE s.name LIKE 'Exemple :%') = 1, 'every example row is listed and labelled');
-- Isolation from real data: the example alert is in the sandbox workspace only, invisible in real workspaces' scope.
RESET ROLE;
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-000000000003', 'workspace');
SELECT test.ok((SELECT count(*) FROM intelligence.alerts WHERE title LIKE 'Exemple :%') = 0 AND (SELECT count(*) FROM organisation.sandbox_records) = 0,
  'a real workspace never sees example data');
RESET ROLE;
SELECT test.as_actor('thyron_app', 'b0000000-0000-0000-0000-000000000000', NULL, '22222222-0000-0000-0000-000000005601', 'tenant');
SELECT test.ok((SELECT count(*) FROM organisation.sandboxes) = 0 AND (SELECT count(*) FROM organisation.sandbox_records) = 0, 'nor does another customer');
-- Left out of measurements: triage the example alert; the tenant's alerts_triaged does not move.
RESET ROLE;
SELECT set_config('app.tenant_id', 'a0000000-0000-0000-0000-000000000000', true), set_config('app.workspace_id', (SELECT workspace_id::text FROM sbx56), true);
UPDATE intelligence.alerts SET triaged_at = now(), status = 'acknowledged' WHERE title LIKE 'Exemple :%';
SET LOCAL ROLE thyron_commercial_admin;
SELECT test.ok(commercial.measure_success('a0000000-0000-0000-0000-000000000000', 'alerts_triaged', now() - interval '1 day', now() + interval '1 minute') = 0,
  'sandbox activity is left out of success measurements');
SELECT test.ok((SELECT (c -> 'inputs' ->> 'sources_registered')::numeric FROM jsonb_array_elements(commercial.customer_health('a0000000-0000-0000-0000-000000000000') -> 'components') c
                 WHERE c ->> 'code' = 'usage') = 0, 'and out of the health score');
RESET ROLE;
-- Nothing leaves the sandbox, so nothing is billed.
CREATE TEMP TABLE usage56 AS SELECT count(*) AS n FROM commercial.usage_records WHERE tenant_id = 'a0000000-0000-0000-0000-000000000000';
GRANT SELECT ON usage56 TO PUBLIC;
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', (SELECT workspace_id FROM sbx56), '11111111-0000-0000-0000-000000005601', 'workspace');
SELECT test.fails($$INSERT INTO publishing.jobs (tenant_id, workspace_id, version_id, account_id, approval_id, created_by, idempotency_key)
  SELECT tenant_id, workspace_id, (SELECT v.id FROM content.versions v WHERE v.asset_id = r.record_id), gen_random_uuid(), gen_random_uuid(), '11111111-0000-0000-0000-000000005601', 'k56'
    FROM organisation.sandbox_records r WHERE table_name = 'content.assets'$$, '23514', 'the sandbox never publishes to a platform [sandbox.simulator_only]');
SELECT test.fails($$INSERT INTO accounts.social_accounts (tenant_id, workspace_id, platform_id, external_account_id, account_name, account_type, public_identity)
  SELECT tenant_id, workspace_id, gen_random_uuid(), 'x56', 'Real account', 'organisation', 'Real account' FROM sbx56$$, '23514', 'connects no platform account');
RESET ROLE;
SELECT test.fails($$INSERT INTO ai.tasks (tenant_id, workspace_id, task_type, agent_code, requested_by) SELECT tenant_id, workspace_id, 'draft_content', 'drafting', '11111111-0000-0000-0000-000000005601' FROM sbx56$$,
  '23514', 'runs no AI work, whoever asks');
SELECT test.fails($$INSERT INTO intelligence.collection_tasks (tenant_id, workspace_id) SELECT tenant_id, workspace_id FROM sbx56$$, '23514', 'and collects from no real source');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', (SELECT workspace_id FROM sbx56), '11111111-0000-0000-0000-000000005601', 'workspace');
SELECT test.ok((SELECT simulated_post ~ '^sim-[0-9a-f]{16}$' FROM organisation.simulate_sandbox_publication(
                  (SELECT record_id FROM organisation.sandbox_records WHERE table_name = 'content.assets'), 'simulator')),
  'a publication is simulated instead');
SELECT test.fails($$SELECT organisation.simulate_sandbox_publication('a0000000-0000-0000-0000-00000000c001', 'simulator')$$, '23514', 'and only for sandbox content');
RESET ROLE;
SELECT test.ok((SELECT count(*) FROM commercial.usage_records WHERE tenant_id = 'a0000000-0000-0000-0000-000000000000') = (SELECT n FROM usage56),
  'no usage record came from the sandbox');
-- Reset: the old workspace is archived, a fresh one opened.
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000005601', 'tenant');
SELECT test.fails($$SELECT organisation.reset_sandbox((SELECT id FROM sbx56), '', NULL, NULL, 7)$$, '23514', 'a reset gives its reason');
CREATE TEMP TABLE sbx56b AS SELECT * FROM organisation.reset_sandbox((SELECT id FROM sbx56), 'New training session', NULL, 'Africa/Kampala', 7);
SELECT test.ok((SELECT generation = 2 AND language = 'fr' AND time_zone = 'Africa/Kampala' FROM sbx56b)
  AND (SELECT status = 'retired' AND replaced_by = (SELECT id FROM sbx56b) FROM organisation.sandboxes WHERE id = (SELECT id FROM sbx56))
  AND (SELECT status FROM organisation.workspaces WHERE id = (SELECT workspace_id FROM sbx56)) = 'archived', 'reset retires the old sandbox and opens a fresh one');
SELECT test.ok(organisation.is_sandbox_workspace((SELECT workspace_id FROM sbx56)), 'the archived workspace stays a sandbox (kept out of measurements)');
RESET ROLE;

-- ================================================================ the academy
SELECT test.ok((SELECT count(*) FROM global.academy_course_versions WHERE review_status = 'published') = 1
  AND (SELECT count(*) FROM global.academy_course_versions WHERE review_status = 'review_required' AND language IN ('fr', 'ar')) = 2,
  'the course is published in English, with French and Arabic drafts marked for review');
SELECT test.fails($$UPDATE global.academy_course_versions SET title = 'Changed' WHERE language = 'en'$$, '23514', 'a published version is fixed');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000001', 'workspace');
SELECT test.fails($$SELECT * FROM global.academy_quiz_keys$$, '42501', 'no customer reads the answer key');
SELECT test.fails($$INSERT INTO organisation.academy_progress (tenant_id, user_id, course_version_id) VALUES ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000000001',
  '7a0c0000-0000-4000-8000-0000000000f1')$$, '23514', 'a draft translation is not taken before review');
SELECT test.fails($$INSERT INTO organisation.academy_progress (tenant_id, user_id, course_version_id) VALUES ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000000002',
  '7a0c0000-0000-4000-8000-0000000000e1')$$, '42501', 'each person records their own progress');
SELECT test.succeeds($$INSERT INTO organisation.academy_progress (tenant_id, user_id, course_version_id, completed_lessons) VALUES ('a0000000-0000-0000-0000-000000000000',
  '11111111-0000-0000-0000-000000000001', '7a0c0000-0000-4000-8000-0000000000e1', '{l1,l2}')$$, 'a learner starts the course');
SELECT test.fails($$UPDATE organisation.academy_progress SET completed_lessons = completed_lessons || '{l99}'$$, '23514', 'only the course''s lessons');
SELECT test.ok((SELECT NOT (organisation.academy_submit_quiz('7a0c0000-0000-4000-8000-0000000000e1', '{"q1": 1, "q2": 0, "q3": 0, "q4": 0, "q5": 0}') ->> 'passed')::boolean),
  'two right of five: not passed');
SELECT test.ok((SELECT r ->> 'certificate_id' IS NULL AND (r ->> 'passed')::boolean AND NOT (r ->> 'lessons_complete')::boolean
                  FROM (SELECT organisation.academy_submit_quiz('7a0c0000-0000-4000-8000-0000000000e1', '{"q1": 1, "q2": 0, "q3": 1, "q4": 1, "q5": 0}') AS r) x),
  'passed, but no certificate until every lesson is done');
SELECT test.ok((SELECT r -> 'questions' ->> 'q1' = 'true' AND NOT (r::text LIKE '%"answer"%') FROM (SELECT organisation.academy_submit_quiz('7a0c0000-0000-4000-8000-0000000000e1', '{"q1": 1}') AS r) x),
  'the result says which answers were right, never what the right answer is');
UPDATE organisation.academy_progress SET completed_lessons = '{l1,l2,l3,l4,l5,l6}';
CREATE TEMP TABLE cert56 AS SELECT organisation.academy_submit_quiz('7a0c0000-0000-4000-8000-0000000000e1', '{"q1": 1, "q2": 0, "q3": 1, "q4": 1, "q5": 0}') AS r;
GRANT SELECT ON cert56 TO PUBLIC;
SELECT test.ok((SELECT r ->> 'verification_code' ~ '^THY-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$' FROM cert56), 'every lesson and a pass: a certificate with a verification code');
SELECT test.ok((SELECT completed_at IS NOT NULL FROM organisation.academy_progress), 'the course is complete');
SELECT test.fails($$UPDATE organisation.academy_certificates SET holder_name = 'Someone else'$$, '42501', 'a certificate is never edited by a customer');
SELECT test.ok((SELECT valid AND holder_name = 'Author A' AND course_title = 'Getting started with THYRON' AND track = 'customer'
                  FROM global.verify_certificate(lower((SELECT r ->> 'verification_code' FROM cert56)))), 'the code verifies: the course, the holder and the date');
SELECT test.ok(NOT EXISTS (SELECT 1 FROM global.verify_certificate('THY-AAAA-BBBB-CCCC')), 'an unknown code verifies nothing');
RESET ROLE;
SELECT test.as_actor('thyron_app', 'b0000000-0000-0000-0000-000000000000', NULL, '22222222-0000-0000-0000-000000005601', 'tenant');
SELECT test.ok((SELECT count(*) FROM organisation.academy_certificates) = 0 AND (SELECT count(*) FROM organisation.academy_attempts) = 0, 'another customer sees none of it');
RESET ROLE;
-- The partner track, through the partner portal's role.
SET LOCAL session_replication_role = replica;
INSERT INTO global.partners (id, code, legal_name, headquarters_country_id, contact_reference, status, commercial_terms_status, agreement_reference) VALUES
  ('56000000-0000-0000-0000-0000000000b1', 'valombre-systems', 'Valombre Systems', 'c0000000-0000-0000-0000-000000000001', 'partners@vs.test', 'active', 'signed', 'PA-56');
INSERT INTO global.partner_engineers (id, partner_id, display_name, partner_staff_reference, status) VALUES
  ('56000000-0000-0000-0000-0000000000b2', '56000000-0000-0000-0000-0000000000b1', 'Engineer V', 'VS-001', 'active');
SET LOCAL session_replication_role = origin;
SET LOCAL ROLE thyron_partner_portal;
SELECT test.ok((SELECT jsonb_array_length(global.partner_academy_overview('56000000-0000-0000-0000-0000000000b2') -> 'courses')) = 1, 'the partner track shows the published course');
SELECT test.ok(cardinality(global.partner_academy_complete_lesson('56000000-0000-0000-0000-0000000000b2', '7a0c0000-0000-4000-8000-0000000000e1', 'l1')) = 1, 'an engineer completes a lesson');
SELECT global.partner_academy_complete_lesson('56000000-0000-0000-0000-0000000000b2', '7a0c0000-0000-4000-8000-0000000000e1', l) FROM unnest(ARRAY['l2', 'l3', 'l4', 'l5', 'l6']) l;
SELECT test.ok((SELECT (global.partner_academy_submit_quiz('56000000-0000-0000-0000-0000000000b2', '7a0c0000-0000-4000-8000-0000000000e1',
                  '{"q1": 1, "q2": 0, "q3": 1, "q4": 1, "q5": 0}') ->> 'verification_code') IS NOT NULL), 'and earns a partner certificate');
SELECT test.fails($$SELECT * FROM global.partner_academy_certificates$$, '42501', 'read only through the overview');
RESET ROLE;
SELECT test.ok((SELECT track = 'partner' AND holder_name = 'Engineer V' FROM global.verify_certificate((SELECT verification_code FROM global.partner_academy_certificates))),
  'partner certificates verify too');

-- ================================================================ invoices per country
SET LOCAL session_replication_role = replica;
INSERT INTO global.countries (id, iso_code, name, status) VALUES ('c0000000-0000-0000-0000-000000005601', 'UG', 'Uganda', 'supported'),
  ('c0000000-0000-0000-0000-000000005602', 'YY', 'Elsewhere', 'supported');
INSERT INTO national.environments (id, country_id, name, default_language, default_currency, status) VALUES
  ('e0000000-0000-0000-0000-000000005601', 'c0000000-0000-0000-0000-000000005601', 'Uganda national', 'en', 'UGX', 'active'),
  ('e0000000-0000-0000-0000-000000005602', 'c0000000-0000-0000-0000-000000005602', 'Elsewhere national', 'en', 'USD', 'active');
INSERT INTO organisation.tenants (id, national_environment_id, tenant_type, edition, legal_name, status) VALUES
  ('c5600000-0000-0000-0000-000000000000', 'e0000000-0000-0000-0000-000000005601', 'government', 'national', 'Ministry U', 'active'),
  ('d5600000-0000-0000-0000-000000000000', 'e0000000-0000-0000-0000-000000005602', 'enterprise', 'enterprise', 'Company Y', 'active');
INSERT INTO commercial.contracts (id, tenant_id, reference, contract_type, status, approval_authority, currency, edition) VALUES
  ('c5600000-0000-0000-0000-0000000000c1', 'c5600000-0000-0000-0000-000000000000', 'U-56', 'enterprise', 'draft', 'commercial_and_legal', 'UGX', 'national'),
  ('d5600000-0000-0000-0000-0000000000c1', 'd5600000-0000-0000-0000-000000000000', 'Y-56', 'enterprise', 'draft', 'commercial_and_legal', 'USD', 'enterprise');
SET LOCAL session_replication_role = origin;
SET LOCAL ROLE thyron_commercial_admin;
SELECT set_config('app.actor_id', '99999999-0000-0000-0000-000000005601', true);
SELECT test.fails($$INSERT INTO billing.invoices (tenant_id, contract_id, invoice_type, amount_minor, currency, due_at)
  VALUES ('d5600000-0000-0000-0000-000000000000', 'd5600000-0000-0000-0000-0000000000c1', 'licence', 100000, 'USD', current_date + 30)$$, '23514',
  'no approved configuration for the country: the invoice is refused [billing.country_config_required]');
SELECT test.ok((SELECT status = 'draft' AND confirmation_note LIKE '%to be confirmed by counsel and an accountant%' FROM global.invoice_country_configs WHERE country_code = 'UG'),
  'Uganda is an example draft, to be confirmed by counsel and an accountant');
SELECT test.fails($$INSERT INTO billing.invoices (tenant_id, contract_id, invoice_type, amount_minor, currency, due_at)
  VALUES ('c5600000-0000-0000-0000-000000000000', 'c5600000-0000-0000-0000-0000000000c1', 'licence', 1000000, 'UGX', current_date + 30)$$, '23514',
  'and it is not used while it is a draft');
SELECT test.succeeds($$INSERT INTO billing.invoices (tenant_id, contract_id, invoice_type, amount_minor, currency, due_at, status)
  VALUES ('c5600000-0000-0000-0000-000000000000', 'c5600000-0000-0000-0000-0000000000c1', 'licence', 1000000, 'UGX', current_date + 30, 'draft')$$,
  'a draft invoice needs no configuration yet');
SELECT test.fails($$UPDATE global.invoice_country_configs SET status = 'approved' WHERE country_code = 'UG'$$, '23514', 'approval names the counsel and the accountant');
SELECT test.fails($$INSERT INTO global.invoice_country_configs (country_code, version, legal_entity, invoice_language, currencies, number_prefix, status)
  VALUES ('YY', 1, '{"name": "Entity Y"}', 'en', '{USD}', 'YY', 'approved')$$, '23514', 'a configuration starts as a draft');
SELECT test.succeeds($$INSERT INTO global.invoice_country_configs (country_code, version, legal_entity, invoice_language, currencies, number_prefix)
  VALUES ('YY', 1, '{"name": "Entity Y"}', 'en', '{USD}', 'YY')$$, 'recorded as a draft');
SELECT test.fails($$UPDATE global.invoice_country_configs SET status = 'approved', counsel_confirmed_by = 'Counsel Y', accountant_confirmed_by = 'Accountant Y' WHERE country_code = 'YY'$$,
  '23514', 'the person who recorded a configuration does not approve it');
SELECT test.fails($$INSERT INTO global.invoice_country_configs (country_code, version, legal_entity, invoice_language, currencies, number_prefix)
  VALUES ('YY', 2, '{"name": "Entity Y"}', 'en', '{USD}', 'INV')$$, '23514', 'nor uses another country''s invoice prefix');
SELECT set_config('app.actor_id', '99999999-0000-0000-0000-000000005602', true);
SELECT test.succeeds($$UPDATE global.invoice_country_configs SET status = 'approved', counsel_confirmed_by = 'Counsel U', accountant_confirmed_by = 'Accountant U',
  legal_entity = '{"name": "THYRON Uganda (test)", "address": "Kampala"}', tax_identifiers = '[{"scheme": "TIN", "value": "1000000000"}]' WHERE country_code = 'UG'$$,
  'another person approves Uganda''s configuration, naming counsel and the accountant (in this test only)');
SELECT test.fails($$UPDATE global.invoice_country_configs SET tax_rules = '[]' WHERE country_code = 'UG'$$, '23514', 'an approved configuration is fixed');
SELECT test.fails($$INSERT INTO billing.invoices (tenant_id, contract_id, invoice_type, amount_minor, currency, due_at)
  VALUES ('c5600000-0000-0000-0000-000000000000', 'c5600000-0000-0000-0000-0000000000c1', 'licence', 1000000, 'EUR', current_date + 30)$$, '23514',
  'an invoice is in a currency the configuration allows');
CREATE TEMP TABLE inv56 AS SELECT 1;
SELECT test.succeeds($$INSERT INTO billing.invoices (id, tenant_id, contract_id, invoice_type, amount_minor, tax_minor, currency, due_at)
  VALUES ('c5600000-0000-0000-0000-0000000000f1', 'c5600000-0000-0000-0000-000000000000', 'c5600000-0000-0000-0000-0000000000c1', 'licence', 1000000, 5, 'UGX', current_date + 30)$$,
  'with the approved configuration the invoice is issued');
SELECT test.ok((SELECT invoice_number = 'UG-INV-000001' AND tax_minor = 180000 AND tax_lines -> 0 ->> 'code' = 'vat'
                  AND localisation -> 'legal_entity' ->> 'name' = 'THYRON Uganda (test)' AND localisation ->> 'language' = 'en'
                  FROM billing.invoices WHERE id = 'c5600000-0000-0000-0000-0000000000f1'),
  'numbered from the country''s counter, taxed by its rules (18 %, not the 5 typed), with the entity and wording it was issued under');
SELECT test.ok((SELECT invoice_number ~ '^INV-[0-9]{6}$' AND tax_minor = 0 FROM billing.invoices i WHERE i.tenant_id = 'a0000000-0000-0000-0000-000000000000' LIMIT 1) IS NOT FALSE,
  'Testland invoices keep their own numbering');
RESET ROLE;

-- ================================================================ the customer's billing view
SET LOCAL ROLE thyron_commercial_admin;
SELECT set_config('app.actor_id', '99999999-0000-0000-0000-000000005601', true);
INSERT INTO billing.invoices (id, tenant_id, contract_id, invoice_type, amount_minor, currency, due_at)
VALUES ('a5600000-0000-0000-0000-0000000000f1', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-0000000c0001', 'licence', 250000, 'USD', current_date + 30);
INSERT INTO billing.payments (tenant_id, invoice_id, amount_minor, currency, reference)
VALUES ('a0000000-0000-0000-0000-000000000000', 'a5600000-0000-0000-0000-0000000000f1', 100000, 'USD', 'Bank transfer 56');
RESET ROLE;
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000005601', 'tenant');
SELECT test.ok((SELECT balance_minor = 150000 AND standing = 'open' FROM billing.invoice_balances WHERE id = 'a5600000-0000-0000-0000-0000000000f1'),
  'the customer reads its invoice with its balance');
SELECT test.ok((SELECT count(*) FROM billing.payments WHERE invoice_id = 'a5600000-0000-0000-0000-0000000000f1') = 1 AND (SELECT count(*) FROM billing.credit_notes) = 0,
  'its payments and credit notes');
SELECT test.ok((SELECT count(*) FROM billing.invoice_balances WHERE tenant_id <> 'a0000000-0000-0000-0000-000000000000') = 0, 'and only its own');
SELECT test.fails($$SELECT * FROM commercial.price_catalogue_items$$, '42501', 'never a catalogue price');
SELECT test.fails($$INSERT INTO billing.payments (tenant_id, invoice_id, amount_minor, currency) VALUES ('a0000000-0000-0000-0000-000000000000', 'a5600000-0000-0000-0000-0000000000f1', 1, 'USD')$$,
  '42501', 'and records no payment itself');
SELECT test.ok((SELECT country_code = 'ZZ' FROM global.invoice_country_configs WHERE id = (SELECT country_config_id FROM billing.invoices WHERE id = 'a5600000-0000-0000-0000-0000000000f1')),
  'it reads the approved configuration its invoice was issued under');
SELECT test.ok((SELECT count(*) FROM global.invoice_country_configs WHERE status = 'draft') = 0, 'but no draft configuration');
RESET ROLE;
ROLLBACK;
