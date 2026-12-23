-- Milestone M9 part 1 (migration 0020): public-information monitoring and
-- analytics. F-012 (an analytics report returns only permitted data), I-013
-- (retention), I-015 (the volume threshold raises ALR-09), I-018 (no
-- persuasion or voter profiles can be asked for), and the authorisation
-- lifecycle of specification 19 §5.
BEGIN;
INSERT INTO identity.users (id, external_identity_id, email, display_name) VALUES
  ('11111111-0000-0000-0000-0000000016a1', 'idp|auth-officer-1', 'ao1@a.test', 'Authorisation officer 1'),
  ('11111111-0000-0000-0000-0000000016a2', 'idp|auth-officer-2', 'ao2@a.test', 'Authorisation officer 2'),
  ('11111111-0000-0000-0000-0000000016c1', 'idp|compliance-a',   'co@a.test',  'Compliance officer A'),
  ('11111111-0000-0000-0000-0000000016e1', 'idp|analyst-intel',  'an2@a.test', 'Analyst A (Intelligence)'),
  ('11111111-0000-0000-0000-0000000016e2', 'idp|analyst-comms',  'an1@a.test', 'Analyst A (Communications)'),
  ('11111111-0000-0000-0000-0000000016d1', 'idp|admin-intel',    'ad2@a.test', 'Administrator A (Intelligence)');
INSERT INTO identity.memberships (tenant_id, user_id, workspace_id, role_code) VALUES
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-0000000016a1', NULL, 'authorisation_officer'),
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-0000000016a2', NULL, 'authorisation_officer'),
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-0000000016c1', NULL, 'compliance_officer'),
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-0000000016e1', 'a0000000-0000-0000-0000-00000000a002', 'analyst'),
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-0000000016e2', 'a0000000-0000-0000-0000-00000000a001', 'analyst'),
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-0000000016d1', 'a0000000-0000-0000-0000-00000000a002', 'client_admin');
INSERT INTO commercial.module_entitlements (tenant_id, licence_id, module_code)
SELECT 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-0000000e0001', m FROM unnest(ARRAY['psi', 'analytics']) AS m;

-- ---------------------------------------------------------------- legal authorisations (spec 19 §5)
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-000000000003');
SELECT test.fails($$INSERT INTO intelligence.legal_authorisations (tenant_id, workspace_id, reference, legal_basis, issuing_authority, purpose,
    permitted_modules, permits_individuals, subject_scope, valid_from, valid_until, recorded_by, document_ref)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'W-1', 'Act s.5', 'High Court', 'Flood fraud inquiry',
          '{crime_intel}', true, 'Named suspects', current_date, current_date + 30, '11111111-0000-0000-0000-000000000003', 'dms://w-1')$$,
  '42501', 'an investigator cannot record a legal authorisation');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-0000000016a1');
SELECT test.succeeds($$INSERT INTO intelligence.legal_authorisations (id, tenant_id, workspace_id, reference, legal_basis, issuing_authority, purpose,
    permitted_modules, permits_individuals, subject_scope, valid_from, valid_until, recorded_by, document_ref, status, verified_by, volume_threshold)
  VALUES ('a0000000-0000-0000-0000-0000001600a1', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'W-16', 'Act s.5',
          'High Court', 'Flood fraud inquiry', '{crime_intel,psi}', true, 'Named suspects in case 2026-17', current_date, current_date + 30,
          '11111111-0000-0000-0000-0000000016a2', 'dms://w-16', 'active', '11111111-0000-0000-0000-0000000016a2', 3)$$,
  'an authorisation officer records a legal authorisation');
SELECT test.ok((SELECT status = 'pending' AND recorded_by = '11111111-0000-0000-0000-0000000016a1' AND verified_by IS NULL
                  FROM intelligence.legal_authorisations WHERE id = 'a0000000-0000-0000-0000-0000001600a1'),
  'it starts pending, recorded by the officer who recorded it, whatever the request said');
SELECT test.fails($$UPDATE intelligence.legal_authorisations SET status = 'active' WHERE id = 'a0000000-0000-0000-0000-0000001600a1'$$,
  '42501', 'the officer who recorded it cannot verify it');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-000000000003');
SELECT test.fails($$UPDATE intelligence.legal_authorisations SET status = 'active' WHERE id = 'a0000000-0000-0000-0000-0000001600a1'$$,
  '42501', 'an investigator cannot verify an authorisation');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-0000000016a2');
SELECT test.succeeds($$UPDATE intelligence.legal_authorisations SET status = 'active', verification_note = 'Checked against the court register'
  WHERE id = 'a0000000-0000-0000-0000-0000001600a1'$$, 'a second officer verifies it');
SELECT test.ok((SELECT status = 'active' AND verified_by = '11111111-0000-0000-0000-0000000016a2' AND verified_at IS NOT NULL
                  FROM intelligence.legal_authorisations WHERE id = 'a0000000-0000-0000-0000-0000001600a1'), 'it is active, with its verifier');
SELECT test.fails($$UPDATE intelligence.legal_authorisations SET purpose = 'Anything at all' WHERE id = 'a0000000-0000-0000-0000-0000001600a1'$$,
  '42501', 'its terms cannot be edited by the application');
RESET ROLE;
SELECT test.fails($$UPDATE intelligence.legal_authorisations SET valid_until = current_date + 300 WHERE id = 'a0000000-0000-0000-0000-0000001600a1'$$,
  '23514', 'nor by anyone: a renewal is a new authorisation');
SELECT test.fails($$DELETE FROM intelligence.legal_authorisations WHERE id = 'a0000000-0000-0000-0000-0000001600a1'$$,
  '42501', 'an authorisation is never deleted');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-0000000016a1');
INSERT INTO intelligence.legal_authorisations (id, tenant_id, workspace_id, reference, legal_basis, issuing_authority, purpose,
    permitted_modules, permits_individuals, subject_scope, valid_from, valid_until, recorded_by, document_ref)
VALUES ('a0000000-0000-0000-0000-0000001600a2', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'W-17', 'Act s.5',
        'High Court', 'Second inquiry', '{crime_intel}', false, 'Topics only', current_date, current_date + 30, '11111111-0000-0000-0000-0000000016a1', 'dms://w-17');
SELECT test.fails($$UPDATE intelligence.legal_authorisations SET status = 'revoked', revoke_reason = 'Not needed' WHERE id = 'a0000000-0000-0000-0000-0000001600a2'$$,
  '42501', 'the officer who recorded it cannot reject it either');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-0000000016c1');
SELECT test.fails($$UPDATE intelligence.legal_authorisations SET status = 'revoked' WHERE id = 'a0000000-0000-0000-0000-0000001600a2'$$,
  '23514', 'a rejection needs a reason');
SELECT test.succeeds($$UPDATE intelligence.legal_authorisations SET status = 'revoked', revoke_reason = 'The warrant was withdrawn by the court'
  WHERE id = 'a0000000-0000-0000-0000-0000001600a2'$$, 'a compliance officer rejects it, with a reason');
SELECT test.fails($$UPDATE intelligence.legal_authorisations SET status = 'active' WHERE id = 'a0000000-0000-0000-0000-0000001600a2'$$,
  '23514', 'a revoked authorisation is final');

-- ---------------------------------------------------------------- sources
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-000000000003');
SELECT test.fails($$INSERT INTO intelligence.sources (tenant_id, workspace_id, source_type, name, access_terms, reliability)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'news_media', 'Daily News', 'Public RSS feed', 'B')$$,
  '42501', 'an investigator cannot register sources');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-0000000016d1');
SELECT test.fails($$INSERT INTO intelligence.sources (tenant_id, workspace_id, source_type, name, access_terms, reliability)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'news_media', 'Daily News', '', 'B')$$,
  '23514', 'a source states its access terms');
SELECT test.succeeds($$INSERT INTO intelligence.sources (id, tenant_id, workspace_id, source_type, name, access_terms, reliability)
  VALUES ('a0000000-0000-0000-0000-0000001600b1', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'news_media',
          'Daily News', 'Public RSS feed, terms of use 2026', 'B')$$, 'the workspace''s administrator registers a source');
SELECT test.ok((SELECT created_by = '11111111-0000-0000-0000-0000000016d1' FROM intelligence.sources WHERE id = 'a0000000-0000-0000-0000-0000001600b1'),
  'with who registered it');

-- ---------------------------------------------------------------- collection tasks (I-018)
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-0000000016e1');
SELECT test.fails($$INSERT INTO intelligence.collection_tasks (tenant_id, workspace_id, module_code, purpose, query_definition, ends_at, created_by)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'psi', 'Flood rumours', '{"topics": ["flood"]}',
          now() + interval '7 days', '11111111-0000-0000-0000-0000000016e1')$$,
  '42501', 'an analyst does not create collection tasks');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-000000000003');
SELECT test.fails($$INSERT INTO intelligence.collection_tasks (tenant_id, workspace_id, module_code, purpose, query_definition, ends_at, created_by)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'psi', 'Voters by district',
          '{"topics": ["election"], "voter_segments": ["undecided"]}', now() + interval '7 days', '11111111-0000-0000-0000-000000000003')$$,
  '23514', 'a voter or persuasion profile cannot be asked for (I-018)');
SELECT test.fails($$INSERT INTO intelligence.collection_tasks (tenant_id, workspace_id, module_code, purpose, query_definition, ends_at, created_by)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'psi', 'Opponent tracking',
          '{"subjects": ["Opposition leader"]}', now() + interval '7 days', '11111111-0000-0000-0000-000000000003')$$,
  '23514', 'named people cannot be searched by a topic-level task');
SELECT test.fails($$INSERT INTO intelligence.collection_tasks (tenant_id, workspace_id, module_code, purpose, query_definition, ends_at, created_by)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'psi', 'Nothing in it', '{"languages": ["en"]}',
          now() + interval '7 days', '11111111-0000-0000-0000-000000000003')$$,
  '23514', 'a query names what it looks for');
SELECT test.fails($$INSERT INTO intelligence.collection_tasks (tenant_id, workspace_id, module_code, purpose, query_definition, ends_at, status, created_by)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'psi', 'Flood rumours', '{"topics": ["flood"]}',
          now() + interval '7 days', 'active', '11111111-0000-0000-0000-000000000003')$$,
  '23514', 'a task is created as a draft');
SELECT test.succeeds($$INSERT INTO intelligence.collection_tasks (id, tenant_id, workspace_id, module_code, purpose, query_definition, ends_at, created_by)
  VALUES ('a0000000-0000-0000-0000-0000001600d1', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'psi',
          'Flood rumours in the north', '{"topics": ["flood", "dam"], "languages": ["en"], "regions": ["north"]}', now() + interval '7 days',
          '11111111-0000-0000-0000-0000000016e1')$$, 'an investigator creates a topic-level draft');
SELECT test.ok((SELECT status = 'draft' AND created_by = '11111111-0000-0000-0000-000000000003' FROM intelligence.collection_tasks
                 WHERE id = 'a0000000-0000-0000-0000-0000001600d1'), 'as a draft, by the investigator');
SELECT test.succeeds($$UPDATE intelligence.collection_tasks SET status = 'active' WHERE id = 'a0000000-0000-0000-0000-0000001600d1'$$,
  'and activates it');
SELECT test.fails($$UPDATE intelligence.collection_tasks SET query_definition = '{"topics": ["anything"]}' WHERE id = 'a0000000-0000-0000-0000-0000001600d1'$$,
  '42501', 'its query cannot be changed');
INSERT INTO intelligence.collection_tasks (id, tenant_id, workspace_id, module_code, purpose, query_definition, targets_individuals, authorisation_id, ends_at, created_by)
VALUES ('a0000000-0000-0000-0000-0000001600d2', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'crime_intel',
        'Case 2026-17 suspects', '{"subjects": ["Suspect 1", "Suspect 2"]}', true, 'a0000000-0000-0000-0000-0000001600a1', now() + interval '20 days',
        '11111111-0000-0000-0000-000000000003'),
       ('a0000000-0000-0000-0000-0000001600d3', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'psi',
        'Old flood coverage', '{"keywords": ["flood"]}', false, NULL, now() + interval '20 days', '11111111-0000-0000-0000-000000000003'),
       ('a0000000-0000-0000-0000-0000001600d4', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'psi',
        'Held flood coverage', '{"keywords": ["dam"]}', false, NULL, now() + interval '20 days', '11111111-0000-0000-0000-000000000003');
SELECT test.succeeds($$UPDATE intelligence.collection_tasks SET status = 'active' WHERE id IN ('a0000000-0000-0000-0000-0000001600d2',
  'a0000000-0000-0000-0000-0000001600d3', 'a0000000-0000-0000-0000-0000001600d4')$$, 'person-level collection under the verified authorisation is activated');
SELECT test.fails($$UPDATE intelligence.collection_tasks SET status = 'stopped' WHERE id = 'a0000000-0000-0000-0000-0000001600d3'$$,
  '23514', 'stopping collection needs a reason');
SELECT test.fails($$DELETE FROM intelligence.collection_tasks WHERE id = 'a0000000-0000-0000-0000-0000001600d3'$$,
  '42501', 'a task is never deleted');

-- ---------------------------------------------------------------- observations, retention and ALR-09 (I-013, I-015)
SELECT test.fails($$INSERT INTO intelligence.observations (tenant_id, workspace_id, collection_task_id, source_id, observed_at, content_ref, content_sha256, retention_until)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-0000001600d1',
          'a0000000-0000-0000-0000-0000001600b1', now(), 's3://x', repeat('a', 64), current_date + 1)$$,
  '42501', 'people never write observations');
SELECT test.fails($$SELECT intelligence.record_observation('a0000000-0000-0000-0000-0000001600d1', 'a0000000-0000-0000-0000-0000001600b1', now(), 'en',
  's3://x', repeat('a', 64), 'x', 3::smallint, false)$$, '42501', 'nor can the application call the worker''s function');
SELECT test.as_actor('thyron_worker', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', NULL);
SELECT test.succeeds($$SELECT intelligence.record_observation('a0000000-0000-0000-0000-0000001600d1', 'a0000000-0000-0000-0000-0000001600b1', now(), 'en',
  'obj://obs/1', repeat('a', 64), 'Report of a breach at the north dam', 3::smallint, false)$$, 'the worker records what an active task collected');
SELECT test.ok((SELECT retention_until = current_date + 90 AND NOT contains_personal_data FROM intelligence.observations
                 WHERE content_ref = 'obj://obs/1'), 'kept 90 days by default');
SELECT test.fails($$SELECT intelligence.record_observation('a0000000-0000-0000-0000-0000001600d1', 'a0000000-0000-0000-0000-0000001600b1', now(), 'en',
  'obj://obs/x', 'not-a-hash', NULL, 3::smallint, false)$$, '23514', 'the content hash is a SHA-256');
SELECT test.fails($$SELECT intelligence.record_observation('a0000000-0000-0000-0000-0000001600d1', 'a0000000-0000-0000-0000-0000001600b1', now() + interval '1 day',
  'en', 'obj://obs/x', repeat('a', 64), NULL, 3::smallint, false)$$, '23514', 'an observation cannot be from the future');
SELECT intelligence.record_observation('a0000000-0000-0000-0000-0000001600d3', 'a0000000-0000-0000-0000-0000001600b1', now() - interval '100 days', 'en',
  'obj://obs/old', repeat('b', 64), 'Old coverage', 3::smallint, false);
SELECT intelligence.record_observation('a0000000-0000-0000-0000-0000001600d4', 'a0000000-0000-0000-0000-0000001600b1', now() - interval '100 days', 'en',
  'obj://obs/held', repeat('c', 64), 'Held coverage', 3::smallint, false);
SELECT test.ok((SELECT count(*) = 3 FROM generate_series(1, 3) g, LATERAL intelligence.record_observation('a0000000-0000-0000-0000-0000001600d2',
                  'a0000000-0000-0000-0000-0000001600b1', now(), 'en', 'obj://obs/p' || g, repeat('d', 64), 'Mention', 3::smallint, false) r
                 WHERE r.alert_id IS NULL), 'person-level observations up to the threshold raise nothing');
SELECT test.ok((SELECT alert_id IS NOT NULL FROM intelligence.record_observation('a0000000-0000-0000-0000-0000001600d2', 'a0000000-0000-0000-0000-0000001600b1',
                  now(), 'en', 'obj://obs/p4', repeat('d', 64), 'Mention', 3::smallint, false)), 'the fourth, above the threshold of 3, raises ALR-09 (I-015)');
SELECT test.ok((SELECT alert_id IS NULL FROM intelligence.record_observation('a0000000-0000-0000-0000-0000001600d2', 'a0000000-0000-0000-0000-0000001600b1',
                  now(), 'en', 'obj://obs/p5', repeat('d', 64), 'Mention', 3::smallint, false)), 'once a day, not on every observation');
SELECT test.ok((SELECT severity = 'high' AND rule_code = 'ALR-09' AND generated_by = 'rule' AND status = 'open' AND title LIKE '%W-16%'
                  FROM intelligence.alerts WHERE collection_task_id = 'a0000000-0000-0000-0000-0000001600d2'), 'the alert names the authorisation');
SELECT test.ok((SELECT bool_and(contains_personal_data) FROM intelligence.observations WHERE collection_task_id = 'a0000000-0000-0000-0000-0000001600d2'),
  'person-level observations are marked as personal data');

-- ---------------------------------------------------------------- alert triage
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-000000000004');
SELECT test.fails($$INSERT INTO intelligence.alerts (tenant_id, workspace_id, module_code, severity, title, generated_by)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'psi', 'low', 'Made up', 'analyst')$$,
  '42501', 'people do not raise alerts by writing rows');
SELECT test.fails($$UPDATE intelligence.alerts SET status = 'acknowledged' WHERE rule_code = 'ALR-09'$$,
  '42501', 'an evidence custodian does not triage alerts');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-0000000016e1');
SELECT test.succeeds($$UPDATE intelligence.alerts SET status = 'acknowledged', assigned_to = '11111111-0000-0000-0000-000000000003' WHERE rule_code = 'ALR-09'$$,
  'an analyst acknowledges it and assigns it to the investigator');
SELECT test.ok((SELECT triaged_by = '11111111-0000-0000-0000-0000000016e1' FROM intelligence.alerts WHERE rule_code = 'ALR-09'), 'with who triaged it');
SELECT test.fails($$UPDATE intelligence.alerts SET assigned_to = '22222222-0000-0000-0000-000000000001' WHERE rule_code = 'ALR-09'$$,
  '23514', 'an alert is assigned only to a member of its workspace');
SELECT test.fails($$UPDATE intelligence.alerts SET status = 'dismissed' WHERE rule_code = 'ALR-09'$$, '23514', 'dismissing needs a note');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-000000000003');
SELECT test.succeeds($$UPDATE intelligence.alerts SET status = 'escalated', note = 'Volume consistent with the inquiry; reported to the officer' WHERE rule_code = 'ALR-09'$$,
  'the investigator escalates it');
SELECT test.fails($$UPDATE intelligence.alerts SET status = 'open' WHERE rule_code = 'ALR-09'$$, '23514', 'an alert does not go back to open');

-- ---------------------------------------------------------------- revocation and expiry stop or pause collection
INSERT INTO intelligence.collection_tasks (id, tenant_id, workspace_id, module_code, purpose, query_definition, targets_individuals, authorisation_id, ends_at, created_by)
VALUES ('a0000000-0000-0000-0000-0000001600d5', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'crime_intel',
        'Case 2026-17 associates', '{"subjects": ["Associate 1"]}', true, 'a0000000-0000-0000-0000-0000001600a1', now() + interval '20 days',
        '11111111-0000-0000-0000-000000000003');
RESET ROLE;
-- An authorisation that ended yesterday, still marked active, with a draft relying on it.
INSERT INTO intelligence.legal_authorisations (id, tenant_id, workspace_id, reference, legal_basis, issuing_authority, purpose,
    permitted_modules, permits_individuals, subject_scope, valid_from, valid_until, recorded_by, verified_by, status, document_ref)
VALUES ('a0000000-0000-0000-0000-0000001600a3', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'W-15', 'Act s.5',
        'High Court', 'Earlier inquiry', '{crime_intel}', false, 'Topics', current_date - 60, current_date - 1,
        '11111111-0000-0000-0000-0000000016a1', '11111111-0000-0000-0000-0000000016a2', 'active', 'dms://w-15');
INSERT INTO intelligence.collection_tasks (id, tenant_id, workspace_id, module_code, purpose, query_definition, authorisation_id, starts_at, ends_at, created_by)
VALUES ('a0000000-0000-0000-0000-0000001600d6', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'crime_intel',
        'Earlier inquiry topics', '{"topics": ["fraud"]}', 'a0000000-0000-0000-0000-0000001600a3', now() - interval '30 days', now() + interval '5 days',
        '11111111-0000-0000-0000-000000000003');
-- A legal hold on one task's observations (I-013).
INSERT INTO compliance.legal_holds (tenant_id, scope, reason, placed_by)
VALUES ('a0000000-0000-0000-0000-000000000000', '{"collection_task_id": "a0000000-0000-0000-0000-0000001600d4"}', 'Litigation hold, case 2026-17',
        '11111111-0000-0000-0000-0000000016c1');

SELECT test.as_actor('thyron_worker', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', NULL);
SELECT test.fails($$SELECT intelligence.run_maintenance()$$, '42501', 'maintenance does not run in a tenant''s context');
SELECT test.as_actor('thyron_worker', NULL, NULL, NULL);
SELECT test.ok((SELECT r->>'authorisations_expired' = '1' AND r->>'observations_deleted' = '1' AND r->>'observations_held' = '1'
                  FROM intelligence.run_maintenance() r), 'the worker''s round expires, deletes and keeps what is held');
RESET ROLE;
SELECT test.ok((SELECT status = 'expired' AND expired_at IS NOT NULL FROM intelligence.legal_authorisations WHERE id = 'a0000000-0000-0000-0000-0000001600a3'),
  'the ended authorisation expired');
SELECT test.ok((SELECT status = 'paused' AND stop_reason LIKE '%W-15 expired%' FROM intelligence.collection_tasks WHERE id = 'a0000000-0000-0000-0000-0000001600d6'),
  'and the task relying on it paused');
SELECT test.ok(NOT EXISTS (SELECT 1 FROM intelligence.observations WHERE content_ref = 'obj://obs/old'), 'an observation past retention is deleted (I-013)');
SELECT test.ok(EXISTS (SELECT 1 FROM intelligence.observations WHERE content_ref = 'obj://obs/held'), 'one under a legal hold is kept');
SELECT test.ok(EXISTS (SELECT 1 FROM intelligence.observations WHERE content_ref = 'obj://obs/1'), 'one within retention is kept');
INSERT INTO compliance.retention_policies (tenant_id, data_class, retention_days, action, legal_basis, approved_by, effective_from)
VALUES ('a0000000-0000-0000-0000-000000000000', 'observations', 30, 'anonymise', 'Records schedule 4', '11111111-0000-0000-0000-0000000016c1', current_date);
SELECT test.as_actor('thyron_worker', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', NULL);
SELECT intelligence.record_observation('a0000000-0000-0000-0000-0000001600d3', 'a0000000-0000-0000-0000-0000001600b1', now() - interval '40 days', 'en',
  'obj://obs/old2', repeat('e', 64), 'Old coverage, personal', 3::smallint, true);
SELECT test.ok((SELECT retention_until = (now() - interval '40 days')::date + 30 FROM intelligence.observations WHERE content_sha256 = repeat('e', 64)),
  'the tenant''s retention policy sets how long it is kept');
SELECT test.as_actor('thyron_worker', NULL, NULL, NULL);
SELECT test.ok((SELECT r->>'observations_anonymised' = '1' FROM intelligence.run_maintenance() r), 'and whether it is deleted or anonymised');
RESET ROLE;
SELECT test.ok((SELECT content_ref = 'erased' AND summary IS NULL AND NOT contains_personal_data AND anonymised_at IS NOT NULL
                  FROM intelligence.observations WHERE content_sha256 = repeat('e', 64)), 'an anonymised observation keeps no content');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-0000000016c1');
SELECT test.succeeds($$UPDATE intelligence.legal_authorisations SET status = 'revoked', revoke_reason = 'Inquiry closed by the court'
  WHERE id = 'a0000000-0000-0000-0000-0000001600a1'$$, 'a compliance officer revokes the person-level authorisation');
SELECT test.ok((SELECT bool_and(status = 'stopped') FROM intelligence.collection_tasks WHERE authorisation_id = 'a0000000-0000-0000-0000-0000001600a1'),
  'and every task relying on it stops, the draft too');
SELECT test.as_actor('thyron_worker', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', NULL);
SELECT test.fails($$SELECT intelligence.record_observation('a0000000-0000-0000-0000-0000001600d2', 'a0000000-0000-0000-0000-0000001600b1', now(), 'en',
  'obj://obs/p6', repeat('d', 64), 'Mention', 3::smallint, false)$$, '23514', 'nothing more is collected under it');

-- ---------------------------------------------------------------- analytics reports (F-012)
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000001');
SELECT test.fails($$INSERT INTO analytics.reports (tenant_id, workspace_id, report_type, title, period_start, period_end, requested_by)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'communications_summary', 'December',
          now() - interval '30 days', now(), '11111111-0000-0000-0000-000000000001')$$,
  '42501', 'a content creator does not ask for analytics reports');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-0000000016e2');
SELECT test.fails($$INSERT INTO analytics.reports (tenant_id, workspace_id, report_type, title, period_start, period_end, requested_by)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'voter_segments', 'Undecided voters',
          now() - interval '30 days', now(), '11111111-0000-0000-0000-0000000016e2')$$,
  '23514', 'no voter or persuasion report exists (I-018)');
SELECT test.fails($$INSERT INTO analytics.reports (tenant_id, workspace_id, report_type, title, period_start, period_end, requested_by)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'communications_summary', 'Forever',
          now() - interval '3 years', now(), '11111111-0000-0000-0000-0000000016e2')$$,
  '23514', 'a report covers at most a year');
SELECT test.succeeds($$INSERT INTO analytics.reports (id, tenant_id, workspace_id, report_type, title, period_start, period_end, requested_by)
  VALUES ('a0000000-0000-0000-0000-0000001600f1', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'communications_summary',
          'December', now() - interval '30 days', now() + interval '1 day', '11111111-0000-0000-0000-000000000001')$$,
  'an analyst asks for a communications summary');
SELECT test.ok((SELECT status = 'requested' AND requested_by = '11111111-0000-0000-0000-0000000016e2' FROM analytics.reports
                 WHERE id = 'a0000000-0000-0000-0000-0000001600f1'), 'it is requested, by the analyst');
SELECT test.fails($$UPDATE analytics.reports SET status = 'ready' WHERE id = 'a0000000-0000-0000-0000-0000001600f1'$$, '42501',
  'the application cannot mark a report ready');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-0000000016e1');
INSERT INTO analytics.reports (id, tenant_id, workspace_id, report_type, title, period_start, period_end, requested_by)
VALUES ('a0000000-0000-0000-0000-0000001600f2', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'monitoring_summary',
        'Monitoring, last 30 days', now() - interval '30 days', now() + interval '1 day', '11111111-0000-0000-0000-0000000016e1');
SELECT test.as_actor('thyron_app', 'b0000000-0000-0000-0000-000000000000', 'b0000000-0000-0000-0000-00000000b001', '22222222-0000-0000-0000-000000000001');
SELECT test.ok(NOT EXISTS (SELECT 1 FROM analytics.reports), 'another tenant sees none of these reports');
SELECT test.as_actor('thyron_worker', NULL, NULL, NULL);
SELECT test.ok((SELECT report_id = 'a0000000-0000-0000-0000-0000001600f1' FROM analytics.next_report()), 'the worker takes the oldest request');
SELECT test.as_actor('thyron_worker', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', NULL);
SELECT test.fails($$SELECT analytics.build_report('a0000000-0000-0000-0000-0000001600f1')$$, '23514', 'a report is built only in its own workspace');
SELECT test.as_actor('thyron_worker', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', NULL);
SELECT test.ok(analytics.build_report('a0000000-0000-0000-0000-0000001600f1') = 'ready', 'the worker builds it');
SELECT test.ok((SELECT data ? 'publications' AND data ? 'items_by_status' AND data ? 'decisions' AND NOT data ? 'observations' AND finished_at IS NOT NULL
                  FROM analytics.reports WHERE id = 'a0000000-0000-0000-0000-0000001600f1'), 'with the communications aggregates (F-012)');
SELECT test.ok((SELECT data::text NOT LIKE '%Bridge%' AND data::text NOT LIKE '%idp|%' AND data::text NOT LIKE '%@%'
                  FROM analytics.reports WHERE id = 'a0000000-0000-0000-0000-0000001600f1'), 'and no content text or person in it');
SELECT test.fails($$SELECT analytics.build_report('a0000000-0000-0000-0000-0000001600f1')$$, '23514', 'a finished report is final');
SELECT test.as_actor('thyron_worker', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', NULL);
SELECT test.ok(analytics.build_report('a0000000-0000-0000-0000-0000001600f2') = 'ready', 'a monitoring summary is built too');
SELECT test.ok((SELECT (data->>'observations')::int >= 6 AND data->'alerts_by_severity'->>'high' = '1' AND data::text NOT LIKE '%Suspect%'
                  AND data::text NOT LIKE '%obj://%' FROM analytics.reports WHERE id = 'a0000000-0000-0000-0000-0000001600f2'),
  'counting observations and alerts, naming no subject and no observation');
SELECT test.fails($$SELECT analytics.record_metric('voter_turnout', '{}', 1, now())$$, '23514', 'only the catalogue''s metrics are recorded');
SELECT test.fails($$SELECT analytics.record_metric('reach', '{"person_id": "x"}', 1, now())$$, '23514', 'metrics are never per person');
-- In the account's own workspace (migration 0033).
SELECT test.as_actor('thyron_worker', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', NULL);
SELECT test.succeeds($$SELECT analytics.record_metric('reach', '{"account_id": "a0000000-0000-0000-0000-00000000ac01"}', 1200, now())$$,
  'the worker records an account''s reach');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-0000000016e1');
SELECT test.fails($$SELECT analytics.record_metric('reach', '{}', 1, now())$$, '42501', 'the application does not record metrics');
ROLLBACK;
