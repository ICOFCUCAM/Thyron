-- Acceptance (specification 13 section 8, M9 part 3): incidents declared and
-- changed by authority with an append-only log the database writes, review
-- before closure (I-017); the audit log read only by its readers; compliance
-- cases, data subject requests, legal holds and retention policies by the
-- compliance officer.
BEGIN;
-- Fixtures, as the superuser: two incident coordinators and an analyst in the
-- Intelligence workspace; a compliance officer and an auditor for the tenant.
INSERT INTO identity.users (id, external_identity_id, email, display_name) VALUES
  ('11111111-0000-0000-0000-000000001801', 'idp|coordinator',  'coordinator@a.test',  'Coordinator A'),
  ('11111111-0000-0000-0000-000000001802', 'idp|coordinator2', 'coordinator2@a.test', 'Coordinator B'),
  ('11111111-0000-0000-0000-000000001803', 'idp|analyst18',    'analyst18@a.test',    'Analyst B'),
  ('11111111-0000-0000-0000-000000001804', 'idp|compliance',   'compliance@a.test',   'Compliance A'),
  ('11111111-0000-0000-0000-000000001805', 'idp|auditor',      'auditor@a.test',      'Auditor A');
INSERT INTO identity.memberships (tenant_id, user_id, workspace_id, role_code) VALUES
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000001801', 'a0000000-0000-0000-0000-00000000a002', 'incident_coordinator'),
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000001802', 'a0000000-0000-0000-0000-00000000a002', 'incident_coordinator'),
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000001803', 'a0000000-0000-0000-0000-00000000a002', 'analyst'),
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000001804', NULL, 'compliance_officer'),
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000001805', NULL, 'auditor');

CREATE FUNCTION pg_temp.act(u text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  RESET ROLE;
  PERFORM test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', u::uuid);
END $$;
-- Tenant-level roles act with no workspace, in tenant scope.
CREATE FUNCTION pg_temp.act_tenant(u text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  RESET ROLE;
  PERFORM test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, u::uuid, 'tenant');
END $$;
CREATE FUNCTION pg_temp.why(r text) RETURNS void LANGUAGE sql AS $$ SELECT set_config('thyron.change_reason', r, true) $$;

-- ---------------------------------------------------------------- incidents
SELECT pg_temp.act('11111111-0000-0000-0000-000000001803');
SELECT test.fails($$INSERT INTO intelligence.incidents (tenant_id, workspace_id, incident_number, title, severity, category, commander_id)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'INC-1', 'Hijacked ministry account', 'SEV1',
          'account_compromise', '11111111-0000-0000-0000-000000001801')$$, '42501', 'only an incident coordinator declares an incident');

SELECT pg_temp.act('11111111-0000-0000-0000-000000001801');
SELECT test.fails($$INSERT INTO intelligence.incidents (tenant_id, workspace_id, incident_number, title, severity, category, commander_id)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'INC-1', 'Hijacked ministry account', 'SEV1',
          'account_compromise', '11111111-0000-0000-0000-000000001803')$$, '23514', 'the commander holds incident authority');
INSERT INTO intelligence.incidents (id, tenant_id, workspace_id, incident_number, title, severity, category, commander_id, status, review_due, declared_by)
VALUES ('a0000000-0000-0000-0000-00000018a001', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'INC-1',
        'Hijacked ministry account', 'SEV1', 'account_compromise', '11111111-0000-0000-0000-000000001801', 'closed', current_date,
        '11111111-0000-0000-0000-000000001803');
SELECT test.ok((SELECT status = 'declared' AND review_due IS NULL AND declared_by = '11111111-0000-0000-0000-000000001801'
                       AND acknowledge_by = declared_at + interval '15 minutes'
                  FROM intelligence.incidents WHERE id = 'a0000000-0000-0000-0000-00000018a001'),
  'a SEV1 is declared by its declarer, with a commander and a 15-minute acknowledgement target, whatever the request says (I-017)');
SELECT test.ok((SELECT count(*) = 1 AND bool_and(action_type = 'declared' AND actor_id = '11111111-0000-0000-0000-000000001801'
                                                  AND description LIKE 'Declared at SEV1%')
                  FROM intelligence.incident_actions WHERE incident_id = 'a0000000-0000-0000-0000-00000018a001'),
  'the declaration is the first action, written by the database');

SELECT test.fails($$INSERT INTO intelligence.incident_actions (tenant_id, workspace_id, incident_id, action_type, description, actor_id)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-00000018a001',
          'closed', 'Closed it', '11111111-0000-0000-0000-000000001801')$$, '23514', 'people do not log the platform''s actions');
SELECT set_config('thyron.incident_log', 'on', true);
SELECT test.fails($$INSERT INTO intelligence.incident_actions (tenant_id, workspace_id, incident_id, action_type, description, actor_id)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-00000018a001',
          'closed', 'Closed it', '11111111-0000-0000-0000-000000001801')$$, '23514', 'not even by setting the log''s flag themselves');
SELECT set_config('thyron.incident_log', '', true);
INSERT INTO intelligence.incident_actions (tenant_id, workspace_id, incident_id, action_type, description, actor_id)
VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-00000018a001',
        'containment', 'Account password reset, sessions revoked', '11111111-0000-0000-0000-000000001803');
SELECT test.ok((SELECT actor_id = '11111111-0000-0000-0000-000000001801' FROM intelligence.incident_actions
                 WHERE incident_id = 'a0000000-0000-0000-0000-00000018a001' AND action_type = 'containment'),
  'a logged action is the session''s actor''s');
SELECT test.fails($$UPDATE intelligence.incident_actions SET description = 'Nothing happened' WHERE incident_id = 'a0000000-0000-0000-0000-00000018a001'$$,
  '42501', 'the log is append-only');

SELECT pg_temp.act('11111111-0000-0000-0000-000000001803');
SELECT test.fails($$INSERT INTO intelligence.incident_actions (tenant_id, workspace_id, incident_id, action_type, description, actor_id)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-00000018a001',
          'note', 'An analyst note', '11111111-0000-0000-0000-000000001803')$$, '42501', 'only the commander or a coordinator logs actions');
SELECT pg_temp.why('Threat assessed');
SELECT test.fails($$UPDATE intelligence.incidents SET severity = 'SEV2' WHERE id = 'a0000000-0000-0000-0000-00000018a001'$$,
  '42501', 'only the commander or a coordinator changes an incident');

SELECT pg_temp.act('11111111-0000-0000-0000-000000001801');
SELECT pg_temp.why('');
SELECT test.fails($$UPDATE intelligence.incidents SET status = 'responding' WHERE id = 'a0000000-0000-0000-0000-00000018a001'$$,
  '23514', 'every change gives its reason');
SELECT pg_temp.why('Response team assembled');
UPDATE intelligence.incidents SET status = 'responding' WHERE id = 'a0000000-0000-0000-0000-00000018a001';
SELECT test.ok((SELECT acknowledged_at IS NOT NULL FROM intelligence.incidents WHERE id = 'a0000000-0000-0000-0000-00000018a001'),
  'leaving declared records the acknowledgement');
SELECT pg_temp.why('Handing over at shift change');
SELECT test.fails($$UPDATE intelligence.incidents SET commander_id = '11111111-0000-0000-0000-000000001803' WHERE id = 'a0000000-0000-0000-0000-00000018a001'$$,
  '23514', 'a new commander holds incident authority');
UPDATE intelligence.incidents SET commander_id = '11111111-0000-0000-0000-000000001802' WHERE id = 'a0000000-0000-0000-0000-00000018a001';
SELECT test.fails($$UPDATE intelligence.incidents SET incident_number = 'INC-9' WHERE id = 'a0000000-0000-0000-0000-00000018a001'$$,
  '42501', 'the number is not the application''s to change');
SELECT pg_temp.why('Account recovered, no posts made');
SELECT test.fails($$UPDATE intelligence.incidents SET status = 'closed' WHERE id = 'a0000000-0000-0000-0000-00000018a001'$$,
  '23514', 'an incident is resolved before it is closed');
UPDATE intelligence.incidents SET status = 'resolved' WHERE id = 'a0000000-0000-0000-0000-00000018a001';
SELECT pg_temp.why('Closing');
SELECT test.fails($$UPDATE intelligence.incidents SET status = 'closed' WHERE id = 'a0000000-0000-0000-0000-00000018a001'$$,
  '23514', 'a SEV1 is not closed without a post-incident review date (I-017)');
SELECT test.fails($$UPDATE intelligence.incidents SET status = 'closed', review_due = current_date + 30 WHERE id = 'a0000000-0000-0000-0000-00000018a001'$$,
  '23514', 'a SEV1 review is due within 5 business days');
SELECT test.fails($$UPDATE intelligence.incidents SET review_due = current_date - 1 WHERE id = 'a0000000-0000-0000-0000-00000018a001'$$,
  '23514', 'and never before the resolution');
UPDATE intelligence.incidents SET status = 'closed', review_due = security.business_days_after(current_date, 5)
 WHERE id = 'a0000000-0000-0000-0000-00000018a001';
SELECT test.ok((SELECT status = 'closed' AND closed_by = '11111111-0000-0000-0000-000000001801' AND closed_at IS NOT NULL AND resolved_at IS NOT NULL
                  FROM intelligence.incidents WHERE id = 'a0000000-0000-0000-0000-00000018a001'), 'closed with its review date');
SELECT test.ok((SELECT array_agg(action_type ORDER BY id) = '{declared,containment,status_changed,assigned,resolved,closed}'
                  FROM intelligence.incident_actions WHERE incident_id = 'a0000000-0000-0000-0000-00000018a001'),
  'every change is in the log, in order, written by the database');
SELECT test.ok((SELECT description LIKE '%Account recovered%' FROM intelligence.incident_actions
                 WHERE incident_id = 'a0000000-0000-0000-0000-00000018a001' AND action_type = 'resolved'), 'with its reason');
SELECT pg_temp.why('Reopening');
SELECT test.fails($$UPDATE intelligence.incidents SET status = 'responding' WHERE id = 'a0000000-0000-0000-0000-00000018a001'$$,
  '23514', 'a closed incident is final');
SELECT test.fails($$INSERT INTO intelligence.incident_actions (tenant_id, workspace_id, incident_id, action_type, description, actor_id)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-00000018a001',
          'note', 'Afterthought', '11111111-0000-0000-0000-000000001801')$$, '23514', 'and takes no more actions');
SELECT test.fails($$DELETE FROM intelligence.incidents WHERE id = 'a0000000-0000-0000-0000-00000018a001'$$, '42501', 'incidents are never deleted');

-- A SEV3 is closed without a review; a resolved incident can be reopened.
INSERT INTO intelligence.incidents (id, tenant_id, workspace_id, incident_number, title, severity, category, commander_id)
VALUES ('a0000000-0000-0000-0000-00000018a002', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'INC-2',
        'Parody account mistaken for official', 'SEV3', 'disinformation', '11111111-0000-0000-0000-000000001802');
SELECT pg_temp.why('Platform removed the account');
UPDATE intelligence.incidents SET status = 'resolved' WHERE id = 'a0000000-0000-0000-0000-00000018a002';
SELECT pg_temp.why('The account came back');
UPDATE intelligence.incidents SET status = 'responding' WHERE id = 'a0000000-0000-0000-0000-00000018a002';
SELECT test.ok((SELECT resolved_at IS NULL FROM intelligence.incidents WHERE id = 'a0000000-0000-0000-0000-00000018a002')
           AND EXISTS (SELECT 1 FROM intelligence.incident_actions WHERE incident_id = 'a0000000-0000-0000-0000-00000018a002' AND action_type = 'reopened'),
  'a resolved incident is reopened, and the reopening logged');
SELECT pg_temp.why('Removed again');
UPDATE intelligence.incidents SET status = 'resolved' WHERE id = 'a0000000-0000-0000-0000-00000018a002';
SELECT pg_temp.why('No further activity');
UPDATE intelligence.incidents SET status = 'closed' WHERE id = 'a0000000-0000-0000-0000-00000018a002';
SELECT test.ok((SELECT status = 'closed' FROM intelligence.incidents WHERE id = 'a0000000-0000-0000-0000-00000018a002'), 'a SEV3 closes without a review');

-- An incident is linked only to a case the declarer may read.
SELECT pg_temp.act('11111111-0000-0000-0000-000000000003');
INSERT INTO intelligence.cases (id, tenant_id, workspace_id, case_number, case_type, title, lead_investigator)
VALUES ('a0000000-0000-0000-0000-00000018ca01', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002',
        'CASE-18', 'threat_assessment', 'Threats against the ministry', '11111111-0000-0000-0000-000000000003');
SELECT pg_temp.act('11111111-0000-0000-0000-000000001801');
SELECT test.fails($$INSERT INTO intelligence.incidents (tenant_id, workspace_id, incident_number, title, severity, category, commander_id, case_id)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'INC-3', 'Threat to staff', 'SEV2',
          'threat_to_staff', '11111111-0000-0000-0000-000000001801', 'a0000000-0000-0000-0000-00000018ca01')$$,
  '42501', 'an incident is not linked to a case the declarer cannot read');

SELECT test.as_actor('thyron_worker', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', NULL);
SELECT test.fails($$INSERT INTO intelligence.incidents (tenant_id, workspace_id, incident_number, title, severity, category, commander_id)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'INC-4', 'Worker incident', 'SEV4',
          'other', '11111111-0000-0000-0000-000000001801')$$, '42501', 'the worker does not declare incidents');
RESET ROLE;
SELECT test.ok(security.business_days_after('2026-12-25', 5) = '2027-01-01' AND security.business_days_after('2026-12-21', 10) = '2027-01-04',
  'business days skip weekends');

-- ---------------------------------------------------------------- audit log
SELECT pg_temp.act('11111111-0000-0000-0000-000000001801');
INSERT INTO compliance.audit_events (tenant_id, workspace_id, actor_type, actor_id, action, object_type, object_id, outcome)
VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'user', '11111111-0000-0000-0000-000000001801',
        'intelligence.incident.declared', 'incident', 'a0000000-0000-0000-0000-00000018a001', 'success');
SELECT test.fails($$SELECT * FROM compliance.audit_events$$, '42501', 'the application does not read the audit log directly');
SELECT test.fails($$SELECT * FROM compliance.read_audit_events(NULL, NULL, NULL, NULL, NULL, NULL, NULL, 10)$$, '42501',
  'a coordinator does not read the audit log');
SELECT pg_temp.act_tenant('11111111-0000-0000-0000-000000001805');
SELECT test.ok((SELECT count(*) >= 1 AND bool_and(chain_id = 'a0000000-0000-0000-0000-000000000000')
                  FROM compliance.read_audit_events(NULL, NULL, 'intelligence.incident.*', NULL, NULL, NULL, NULL, 10)),
  'the auditor reads the tenant''s own chain, filtered by action');
SELECT test.ok((SELECT first_broken_seq IS NULL AND events >= 1 FROM compliance.verify_tenant_audit_chain()), 'and verifies it');
SELECT pg_temp.act_tenant('11111111-0000-0000-0000-000000001804');
SELECT test.ok((SELECT count(*) >= 1 FROM compliance.read_audit_events(NULL, NULL, NULL, 'incident', NULL, NULL, NULL, 10)),
  'so does the compliance officer');
RESET ROLE;
SELECT test.as_actor('thyron_app', 'b0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000001805', 'tenant');
SELECT test.fails($$SELECT * FROM compliance.read_audit_events(NULL, NULL, NULL, NULL, NULL, NULL, NULL, 10)$$, '42501',
  'an auditor of one tenant reads no other tenant''s chain');

-- ---------------------------------------------------------------- compliance cases
SELECT pg_temp.act_tenant('11111111-0000-0000-0000-000000001805');
SELECT test.fails($$INSERT INTO compliance.compliance_cases (tenant_id, case_type, subject_ref, description, owner_id)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'misuse_report', 'REP-1', 'Report of misuse', '11111111-0000-0000-0000-000000001804')$$,
  '42501', 'an auditor does not open compliance cases');
SELECT pg_temp.act_tenant('11111111-0000-0000-0000-000000001804');
SELECT test.fails($$INSERT INTO compliance.compliance_cases (tenant_id, case_type, subject_ref, description, owner_id)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'misuse_report', 'REP-1', 'Report of misuse', '11111111-0000-0000-0000-000000001805')$$,
  '23514', 'a compliance case is owned by a compliance officer');
INSERT INTO compliance.compliance_cases (id, tenant_id, case_type, subject_ref, description, owner_id, status)
VALUES ('a0000000-0000-0000-0000-00000018cc01', 'a0000000-0000-0000-0000-000000000000', 'misuse_report', 'REP-1', 'Report of misuse',
        '11111111-0000-0000-0000-000000001804', 'closed');
SELECT test.ok((SELECT status = 'open' AND opened_by = '11111111-0000-0000-0000-000000001804' FROM compliance.compliance_cases
                 WHERE id = 'a0000000-0000-0000-0000-00000018cc01'), 'a compliance case opens, recording who opened it');
SELECT test.fails($$UPDATE compliance.compliance_cases SET status = 'closed' WHERE id = 'a0000000-0000-0000-0000-00000018cc01'$$,
  '23514', 'a compliance case is closed with its outcome');
SELECT test.fails($$UPDATE compliance.compliance_cases SET subject_ref = 'REP-2' WHERE id = 'a0000000-0000-0000-0000-00000018cc01'$$,
  '42501', 'its subject is not the application''s to change');
UPDATE compliance.compliance_cases SET status = 'closed', outcome = 'No misuse found after review' WHERE id = 'a0000000-0000-0000-0000-00000018cc01';
SELECT test.fails($$UPDATE compliance.compliance_cases SET status = 'open' WHERE id = 'a0000000-0000-0000-0000-00000018cc01'$$,
  '23514', 'a closed compliance case is final');
SELECT test.fails($$DELETE FROM compliance.compliance_cases WHERE id = 'a0000000-0000-0000-0000-00000018cc01'$$, '42501', 'and never deleted');

-- ---------------------------------------------------------------- data subject requests
INSERT INTO compliance.compliance_cases (id, tenant_id, case_type, subject_ref, description, owner_id)
VALUES ('a0000000-0000-0000-0000-00000018cc02', 'a0000000-0000-0000-0000-000000000000', 'dsr', 'SUBJ-77', 'Access request by letter',
        '11111111-0000-0000-0000-000000001804');
SELECT test.fails($$INSERT INTO compliance.data_subject_requests (tenant_id, compliance_case_id, request_type, received_at, due_at)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000018cc01', 'access', now(), now() + interval '20 days')$$,
  '23514', 'a request is logged on an open case of type dsr');
SELECT test.fails($$INSERT INTO compliance.data_subject_requests (tenant_id, compliance_case_id, request_type, received_at, due_at)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000018cc02', 'access', now(), now() + interval '45 days')$$,
  '23514', 'a request is due within 30 days (NFR-PR-03)');
INSERT INTO compliance.data_subject_requests (id, tenant_id, compliance_case_id, request_type, received_at, identity_verified, status)
VALUES ('a0000000-0000-0000-0000-00000018d501', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000018cc02', 'access',
        now() - interval '2 days', true, 'completed');
SELECT test.ok((SELECT status = 'received' AND NOT identity_verified AND due_at = received_at + interval '30 days'
                  FROM compliance.data_subject_requests WHERE id = 'a0000000-0000-0000-0000-00000018d501'),
  'a request is received unverified and due in 30 days, whatever the request says');
SELECT test.fails($$INSERT INTO compliance.data_subject_requests (tenant_id, compliance_case_id, request_type, received_at)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000018cc02', 'erasure', now())$$,
  '23505', 'one request per case');
UPDATE compliance.data_subject_requests SET status = 'verifying' WHERE id = 'a0000000-0000-0000-0000-00000018d501';
SELECT test.fails($$UPDATE compliance.data_subject_requests SET status = 'in_progress' WHERE id = 'a0000000-0000-0000-0000-00000018d501'$$,
  '23514', 'a request is worked on only once identity is verified');
UPDATE compliance.data_subject_requests SET identity_verified = true WHERE id = 'a0000000-0000-0000-0000-00000018d501';
SELECT test.ok((SELECT verified_by = '11111111-0000-0000-0000-000000001804' AND verified_at IS NOT NULL
                  FROM compliance.data_subject_requests WHERE id = 'a0000000-0000-0000-0000-00000018d501'), 'the verifier is recorded');
UPDATE compliance.data_subject_requests SET status = 'in_progress' WHERE id = 'a0000000-0000-0000-0000-00000018d501';
SELECT test.fails($$UPDATE compliance.data_subject_requests SET due_at = due_at + interval '10 days' WHERE id = 'a0000000-0000-0000-0000-00000018d501'$$,
  '23514', 'the due date moves only by a formal extension');
SELECT test.fails($$UPDATE compliance.data_subject_requests SET status = 'extended', due_at = received_at + interval '100 days',
  extension_reason = 'Complex request across systems' WHERE id = 'a0000000-0000-0000-0000-00000018d501'$$,
  '23514', 'an extension reaches at most 90 days');
SELECT test.fails($$UPDATE compliance.data_subject_requests SET status = 'extended', due_at = received_at + interval '60 days'
  WHERE id = 'a0000000-0000-0000-0000-00000018d501'$$, '23514', 'an extension gives its reason');
UPDATE compliance.data_subject_requests SET status = 'extended', due_at = received_at + interval '60 days', extension_reason = 'Complex request across systems'
 WHERE id = 'a0000000-0000-0000-0000-00000018d501';
SELECT test.fails($$UPDATE compliance.compliance_cases SET status = 'closed', outcome = 'Answered' WHERE id = 'a0000000-0000-0000-0000-00000018cc02'$$,
  '23514', 'the case is not closed while its request is open');
SELECT test.fails($$UPDATE compliance.data_subject_requests SET status = 'completed' WHERE id = 'a0000000-0000-0000-0000-00000018d501'$$,
  '23514', 'a completed request records its response');
UPDATE compliance.data_subject_requests SET status = 'completed', response_ref = 'records://dsr/77/response' WHERE id = 'a0000000-0000-0000-0000-00000018d501';
SELECT test.ok((SELECT completed_by = '11111111-0000-0000-0000-000000001804' AND completed_at IS NOT NULL
                  FROM compliance.data_subject_requests WHERE id = 'a0000000-0000-0000-0000-00000018d501'), 'completed by the officer');
SELECT test.fails($$UPDATE compliance.data_subject_requests SET status = 'refused', refusal_reason = 'Changed my mind' WHERE id = 'a0000000-0000-0000-0000-00000018d501'$$,
  '23514', 'a completed request is final');
UPDATE compliance.compliance_cases SET status = 'closed', outcome = 'Access given in full' WHERE id = 'a0000000-0000-0000-0000-00000018cc02';
SELECT test.ok((SELECT status = 'closed' FROM compliance.compliance_cases WHERE id = 'a0000000-0000-0000-0000-00000018cc02'),
  'then its case closes');

-- ---------------------------------------------------------------- legal holds
SELECT test.fails($$INSERT INTO compliance.legal_holds (tenant_id, scope, reason, placed_by)
  VALUES ('a0000000-0000-0000-0000-000000000000', '{"everything": true}', 'Litigation pending', '11111111-0000-0000-0000-000000001804')$$,
  '23514', 'a hold''s scope uses the known keys');
SELECT test.fails($$INSERT INTO compliance.legal_holds (tenant_id, scope, reason, placed_by)
  VALUES ('a0000000-0000-0000-0000-000000000000', '{"case_id": "a0000000-0000-0000-0000-0000000fffff"}', 'Litigation pending',
          '11111111-0000-0000-0000-000000001804')$$, '23514', 'and names what exists in the tenant');
SELECT test.fails($$INSERT INTO compliance.legal_holds (tenant_id, scope, reason, placed_by)
  VALUES ('a0000000-0000-0000-0000-000000000000', '{"workspace_id": "b0000000-0000-0000-0000-00000000b001"}', 'Litigation pending',
          '11111111-0000-0000-0000-000000001804')$$, '23514', 'never another tenant''s');
SELECT test.ok(current_setting('app.tenant_id') = 'a0000000-0000-0000-0000-000000000000' AND current_setting('app.scope') = 'tenant',
  'the scope check leaves the caller''s context as it was');
INSERT INTO compliance.legal_holds (id, tenant_id, scope, reason, placed_by)
VALUES ('a0000000-0000-0000-0000-00000018b001', 'a0000000-0000-0000-0000-000000000000', '{"case_id": "a0000000-0000-0000-0000-00000018ca01"}',
        'Litigation pending', '11111111-0000-0000-0000-000000001801');
SELECT test.ok((SELECT placed_by = '11111111-0000-0000-0000-000000001804' FROM compliance.legal_holds WHERE id = 'a0000000-0000-0000-0000-00000018b001'),
  'a hold is placed by the session''s compliance officer, even on a case they cannot read');
SELECT test.fails($$UPDATE compliance.legal_holds SET released_at = now() WHERE id = 'a0000000-0000-0000-0000-00000018b001'$$,
  '23514', 'a hold is released with a reason');
UPDATE compliance.legal_holds SET released_at = now(), release_reason = 'Proceedings concluded' WHERE id = 'a0000000-0000-0000-0000-00000018b001';
SELECT test.ok((SELECT released_by = '11111111-0000-0000-0000-000000001804' FROM compliance.legal_holds WHERE id = 'a0000000-0000-0000-0000-00000018b001'),
  'and the releaser recorded');
SELECT test.fails($$UPDATE compliance.legal_holds SET released_at = now(), release_reason = 'Again' WHERE id = 'a0000000-0000-0000-0000-00000018b001'$$,
  '23514', 'a released hold is final');
SELECT test.fails($$DELETE FROM compliance.legal_holds WHERE id = 'a0000000-0000-0000-0000-00000018b001'$$, '42501', 'holds are never deleted');
SELECT pg_temp.act_tenant('11111111-0000-0000-0000-000000001805');
SELECT test.fails($$INSERT INTO compliance.legal_holds (tenant_id, scope, reason, placed_by)
  VALUES ('a0000000-0000-0000-0000-000000000000', '{"workspace_id": "a0000000-0000-0000-0000-00000000a002"}', 'Audit hold',
          '11111111-0000-0000-0000-000000001805')$$, '42501', 'an auditor does not place holds');

-- ---------------------------------------------------------------- retention policies
SELECT test.fails($$INSERT INTO compliance.retention_policies (tenant_id, data_class, retention_days, action, legal_basis, approved_by, effective_from)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'observations', 60, 'delete', 'Records schedule 4', '11111111-0000-0000-0000-000000001805', current_date)$$,
  '42501', 'an auditor does not approve retention policies');
SELECT pg_temp.act_tenant('11111111-0000-0000-0000-000000001804');
SELECT test.fails($$INSERT INTO compliance.retention_policies (tenant_id, data_class, retention_days, action, legal_basis, approved_by, effective_from)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'observations', 60, 'delete', 'Records schedule 4', '11111111-0000-0000-0000-000000001804', current_date - 1)$$,
  '23514', 'a retention policy is never retroactive');
SELECT test.fails($$INSERT INTO compliance.retention_policies (tenant_id, data_class, retention_days, action, legal_basis, approved_by, effective_from)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'everything', 60, 'delete', 'Records schedule 4', '11111111-0000-0000-0000-000000001804', current_date)$$,
  '23514', 'and covers a known class of data');
INSERT INTO compliance.retention_policies (id, tenant_id, data_class, retention_days, action, legal_basis, approved_by, effective_from)
VALUES ('a0000000-0000-0000-0000-00000018e001', 'a0000000-0000-0000-0000-000000000000', 'observations', 60, 'anonymise', 'Records schedule 4',
        '11111111-0000-0000-0000-000000001805', current_date + 1);
SELECT test.ok((SELECT approved_by = '11111111-0000-0000-0000-000000001804' FROM compliance.retention_policies WHERE id = 'a0000000-0000-0000-0000-00000018e001'),
  'a policy is approved by the session''s compliance officer');
SELECT test.fails($$UPDATE compliance.retention_policies SET retention_days = 10 WHERE id = 'a0000000-0000-0000-0000-00000018e001'$$,
  '42501', 'a policy never changes: a later one supersedes it');
RESET ROLE;
SELECT test.fails($$UPDATE compliance.retention_policies SET retention_days = 10 WHERE id = 'a0000000-0000-0000-0000-00000018e001'$$,
  '42501', 'not even for the superuser');
ROLLBACK;
