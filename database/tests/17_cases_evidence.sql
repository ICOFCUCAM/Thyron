-- Acceptance (specification 13 section 8, M9 part 2): case authority,
-- need-to-know grants and their levels, two-person release of findings,
-- evidence registration and custody by authority, legal holds, integrity
-- incidents, court exports and suspension of cases when their authorisation
-- ends.
BEGIN;
-- Fixtures, as the superuser: a second investigator and an analyst in the
-- Intelligence workspace, an active and a pending authorisation.
INSERT INTO identity.users (id, external_identity_id, email, display_name) VALUES
  ('11111111-0000-0000-0000-000000000005', 'idp|investigator2', 'investigator2@a.test', 'Investigator Two'),
  ('11111111-0000-0000-0000-000000000006', 'idp|analyst',       'analyst@a.test',       'Analyst A');
INSERT INTO identity.memberships (tenant_id, user_id, workspace_id, role_code) VALUES
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000000005', 'a0000000-0000-0000-0000-00000000a002', 'case_investigator'),
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000000006', 'a0000000-0000-0000-0000-00000000a002', 'analyst');
INSERT INTO intelligence.legal_authorisations (id, tenant_id, workspace_id, reference, legal_basis, issuing_authority, purpose,
  permitted_modules, permits_individuals, subject_scope, valid_from, valid_until, status, recorded_by, verified_by, verified_at, document_ref)
VALUES
  ('a0000000-0000-0000-0000-0000000f0101', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002',
   'WARRANT-17', 'Statute 12 s.4', 'High Court', 'Investigate threats to staff', '{crime_intel,evidence}', true,
   'Named suspects in case 2026-40', current_date - 1, current_date + 90, 'active',
   '11111111-0000-0000-0000-000000000003', '11111111-0000-0000-0000-000000000004', now(), 'vault://docs/warrant-17'),
  ('a0000000-0000-0000-0000-0000000f0102', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002',
   'WARRANT-18', 'Statute 12 s.4', 'High Court', 'Investigate fraud', '{crime_intel}', false,
   'Public posts', current_date - 1, current_date + 90, 'pending',
   '11111111-0000-0000-0000-000000000003', NULL, NULL, 'vault://docs/warrant-18'),
  ('a0000000-0000-0000-0000-0000000f0103', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002',
   'WARRANT-19', 'Statute 12 s.4', 'High Court', 'Investigate extortion', '{crime_intel}', true,
   'Named suspects in case 2026-41', current_date - 1, current_date + 90, 'active',
   '11111111-0000-0000-0000-000000000003', '11111111-0000-0000-0000-000000000004', now(), 'vault://docs/warrant-19');

CREATE FUNCTION pg_temp.act(u text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  RESET ROLE;
  PERFORM test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', u::uuid);
END $$;

-- ---------------------------------------------------------------- cases
SELECT pg_temp.act('11111111-0000-0000-0000-000000000006');
SELECT test.fails($$INSERT INTO intelligence.cases (tenant_id, workspace_id, case_number, case_type, title, lead_investigator)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '2026-39', 'disinformation', 'Flood rumours',
          '11111111-0000-0000-0000-000000000006')$$,
  '42501', 'an analyst cannot open a case');
SELECT pg_temp.act('11111111-0000-0000-0000-000000000003');
SELECT test.fails($$INSERT INTO intelligence.cases (tenant_id, workspace_id, case_number, case_type, title, lead_investigator)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '2026-39', 'crime_intelligence', 'No warrant',
          '11111111-0000-0000-0000-000000000003')$$,
  '23514', 'a crime-intelligence case without an authorisation is refused (I-007)');
SELECT test.fails($$INSERT INTO intelligence.cases (tenant_id, workspace_id, case_number, case_type, title, authorisation_id, lead_investigator)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '2026-39', 'crime_intelligence', 'Unverified warrant',
          'a0000000-0000-0000-0000-0000000f0102', '11111111-0000-0000-0000-000000000003')$$,
  '42501', 'a case under an unverified authorisation is refused');
SELECT test.succeeds($$INSERT INTO intelligence.cases (id, tenant_id, workspace_id, case_number, case_type, title, authorisation_id, lead_investigator, status)
  VALUES ('a0000000-0000-0000-0000-0000000ca540', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '2026-40',
          'crime_intelligence', 'Threats to staff', 'a0000000-0000-0000-0000-0000000f0101', '11111111-0000-0000-0000-000000000005', 'closed')$$,
  'an investigator opens a case under an active authorisation');
SELECT test.ok((SELECT lead_investigator = '11111111-0000-0000-0000-000000000003' AND status = 'open' AND created_by = lead_investigator
                  FROM intelligence.cases WHERE id = 'a0000000-0000-0000-0000-0000000ca540'),
               'the opener is the lead and the case opens, whatever the request said');
INSERT INTO intelligence.cases (id, tenant_id, workspace_id, case_number, case_type, title, authorisation_id, lead_investigator)
VALUES ('a0000000-0000-0000-0000-0000000ca541', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '2026-41',
        'crime_intelligence', 'Extortion', 'a0000000-0000-0000-0000-0000000f0103', '11111111-0000-0000-0000-000000000003');
SELECT test.fails($$UPDATE intelligence.cases SET case_number = '2026-99' WHERE id = 'a0000000-0000-0000-0000-0000000ca540'$$,
  '42501', 'the application cannot change a case number');
SELECT test.fails($$DELETE FROM intelligence.cases WHERE id = 'a0000000-0000-0000-0000-0000000ca540'$$,
  '42501', 'cases are never deleted');
SELECT test.fails($$UPDATE intelligence.cases SET status = 'suspended' WHERE id = 'a0000000-0000-0000-0000-0000000ca540'$$,
  '23514', 'suspending a case needs a reason');

SELECT pg_temp.act('11111111-0000-0000-0000-000000000005');
SELECT test.ok((SELECT count(*) FROM intelligence.cases) = 0, 'another investigator without a grant sees no case (I-009)');

-- ---------------------------------------------------------------- grants
SELECT pg_temp.act('11111111-0000-0000-0000-000000000003');
SELECT test.fails($$INSERT INTO intelligence.case_access_grants (tenant_id, workspace_id, case_id, user_id, access_level, granted_by, reason)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-0000000ca540',
          '11111111-0000-0000-0000-000000000003', 'manage', '11111111-0000-0000-0000-000000000003', 'Lead wants a grant')$$,
  '42501', 'nobody grants access to themselves');
SELECT test.fails($$INSERT INTO intelligence.case_access_grants (tenant_id, workspace_id, case_id, user_id, access_level, granted_by, reason)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-0000000ca540',
          '11111111-0000-0000-0000-000000000001', 'read', '11111111-0000-0000-0000-000000000003', 'Communications needs it')$$,
  '23514', 'access is granted only to members of the case''s workspace');
SELECT test.fails($$INSERT INTO intelligence.case_access_grants (tenant_id, workspace_id, case_id, user_id, access_level, granted_by)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-0000000ca540',
          '11111111-0000-0000-0000-000000000005', 'contribute', '11111111-0000-0000-0000-000000000003')$$,
  '23514', 'a grant states why the person needs to know');
INSERT INTO intelligence.case_access_grants (id, tenant_id, workspace_id, case_id, user_id, access_level, granted_by, reason) VALUES
  ('a0000000-0000-0000-0000-00000000a501', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002',
   'a0000000-0000-0000-0000-0000000ca540', '11111111-0000-0000-0000-000000000005', 'contribute', '11111111-0000-0000-0000-000000000006', 'Second reviewer for findings'),
  ('a0000000-0000-0000-0000-00000000a502', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002',
   'a0000000-0000-0000-0000-0000000ca540', '11111111-0000-0000-0000-000000000006', 'read', '11111111-0000-0000-0000-000000000003', 'Briefing the analyst'),
  ('a0000000-0000-0000-0000-00000000a503', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002',
   'a0000000-0000-0000-0000-0000000ca540', '11111111-0000-0000-0000-000000000004', 'contribute', '11111111-0000-0000-0000-000000000003', 'Evidence custody');
SELECT test.ok((SELECT bool_and(granted_by = '11111111-0000-0000-0000-000000000003') FROM intelligence.case_access_grants
                 WHERE case_id = 'a0000000-0000-0000-0000-0000000ca540'), 'the grantor is the session''s actor');
SELECT test.fails($$UPDATE intelligence.case_access_grants SET access_level = 'manage' WHERE id = 'a0000000-0000-0000-0000-00000000a502'$$,
  '42501', 'a grant''s level never changes');
SELECT test.fails($$UPDATE intelligence.case_access_grants SET revoked_at = now() WHERE id = 'a0000000-0000-0000-0000-00000000a502'$$,
  '23514', 'a grant is revoked only with a reason');

SELECT pg_temp.act('11111111-0000-0000-0000-000000000005');
SELECT test.ok((SELECT count(*) FROM intelligence.cases) = 1, 'a granted investigator sees the case');
SELECT test.ok((SELECT count(*) FROM intelligence.case_access_grants) = 3, 'and who else has access');
SELECT test.fails($$INSERT INTO intelligence.case_access_grants (tenant_id, workspace_id, case_id, user_id, access_level, granted_by, reason)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-0000000ca540',
          '11111111-0000-0000-0000-000000000006', 'manage', '11111111-0000-0000-0000-000000000005', 'Raising the analyst')$$,
  '42501', 'a contributor cannot grant access');
SELECT test.fails($$UPDATE intelligence.cases SET status = 'closed', status_reason = 'Done here' WHERE id = 'a0000000-0000-0000-0000-0000000ca540'$$,
  '42501', 'a contributor cannot close the case');

-- ---------------------------------------------------------------- findings
SELECT pg_temp.act('11111111-0000-0000-0000-000000000003');
SELECT test.fails($$INSERT INTO intelligence.findings (tenant_id, workspace_id, case_id, statement, confidence, status, created_by)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-0000000ca540',
          'Already released?', 'high', 'released', '11111111-0000-0000-0000-000000000003')$$,
  '23514', 'a finding cannot start released');
INSERT INTO intelligence.findings (id, tenant_id, workspace_id, case_id, statement, confidence, created_by) VALUES
  ('a0000000-0000-0000-0000-0000000f1701', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002',
   'a0000000-0000-0000-0000-0000000ca540', 'Two accounts post the threats from one device.', 'moderate', '11111111-0000-0000-0000-000000000005');
INSERT INTO intelligence.findings (id, tenant_id, workspace_id, case_id, statement, confidence, status, created_by) VALUES
  ('a0000000-0000-0000-0000-0000000f1702', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002',
   'a0000000-0000-0000-0000-0000000ca540', 'The threats began after the budget speech.', 'low', 'draft', '11111111-0000-0000-0000-000000000003');
SELECT test.ok((SELECT created_by = '11111111-0000-0000-0000-000000000003' AND status = 'pending_review' AND submitted_at IS NOT NULL
                  FROM intelligence.findings WHERE id = 'a0000000-0000-0000-0000-0000000f1701'),
               'the author is the session''s actor and the finding waits for review');
SELECT test.fails($$UPDATE intelligence.findings SET status = 'released' WHERE id = 'a0000000-0000-0000-0000-0000000f1701'$$,
  '42501', 'the author cannot release a consequential finding (I-008)');
SELECT test.succeeds($$UPDATE intelligence.findings SET statement = 'The threats began the day after the budget speech.' WHERE id = 'a0000000-0000-0000-0000-0000000f1702'$$,
  'the author edits a draft');

SELECT pg_temp.act('11111111-0000-0000-0000-000000000006');
SELECT test.ok((SELECT count(*) FROM intelligence.findings) = 2, 'a reader sees the case''s findings');
SELECT test.fails($$UPDATE intelligence.findings SET status = 'released' WHERE id = 'a0000000-0000-0000-0000-0000000f1701'$$,
  '42501', 'a reader cannot release a finding');
SELECT test.fails($$INSERT INTO intelligence.findings (tenant_id, workspace_id, case_id, statement, confidence, created_by)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-0000000ca540',
          'An analyst''s finding.', 'low', '11111111-0000-0000-0000-000000000006')$$,
  '42501', 'a reader cannot write findings');

SELECT pg_temp.act('11111111-0000-0000-0000-000000000005');
SELECT test.fails($$UPDATE intelligence.findings SET statement = 'Rewritten by someone else.' WHERE id = 'a0000000-0000-0000-0000-0000000f1702'$$,
  '42501', 'only the author edits a draft');
SELECT test.fails($$UPDATE intelligence.findings SET status = 'pending_review' WHERE id = 'a0000000-0000-0000-0000-0000000f1702'$$,
  '42501', 'only the author submits a draft');
SELECT test.fails($$UPDATE intelligence.findings SET status = 'released' WHERE id = 'a0000000-0000-0000-0000-0000000f1702'$$,
  '23514', 'a draft is not released before it is submitted');
SELECT test.succeeds($$UPDATE intelligence.findings SET status = 'released' WHERE id = 'a0000000-0000-0000-0000-0000000f1701'$$,
  'a second person with case access releases the finding (I-012)');
SELECT test.ok((SELECT reviewed_by = '11111111-0000-0000-0000-000000000005' AND reviewed_at IS NOT NULL
                  FROM intelligence.findings WHERE id = 'a0000000-0000-0000-0000-0000000f1701'), 'the reviewer is recorded');
SELECT test.fails($$UPDATE intelligence.findings SET statement = 'Edited after release.' WHERE id = 'a0000000-0000-0000-0000-0000000f1701'$$,
  '23514', 'a released finding is never edited');
SELECT test.fails($$UPDATE intelligence.findings SET status = 'withdrawn' WHERE id = 'a0000000-0000-0000-0000-0000000f1701'$$,
  '23514', 'withdrawing a finding needs a reason');
SELECT test.succeeds($$UPDATE intelligence.findings SET status = 'withdrawn', withdraw_reason = 'The device link was a shared hotspot.'
  WHERE id = 'a0000000-0000-0000-0000-0000000f1701'$$, 'a finding is withdrawn with a reason');
SELECT test.fails($$UPDATE intelligence.findings SET status = 'released' WHERE id = 'a0000000-0000-0000-0000-0000000f1701'$$,
  '23514', 'a withdrawn finding stays withdrawn');
SELECT test.fails($$DELETE FROM intelligence.findings WHERE id = 'a0000000-0000-0000-0000-0000000f1701'$$,
  '42501', 'findings are never deleted');

-- ---------------------------------------------------------------- evidence
SELECT pg_temp.act('11111111-0000-0000-0000-000000000003');
SELECT test.fails($$INSERT INTO intelligence.evidence_items (tenant_id, workspace_id, case_id, evidence_number, description, storage_ref,
  sha256, size_bytes, acquired_at, acquired_by, acquisition_method)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-0000000ca540', 'EV-40-1',
          'Screenshot', 'worm://evidence/ev-40-1', encode(digest('ev 40 1', 'sha256'), 'hex'), 7, now(), '11111111-0000-0000-0000-000000000003', 'platform export')$$,
  '42501', 'an investigator does not register evidence; the custodian does');
SELECT pg_temp.act('11111111-0000-0000-0000-000000000004');
SELECT test.succeeds($$INSERT INTO intelligence.evidence_items (id, tenant_id, workspace_id, case_id, evidence_number, description, storage_ref,
  sha256, size_bytes, acquired_at, acquired_by, acquisition_method)
  VALUES ('a0000000-0000-0000-0000-0000000e4001', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002',
          'a0000000-0000-0000-0000-0000000ca540', 'EV-40-1', 'Screenshot of the threat', 'worm://evidence/ev-40-1',
          encode(digest('ev 40 1', 'sha256'), 'hex'), 7, now() - interval '1 hour', '11111111-0000-0000-0000-000000000003', 'platform export')$$,
  'the custodian with case access registers evidence');
SELECT test.ok((SELECT action = 'registered' AND seq = 1 AND actor_id = '11111111-0000-0000-0000-000000000004'
                  FROM intelligence.custody_events WHERE evidence_id = 'a0000000-0000-0000-0000-0000000e4001'),
               'registration is the item''s first custody event, by the custodian');
SELECT test.fails($$INSERT INTO intelligence.evidence_items (tenant_id, workspace_id, case_id, evidence_number, description, storage_ref,
  sha256, size_bytes, acquired_at, acquired_by, acquisition_method)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-0000000ca540', 'EV-40-2',
          'From the future', 'worm://evidence/ev-40-2', encode(digest('ev 40 2', 'sha256'), 'hex'), 7, now() + interval '1 day',
          '11111111-0000-0000-0000-000000000003', 'platform export')$$,
  '23514', 'evidence cannot be acquired in the future');
SELECT test.fails($$INSERT INTO intelligence.custody_events (tenant_id, workspace_id, evidence_id, action, actor_id, observed_sha256, reason, seq, prev_hash, row_hash)
  SELECT tenant_id, workspace_id, id, 'registered', '11111111-0000-0000-0000-000000000004', sha256, 'Again', 0, '', ''
    FROM intelligence.evidence_items WHERE id = 'a0000000-0000-0000-0000-0000000e4001'$$,
  '23514', 'registration is not recorded twice');
SELECT test.succeeds($$INSERT INTO intelligence.custody_events (tenant_id, workspace_id, evidence_id, action, actor_id, observed_sha256, reason, seq, prev_hash, row_hash)
  SELECT tenant_id, workspace_id, id, 'copied', '11111111-0000-0000-0000-000000000003', sha256, 'Working copy for analysis', 0, '', ''
    FROM intelligence.evidence_items WHERE id = 'a0000000-0000-0000-0000-0000000e4001'$$,
  'the custodian records a copy');
SELECT test.ok((SELECT actor_id = '11111111-0000-0000-0000-000000000004' FROM intelligence.custody_events
                 WHERE evidence_id = 'a0000000-0000-0000-0000-0000000e4001' AND seq = 2), 'the custody actor is the session''s, not the request''s');
SELECT test.fails($$INSERT INTO intelligence.custody_events (tenant_id, workspace_id, evidence_id, action, actor_id, to_custodian, observed_sha256, reason, seq, prev_hash, row_hash)
  SELECT tenant_id, workspace_id, id, 'transferred', '11111111-0000-0000-0000-000000000004', '22222222-0000-0000-0000-000000000001', sha256, 'To B', 0, '', ''
    FROM intelligence.evidence_items WHERE id = 'a0000000-0000-0000-0000-0000000e4001'$$,
  '23514', 'a transfer goes only to a custodian of the workspace');

SELECT pg_temp.act('11111111-0000-0000-0000-000000000006');
SELECT test.succeeds($$INSERT INTO intelligence.custody_events (tenant_id, workspace_id, evidence_id, action, actor_id, observed_sha256, reason, seq, prev_hash, row_hash)
  SELECT tenant_id, workspace_id, id, 'accessed', '11111111-0000-0000-0000-000000000006', sha256, 'Read for the briefing', 0, '', ''
    FROM intelligence.evidence_items WHERE id = 'a0000000-0000-0000-0000-0000000e4001'$$,
  'a reader records their own access');
SELECT test.fails($$INSERT INTO intelligence.custody_events (tenant_id, workspace_id, evidence_id, action, actor_id, observed_sha256, reason, seq, prev_hash, row_hash)
  SELECT tenant_id, workspace_id, id, 'sealed', '11111111-0000-0000-0000-000000000006', sha256, 'Sealing', 0, '', ''
    FROM intelligence.evidence_items WHERE id = 'a0000000-0000-0000-0000-0000000e4001'$$,
  '42501', 'only the custodian seals evidence');

SELECT pg_temp.act('11111111-0000-0000-0000-000000000004');
INSERT INTO intelligence.custody_events (tenant_id, workspace_id, evidence_id, action, actor_id, observed_sha256, reason, seq, prev_hash, row_hash)
SELECT tenant_id, workspace_id, id, 'sealed', '11111111-0000-0000-0000-000000000004', sha256, 'Sealed for proceedings', 0, '', ''
  FROM intelligence.evidence_items WHERE id = 'a0000000-0000-0000-0000-0000000e4001';
SELECT test.fails($$INSERT INTO intelligence.custody_events (tenant_id, workspace_id, evidence_id, action, actor_id, observed_sha256, reason, seq, prev_hash, row_hash)
  SELECT tenant_id, workspace_id, id, 'analysed', '11111111-0000-0000-0000-000000000004', sha256, 'More analysis', 0, '', ''
    FROM intelligence.evidence_items WHERE id = 'a0000000-0000-0000-0000-0000000e4001'$$,
  '23514', 'a sealed item is not analysed');

-- Integrity failure: the event is refused and an incident is declared (I-010).
SELECT test.fails($$INSERT INTO intelligence.custody_events (tenant_id, workspace_id, evidence_id, action, actor_id, observed_sha256, reason, seq, prev_hash, row_hash)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-0000000e4001',
          'accessed', '11111111-0000-0000-0000-000000000004', repeat('a', 64), 'Opened the copy', 0, '', '')$$,
  '22000', 'a custody event with a different hash is refused');
SELECT test.fails($$SELECT intelligence.declare_integrity_failure('a0000000-0000-0000-0000-0000000e4001', encode(digest('ev 40 1', 'sha256'), 'hex'))$$,
  '23514', 'no incident is declared when the hash matches');
SELECT test.ok(intelligence.declare_integrity_failure('a0000000-0000-0000-0000-0000000e4001', repeat('a', 64)) IS NOT NULL,
               'an integrity failure is declared');
RESET ROLE;
SELECT test.ok((SELECT severity = 'SEV2' AND category = 'data_breach' AND commander_id = '11111111-0000-0000-0000-000000000003'
                       AND case_id = 'a0000000-0000-0000-0000-0000000ca540'
                  FROM intelligence.incidents WHERE title LIKE 'Evidence integrity failure: EV-40-1'),
               'as a SEV2 incident on the case, commanded by its lead');
SELECT test.ok((SELECT count(*) FROM intelligence.incident_actions a JOIN intelligence.incidents i ON i.id = a.incident_id
                 WHERE i.title LIKE 'Evidence integrity failure: EV-40-1' AND a.action_type = 'declared' AND a.description LIKE '%' || repeat('a', 64) || '%') = 1,
               'with the observed and registered hashes in its first action');

-- Legal hold: disposal is refused while the case is held.
INSERT INTO compliance.legal_holds (id, tenant_id, scope, reason, placed_by)
VALUES ('a0000000-0000-0000-0000-0000000b0017', 'a0000000-0000-0000-0000-000000000000',
        '{"case_id": "a0000000-0000-0000-0000-0000000ca540"}', 'Proceedings pending', '11111111-0000-0000-0000-000000000003');
SELECT pg_temp.act('11111111-0000-0000-0000-000000000004');
SELECT test.fails($$INSERT INTO intelligence.custody_events (tenant_id, workspace_id, evidence_id, action, actor_id, observed_sha256, reason, seq, prev_hash, row_hash)
  SELECT tenant_id, workspace_id, id, 'disposed', '11111111-0000-0000-0000-000000000004', sha256, 'Retention ended', 0, '', ''
    FROM intelligence.evidence_items WHERE id = 'a0000000-0000-0000-0000-0000000e4001'$$,
  '23514', 'evidence under a legal hold is not disposed');

-- ---------------------------------------------------------------- court export
SELECT pg_temp.act('11111111-0000-0000-0000-000000000003');
SELECT test.fails($$INSERT INTO intelligence.case_exports (tenant_id, workspace_id, case_id, purpose, manifest_sha256, item_count, bundle, exported_by)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-0000000ca540',
          'Disclosure to the prosecutor', repeat('b', 64), 1, '{}', '11111111-0000-0000-0000-000000000003')$$,
  '42501', 'an investigator does not export evidence; the custodian does');
SELECT pg_temp.act('11111111-0000-0000-0000-000000000004');
SELECT test.fails($$INSERT INTO intelligence.case_exports (tenant_id, workspace_id, case_id, purpose, manifest_sha256, item_count, bundle, exported_by)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-0000000ca540',
          'Disclosure to the prosecutor', repeat('b', 64), 0, '{}', '11111111-0000-0000-0000-000000000004')$$,
  '23514', 'a package holds every evidence item of the case');
SELECT test.succeeds($$INSERT INTO intelligence.case_exports (id, tenant_id, workspace_id, case_id, purpose, manifest_sha256, item_count, bundle, exported_by)
  VALUES ('a0000000-0000-0000-0000-0000000e0f01', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002',
          'a0000000-0000-0000-0000-0000000ca540', 'Disclosure to the prosecutor', repeat('b', 64), 1, '{}', '11111111-0000-0000-0000-000000000003')$$,
  'the custodian records an export whose chains verify');
SELECT test.ok((SELECT exported_by = '11111111-0000-0000-0000-000000000004' FROM intelligence.case_exports), 'the exporter is the session''s actor');
SELECT test.fails($$UPDATE intelligence.case_exports SET purpose = 'Changed'$$, '42501', 'exports are never changed');
SELECT pg_temp.act('11111111-0000-0000-0000-000000000001');
SELECT test.ok((SELECT count(*) FROM intelligence.case_exports) = 0, 'a user outside the case sees no export');
RESET ROLE;
ALTER TABLE intelligence.custody_events DISABLE TRIGGER custody_events_append_only;
UPDATE intelligence.custody_events SET reason = 'rewritten' WHERE evidence_id = 'a0000000-0000-0000-0000-0000000e4001' AND seq = 2;
ALTER TABLE intelligence.custody_events ENABLE TRIGGER custody_events_append_only;
SELECT pg_temp.act('11111111-0000-0000-0000-000000000004');
SELECT test.fails($$INSERT INTO intelligence.case_exports (tenant_id, workspace_id, case_id, purpose, manifest_sha256, item_count, bundle, exported_by)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-0000000ca540',
          'Second disclosure', repeat('c', 64), 1, '{}', '11111111-0000-0000-0000-000000000004')$$,
  '23514', 'an export is refused when a custody chain is broken');

-- ---------------------------------------------------------------- revocation and lifecycle
SELECT pg_temp.act('11111111-0000-0000-0000-000000000003');
SELECT test.succeeds($$UPDATE intelligence.case_access_grants SET revoked_at = now(), revoke_reason = 'Briefing finished'
  WHERE id = 'a0000000-0000-0000-0000-00000000a502'$$, 'the lead revokes a grant with a reason');
SELECT pg_temp.act('11111111-0000-0000-0000-000000000006');
SELECT test.ok((SELECT count(*) FROM intelligence.cases) = 0, 'a revoked grant hides the case again');
SELECT test.ok((SELECT count(*) FROM intelligence.custody_events) = 0, 'and its custody log');
SELECT pg_temp.act('11111111-0000-0000-0000-000000000003');
SELECT test.fails($$UPDATE intelligence.case_access_grants SET revoked_at = now(), revoke_reason = 'Again and again'
  WHERE id = 'a0000000-0000-0000-0000-00000000a502'$$, '23514', 'a revoked grant is final');
SELECT test.succeeds($$INSERT INTO intelligence.case_access_grants (tenant_id, workspace_id, case_id, user_id, access_level, granted_by, reason)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-0000000ca540',
          '11111111-0000-0000-0000-000000000006', 'read', '11111111-0000-0000-0000-000000000003', 'Second briefing')$$,
  'access is granted again as a new grant');

-- Revoking the authorisation suspends the case and its collection.
RESET ROLE;
UPDATE intelligence.legal_authorisations SET status = 'revoked', revoke_reason = 'Warrant quashed on appeal'
 WHERE id = 'a0000000-0000-0000-0000-0000000f0103';
SELECT test.ok((SELECT status = 'suspended' AND status_reason LIKE '%WARRANT-19 revoked%' FROM intelligence.cases
                 WHERE id = 'a0000000-0000-0000-0000-0000000ca541'), 'a revoked authorisation suspends the open case under it');
SELECT pg_temp.act('11111111-0000-0000-0000-000000000003');
SELECT test.fails($$INSERT INTO intelligence.findings (tenant_id, workspace_id, case_id, statement, confidence, created_by)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-0000000ca541',
          'Written in a suspended case.', 'low', '11111111-0000-0000-0000-000000000003')$$,
  '23514', 'a suspended case takes no findings');
SELECT test.fails($$UPDATE intelligence.cases SET status = 'open' WHERE id = 'a0000000-0000-0000-0000-0000000ca541'$$,
  '42501', 'a suspended case reopens only under an active authorisation');
SELECT test.succeeds($$UPDATE intelligence.cases SET status = 'open', authorisation_id = 'a0000000-0000-0000-0000-0000000f0101'
  WHERE id = 'a0000000-0000-0000-0000-0000000ca541'$$, 'it reopens under a new, active authorisation');
SELECT test.fails($$UPDATE intelligence.cases SET authorisation_id = 'a0000000-0000-0000-0000-0000000f0103' WHERE id = 'a0000000-0000-0000-0000-0000000ca541'$$,
  '23514', 'an open case''s authorisation does not change');

SELECT test.fails($$UPDATE intelligence.cases SET status = 'closed' WHERE id = 'a0000000-0000-0000-0000-0000000ca540'$$,
  '23514', 'closing a case needs a reason');
SELECT test.succeeds($$UPDATE intelligence.cases SET status = 'closed', status_reason = 'Referred to the prosecutor' WHERE id = 'a0000000-0000-0000-0000-0000000ca540'$$,
  'the lead closes the case');
SELECT test.ok((SELECT closed_at IS NOT NULL AND closed_by = '11111111-0000-0000-0000-000000000003' FROM intelligence.cases
                 WHERE id = 'a0000000-0000-0000-0000-0000000ca540'), 'closure is recorded');
SELECT test.fails($$INSERT INTO intelligence.findings (tenant_id, workspace_id, case_id, statement, confidence, created_by)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-0000000ca540',
          'Written after closure.', 'low', '11111111-0000-0000-0000-000000000003')$$,
  '23514', 'a closed case takes no findings');
SELECT test.fails($$INSERT INTO intelligence.case_access_grants (tenant_id, workspace_id, case_id, user_id, access_level, granted_by, reason)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-0000000ca540',
          '11111111-0000-0000-0000-000000000005', 'read', '11111111-0000-0000-0000-000000000003', 'After closure')$$,
  '23514', 'a closed case takes no new grants');
SELECT test.fails($$UPDATE intelligence.cases SET status = 'open' WHERE id = 'a0000000-0000-0000-0000-0000000ca540'$$,
  '23514', 'a closed case does not reopen');
SELECT test.succeeds($$UPDATE intelligence.cases SET status = 'archived' WHERE id = 'a0000000-0000-0000-0000-0000000ca540'$$,
  'a closed case is archived');
SELECT test.fails($$UPDATE intelligence.cases SET title = 'Renamed' WHERE id = 'a0000000-0000-0000-0000-0000000ca540'$$,
  '23514', 'an archived case is final');

-- ---------------------------------------------------------------- AI summaries
RESET ROLE;
SELECT test.ok((SELECT agent_code = 'monitoring' AND output_kind = 'summary' AND requires_review FROM global.ai_task_types
                 WHERE code = 'observation_summary'), 'observation summaries run on the monitoring agent and need review');
INSERT INTO intelligence.collection_tasks (id, tenant_id, workspace_id, module_code, purpose, query_definition, targets_individuals, authorisation_id, ends_at, created_by)
VALUES ('a0000000-0000-0000-0000-0000000d1701', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'crime_intel',
        'Case 2026-40 collection', '{"subjects": ["Suspect 1"]}', true, 'a0000000-0000-0000-0000-0000000f0101', now() + interval '1 day',
        '11111111-0000-0000-0000-000000000003');
SELECT test.fails($$INSERT INTO ai.tasks (tenant_id, workspace_id, task_type, input)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'observation_summary',
          '{"brief": "Summarise what was collected", "collection_task_id": "a0000000-0000-0000-0000-0000000d1701"}')$$,
  '23514', 'observations about named individuals are not summarised by AI');
SELECT test.fails($$INSERT INTO ai.tasks (tenant_id, workspace_id, task_type, input)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'observation_summary', '{"brief": "Summarise what was collected"}')$$,
  '23514', 'an observation summary names its collection task');
ROLLBACK;
