-- Acceptance (specification 13 section 8): lawful authorisation, two-person
-- review of findings, need-to-know case access, evidence integrity and custody.
BEGIN;
-- Fixtures for this file, as the superuser.
INSERT INTO intelligence.legal_authorisations (id, tenant_id, workspace_id, reference, legal_basis, issuing_authority, purpose,
  permitted_modules, permits_individuals, subject_scope, valid_from, valid_until, status, recorded_by, verified_by, document_ref)
VALUES
  ('a0000000-0000-0000-0000-0000000f0001', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002',
   'WARRANT-1', 'Statute 12 s.4', 'High Court', 'Investigate threats to staff', '{crime_intel}', true,
   'Named suspects in case 2026-17', current_date - 1, current_date + 90, 'active',
   '11111111-0000-0000-0000-000000000003', '11111111-0000-0000-0000-000000000004', 'vault://docs/warrant-1'),
  ('a0000000-0000-0000-0000-0000000f0002', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002',
   'NOTICE-2', 'Statute 12 s.2', 'Ministry', 'Aggregate public-safety monitoring', '{crime_intel}', false,
   'Public posts about the flood', current_date - 1, current_date + 30, 'active',
   '11111111-0000-0000-0000-000000000003', '11111111-0000-0000-0000-000000000004', 'vault://docs/notice-2');

SELECT test.fails($$INSERT INTO intelligence.legal_authorisations (tenant_id, workspace_id, reference, legal_basis, issuing_authority,
  purpose, permitted_modules, subject_scope, valid_from, valid_until, status, recorded_by, verified_by, document_ref)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'SELF-1', 'x', 'x', 'x', '{crime_intel}', 'x',
          current_date, current_date + 1, 'active', '11111111-0000-0000-0000-000000000003', '11111111-0000-0000-0000-000000000003', 'vault://d/x')$$,
  '23514', 'an authorisation cannot be verified by the person who recorded it');

SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002',
                     '11111111-0000-0000-0000-000000000003');
-- Tasks are created as drafts; the licence and authorisation are checked when collection is activated.
SELECT test.fails($$INSERT INTO intelligence.collection_tasks (tenant_id, workspace_id, module_code, purpose, query_definition,
  targets_individuals, ends_at, created_by)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'crime_intel', 'Case 2026-17 collection', '{"subjects": ["Suspect 1"]}', true,
          now() + interval '1 day', '11111111-0000-0000-0000-000000000003')$$,
  '23514', 'collection on individuals without an authorisation is refused');
INSERT INTO intelligence.collection_tasks (id, tenant_id, workspace_id, module_code, purpose, query_definition, targets_individuals, authorisation_id, ends_at, created_by)
  VALUES ('a0000000-0000-0000-0000-0000000d0401', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'crime_intel', 'Case 2026-17 collection', '{"subjects": ["Suspect 1"]}', true, 'a0000000-0000-0000-0000-0000000f0002', now() + interval '1 day', '11111111-0000-0000-0000-000000000003');
INSERT INTO intelligence.collection_tasks (id, tenant_id, workspace_id, module_code, purpose, query_definition, targets_individuals, authorisation_id, ends_at, created_by)
  VALUES ('a0000000-0000-0000-0000-0000000d0402', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'crime_intel', 'Case 2026-17 collection', '{"subjects": ["Suspect 1"]}', true, 'a0000000-0000-0000-0000-0000000f0001', now() + interval '365 days', '11111111-0000-0000-0000-000000000003');
INSERT INTO intelligence.collection_tasks (id, tenant_id, workspace_id, module_code, purpose, query_definition, targets_individuals, authorisation_id, ends_at, created_by)
  VALUES ('a0000000-0000-0000-0000-0000000d0403', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'crime_intel', 'Case 2026-17 collection', '{"topics": ["flood"]}', false, NULL, now() + interval '1 day', '11111111-0000-0000-0000-000000000003');
INSERT INTO intelligence.collection_tasks (id, tenant_id, workspace_id, module_code, purpose, query_definition, targets_individuals, authorisation_id, ends_at, created_by)
  VALUES ('a0000000-0000-0000-0000-0000000d0404', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'media_monitoring', 'Case 2026-17 collection', '{"topics": ["flood"]}', false, NULL, now() + interval '1 day', '11111111-0000-0000-0000-000000000003');
INSERT INTO intelligence.collection_tasks (id, tenant_id, workspace_id, module_code, purpose, query_definition, targets_individuals, authorisation_id, ends_at, created_by)
  VALUES ('a0000000-0000-0000-0000-0000000d0405', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'crime_intel', 'Case 2026-17 collection', '{"subjects": ["Suspect 1"]}', true, 'a0000000-0000-0000-0000-0000000f0001', now() + interval '30 days', '11111111-0000-0000-0000-000000000003');
SELECT test.fails($$UPDATE intelligence.collection_tasks SET status = 'active' WHERE id = 'a0000000-0000-0000-0000-0000000d0401'$$,
  '42501', 'an authorisation that does not permit individuals cannot be used for them');
SELECT test.fails($$UPDATE intelligence.collection_tasks SET status = 'active' WHERE id = 'a0000000-0000-0000-0000-0000000d0402'$$,
  '23514', 'collection cannot run past the end of its authorisation');
SELECT test.fails($$UPDATE intelligence.collection_tasks SET status = 'active' WHERE id = 'a0000000-0000-0000-0000-0000000d0403'$$,
  '42501', 'a module that requires legal authorisation refuses collection without one');
SELECT test.fails($$UPDATE intelligence.collection_tasks SET status = 'active' WHERE id = 'a0000000-0000-0000-0000-0000000d0404'$$,
  '42501', 'an unlicensed intelligence module is refused');
SELECT test.succeeds($$UPDATE intelligence.collection_tasks SET status = 'active' WHERE id = 'a0000000-0000-0000-0000-0000000d0405'$$,
  'an authorised, licensed collection task within its period is accepted');

-- Cases: the investigator opens one and is its lead.
SELECT test.fails($$INSERT INTO intelligence.cases (tenant_id, workspace_id, case_number, case_type, title, lead_investigator)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '2026-16', 'crime_intelligence',
          'No warrant', '11111111-0000-0000-0000-000000000003')$$,
  '23514', 'a crime intelligence case needs a legal authorisation');
INSERT INTO intelligence.cases (id, tenant_id, workspace_id, case_number, case_type, title, authorisation_id, lead_investigator)
VALUES ('a0000000-0000-0000-0000-0000000ca5e1', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002',
        '2026-17', 'crime_intelligence', 'Threats to ministry staff', 'a0000000-0000-0000-0000-0000000f0001',
        '11111111-0000-0000-0000-000000000003');
INSERT INTO intelligence.findings (id, tenant_id, workspace_id, case_id, statement, confidence, ai_assisted, created_by)
VALUES ('a0000000-0000-0000-0000-0000000f1001', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002',
        'a0000000-0000-0000-0000-0000000ca5e1', 'Three accounts coordinate the threats.', 'moderate', true,
        '11111111-0000-0000-0000-000000000003');
SELECT test.ok((SELECT status FROM intelligence.findings WHERE id = 'a0000000-0000-0000-0000-0000000f1001') = 'pending_review',
               'a new finding starts pending review');
SELECT test.fails($$UPDATE intelligence.findings SET status = 'released' WHERE id = 'a0000000-0000-0000-0000-0000000f1001'$$,
  '42501', 'the author of a consequential finding cannot release it');
SELECT test.fails($$UPDATE intelligence.findings SET reviewed_by = '11111111-0000-0000-0000-000000000004' WHERE id = 'a0000000-0000-0000-0000-0000000f1001'$$,
  '42501', 'the application cannot write a reviewer; the database records the person who releases');
RESET ROLE;
SELECT test.fails($$UPDATE intelligence.findings SET status = 'released' WHERE id = 'a0000000-0000-0000-0000-0000000f1001'$$,
  '23514', 'a consequential finding cannot be released unreviewed, even by the owner role');

-- Evidence and custody.
INSERT INTO intelligence.evidence_items (id, tenant_id, workspace_id, case_id, evidence_number, description, storage_ref,
  sha256, size_bytes, acquired_at, acquired_by, acquisition_method)
VALUES ('a0000000-0000-0000-0000-0000000e1001', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002',
        'a0000000-0000-0000-0000-0000000ca5e1', 'EV-1', 'Screenshot of threat', 'worm://evidence/ev-1',
        encode(digest('evidence bytes', 'sha256'), 'hex'), 14, now(), '11111111-0000-0000-0000-000000000003', 'platform export');
INSERT INTO intelligence.custody_events (tenant_id, workspace_id, evidence_id, action, actor_id, observed_sha256, reason, seq, prev_hash, row_hash)
SELECT tenant_id, workspace_id, id, a, '11111111-0000-0000-0000-000000000003', sha256, 'case work', 0, '', ''
  FROM intelligence.evidence_items, unnest(ARRAY['acquired', 'analysed']) AS a
 WHERE id = 'a0000000-0000-0000-0000-0000000e1001';
SELECT test.ok((SELECT max(seq) FROM intelligence.custody_events) = 3, 'custody events are numbered by the database, registration first');
SELECT test.ok(intelligence.verify_custody_chain('a0000000-0000-0000-0000-0000000e1001') IS NULL, 'the custody chain verifies');
SELECT test.fails($$INSERT INTO intelligence.custody_events (tenant_id, workspace_id, evidence_id, action, actor_id, observed_sha256, reason, seq, prev_hash, row_hash)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-0000000e1001',
          'accessed', '11111111-0000-0000-0000-000000000003', repeat('0', 64), 'x', 0, '', '')$$,
  '22000', 'a custody event with a different hash is refused as an integrity failure');
SELECT test.fails($$UPDATE intelligence.evidence_items SET description = 'edited' WHERE id = 'a0000000-0000-0000-0000-0000000e1001'$$,
  '42501', 'evidence items are immutable');
SELECT test.fails($$DELETE FROM intelligence.custody_events$$, '42501', 'custody events cannot be deleted');

-- Need to know: the custodian is in the same workspace but has no grant yet.
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002',
                     '11111111-0000-0000-0000-000000000004');
SELECT test.ok((SELECT count(*) FROM intelligence.cases) = 0, 'a colleague without a grant cannot see the case');
SELECT test.ok((SELECT count(*) FROM intelligence.evidence_items) = 0, 'nor its evidence');
SELECT test.ok((SELECT count(*) FROM intelligence.custody_events) = 0, 'nor its custody log');
RESET ROLE;
INSERT INTO intelligence.case_access_grants (tenant_id, workspace_id, case_id, user_id, access_level, granted_by)
VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-0000000ca5e1',
        '11111111-0000-0000-0000-000000000004', 'contribute', '11111111-0000-0000-0000-000000000003');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002',
                     '11111111-0000-0000-0000-000000000004');
SELECT test.ok((SELECT count(*) FROM intelligence.cases) = 1, 'a granted colleague sees the case');
SELECT test.ok((SELECT count(*) FROM intelligence.custody_events) = 3, 'and its custody log');
SELECT test.succeeds($$UPDATE intelligence.findings SET status = 'released' WHERE id = 'a0000000-0000-0000-0000-0000000f1001'$$,
  'a second, granted person reviews and releases the finding');
SELECT test.ok((SELECT reviewed_by FROM intelligence.findings WHERE id = 'a0000000-0000-0000-0000-0000000f1001') = '11111111-0000-0000-0000-000000000004',
               'the database records the reviewer');
RESET ROLE;

-- Tampering is detected even when someone with superuser rights edits a row.
ALTER TABLE intelligence.custody_events DISABLE TRIGGER custody_events_append_only;
UPDATE intelligence.custody_events SET reason = 'rewritten' WHERE seq = 2;
ALTER TABLE intelligence.custody_events ENABLE TRIGGER custody_events_append_only;
SELECT test.ok(intelligence.verify_custody_chain('a0000000-0000-0000-0000-0000000e1001') = 2, 'an edited custody row breaks the chain at that row');
ROLLBACK;
