-- Milestone M18, workstream E1 (migration 0035): the contract lifecycle of
-- specification 11 §4.2, §9.1, §9.4, §10.3, §16 and §17. The §16 approval
-- matrix is data; approvals are named, by capacity, from someone other than
-- the recorder, on the exact terms; signing needs the §9.1 documents;
-- amendments apply on their effective date; maintenance gates a perpetual
-- licence's updates; milestone payments stay within 100% and are accepted
-- only by the customer's acceptor or by THYRON with evidence; renewal alerts
-- are raised at the contracted windows by the control plane's own login
-- (C-003, C-006, C-008, C-011).
BEGIN;
CREATE ROLE thyron_test_lifecycle LOGIN IN ROLE thyron_commercial_lifecycle;
CREATE ROLE thyron_test_app_login29 LOGIN IN ROLE thyron_app;

-- ---------------------------------------------------------------- fixtures (as the superuser)
INSERT INTO global.platform_operators (id, external_identity_id, display_name, kind, role_code, status) VALUES
  ('99999999-0000-0000-0000-000000003501', 'staff|super35',  'Super 35',       'human', 'platform_super_admin', 'active'),
  ('99999999-0000-0000-0000-000000003502', 'staff|seller35', 'Sol Seller',     'human', 'commercial_admin',     'active'),
  ('99999999-0000-0000-0000-000000003503', 'staff|cm35',     'Carla Commerce', 'human', 'commercial_admin',     'active'),
  ('99999999-0000-0000-0000-000000003504', 'staff|legal35',  'Lee Legal',      'human', 'commercial_admin',     'active'),
  ('99999999-0000-0000-0000-000000003505', 'staff|board35',  'Bo Board',       'human', 'commercial_admin',     'active'),
  ('99999999-0000-0000-0000-000000003506', 'staff|sec35',    'Sam Security',   'human', 'commercial_admin',     'active'),
  ('99999999-0000-0000-0000-000000003507', 'staff|exec35',   'Eve Exec',       'human', 'commercial_admin',     'active'),
  ('99999999-0000-0000-0000-000000003508', 'staff|ops35',    'Ops 35',         'human', 'platform_operator',    'active');
INSERT INTO identity.users (id, external_identity_id, email, display_name) VALUES
  ('22222222-0000-0000-0000-000000000035', 'idp|b-writer35', 'writer35@b.test', 'Writer B');
INSERT INTO identity.memberships (tenant_id, user_id, workspace_id, role_code) VALUES
  ('b0000000-0000-0000-0000-000000000000', '22222222-0000-0000-0000-000000000001', NULL, 'contract_manager'),
  ('b0000000-0000-0000-0000-000000000000', '22222222-0000-0000-0000-000000000035', 'b0000000-0000-0000-0000-00000000b001', 'content_creator');
INSERT INTO global.product_versions (id, version, channel, released_at) VALUES
  ('b3500000-0000-0000-0000-0000000b0001', '9.1.0', 'stable', now() - interval '10 days'),
  ('b3500000-0000-0000-0000-0000000b0002', '9.2.0', 'stable', now() - interval '32 days'),
  ('b3500000-0000-0000-0000-0000000b0003', '9.3.0', 'stable', now() - interval '100 days'),
  ('b3500000-0000-0000-0000-0000000b0004', '9.4.0', 'stable', NULL);
-- Records an approval as the given staff member (the approver is the signed-in one).
CREATE FUNCTION pg_temp.approve(p_contract uuid, p_subject text, p_subject_id uuid, p_capacity text, p_actor uuid, p_ref text DEFAULT NULL,
                                p_delegated boolean DEFAULT false, p_decision text DEFAULT 'approved') RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('app.actor_id', p_actor::text, true);
  INSERT INTO commercial.contract_approvals (contract_id, subject, subject_id, capacity, decision, delegated, decision_reference)
  VALUES (p_contract, p_subject, p_subject_id, p_capacity, p_decision, p_delegated, p_ref);
  PERFORM set_config('app.actor_id', '99999999-0000-0000-0000-000000003502', true);
END $$;

-- ---------------------------------------------------------------- the §16 matrix is data
SELECT test.ok((SELECT array_agg(authority ORDER BY rule_code) FROM commercial.required_authorities('contract', '{"edition": "national"}')) = '{board_or_delegated}',
  'a national contract needs the board or delegated authority');
SELECT test.ok((SELECT array_agg(authority ORDER BY rule_code) FROM commercial.required_authorities('licence',
  '{"licence_model": "perpetual", "edition": "national", "exclusive": false, "transferable": false}')) = '{board}', 'a perpetual national licence needs the board');
SELECT test.ok((SELECT array_agg(authority ORDER BY rule_code) FROM commercial.required_authorities('licence',
  '{"licence_model": "perpetual", "edition": "sovereign", "exclusive": true, "transferable": false}')) = '{board,board,executive_legal_security}',
  'an exclusive perpetual sovereign licence needs the board and executive, legal and security approval');
SELECT test.ok((SELECT array_agg(authority) FROM commercial.required_authorities('ip_schedule', '{"ownership": "assigned_to_customer"}')) = '{board}',
  'an IP assignment needs the board');
SELECT test.ok((SELECT array_agg(authority) FROM commercial.required_authorities('subcontract', '{"major": true}')) = '{contract_and_security}',
  'major subcontracting needs contract and security approval');
SELECT test.fails($$UPDATE global.approval_rules SET authority = 'commercial_management' WHERE code = 'exclusive_licence'$$, '42501',
  'the matrix changes only by migration');
SELECT test.ok((SELECT count(DISTINCT document_type) FROM global.contract_document_requirements WHERE contract_type = 'programme') = 14
  AND (SELECT count(*) FROM global.service_level_objectives) = 14, 'a programme contract needs all 14 §9.1 documents; the 13 SLOs and the synthetic-journeys SLO (M22) are recorded');

-- ---------------------------------------------------------------- approver capacities: granted by a super administrator
SET LOCAL ROLE thyron_commercial_admin;
SELECT set_config('app.actor_id', '99999999-0000-0000-0000-000000003502', true);
SELECT test.fails($$INSERT INTO global.approver_capacities (operator_id, capacity, title, grant_reason)
  VALUES ('99999999-0000-0000-0000-000000003502', 'board', 'Myself', 'I approve my own deals')$$, '42501', 'a commercial administrator grants no capacity, not even to itself');
RESET ROLE;
SET LOCAL ROLE thyron_platform_admin;
SELECT set_config('app.actor_id', '99999999-0000-0000-0000-000000003508', true);
SELECT test.fails($$INSERT INTO global.approver_capacities (operator_id, capacity, title, grant_reason)
  VALUES ('99999999-0000-0000-0000-000000003503', 'commercial', 'Head of commercial', 'Named approver')$$, '42501', 'nor does a platform operator');
SELECT set_config('app.actor_id', '99999999-0000-0000-0000-000000003501', true);
SELECT test.fails($$INSERT INTO global.approver_capacities (operator_id, capacity, title, grant_reason)
  VALUES ('99999999-0000-0000-0000-000000003508', 'commercial', 'Operator', 'Not a commercial administrator')$$, '23514', 'approvers are commercial administrators');
SELECT test.succeeds($$INSERT INTO global.approver_capacities (operator_id, capacity, title, grant_reason) VALUES
  ('99999999-0000-0000-0000-000000003502', 'commercial', 'Account director',   'Named approver for commercial terms'),
  ('99999999-0000-0000-0000-000000003503', 'commercial', 'Head of commercial', 'Named approver for commercial terms'),
  ('99999999-0000-0000-0000-000000003504', 'legal',      'General counsel',    'Named approver for legal terms'),
  ('99999999-0000-0000-0000-000000003505', 'board',      'Board secretary',    'Records board resolutions'),
  ('99999999-0000-0000-0000-000000003506', 'security',   'Chief information security officer', 'Named approver for security terms'),
  ('99999999-0000-0000-0000-000000003507', 'executive',  'Chief executive',    'Named approver for executive decisions')$$, 'a super administrator names the approvers');
SELECT test.ok((SELECT bool_and(granted_by = '99999999-0000-0000-0000-000000003501') FROM global.approver_capacities), 'who granted each is the signed-in super administrator');
RESET ROLE;

-- ---------------------------------------------------------------- a contract: documents, approvals, signature
SET LOCAL ROLE thyron_commercial_admin;
SELECT set_config('app.actor_id', '99999999-0000-0000-0000-000000003502', true);
SELECT test.succeeds($$INSERT INTO commercial.contracts (id, tenant_id, reference, contract_type, currency, term_start, term_end, total_contract_value_minor)
  VALUES ('b3500000-0000-0000-0000-0000000c0001', 'b0000000-0000-0000-0000-000000000000', 'B-MSA-35', 'master_services', 'EUR',
          current_date - 300, current_date + 400, 50000000)$$, 'a contract is drafted without naming its authority');
SELECT test.ok((SELECT edition = 'enterprise' AND approval_authority = 'commercial_and_legal' AND created_by = '99999999-0000-0000-0000-000000003502'
                  AND renewal_notice_days = '{90,30}' FROM commercial.contracts WHERE id = 'b3500000-0000-0000-0000-0000000c0001'),
  'its edition is the customer''s, its authority follows from the matrix and its recorder is the signed-in staff member');
SELECT test.fails($$UPDATE commercial.contracts SET status = 'signed' WHERE id = 'b3500000-0000-0000-0000-0000000c0001'$$, '23514',
  'it is not signed without its documents');
SELECT test.ok(commercial.missing_contract_documents('b3500000-0000-0000-0000-0000000c0001', 'signature') =
  '{data_processing_agreement,exit_transition_schedule,master_services_agreement,security_data_residency_schedule,service_level_agreement,software_licence_agreement}',
  'the documents a master services contract needs are data');
INSERT INTO commercial.contract_documents (contract_id, document_type, title, storage_key, content_sha256)
SELECT 'b3500000-0000-0000-0000-0000000c0001', d, initcap(replace(d, '_', ' ')), 'contracts/b-msa-35/' || d || '-v1.pdf', encode(sha256(convert_to(d, 'UTF8')), 'hex')
  FROM unnest(ARRAY['master_services_agreement', 'software_licence_agreement', 'data_processing_agreement', 'security_data_residency_schedule',
                    'service_level_agreement', 'exit_transition_schedule']) d;
SELECT test.succeeds($$INSERT INTO commercial.contract_documents (contract_id, document_type, storage_key, content_sha256)
  VALUES ('b3500000-0000-0000-0000-0000000c0001', 'master_services_agreement', 'contracts/b-msa-35/msa-v2.pdf', repeat('b', 64))$$, 'a document gets a new version');
SELECT test.ok((SELECT max(version) = 2 AND bool_and(recorded_by = '99999999-0000-0000-0000-000000003502') FROM commercial.contract_documents
  WHERE contract_id = 'b3500000-0000-0000-0000-0000000c0001' AND document_type = 'master_services_agreement'), 'numbered by the database, with who recorded it');
SELECT test.fails($$UPDATE commercial.contract_documents SET storage_key = 'elsewhere/x.pdf' WHERE contract_id = 'b3500000-0000-0000-0000-0000000c0001'$$, '42501',
  'a recorded document never changes');
SELECT test.fails($$UPDATE commercial.contracts SET status = 'signed' WHERE id = 'b3500000-0000-0000-0000-0000000c0001'$$, '23514',
  'nor is it signed without its approvals');
SELECT test.fails($$SELECT pg_temp.approve('b3500000-0000-0000-0000-0000000c0001', 'contract', NULL, 'commercial', '99999999-0000-0000-0000-000000003502')$$, '23514',
  'whoever recorded the contract does not approve it (two-person rule)');
SELECT test.fails($$SELECT pg_temp.approve('b3500000-0000-0000-0000-0000000c0001', 'contract', NULL, 'legal', '99999999-0000-0000-0000-000000003503')$$, '42501',
  'an approver approves only in a capacity they hold');
SELECT test.succeeds($$SELECT pg_temp.approve('b3500000-0000-0000-0000-0000000c0001', 'contract', NULL, 'commercial', '99999999-0000-0000-0000-000000003503')$$,
  'commercial management approves');
SELECT test.succeeds($$SELECT pg_temp.approve('b3500000-0000-0000-0000-0000000c0001', 'contract', NULL, 'legal', '99999999-0000-0000-0000-000000003504')$$,
  'legal approves');
SELECT test.ok((SELECT bool_and(approver_name IN ('Carla Commerce', 'Lee Legal') AND approver_title IN ('Head of commercial', 'General counsel'))
  FROM commercial.contract_approvals WHERE contract_id = 'b3500000-0000-0000-0000-0000000c0001'), 'each approval names the person and their position');
SELECT test.fails($$UPDATE commercial.contract_approvals SET decision = 'refused'$$, '42501', 'approvals are append-only');
-- The terms change after approval: the approvals no longer count.
SELECT test.succeeds($$UPDATE commercial.contracts SET total_contract_value_minor = 55000000 WHERE id = 'b3500000-0000-0000-0000-0000000c0001'$$, 'the draft''s value changes');
SELECT test.fails($$UPDATE commercial.contracts SET status = 'signed' WHERE id = 'b3500000-0000-0000-0000-0000000c0001'$$, '23514',
  'approvals of the old terms do not sign the new ones');
SELECT pg_temp.approve('b3500000-0000-0000-0000-0000000c0001', 'contract', NULL, 'commercial', '99999999-0000-0000-0000-000000003503');
SELECT pg_temp.approve('b3500000-0000-0000-0000-0000000c0001', 'contract', NULL, 'legal', '99999999-0000-0000-0000-000000003504', NULL, false, 'refused');
SELECT test.fails($$UPDATE commercial.contracts SET status = 'signed' WHERE id = 'b3500000-0000-0000-0000-0000000c0001'$$, '23514', 'a refusal blocks signature');
SELECT pg_temp.approve('b3500000-0000-0000-0000-0000000c0001', 'contract', NULL, 'legal', '99999999-0000-0000-0000-000000003504');
SELECT test.fails($$UPDATE commercial.contracts SET status = 'signed', approved_by = 'The board' WHERE id = 'b3500000-0000-0000-0000-0000000c0001'$$, '23514',
  'nobody types who approved it');
SELECT test.succeeds($$UPDATE commercial.contracts SET status = 'signed' WHERE id = 'b3500000-0000-0000-0000-0000000c0001'$$, 'the contract is signed');
SELECT test.ok((SELECT approved_by = 'commercial: Carla Commerce (Head of commercial); legal: Lee Legal (General counsel)' AND signed_at IS NOT NULL
  FROM commercial.contracts WHERE id = 'b3500000-0000-0000-0000-0000000c0001'), 'approved_by is written from the named approvals');
SELECT test.succeeds($$UPDATE commercial.contracts SET status = 'active' WHERE id = 'b3500000-0000-0000-0000-0000000c0001'$$, 'and becomes active');
SELECT test.fails($$UPDATE commercial.contracts SET term_end = current_date + 900 WHERE id = 'b3500000-0000-0000-0000-0000000c0001'$$, '23514',
  'a signed contract''s end date changes only by amendment');
SELECT test.fails($$INSERT INTO commercial.contract_documents (contract_id, document_type, storage_key, content_sha256)
  VALUES ('b3500000-0000-0000-0000-0000000c0001', 'service_level_agreement', 'contracts/b-msa-35/sla-v2.pdf', repeat('c', 64))$$, '23514',
  'after signature a document is recorded only under an amendment');

-- ---------------------------------------------------------------- licences under the §16 matrix
SELECT test.succeeds($$INSERT INTO commercial.licences (id, tenant_id, contract_id, licence_model, edition, licensed_entity, term_months, term_start, term_end)
  VALUES ('b3500000-0000-0000-0000-0000000e0001', 'b0000000-0000-0000-0000-000000000000', 'b3500000-0000-0000-0000-0000000c0001', 'subscription', 'enterprise',
          'Tenant B Company', 12, current_date - 300, (current_date - 300 + interval '12 months')::date)$$, 'a subscription is issued under the signed contract');
SELECT test.succeeds($$INSERT INTO commercial.licences (id, tenant_id, contract_id, licence_model, edition, licensed_entity, licensed_version_scope, term_start)
  VALUES ('b3500000-0000-0000-0000-0000000e0002', 'b0000000-0000-0000-0000-000000000000', 'b3500000-0000-0000-0000-0000000c0001', 'perpetual', 'enterprise',
          'Tenant B Company', '>=9.0.0 <10.0.0', current_date - 400)$$, 'and a perpetual enterprise licence');
SELECT test.fails($$INSERT INTO commercial.licences (tenant_id, contract_id, licence_model, edition, licensed_entity, licensed_version_scope, term_start)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-0000000c0001', 'perpetual', 'national', 'Ministry of Information', '>=9.0.0 <10.0.0', current_date)$$,
  '42501', 'a perpetual national licence needs the board''s recorded approval');
SELECT test.fails($$SELECT pg_temp.approve('a0000000-0000-0000-0000-0000000c0001', 'contract', NULL, 'board', '99999999-0000-0000-0000-000000003505')$$, '23514',
  'a board approval names its resolution');
SELECT pg_temp.approve('a0000000-0000-0000-0000-0000000c0001', 'contract', NULL, 'executive', '99999999-0000-0000-0000-000000003507', 'Delegation D-7', true);
SELECT test.fails($$INSERT INTO commercial.licences (tenant_id, contract_id, licence_model, edition, licensed_entity, licensed_version_scope, term_start)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-0000000c0001', 'perpetual', 'national', 'Ministry of Information', '>=9.0.0 <10.0.0', current_date)$$,
  '42501', 'a delegated executive approval is not the board''s');
SELECT pg_temp.approve('a0000000-0000-0000-0000-0000000c0001', 'contract', NULL, 'board', '99999999-0000-0000-0000-000000003505', 'Board resolution 2027/04');
SELECT test.succeeds($$INSERT INTO commercial.licences (id, tenant_id, contract_id, licence_model, edition, licensed_entity, licensed_version_scope, term_start)
  VALUES ('b3500000-0000-0000-0000-0000000e0003', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-0000000c0001', 'perpetual', 'national',
          'Ministry of Information', '>=9.0.0 <10.0.0', current_date)$$, 'with the board''s resolution recorded, it is issued');
RESET ROLE;
INSERT INTO commercial.licence_entitlements (licence_id, tenant_id, jurisdictions, environments, institutional_users, deployment_model, support_entitlement, audit_rights)
VALUES ('b3500000-0000-0000-0000-0000000e0001', 'b0000000-0000-0000-0000-000000000000', '{ZZ}', 1, 50, 'vendor_operated', 'Standard support', 'Annual audit');

-- ---------------------------------------------------------------- milestones (§9.4)
SET LOCAL ROLE thyron_commercial_admin;
SELECT set_config('app.actor_id', '99999999-0000-0000-0000-000000003502', true);
SELECT test.succeeds($$INSERT INTO commercial.contract_milestones (id, contract_id, sequence, name, payment_percentage, acceptance_criteria) VALUES
  ('b3500000-0000-0000-0000-0000000d0001', 'b3500000-0000-0000-0000-0000000c0001', 1, 'Installed', 60, 'Installation report signed by the customer'),
  ('b3500000-0000-0000-0000-0000000d0002', 'b3500000-0000-0000-0000-0000000c0001', 2, 'Go-live', 40, 'Go-live certificate signed by the customer')$$,
  'milestones of 60% and 40% are recorded');
SELECT test.fails($$INSERT INTO commercial.contract_milestones (contract_id, sequence, name, payment_percentage, acceptance_criteria)
  VALUES ('b3500000-0000-0000-0000-0000000c0001', 3, 'Extra', 1, 'One more payment')$$, '23514', 'payments never add up to more than 100%');
SELECT test.fails($$UPDATE commercial.contract_milestones SET payment_percentage = 41 WHERE id = 'b3500000-0000-0000-0000-0000000d0002'$$, '23514', 'not by raising one either');
SELECT test.fails($$UPDATE commercial.contract_milestones SET accepted_at = now() WHERE id = 'b3500000-0000-0000-0000-0000000d0001'$$, '23514',
  'THYRON records an acceptance only with its evidence');
SELECT test.fails($$UPDATE commercial.contract_milestones SET accepted_by = 'The customer' WHERE id = 'b3500000-0000-0000-0000-0000000d0001'$$, '42501',
  'and never types who accepted');
SELECT test.succeeds($$UPDATE commercial.contract_milestones SET accepted_at = now(), acceptance_evidence_ref = 'Signed report IR-35', acceptance_evidence_sha256 = repeat('d', 64)
  WHERE id = 'b3500000-0000-0000-0000-0000000d0001'$$, 'with the signed report''s reference and hash, it is recorded');
SELECT test.ok((SELECT acceptance_route = 'staff_with_evidence' AND accepted_by_operator = '99999999-0000-0000-0000-000000003502' AND accepted_by LIKE 'Sol Seller (THYRON%'
  FROM commercial.contract_milestones WHERE id = 'b3500000-0000-0000-0000-0000000d0001'), 'by the signed-in staff member, on that evidence');
SELECT test.fails($$UPDATE commercial.contract_milestones SET name = 'Renamed' WHERE id = 'b3500000-0000-0000-0000-0000000d0001'$$, '23514', 'an accepted milestone never changes');
RESET ROLE;
SELECT test.as_actor('thyron_app', 'b0000000-0000-0000-0000-000000000000', NULL, '22222222-0000-0000-0000-000000000035', 'tenant');
SELECT test.fails($$SELECT commercial.accept_milestone('b3500000-0000-0000-0000-0000000d0002', NULL, NULL)$$, '42501', 'a customer user without an acceptor role cannot accept');
SELECT test.fails($$UPDATE commercial.contract_milestones SET accepted_at = now() WHERE id = 'b3500000-0000-0000-0000-0000000d0002'$$, '42501', 'nor write the acceptance');
RESET ROLE;
SELECT test.as_actor('thyron_app', 'b0000000-0000-0000-0000-000000000000', NULL, '22222222-0000-0000-0000-000000000001', 'tenant');
SELECT test.succeeds($$SELECT commercial.accept_milestone('b3500000-0000-0000-0000-0000000d0002', 'Go-live certificate GL-1', 'Accepted at the steering board')$$,
  'the customer''s contract manager accepts');
SELECT test.fails($$SELECT commercial.accept_milestone('b3500000-0000-0000-0000-0000000d0002', NULL, NULL)$$, '23514', 'once');
SELECT test.ok((SELECT accepted_by = 'User B (Contract Manager)' AND acceptance_route = 'customer' AND accepted_by_user = '22222222-0000-0000-0000-000000000001'
  FROM commercial.contract_milestones WHERE id = 'b3500000-0000-0000-0000-0000000d0002'), 'the acceptor is the signed-in member, with their role');
SELECT test.fails($$SELECT count(*) FROM commercial.contract_approvals$$, '42501', 'customers do not read THYRON''s approval records');
RESET ROLE;
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '22222222-0000-0000-0000-000000000001', 'tenant');
SELECT test.fails($$SELECT commercial.accept_milestone('b3500000-0000-0000-0000-0000000d0001', NULL, NULL)$$, 'P0002', 'nor accept another customer''s milestone');
RESET ROLE;

-- ---------------------------------------------------------------- amendments (C-008)
SET LOCAL ROLE thyron_commercial_admin;
SELECT set_config('app.actor_id', '99999999-0000-0000-0000-000000003502', true);
SELECT test.fails($$INSERT INTO commercial.contract_amendments (contract_id, effective_at, summary, changes)
  VALUES ('b3500000-0000-0000-0000-0000000c0001', current_date + 1, 'Change the currency', '{"contract": {"currency": "USD"}}')$$, '23514',
  'an amendment changes only what amendments may change');
SELECT test.fails($$INSERT INTO commercial.contract_amendments (contract_id, effective_at, summary, changes)
  VALUES ('b3500000-0000-0000-0000-0000000c0001', current_date + 1, 'Users for a licence of another contract',
          '{"licence_terms": [{"licence_id": "a0000000-0000-0000-0000-0000000e0001", "set": {"institutional_users": 9}}]}')$$, '23514',
  'and only licences of its own contract');
SELECT test.succeeds($$INSERT INTO commercial.contract_amendments (id, contract_id, effective_at, summary, changes)
  VALUES ('b3500000-0000-0000-0000-0000000a0001', 'b3500000-0000-0000-0000-0000000c0001', current_date + 1, 'Two more years and 80 users',
          jsonb_build_object('contract', jsonb_build_object('term_end', (current_date + 765)::text, 'total_contract_value_minor', 80000000),
                             'licence_terms', jsonb_build_array(jsonb_build_object('licence_id', 'b3500000-0000-0000-0000-0000000e0001',
                                                                                    'set', jsonb_build_object('institutional_users', 80)))))$$,
  'an amendment of the end date, value and licence users is recorded');
SELECT test.ok((SELECT amendment_no = 1 AND status = 'draft' AND recorded_by = '99999999-0000-0000-0000-000000003502' AND approved_by IS NULL
  FROM commercial.contract_amendments WHERE id = 'b3500000-0000-0000-0000-0000000a0001'), 'numbered, as a draft, with its recorder');
SELECT test.fails($$UPDATE commercial.contract_amendments SET status = 'approved' WHERE id = 'b3500000-0000-0000-0000-0000000a0001'$$, '23514',
  'it is approved only with the contract''s approvals');
SELECT pg_temp.approve('b3500000-0000-0000-0000-0000000c0001', 'amendment', 'b3500000-0000-0000-0000-0000000a0001', 'commercial', '99999999-0000-0000-0000-000000003503');
SELECT pg_temp.approve('b3500000-0000-0000-0000-0000000c0001', 'amendment', 'b3500000-0000-0000-0000-0000000a0001', 'legal', '99999999-0000-0000-0000-000000003504');
SELECT test.succeeds($$UPDATE commercial.contract_amendments SET status = 'approved' WHERE id = 'b3500000-0000-0000-0000-0000000a0001'$$, 'then it is approved');
SELECT test.fails($$UPDATE commercial.contract_amendments SET summary = 'Three more years' WHERE id = 'b3500000-0000-0000-0000-0000000a0001'$$, '23514',
  'an approved amendment never changes');
SELECT test.fails($$UPDATE commercial.contract_amendments SET status = 'applied' WHERE id = 'b3500000-0000-0000-0000-0000000a0001'$$, '23514',
  'staff do not mark it applied');
SELECT test.ok((SELECT count(*) FROM commercial.apply_due_amendments('b3500000-0000-0000-0000-0000000c0001')) = 0
  AND (SELECT term_end = current_date + 400 FROM commercial.contracts WHERE id = 'b3500000-0000-0000-0000-0000000c0001'), 'it takes effect on its effective date, not before');
-- A second, document-only amendment: the maintenance agreement, an SLA commitment and an IP schedule.
SELECT test.succeeds($$INSERT INTO commercial.contract_amendments (id, contract_id, effective_at, summary)
  VALUES ('b3500000-0000-0000-0000-0000000a0002', 'b3500000-0000-0000-0000-0000000c0001', current_date, 'Maintenance agreement, SLA and custom work')$$, 'a second amendment');
SELECT test.succeeds($$INSERT INTO commercial.contract_documents (contract_id, document_type, storage_key, content_sha256, amendment_id)
  VALUES ('b3500000-0000-0000-0000-0000000c0001', 'maintenance_support_agreement', 'contracts/b-msa-35/maintenance-v1.pdf', repeat('e', 64),
          'b3500000-0000-0000-0000-0000000a0002')$$, 'records the maintenance and support agreement under it');
RESET ROLE;
SELECT test.ok((SELECT count(*) FROM commercial.amendments_apply('b3500000-0000-0000-0000-0000000c0001', current_date + 1)) = 1, 'on its effective date it applies');
SELECT test.ok((SELECT term_end = current_date + 765 AND total_contract_value_minor = 80000000 FROM commercial.contracts WHERE id = 'b3500000-0000-0000-0000-0000000c0001')
  AND (SELECT institutional_users = 80 FROM commercial.licence_entitlements WHERE licence_id = 'b3500000-0000-0000-0000-0000000e0001'),
  'the contract and the licence terms it names change');
SELECT test.ok((SELECT status = 'applied' AND (previous -> 'contract' ->> 'term_end')::date = current_date + 400
                  AND previous -> 'licence_terms' -> 0 -> 'set' ->> 'institutional_users' = '50'
  FROM commercial.contract_amendments WHERE id = 'b3500000-0000-0000-0000-0000000a0001'), 'and the values replaced are kept');
SELECT test.ok((SELECT count(*) FROM events.outbox WHERE event_type = 'contract.amended' AND aggregate_id = 'b3500000-0000-0000-0000-0000000c0001') = 1, 'contract.amended is announced');

-- ---------------------------------------------------------------- SLA, IP schedule, subcontract
SET LOCAL ROLE thyron_commercial_admin;
SELECT set_config('app.actor_id', '99999999-0000-0000-0000-000000003502', true);
SELECT test.fails($$INSERT INTO commercial.sla_commitments (contract_id, metric, target, measurement_period, slo_code, target_value, target_unit)
  VALUES ('b3500000-0000-0000-0000-0000000c0001', 'availability', '99.9%', 'monthly', 'api-availability', 99.9, 'percent')$$, '23514',
  'after signature an SLA commitment needs an amendment');
SELECT test.fails($$INSERT INTO commercial.sla_commitments (contract_id, metric, target, measurement_period, slo_code, amendment_id)
  VALUES ('b3500000-0000-0000-0000-0000000c0001', 'x', '1', 'monthly', 'no-such-slo', 'b3500000-0000-0000-0000-0000000a0002')$$, '23503',
  'and is linked only to an SLO that exists');
SELECT test.succeeds($$INSERT INTO commercial.sla_commitments (contract_id, metric, target, measurement_period, slo_code, target_value, target_unit, service_credit_pct, amendment_id)
  VALUES ('b3500000-0000-0000-0000-0000000c0001', 'API availability', '99.9% monthly', 'monthly', 'api-availability', 99.9, 'percent', 5, 'b3500000-0000-0000-0000-0000000a0002')$$,
  'an SLA commitment linked to the platform''s availability SLO');
SELECT test.fails($$INSERT INTO commercial.ip_schedules (contract_id, deliverable, description, ownership, amendment_id)
  VALUES ('b3500000-0000-0000-0000-0000000c0001', 'Ministry connector', 'A connector for the customer''s registry', 'assigned_to_customer',
          'b3500000-0000-0000-0000-0000000a0002')$$, '23514', 'an IP assignment needs its written agreement and valuation');
SELECT test.fails($$INSERT INTO commercial.ip_schedules (contract_id, deliverable, description, ownership, reusable_platform_improvement, amendment_id)
  VALUES ('b3500000-0000-0000-0000-0000000c0001', 'Search speed-up', 'Faster search for everyone', 'customer_licensed_internal_use', true, 'b3500000-0000-0000-0000-0000000a0002')$$,
  '23514', 'reusable platform improvements stay with THYRON');
SELECT test.succeeds($$INSERT INTO commercial.ip_schedules (id, contract_id, deliverable, description, ownership, agreement_reference, agreement_sha256, valuation_reference, amendment_id)
  VALUES ('b3500000-0000-0000-0000-00000000f001', 'b3500000-0000-0000-0000-0000000c0001', 'Registry connector', 'A connector for the customer''s registry',
          'assigned_to_customer', 'IP assignment agreement IPA-1', repeat('f', 64), 'Valuation V-1', 'b3500000-0000-0000-0000-0000000a0002')$$,
  'an assignment is scheduled with its agreement');
SELECT pg_temp.approve('b3500000-0000-0000-0000-0000000c0001', 'amendment', 'b3500000-0000-0000-0000-0000000a0002', 'commercial', '99999999-0000-0000-0000-000000003503');
SELECT pg_temp.approve('b3500000-0000-0000-0000-0000000c0001', 'amendment', 'b3500000-0000-0000-0000-0000000a0002', 'legal', '99999999-0000-0000-0000-000000003504');
SELECT test.fails($$UPDATE commercial.contract_amendments SET status = 'approved' WHERE id = 'b3500000-0000-0000-0000-0000000a0002'$$, '23514',
  'an amendment waits for its IP schedules');
SELECT pg_temp.approve('b3500000-0000-0000-0000-0000000c0001', 'ip_schedule', 'b3500000-0000-0000-0000-00000000f001', 'commercial', '99999999-0000-0000-0000-000000003503');
SELECT test.fails($$UPDATE commercial.ip_schedules SET status = 'approved' WHERE id = 'b3500000-0000-0000-0000-00000000f001'$$, '23514', 'an IP assignment needs the board');
SELECT pg_temp.approve('b3500000-0000-0000-0000-0000000c0001', 'ip_schedule', 'b3500000-0000-0000-0000-00000000f001', 'board', '99999999-0000-0000-0000-000000003505', 'Board resolution 2027/05');
SELECT test.succeeds($$UPDATE commercial.ip_schedules SET status = 'approved' WHERE id = 'b3500000-0000-0000-0000-00000000f001'$$, 'with the board''s resolution it is approved');
SELECT test.fails($$UPDATE commercial.ip_schedules SET ownership = 'thyron_retained' WHERE id = 'b3500000-0000-0000-0000-00000000f001'$$, '23514', 'an approved IP schedule never changes');
SELECT test.succeeds($$UPDATE commercial.contract_amendments SET status = 'approved' WHERE id = 'b3500000-0000-0000-0000-0000000a0002'$$, 'the second amendment is approved');
SELECT test.succeeds($$INSERT INTO commercial.subcontracts (id, contract_id, subcontractor_name, services, scope, customer_data_access, security_obligations)
  VALUES ('b3500000-0000-0000-0000-00000000f101', 'b3500000-0000-0000-0000-0000000c0001', 'Hosting Partner Ltd', '{implementation}', 'Installs the platform',
          'customer_data', 'ISO 27001, the customer''s security schedule')$$, 'a subcontract touching customer data is recorded');
SELECT test.ok((SELECT major FROM commercial.subcontracts WHERE id = 'b3500000-0000-0000-0000-00000000f101'), 'and is major');
SELECT test.fails($$UPDATE commercial.subcontracts SET status = 'active' WHERE id = 'b3500000-0000-0000-0000-00000000f101'$$, '23514', 'it does not start unapproved');
SELECT pg_temp.approve('b3500000-0000-0000-0000-0000000c0001', 'subcontract', 'b3500000-0000-0000-0000-00000000f101', 'commercial', '99999999-0000-0000-0000-000000003503');
SELECT test.fails($$UPDATE commercial.subcontracts SET status = 'approved' WHERE id = 'b3500000-0000-0000-0000-00000000f101'$$, '23514', 'major subcontracting needs security approval too');
SELECT pg_temp.approve('b3500000-0000-0000-0000-0000000c0001', 'subcontract', 'b3500000-0000-0000-0000-00000000f101', 'security', '99999999-0000-0000-0000-000000003506');
SELECT test.succeeds($$UPDATE commercial.subcontracts SET status = 'approved' WHERE id = 'b3500000-0000-0000-0000-00000000f101'$$, 'contract and security approve');
SELECT test.succeeds($$UPDATE commercial.subcontracts SET status = 'active' WHERE id = 'b3500000-0000-0000-0000-00000000f101'$$, 'then it starts');

-- ---------------------------------------------------------------- maintenance and release entitlement (C-003)
SELECT test.fails($$INSERT INTO commercial.maintenance_periods (licence_id, fee_percentage, period_start, period_end)
  VALUES ('b3500000-0000-0000-0000-0000000e0001', 20, current_date, current_date + 365)$$, '23514', 'a subscription has no maintenance periods');
SELECT test.succeeds($$INSERT INTO commercial.maintenance_periods (id, licence_id, fee_percentage, period_start, period_end) VALUES
  ('b3500000-0000-0000-0000-000000000e01', 'b3500000-0000-0000-0000-0000000e0002', 20, current_date - 400, current_date - 35),
  ('b3500000-0000-0000-0000-000000000e02', 'b3500000-0000-0000-0000-0000000e0002', 20, current_date - 30, current_date + 20)$$,
  'a perpetual licence''s maintenance, under the recorded agreement');
SELECT test.fails($$INSERT INTO commercial.maintenance_periods (licence_id, fee_percentage, period_start, period_end)
  VALUES ('b3500000-0000-0000-0000-0000000e0002', 20, current_date, current_date + 30)$$, '23514', 'periods never overlap');
SELECT test.fails($$UPDATE commercial.maintenance_periods SET status = 'renewed' WHERE id = 'b3500000-0000-0000-0000-000000000e02'$$, '23514',
  'staff do not mark a period renewed or lapsed');
SELECT test.ok(commercial.maintenance_standing('b3500000-0000-0000-0000-0000000e0002') = 'current'
  AND commercial.maintenance_standing('b3500000-0000-0000-0000-0000000e0001') = 'not_applicable', 'maintenance is current; a subscription needs none');
SELECT test.ok(commercial.release_entitlement('b3500000-0000-0000-0000-0000000e0002', 'b3500000-0000-0000-0000-0000000b0001') = 'entitled'
  AND commercial.release_entitlement('b3500000-0000-0000-0000-0000000e0002', 'b3500000-0000-0000-0000-0000000b0003') = 'entitled'
  AND commercial.release_entitlement('b3500000-0000-0000-0000-0000000e0002', 'b3500000-0000-0000-0000-0000000b0002') = 'not_entitled'
  AND commercial.release_entitlement('b3500000-0000-0000-0000-0000000e0002', 'b3500000-0000-0000-0000-0000000b0004') = 'not_released'
  AND commercial.release_entitlement('b3500000-0000-0000-0000-0000000e0001', 'b3500000-0000-0000-0000-0000000b0002') = 'entitled',
  'releases are entitled while maintenance covered their release date; a subscription gets every release');
SELECT test.ok(commercial.updates_entitled_until('b3500000-0000-0000-0000-0000000e0002') = current_date + 20, 'updates are entitled until the end of the latest period');
SELECT test.fails($$INSERT INTO commercial.renewal_alerts (tenant_id, licence_id, due_at) VALUES ('b0000000-0000-0000-0000-000000000000', 'b3500000-0000-0000-0000-0000000e0001', current_date)$$,
  '42501', 'staff do not raise renewal alerts');
RESET ROLE;

-- ---------------------------------------------------------------- the scheduled lifecycle check (C-011)
SET SESSION AUTHORIZATION thyron_test_app_login29;
SELECT test.fails($$SELECT * FROM commercial.run_lifecycle_check('region-a', 0)$$, '42501', 'the application cannot run the lifecycle check');
RESET SESSION AUTHORIZATION;
SELECT set_config('app.actor_id', '', true), set_config('app.tenant_id', '', true), set_config('app.workspace_id', '', true);
SET SESSION AUTHORIZATION thyron_test_lifecycle;
SELECT test.fails($$SELECT count(*) FROM commercial.licences$$, '42501', 'the lifecycle login reads no table');
SELECT test.fails($$SELECT * FROM commercial.apply_due_amendments('b3500000-0000-0000-0000-0000000c0001')$$, '42501', 'nor applies amendments on demand');
SELECT test.ok((SELECT run_status = 'ran' AND (results ->> 'alerts_opened')::integer >= 2 AND (results ->> 'maintenance_lapsed')::integer = 1
  FROM commercial.run_lifecycle_check('region-a', 0)), 'it runs: alerts at the windows, the ended maintenance period lapses');
SELECT test.ok((SELECT run_status FROM commercial.run_lifecycle_check('region-b', 3600)) = 'recent', 'a second region within the spacing does nothing');
SELECT test.ok(commercial.lifecycle_last_run() IS NOT NULL, 'the last run is readable for the staleness alert');
SELECT test.ok((SELECT standing = 'in_term' AND maintenance_standing = 'not_applicable' AND open_alerts = 1 AND national_environment = 'ZZ' AND last_run_at IS NOT NULL
  FROM commercial.lifecycle_snapshot() WHERE licence_id = 'b3500000-0000-0000-0000-0000000e0001'), 'the licence metrics: standing, alerts and the last run');
SELECT test.ok((SELECT maintenance_standing = 'current' AND maintenance_end = current_date + 20 AND term_end IS NULL
  FROM commercial.lifecycle_snapshot() WHERE licence_id = 'b3500000-0000-0000-0000-0000000e0002'), 'and the perpetual licence''s maintenance');
RESET SESSION AUTHORIZATION;
SELECT test.ok((SELECT notice_days = 90 AND due_at = (current_date - 300 + interval '12 months')::date AND status = 'open' FROM commercial.renewal_alerts
  WHERE licence_id = 'b3500000-0000-0000-0000-0000000e0001'), 'the subscription''s alert is at its 90-day window, once');
SELECT test.ok((SELECT notice_days = 30 AND subject = 'maintenance_period' AND maintenance_period_id = 'b3500000-0000-0000-0000-000000000e02' FROM commercial.renewal_alerts
  WHERE licence_id = 'b3500000-0000-0000-0000-0000000e0002'), 'the maintenance period''s at its 30-day window (the nearest that has come)');
SELECT test.ok((SELECT status FROM commercial.maintenance_periods WHERE id = 'b3500000-0000-0000-0000-000000000e01') = 'lapsed', 'the old period is lapsed');
SELECT test.ok((SELECT count(*) FROM events.outbox WHERE event_type IN ('licence.renewal_due', 'maintenance.period.expiring') AND actor_id = 'contract-lifecycle') = 2,
  'licence.renewal_due and maintenance.period.expiring are announced');
SET LOCAL ROLE thyron_commercial_admin;
SELECT set_config('app.actor_id', '99999999-0000-0000-0000-000000003502', true);
SELECT test.succeeds($$UPDATE commercial.renewal_alerts SET status = 'acknowledged' WHERE licence_id = 'b3500000-0000-0000-0000-0000000e0001'$$, 'staff acknowledge an alert');
SELECT test.ok((SELECT acknowledged_by = '99999999-0000-0000-0000-000000003502' AND acknowledged_at IS NOT NULL FROM commercial.renewal_alerts
  WHERE licence_id = 'b3500000-0000-0000-0000-0000000e0001'), 'with who and when');
SELECT test.fails($$UPDATE commercial.renewal_alerts SET status = 'renewed' WHERE licence_id = 'b3500000-0000-0000-0000-0000000e0001'$$, '23514', 'but do not close it');
RESET ROLE;
-- Forty days on: the 30-day window of the subscription; the maintenance has lapsed.
SELECT test.ok((SELECT (r ->> 'alerts_opened')::integer = 1 AND (r ->> 'maintenance_lapsed')::integer = 1 AND (r ->> 'alerts_closed')::integer = 1
  FROM commercial.lifecycle_apply(current_date + 40) r), 'forty days later: one new alert, the maintenance lapses and its alert closes');
SELECT test.ok((SELECT status = 'lapsed' AND closed_at IS NOT NULL FROM commercial.renewal_alerts WHERE licence_id = 'b3500000-0000-0000-0000-0000000e0002'), 'as lapsed');
SELECT test.ok(commercial.maintenance_standing('b3500000-0000-0000-0000-0000000e0002', current_date + 40) = 'lapsed'
  AND (SELECT status FROM commercial.licences WHERE id = 'b3500000-0000-0000-0000-0000000e0002') = 'active',
  'a perpetual licence stays valid when its maintenance lapses (C-003)');
SELECT test.ok((SELECT count(*) FROM commercial.renewal_alerts WHERE licence_id = 'b3500000-0000-0000-0000-0000000e0001' AND notice_days = 30) = 1,
  'the subscription''s 30-day alert is raised once');
SELECT test.ok((SELECT (r ->> 'alerts_opened')::integer = 0 FROM commercial.lifecycle_apply(current_date + 40) r), 'and a second run raises nothing new');
-- A renewal closes the subscription's alerts as renewed.
SET LOCAL ROLE thyron_commercial_admin;
SELECT set_config('app.actor_id', '99999999-0000-0000-0000-000000003502', true);
SELECT test.succeeds($$INSERT INTO commercial.licences (tenant_id, contract_id, licence_model, edition, licensed_entity, term_months, term_start, term_end, renews_licence_id, status)
  VALUES ('b0000000-0000-0000-0000-000000000000', 'b3500000-0000-0000-0000-0000000c0001', 'subscription', 'enterprise', 'Tenant B Company', 12,
          (current_date - 300 + interval '12 months')::date, (current_date - 300 + interval '24 months')::date, 'b3500000-0000-0000-0000-0000000e0001', 'pending')$$,
  'the subscription is renewed');
RESET ROLE;
SELECT test.ok((SELECT (r ->> 'alerts_closed')::integer = 2 FROM commercial.lifecycle_apply(current_date + 41) r), 'the next run closes its two alerts');
SELECT test.ok((SELECT bool_and(status = 'renewed') FROM commercial.renewal_alerts WHERE licence_id = 'b3500000-0000-0000-0000-0000000e0001'), 'as renewed');

-- ---------------------------------------------------------------- a draft IP schedule blocks signature
SET LOCAL ROLE thyron_commercial_admin;
SELECT set_config('app.actor_id', '99999999-0000-0000-0000-000000003502', true);
INSERT INTO commercial.contracts (id, tenant_id, reference, contract_type, currency) VALUES
  ('b3500000-0000-0000-0000-0000000c0002', 'b0000000-0000-0000-0000-000000000000', 'B-AGY-35', 'agency_partner', 'EUR');
INSERT INTO commercial.contract_documents (contract_id, document_type, storage_key, content_sha256)
SELECT 'b3500000-0000-0000-0000-0000000c0002', d, 'contracts/b-agy-35/' || d || '.pdf', repeat('1', 64)
  FROM unnest(ARRAY['master_services_agreement', 'software_licence_agreement', 'data_processing_agreement', 'exit_transition_schedule']) d;
INSERT INTO commercial.ip_schedules (contract_id, deliverable, description, ownership, licence_terms)
VALUES ('b3500000-0000-0000-0000-0000000c0002', 'Custom report', 'A report for the customer', 'customer_licensed_internal_use', 'Internal use, perpetual, non-transferable');
SELECT pg_temp.approve('b3500000-0000-0000-0000-0000000c0002', 'contract', NULL, 'commercial', '99999999-0000-0000-0000-000000003503');
SELECT pg_temp.approve('b3500000-0000-0000-0000-0000000c0002', 'contract', NULL, 'legal', '99999999-0000-0000-0000-000000003504');
SELECT test.fails($$UPDATE commercial.contracts SET status = 'signed' WHERE id = 'b3500000-0000-0000-0000-0000000c0002'$$, '23514',
  'a contract with an unapproved IP schedule is not signed (§10.3)');
RESET ROLE;
ROLLBACK;
