-- Acceptance (NFR-PO-04; specification 22 §4, §7, §9; ADR-0035, M14):
-- after exit, the customer's live data is deleted in bounded batches by
-- the workers' login, never while a legal hold is in force; statutory
-- records, the audit chain and the tombstone are retained with their
-- reasons, people who belong to no other customer are anonymised, objects
-- under object lock are listed with their retention, the key step is
-- recorded, never assumed, and the certificate is checked against what
-- the database recorded. Another customer's data is untouched.
BEGIN;
-- ---------------------------------------------------------------- fixtures (as the superuser)
INSERT INTO global.platform_operators (id, external_identity_id, display_name, kind, role_code, status) VALUES
  ('99999999-0000-0000-0000-000000002301', 'staff|admin23',    'Admin 23',    'human', 'platform_super_admin', 'active'),
  ('99999999-0000-0000-0000-000000002302', 'staff|operator23', 'Operator 23', 'human', 'platform_operator',    'active');
INSERT INTO organisation.tenants (id, national_environment_id, tenant_type, edition, legal_name, status) VALUES
  ('d2300000-0000-0000-0000-000000000000', 'e0000000-0000-0000-0000-000000000001', 'government', 'institutional', 'Departed Ministry', 'terminated');
SET LOCAL session_replication_role = replica;
INSERT INTO organisation.organisations (id, tenant_id, organisation_type, legal_name) VALUES
  ('d2300000-0000-0000-0000-0000000000a1', 'd2300000-0000-0000-0000-000000000000', 'ministry', 'Departed Ministry');
INSERT INTO organisation.organisations (id, tenant_id, organisation_type, legal_name, parent_organisation_id) VALUES
  ('d2300000-0000-0000-0000-0000000000a2', 'd2300000-0000-0000-0000-000000000000', 'agency_body', 'Departed Agency', 'd2300000-0000-0000-0000-0000000000a1');
INSERT INTO organisation.workspaces (id, tenant_id, organisation_id, name) VALUES
  ('d2300000-0000-0000-0000-00000000d001', 'd2300000-0000-0000-0000-000000000000', 'd2300000-0000-0000-0000-0000000000a1', 'Press office');
INSERT INTO identity.users (id, external_identity_id, email, display_name) VALUES
  ('11111111-0000-0000-0000-000000002301', 'idp|owner23',  'owner@departed.test',  'Owner Twenty-Three'),
  ('11111111-0000-0000-0000-000000002302', 'idp|editor23', 'editor@departed.test', 'Editor Twenty-Three'),
  ('11111111-0000-0000-0000-000000002303', 'idp|shared23', 'shared@both.test',     'Shared Person');
INSERT INTO identity.memberships (tenant_id, user_id, workspace_id, role_code) VALUES
  ('d2300000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000002301', NULL, 'tenant_owner'),
  ('d2300000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000002302', 'd2300000-0000-0000-0000-00000000d001', 'content_creator'),
  ('d2300000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000002303', 'd2300000-0000-0000-0000-00000000d001', 'analyst'),
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000002303', 'a0000000-0000-0000-0000-00000000a001', 'analyst');
INSERT INTO content.assets (id, tenant_id, workspace_id, content_type, responsible_organisation_id, created_by)
SELECT ('d2300000-0000-0000-0000-0000000c' || lpad(i::text, 4, '0'))::uuid, 'd2300000-0000-0000-0000-000000000000', 'd2300000-0000-0000-0000-00000000d001',
       'public_announcement', 'd2300000-0000-0000-0000-0000000000a1', '11111111-0000-0000-0000-000000002302'
  FROM generate_series(1, 7) i;
INSERT INTO compliance.compliance_cases (id, tenant_id, case_type, subject_ref, description, owner_id) VALUES
  ('d2300000-0000-0000-0000-0000000e0001', 'd2300000-0000-0000-0000-000000000000', 'exit', 'contract', 'Termination of the services', '11111111-0000-0000-0000-000000002301'),
  ('d2300000-0000-0000-0000-0000000e0002', 'd2300000-0000-0000-0000-000000000000', 'misuse_report', 'post 4', 'A report', '11111111-0000-0000-0000-000000002301');
INSERT INTO intelligence.cases (id, tenant_id, workspace_id, case_number, case_type, title, lead_investigator) VALUES
  ('d2300000-0000-0000-0000-00000000ca01', 'd2300000-0000-0000-0000-000000000000', 'd2300000-0000-0000-0000-00000000d001', 'C-23', 'disinformation', 'A case',
   '11111111-0000-0000-0000-000000002301');
INSERT INTO intelligence.evidence_items (id, tenant_id, workspace_id, case_id, evidence_number, description, storage_ref, storage_version_id, sha256, size_bytes,
                                         acquired_at, acquired_by, acquisition_method) VALUES
  ('d2300000-0000-0000-0000-00000000e501', 'd2300000-0000-0000-0000-000000000000', 'd2300000-0000-0000-0000-00000000d001', 'd2300000-0000-0000-0000-00000000ca01',
   'EV-23', 'A screenshot', 'worm://evidence/d2300000-0000-0000-0000-000000000000/' || repeat('1', 64), 'v-evidence-1', repeat('1', 64), 10, now(),
   '11111111-0000-0000-0000-000000002301', 'Screen capture');
INSERT INTO intelligence.custody_events (tenant_id, workspace_id, evidence_id, seq, action, actor_id, observed_sha256, reason, prev_hash, row_hash) VALUES
  ('d2300000-0000-0000-0000-000000000000', 'd2300000-0000-0000-0000-00000000d001', 'd2300000-0000-0000-0000-00000000e501', 1, 'registered',
   '11111111-0000-0000-0000-000000002301', repeat('1', 64), 'Registered', repeat('0', 64), repeat('2', 64)),
  ('d2300000-0000-0000-0000-000000000000', 'd2300000-0000-0000-0000-00000000d001', 'd2300000-0000-0000-0000-00000000e501', 2, 'sealed',
   '11111111-0000-0000-0000-000000002301', repeat('1', 64), 'Sealed', repeat('2', 64), repeat('3', 64));
INSERT INTO compliance.stored_objects (tenant_id, ref, sha256, size_bytes, purpose, backend, version_id, retention_mode, retain_until) VALUES
  ('d2300000-0000-0000-0000-000000000000', 'worm://evidence/d2300000-0000-0000-0000-000000000000/' || repeat('1', 64), repeat('1', 64), 10, 'evidence', 's3',
   'v-evidence-1', 'COMPLIANCE', now() + interval '2 years');
INSERT INTO commercial.contracts (id, tenant_id, reference, contract_type, status, approval_authority, currency, edition) VALUES
  ('d2300000-0000-0000-0000-0000000c0c01', 'd2300000-0000-0000-0000-000000000000', 'DM-1', 'programme', 'terminated', 'commercial_and_legal', 'EUR', 'institutional');
INSERT INTO commercial.licences (id, tenant_id, contract_id, licence_model, edition, licensed_entity, term_start, term_months, term_end, status) VALUES
  ('d2300000-0000-0000-0000-0000000c0e01', 'd2300000-0000-0000-0000-000000000000', 'd2300000-0000-0000-0000-0000000c0c01', 'subscription', 'institutional',
   'Departed Ministry', current_date - 400, 12, current_date - 400 + interval '12 months', 'terminated');
INSERT INTO commercial.data_export_requests (id, tenant_id, requested_by, termination_related, exit_case_id, status, requested_at, due_at, delivered_at,
                                             manifest, manifest_ref, manifest_sha256, table_count, file_count, row_count, total_bytes, confirmed_at, confirmed_by, deletion_due_at) VALUES
  ('d2300000-0000-0000-0000-0000000f0001', 'd2300000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000002301', true, 'd2300000-0000-0000-0000-0000000e0001',
   'delivered', now() - interval '40 days', now() - interval '10 days', now() - interval '35 days',
   jsonb_build_object('tables', jsonb_build_array(jsonb_build_object('table', 'content.assets', 'ref', 'worm://evidence/d2300000-0000-0000-0000-000000000000/' || repeat('4', 64))),
                      'files', jsonb_build_array(jsonb_build_object('evidence_id', 'd2300000-0000-0000-0000-00000000e501', 'ref', 'worm://evidence/d2300000-0000-0000-0000-000000000000/' || repeat('1', 64)))),
   'worm://evidence/d2300000-0000-0000-0000-000000000000/' || repeat('5', 64), repeat('5', 64), 1, 1, 7, 100,
   now() - interval '31 days', '11111111-0000-0000-0000-000000002301', now() - interval '1 day');
INSERT INTO compliance.legal_holds (id, tenant_id, scope, reason, placed_by) VALUES
  ('d2300000-0000-0000-0000-0000000b0001', 'd2300000-0000-0000-0000-000000000000', '{"case_id": "d2300000-0000-0000-0000-00000000ca01"}', 'Litigation pending',
   '11111111-0000-0000-0000-000000002301');
INSERT INTO events.outbox (tenant_id, event_type, aggregate_type, aggregate_id, actor_type, payload)
VALUES ('d2300000-0000-0000-0000-000000000000', 'content.asset.created', 'content_asset', 'd2300000-0000-0000-0000-0000000c0001', 'user', '{}');
SET LOCAL session_replication_role = origin;
-- Audit events through the chain trigger, in the customer's context.
SELECT set_config('app.tenant_id', 'd2300000-0000-0000-0000-000000000000', true);
INSERT INTO compliance.audit_events (tenant_id, actor_type, actor_id, action, object_type, outcome, details)
SELECT 'd2300000-0000-0000-0000-000000000000', 'user', '11111111-0000-0000-0000-000000002302', 'content.asset.created', 'content_asset', 'success', jsonb_build_object('n', i)
  FROM generate_series(1, 3) i;
-- A registration names the object version it was registered from, in the hashed custody chain (tenant A, licensed for evidence).
SET LOCAL session_replication_role = replica;
INSERT INTO intelligence.cases (id, tenant_id, workspace_id, case_number, case_type, title, lead_investigator) VALUES
  ('a0000000-0000-0000-0000-00000000ca23', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'C-A-23', 'disinformation', 'A case of A',
   '11111111-0000-0000-0000-000000000001');
SET LOCAL session_replication_role = origin;
SELECT set_config('app.tenant_id', 'a0000000-0000-0000-0000-000000000000', true);
INSERT INTO intelligence.evidence_items (id, tenant_id, workspace_id, case_id, evidence_number, description, storage_ref, storage_version_id, sha256, size_bytes,
                                         acquired_at, acquired_by, acquisition_method) VALUES
  ('a0000000-0000-0000-0000-00000000e523', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'a0000000-0000-0000-0000-00000000ca23',
   'EV-A-23', 'A recording', 'worm://evidence/a0000000-0000-0000-0000-000000000000/' || repeat('6', 64), 'v-evidence-2', repeat('6', 64), 12, now(),
   '11111111-0000-0000-0000-000000000001', 'Screen capture');
SELECT test.ok((SELECT reason LIKE '%; object version v-evidence-2' AND seq = 1 FROM intelligence.custody_events WHERE evidence_id = 'a0000000-0000-0000-0000-00000000e523'),
  'the registration custody event names the object version');
SELECT test.fails($$INSERT INTO intelligence.evidence_items (tenant_id, workspace_id, case_id, evidence_number, description, storage_ref, storage_version_id, sha256, size_bytes,
                                         acquired_at, acquired_by, acquisition_method) VALUES
  ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'a0000000-0000-0000-0000-00000000ca23',
   'EV-A-24', 'A recording', 'worm://x', 'bad version id', repeat('7', 64), 12, now(), '11111111-0000-0000-0000-000000000001', 'Screen capture')$$,
  '23514', 'an object version id is a store''s token, not free text');
SELECT set_config('app.tenant_id', '', true);

-- What tenant A holds before, to show the deletion never touches it.
CREATE TEMP TABLE a_before AS
SELECT t.table_name, (xpath('/row/c/text()', query_to_xml('SELECT count(*) AS c FROM ' || replace(compliance.deletion_source(t.table_name), '$1',
        quote_literal('a0000000-0000-0000-0000-000000000000')), false, true, '')))[1]::text::bigint AS n
  FROM compliance.deletion_tables() t;
GRANT SELECT ON a_before TO PUBLIC;

-- ---------------------------------------------------------------- the catalogue
SELECT test.ok(NOT EXISTS (SELECT 1 FROM compliance.deletion_rules r WHERE to_regclass(r.table_name) IS NULL),
  'every deletion rule names an existing table');
SELECT test.ok((SELECT count(*) FROM compliance.deletion_tables()) = (SELECT count(*) FROM compliance.export_tables())
                 + (SELECT count(*) FROM compliance.export_exclusions x JOIN pg_attribute a ON a.attrelid = to_regclass(x.table_name) AND a.attname = 'tenant_id'
                     WHERE x.column_name IS NULL),
  'deletion covers every table the export covers, and the tenant tables the export leaves out (credential state, the outbox)');
SELECT test.ok(NOT EXISTS (SELECT 1 FROM compliance.deletion_tables() t WHERE t.disposition <> 'delete'
                            AND NOT EXISTS (SELECT 1 FROM compliance.deletion_rules r WHERE r.table_name = t.table_name)),
  'a table is kept only by a rule with its reason; every other tenant table is deleted');
SELECT test.ok((SELECT disposition FROM compliance.deletion_tables() WHERE table_name = 'compliance.audit_events') = 'retain'
               AND (SELECT disposition FROM compliance.deletion_tables() WHERE table_name = 'identity.users') = 'anonymise'
               AND (SELECT disposition FROM compliance.deletion_tables() WHERE table_name = 'intelligence.evidence_items') = 'delete',
  'the audit chain is retained (22 §4), people are anonymised, evidence records are deleted');
SELECT test.ok((SELECT ord FROM compliance.deletion_tables() WHERE table_name = 'intelligence.custody_events')
               < (SELECT ord FROM compliance.deletion_tables() WHERE table_name = 'intelligence.evidence_items')
               AND (SELECT ord FROM compliance.deletion_tables() WHERE table_name = 'organisation.workspaces')
               < (SELECT ord FROM compliance.deletion_tables() WHERE table_name = 'organisation.organisations'),
  'a table is deleted before the tables it refers to');

-- ---------------------------------------------------------------- scheduling (THYRON staff)
SELECT test.as_actor('thyron_platform_admin', NULL, NULL, '99999999-0000-0000-0000-000000002302');
SELECT test.fails($$SELECT compliance.schedule_tenant_deletion('d2300000-0000-0000-0000-000000000000', 'd2300000-0000-0000-0000-0000000f0001', NULL, NULL, 'Exit completed')$$,
  '42501', 'a platform operator does not schedule a deletion [global.not_permitted]');
RESET ROLE;
SELECT test.as_actor('thyron_platform_admin', NULL, NULL, '99999999-0000-0000-0000-000000002301');
SELECT test.fails($$SELECT compliance.schedule_tenant_deletion('a0000000-0000-0000-0000-000000000000', 'd2300000-0000-0000-0000-0000000f0001', NULL, NULL, 'Exit completed')$$,
  '23514', 'a customer that is not terminated is not deleted [compliance.tenant_not_terminated]');
DO $$
DECLARE msg text; hint text;
BEGIN
  PERFORM compliance.schedule_tenant_deletion('d2300000-0000-0000-0000-000000000000', 'd2300000-0000-0000-0000-0000000f0001', NULL, NULL, 'Exit completed');
  RAISE EXCEPTION 'FAIL: scheduled under a legal hold';
EXCEPTION WHEN check_violation THEN
  GET STACKED DIAGNOSTICS msg = MESSAGE_TEXT, hint = PG_EXCEPTION_HINT;
  PERFORM test.ok(hint = 'compliance.legal_hold_in_force' AND msg LIKE '%d2300000-0000-0000-0000-0000000b0001%',
    'refused while a legal hold is in force, naming the hold [' || msg || ']');
END $$;
RESET ROLE;
SET LOCAL session_replication_role = replica;
UPDATE compliance.legal_holds SET released_at = now(), released_by = '11111111-0000-0000-0000-000000002301', release_reason = 'Litigation settled'
 WHERE id = 'd2300000-0000-0000-0000-0000000b0001';
SET LOCAL session_replication_role = origin;
SELECT test.as_actor('thyron_platform_admin', NULL, NULL, '99999999-0000-0000-0000-000000002301');
SELECT test.fails($$SELECT compliance.schedule_tenant_deletion('d2300000-0000-0000-0000-000000000000', 'd2300000-0000-0000-0000-0000000f0001', NULL, NULL, 'Exit completed')$$,
  '42501', 'not without a live just-in-time grant for tenant_deletion (NFR-SE-09, migration 0038) [global.access_grant_required]');
RESET ROLE;
-- The grant, requested by the administrator and approved by a second super administrator (as the superuser here; 33_platform_operations tests the flow).
INSERT INTO global.platform_operators (id, external_identity_id, display_name, kind, role_code, status) VALUES
  ('99999999-0000-0000-0000-000000002303', 'staff|approver23', 'Approver 23', 'human', 'platform_super_admin', 'active');
INSERT INTO compliance.staff_access_grants (tenant_id, requested_by, scopes, reason, duration_minutes, status, decided_by, decided_at, decision_reason, starts_at, expires_at)
VALUES ('d2300000-0000-0000-0000-000000000000', '99999999-0000-0000-0000-000000002301', ARRAY['tenant_deletion'], 'Exit completed; scheduling deletion', 60,
        'approved', '99999999-0000-0000-0000-000000002303', now(), 'Exit verified', now(), now() + interval '60 minutes');
SELECT test.as_actor('thyron_platform_admin', NULL, NULL, '99999999-0000-0000-0000-000000002301');
SELECT test.fails($$SELECT compliance.schedule_tenant_deletion('d2300000-0000-0000-0000-000000000000', 'd2300000-0000-0000-0000-0000000f0001', now() - interval '5 days', NULL, 'Exit completed')$$,
  '23514', 'not before the 30-day clock ends [compliance.deletion_too_early]');
SELECT test.fails($$SELECT compliance.schedule_tenant_deletion('d2300000-0000-0000-0000-000000000000', 'd2300000-0000-0000-0000-0000000f0001', now() + interval '60 days', NULL, 'Exit completed')$$,
  '23514', 'later only with the contract that says so [compliance.contract_reference_required]');
SELECT test.ok(compliance.schedule_tenant_deletion('d2300000-0000-0000-0000-000000000000', 'd2300000-0000-0000-0000-0000000f0001', NULL, NULL, 'Exit completed') IS NOT NULL,
  'a super administrator schedules the deletion when the clock ends');
SELECT test.fails($$SELECT compliance.schedule_tenant_deletion('d2300000-0000-0000-0000-000000000000', 'd2300000-0000-0000-0000-0000000f0001', NULL, NULL, 'Exit completed')$$,
  '23514', 'once per customer [compliance.deletion_scheduled]');
SELECT test.ok((SELECT status = 'scheduled' AND execute_after = deletion_due_at AND scheduled_by = '99999999-0000-0000-0000-000000002301'
                  FROM compliance.tenant_deletions WHERE tenant_id = 'd2300000-0000-0000-0000-000000000000'),
  'staff see the schedule (its dates and who scheduled it)');
SELECT test.fails($$UPDATE compliance.tenant_deletions SET status = 'executed'$$, '42501', 'staff do not change the process directly');
RESET ROLE;

-- ---------------------------------------------------------------- who runs it
SELECT test.as_actor('thyron_app', 'd2300000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000002301', 'tenant');
SELECT test.fails($$SELECT * FROM compliance.next_tenant_deletion('data-deletion-worker')$$, '42501', 'the application does not run deletions');
SELECT test.fails($$SELECT compliance.schedule_tenant_deletion('d2300000-0000-0000-0000-000000000000', 'd2300000-0000-0000-0000-0000000f0001', NULL, NULL, 'Exit completed')$$,
  '42501', 'nor schedules them');
RESET ROLE;
SELECT test.as_actor('thyron_worker', 'd2300000-0000-0000-0000-000000000000', NULL, NULL, 'tenant');
SELECT test.fails($$SELECT * FROM compliance.next_tenant_deletion('data-deletion-worker')$$, '42501', 'the worker runs deletions outside any tenant context');
RESET ROLE;

-- ---------------------------------------------------------------- a hold placed meanwhile blocks it
SET LOCAL session_replication_role = replica;
INSERT INTO compliance.legal_holds (id, tenant_id, scope, reason, placed_by) VALUES
  ('d2300000-0000-0000-0000-0000000b0002', 'd2300000-0000-0000-0000-000000000000', '{"workspace_id": "d2300000-0000-0000-0000-00000000d001"}', 'Regulator inquiry',
   '11111111-0000-0000-0000-000000002301');
SET LOCAL session_replication_role = origin;
SELECT test.as_actor('thyron_worker', NULL, NULL, NULL);
CREATE TEMP TABLE step (deletion_id uuid, tenant_id uuid, outcome text, blocking_holds jsonb);
GRANT ALL ON step TO PUBLIC;
INSERT INTO step SELECT * FROM compliance.next_tenant_deletion('data-deletion-worker');
SELECT test.ok((SELECT outcome = 'blocked' AND blocking_holds -> 0 ->> 'id' = 'd2300000-0000-0000-0000-0000000b0002' FROM step),
  'a hold in force when it is due blocks the deletion, and the hold is named');
RESET ROLE;
SELECT test.ok((SELECT status = 'blocked' AND blocked_at IS NOT NULL FROM compliance.tenant_deletions WHERE tenant_id = 'd2300000-0000-0000-0000-000000000000')
               AND (SELECT count(*) FROM content.assets WHERE tenant_id = 'd2300000-0000-0000-0000-000000000000') = 7,
  'nothing is deleted while it is blocked');
SET LOCAL session_replication_role = replica;
UPDATE compliance.legal_holds SET released_at = now(), released_by = '11111111-0000-0000-0000-000000002301', release_reason = 'Inquiry closed'
 WHERE id = 'd2300000-0000-0000-0000-0000000b0002';
SET LOCAL session_replication_role = origin;

-- ---------------------------------------------------------------- execution
SELECT test.as_actor('thyron_worker', NULL, NULL, NULL);
DELETE FROM step;
INSERT INTO step SELECT * FROM compliance.next_tenant_deletion('data-deletion-worker');
SELECT test.ok((SELECT outcome FROM step) = 'started', 'once the holds are released it starts');
RESET ROLE;
SELECT test.ok((SELECT status = 'executing' AND executed_by = 'data-deletion-worker'
                       AND reader_subjects = ARRAY[encode(sha256(convert_to('idp|owner23', 'UTF8')), 'hex')]
                       AND jsonb_array_length(holds_at_execution) = 2 FROM compliance.tenant_deletions WHERE tenant_id = 'd2300000-0000-0000-0000-000000000000'),
  'the owner who may read the certificate (by the hash of their sign-in subject) and the released holds are recorded');
SELECT test.ok((SELECT rows_before FROM compliance.tenant_deletion_tables WHERE tenant_id = 'd2300000-0000-0000-0000-000000000000' AND table_name = 'content.assets') = 7
               AND (SELECT rows_before FROM compliance.tenant_deletion_tables WHERE tenant_id = 'd2300000-0000-0000-0000-000000000000' AND table_name = 'compliance.audit_events') = 3
               AND (SELECT count(*) FROM compliance.tenant_deletion_tables WHERE tenant_id = 'd2300000-0000-0000-0000-000000000000') = (SELECT count(*) FROM compliance.deletion_tables()),
  'every tenant table is recorded with its row count before');
SELECT test.ok((SELECT anonymised_rows = 2 AND rows_before = 3 FROM compliance.tenant_deletion_tables WHERE tenant_id = 'd2300000-0000-0000-0000-000000000000' AND table_name = 'identity.users')
               AND (SELECT external_identity_id = 'erased:11111111-0000-0000-0000-000000002301' AND email LIKE 'erased-%@erased.invalid' AND display_name IS NULL
                           AND status = 'deactivated' FROM identity.users WHERE id = '11111111-0000-0000-0000-000000002301')
               AND (SELECT external_identity_id = 'idp|shared23' AND display_name = 'Shared Person' FROM identity.users WHERE id = '11111111-0000-0000-0000-000000002303'),
  'people who belong to no other customer are anonymised; a person who also belongs to tenant A is not');
SELECT test.ok((SELECT array_agg(purpose || ':' || COALESCE(evidence_id::text, '-') || ':' || COALESCE(version_id, '-') ORDER BY ref) FROM compliance.tenant_deletion_objects
                 WHERE tenant_id = 'd2300000-0000-0000-0000-000000000000')
               = ARRAY['evidence:d2300000-0000-0000-0000-00000000e501:v-evidence-1', 'export:-:-', 'export:-:-'],
  'every stored object is listed: the evidence original with its version, the export files and manifest');

SELECT test.as_actor('thyron_worker', NULL, NULL, NULL);
SELECT test.fails($$SELECT compliance.finish_tenant_deletion(deletion_id, tenant_id) FROM step$$, '23514', 'it cannot finish before every table is done [compliance.deletion_incomplete]');
SELECT test.ok((SELECT count(*) FROM step s, compliance.deletion_objects_to_check(s.deletion_id, s.tenant_id)) = 3, 'three objects to check in the store');
SELECT test.ok((SELECT compliance.record_deletion_object(s.deletion_id, s.tenant_id, 'worm://evidence/d2300000-0000-0000-0000-000000000000/' || repeat('4', 64), true, 'v-table-1',
                   40, now() - interval '1 day', true) FROM step s) = 'object_legal_hold', 'an object under an object legal hold is listed as such (checked again later)');
SELECT test.ok((SELECT compliance.record_deletion_object(s.deletion_id, s.tenant_id, 'worm://evidence/d2300000-0000-0000-0000-000000000000/' || repeat('1', 64), true, 'v-evidence-1',
                   10, now() + interval '2 years', false) FROM step s) = 'retained_under_object_lock'
               AND (SELECT compliance.record_deletion_object(s.deletion_id, s.tenant_id, 'worm://evidence/d2300000-0000-0000-0000-000000000000/' || repeat('4', 64), true, 'v-table-1',
                   40, now() - interval '1 day', false) FROM step s) = 'awaiting_lifecycle_expiry'
               AND (SELECT compliance.record_deletion_object(s.deletion_id, s.tenant_id, 'worm://evidence/d2300000-0000-0000-0000-000000000000/' || repeat('5', 64), false, NULL,
                   NULL, NULL, false) FROM step s) = 'absent',
  'each object''s state in the store is recorded: under object lock until its date, retention ended, or absent');
SELECT test.fails($$SELECT compliance.record_deletion_object(s.deletion_id, s.tenant_id, 'worm://evidence/a0000000-0000-0000-0000-000000000000/' || repeat('1', 64), true, NULL, 1, NULL, false) FROM step s$$,
  '23514', 'an object of another customer is not one of the deletion''s');
-- A hold placed while it runs stops it; it resumes where it stopped once the hold is released.
RESET ROLE;
SET LOCAL session_replication_role = replica;
INSERT INTO compliance.legal_holds (id, tenant_id, scope, reason, placed_by) VALUES
  ('d2300000-0000-0000-0000-0000000b0003', 'd2300000-0000-0000-0000-000000000000', '{"case_id": "d2300000-0000-0000-0000-00000000ca01"}', 'Late court order',
   '11111111-0000-0000-0000-000000002301');
SET LOCAL session_replication_role = origin;
SELECT test.as_actor('thyron_worker', NULL, NULL, NULL);
SELECT test.fails($$SELECT * FROM step s, compliance.delete_tenant_batch(s.deletion_id, s.tenant_id, 2)$$, '23514',
  'a batch is refused once a hold is in force [compliance.legal_hold_in_force]');
SELECT test.ok((SELECT compliance.block_tenant_deletion(s.deletion_id, s.tenant_id) -> 0 ->> 'id' FROM step s) = 'd2300000-0000-0000-0000-0000000b0003',
  'the worker then blocks the deletion with the hold');
SELECT test.ok(NOT EXISTS (SELECT 1 FROM compliance.next_tenant_deletion('data-deletion-worker')), 'it is not taken while the hold remains');
RESET ROLE;
SELECT test.ok((SELECT status = 'blocked' AND started_at IS NOT NULL FROM compliance.tenant_deletions WHERE tenant_id = 'd2300000-0000-0000-0000-000000000000'), 'it is blocked');
SET LOCAL session_replication_role = replica;
UPDATE compliance.legal_holds SET released_at = now(), released_by = '11111111-0000-0000-0000-000000002301', release_reason = 'Order lifted'
 WHERE id = 'd2300000-0000-0000-0000-0000000b0003';
SET LOCAL session_replication_role = origin;
SELECT test.as_actor('thyron_worker', NULL, NULL, NULL);
SELECT test.ok((SELECT outcome FROM compliance.next_tenant_deletion('data-deletion-worker')) = 'resumed', 'released, it resumes where it stopped');
RESET ROLE;
SELECT test.ok((SELECT status = 'executing' AND jsonb_array_length(holds_at_execution) = 3 FROM compliance.tenant_deletions
                 WHERE tenant_id = 'd2300000-0000-0000-0000-000000000000'), 'with every hold it ever had recorded');
SELECT test.as_actor('thyron_worker', NULL, NULL, NULL);
DO $$
DECLARE r record; batches int := 0; total bigint := 0; tables text[] := '{}';
BEGIN
  LOOP
    SELECT b.* INTO r FROM step s, compliance.delete_tenant_batch(s.deletion_id, s.tenant_id, 2) b;
    EXIT WHEN r.table_name IS NULL;
    batches := batches + 1; total := total + r.deleted;
    IF NOT r.table_name = ANY (tables) THEN tables := tables || r.table_name; END IF;
    IF r.deleted > 2 THEN RAISE EXCEPTION 'FAIL: a batch deleted % rows, more than its limit', r.deleted; END IF;
    IF batches > 500 THEN RAISE EXCEPTION 'FAIL: the batches do not end'; END IF;
  END LOOP;
  PERFORM test.ok(cardinality(tables) = (SELECT count(*) FROM compliance.deletion_tables() WHERE disposition IN ('delete', 'partial'))
                  AND batches > cardinality(tables) AND total > 20,
    format('the rows are deleted in bounded batches, table by table (%s tables, %s batches of at most 2 rows, %s rows)', cardinality(tables), batches, total));
END $$;
SELECT test.ok((SELECT compliance.finish_tenant_deletion(deletion_id, tenant_id) FROM step) IS NOT NULL, 'it finishes once every table is done and every object checked');
RESET ROLE;

-- ---------------------------------------------------------------- what remains
DO $$
DECLARE t record; n bigint;
BEGIN
  FOR t IN SELECT * FROM compliance.tenant_deletion_tables WHERE tenant_id = 'd2300000-0000-0000-0000-000000000000' AND disposition = 'delete' LOOP
    EXECUTE 'SELECT count(*) FROM ' || compliance.deletion_source(t.table_name) INTO n USING 'd2300000-0000-0000-0000-000000000000'::uuid;
    IF n <> 0 OR t.rows_after <> 0 THEN RAISE EXCEPTION 'FAIL: % still holds % rows', t.table_name, n; END IF;
  END LOOP;
  PERFORM test.ok(true, 'every deleted table holds none of the customer''s rows (counted again as the superuser, past row-level security)');
END $$;
SELECT test.ok((SELECT count(*) FROM content.assets WHERE tenant_id = 'd2300000-0000-0000-0000-000000000000') = 0
               AND (SELECT count(*) FROM intelligence.evidence_items WHERE tenant_id = 'd2300000-0000-0000-0000-000000000000') = 0
               AND (SELECT count(*) FROM intelligence.custody_events WHERE tenant_id = 'd2300000-0000-0000-0000-000000000000') = 0
               AND (SELECT count(*) FROM identity.memberships WHERE tenant_id = 'd2300000-0000-0000-0000-000000000000') = 0
               AND (SELECT count(*) FROM events.outbox WHERE tenant_id = 'd2300000-0000-0000-0000-000000000000') = 0,
  'content, evidence records and their custody, memberships and the outbox are gone');
SELECT test.ok((SELECT array_agg(case_type) FROM compliance.compliance_cases WHERE tenant_id = 'd2300000-0000-0000-0000-000000000000') = ARRAY['exit']
               AND (SELECT rows_before = 2 AND rows_after = 1 AND deleted_rows = 1 FROM compliance.tenant_deletion_tables
                     WHERE tenant_id = 'd2300000-0000-0000-0000-000000000000' AND table_name = 'compliance.compliance_cases'),
  'of the compliance cases only the exit case is kept');
SELECT test.ok((SELECT count(*) FROM commercial.contracts WHERE tenant_id = 'd2300000-0000-0000-0000-000000000000') = 1
               AND (SELECT count(*) FROM commercial.licences WHERE tenant_id = 'd2300000-0000-0000-0000-000000000000') = 1
               AND (SELECT count(*) FROM commercial.data_export_requests WHERE tenant_id = 'd2300000-0000-0000-0000-000000000000') = 1
               AND (SELECT status FROM organisation.tenants WHERE id = 'd2300000-0000-0000-0000-000000000000') = 'terminated',
  'statutory commercial records, the exit export record and the tombstone remain');
SELECT test.ok((SELECT count(*) FROM compliance.audit_events WHERE tenant_id = 'd2300000-0000-0000-0000-000000000000') = 3
               AND compliance.verify_audit_chain('d2300000-0000-0000-0000-000000000000') IS NULL,
  'the audit chain is retained whole and still verifies; its actors are pseudonymous ids');
SELECT test.ok(NOT EXISTS (SELECT 1 FROM a_before b WHERE b.n <> (xpath('/row/c/text()', query_to_xml('SELECT count(*) AS c FROM '
                 || replace(compliance.deletion_source(b.table_name), '$1', quote_literal('a0000000-0000-0000-0000-000000000000')), false, true, '')))[1]::text::bigint),
  'tenant A''s rows are untouched in every table');
SELECT test.ok((SELECT count(*) FROM identity.memberships WHERE user_id = '11111111-0000-0000-0000-000000002303') = 1,
  'the shared person keeps their membership of tenant A');

-- ---------------------------------------------------------------- key step and certificate
SELECT test.as_actor('thyron_platform_admin', NULL, NULL, '99999999-0000-0000-0000-000000002301');
CREATE TEMP TABLE cert (body text);
GRANT ALL ON cert TO PUBLIC;
INSERT INTO cert
SELECT jsonb_build_object('format', 'thyron.deletion-certificate/1', 'deletion_id', d.id, 'tenant_id', d.tenant_id, 'issued_by', '99999999-0000-0000-0000-000000002301',
         'export', jsonb_build_object('export_id', d.export_id, 'manifest_sha256', d.export_manifest_sha256),
         'key_destruction', jsonb_build_object('outcome', 'scheduled_for_destruction'),
         'tables', (SELECT jsonb_agg(jsonb_build_object('table', t.table_name, 'disposition', t.disposition, 'rows_before', t.rows_before, 'rows_after', t.rows_after,
                      'deleted_rows', t.deleted_rows, 'anonymised_rows', t.anonymised_rows)) FROM compliance.tenant_deletion_tables t WHERE t.deletion_id = d.id),
         'objects', (SELECT jsonb_agg(jsonb_build_object('ref', o.ref, 'sha256', o.sha256, 'state', o.state, 'version_id', o.version_id,
                      'retain_until', to_char(o.retain_until AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))) FROM compliance.tenant_deletion_objects o WHERE o.deletion_id = d.id))::text
  FROM compliance.tenant_deletions d WHERE d.tenant_id = 'd2300000-0000-0000-0000-000000000000';
SELECT test.fails($$SELECT compliance.issue_deletion_certificate(d.id, (SELECT body FROM cert)) FROM compliance.tenant_deletions d WHERE d.tenant_id = 'd2300000-0000-0000-0000-000000000000'$$,
  '23514', 'no certificate before the key step is recorded [compliance.key_step_required]');
SELECT test.fails($$SELECT compliance.record_key_destruction(d.id, 'scheduled_for_destruction', 'key/tenant-d23', NULL, 'Deletion scheduled') FROM compliance.tenant_deletions d
                    WHERE d.tenant_id = 'd2300000-0000-0000-0000-000000000000'$$,
  '23514', 'a scheduled destruction gives its date [compliance.key_step_invalid]');
SELECT test.succeeds($$SELECT compliance.record_key_destruction(d.id, 'scheduled_for_destruction', 'key/tenant-d23', now() + interval '30 days',
                       'Key service deletion request kd-123, pending window 30 days, by Admin 23 with a second officer') FROM compliance.tenant_deletions d
                       WHERE d.tenant_id = 'd2300000-0000-0000-0000-000000000000'$$,
  'the person who scheduled the key''s destruction records it with its evidence');
SELECT test.fails($$SELECT compliance.issue_deletion_certificate(d.id, replace((SELECT body FROM cert), '"rows_before": 7', '"rows_before": 6'))
                    FROM compliance.tenant_deletions d WHERE d.tenant_id = 'd2300000-0000-0000-0000-000000000000'$$,
  '23514', 'a certificate whose counts differ from the deletion''s is refused [compliance.certificate_invalid]');
SELECT test.fails($$SELECT compliance.issue_deletion_certificate(d.id, replace((SELECT body FROM cert), '"absent"', '"deleted"'))
                    FROM compliance.tenant_deletions d WHERE d.tenant_id = 'd2300000-0000-0000-0000-000000000000'$$,
  '23514', 'a certificate that calls an object something else than what the store showed is refused');
SELECT test.ok((SELECT compliance.issue_deletion_certificate(d.id, (SELECT body FROM cert)) FROM compliance.tenant_deletions d
                 WHERE d.tenant_id = 'd2300000-0000-0000-0000-000000000000') = encode(sha256(convert_to((SELECT body FROM cert), 'UTF8')), 'hex'),
  'the certificate is issued; its hash is the SHA-256 of its text');
SELECT test.ok((SELECT status = 'completed' AND completed_by = '99999999-0000-0000-0000-000000002301' FROM compliance.tenant_deletions
                 WHERE tenant_id = 'd2300000-0000-0000-0000-000000000000'), 'the deletion is completed');
RESET ROLE;
SELECT test.fails($$UPDATE compliance.tenant_deletions SET key_evidence = 'changed later' WHERE tenant_id = 'd2300000-0000-0000-0000-000000000000'$$,
  '23514', 'a completed deletion never changes, even for the owner of the tables [compliance.immutable]');
SELECT test.fails($$DELETE FROM compliance.tenant_deletion_tables WHERE tenant_id = 'd2300000-0000-0000-0000-000000000000'$$,
  '42501', 'its records are never deleted');

-- ---------------------------------------------------------------- the customer reads it
SELECT test.as_actor('thyron_app', NULL, NULL, NULL);
SELECT test.ok((SELECT count(*) FROM compliance.deletion_certificates_for('idp|owner23')) = 1
               AND (SELECT certificate_sha256 FROM compliance.deletion_certificates_for('idp|owner23'))
                   = encode(sha256(convert_to((SELECT body FROM cert), 'UTF8')), 'hex'),
  'the former owner reads the certificate by their sign-in subject, while the tombstone remains');
SELECT test.ok((SELECT count(*) FROM compliance.deletion_certificates_for('idp|editor23')) = 0
               AND (SELECT count(*) FROM compliance.deletion_certificates_for('erased:11111111-0000-0000-0000-000000002301')) = 0
               AND (SELECT count(*) FROM compliance.deletion_certificates_for('')) = 0,
  'nobody else does');
RESET ROLE;
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000000001', 'tenant');
SELECT test.ok((SELECT count(*) FROM compliance.tenant_deletions) = 0 AND (SELECT count(*) FROM compliance.tenant_deletion_tables) = 0,
  'another customer sees nothing of the deletion');
RESET ROLE;
ROLLBACK;
