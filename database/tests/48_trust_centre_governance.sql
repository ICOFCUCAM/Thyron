-- Acceptance (migrations 0058 and 0059; M22 workstream A, D-45; review
-- items 212-215): the ethics review required before a sensitive use case is
-- switched on (an extra gate that never replaces the country gate, named
-- reviewers in configurable roles, all must approve, withdrawal), the
-- customer-verifiable audit chain export (fields exactly as hashed), the
-- transparency records (unpublished by default, two people, publishing off
-- until configured, figures only from approved records) and the policy
-- documents (legal text and summary together, two people, never changed).
BEGIN;
INSERT INTO identity.users (id, external_identity_id, email, display_name) VALUES
  ('11111111-0000-0000-0000-000000004801', 'idp|own48',  'own48@a.test',  'Owner 48'),
  ('11111111-0000-0000-0000-000000004802', 'idp|co48',   'co48@a.test',   'Compliance 48'),
  ('11111111-0000-0000-0000-000000004803', 'idp|own48b', 'own48b@a.test', 'Second owner 48'),
  ('11111111-0000-0000-0000-000000004804', 'idp|an48',   'an48@a.test',   'Analyst 48'),
  ('11111111-0000-0000-0000-000000004805', 'idp|aud48',  'aud48@a.test',  'Auditor 48'),
  ('22222222-0000-0000-0000-000000004801', 'idp|ownb48', 'ownb48@b.test', 'Owner B 48');
INSERT INTO identity.memberships (tenant_id, user_id, workspace_id, role_code) VALUES
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000004801', NULL, 'tenant_owner'),
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000004802', NULL, 'compliance_officer'),
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000004803', NULL, 'tenant_owner'),
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000004804', 'a0000000-0000-0000-0000-00000000a002', 'analyst'),
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000004805', NULL, 'auditor'),
  ('b0000000-0000-0000-0000-000000000000', '22222222-0000-0000-0000-000000004801', NULL, 'tenant_owner');
INSERT INTO global.platform_operators (id, external_identity_id, display_name, kind, role_code, status) VALUES
  ('99999999-0000-0000-0000-000000004801', 'staff|sa48a', 'Super Admin 48 A', 'human', 'platform_super_admin', 'active'),
  ('99999999-0000-0000-0000-000000004802', 'staff|sa48b', 'Super Admin 48 B', 'human', 'platform_super_admin', 'active'),
  ('99999999-0000-0000-0000-000000004803', 'staff|op48',  'Operator 48',      'human', 'platform_operator', 'active');

-- ================================================================ 1. ethics review: required, and never instead of the country gate
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000004801', 'tenant');
SELECT test.fails($$SELECT intelligence.set_feature('coordinated_activity', true, 'Monitoring a coordinated campaign')$$, '42501',
  'without the country''s permission the country gate refuses first');
RESET ROLE;
UPDATE national.jurisdiction_profiles SET review_status = 'superseded'
 WHERE jurisdiction_id = 'd0000000-0000-0000-0000-000000000001' AND profile_type = 'intelligence_law' AND version = 1;
INSERT INTO national.jurisdiction_profiles (jurisdiction_id, profile_type, version, rules, review_status, reviewed_by, reviewed_at, effective_from)
VALUES ('d0000000-0000-0000-0000-000000000001', 'intelligence_law', 2, '{"capabilities": {"coordinated_activity_detection": "permitted"}}', 'approved',
        'Counsel of record', now(), current_date);
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000004801', 'tenant');
DO $$ BEGIN
  PERFORM intelligence.set_feature('coordinated_activity', true, 'Monitoring a coordinated campaign');
  RAISE EXCEPTION 'FAIL: switched on without an ethics review';
EXCEPTION WHEN insufficient_privilege THEN
  IF SQLERRM NOT LIKE '%ethics review%' THEN RAISE EXCEPTION 'FAIL: wrong refusal: %', SQLERRM; END IF;
  RAISE NOTICE 'ok   where the country permits it, the ethics review is still required';
END $$;
SELECT test.fails($$INSERT INTO organisation.external_access_settings (tenant_id, guest_access_enabled, guest_max_days)
  VALUES ('a0000000-0000-0000-0000-000000000000', true, 14)$$, '42501', 'guest access needs its review too');
SELECT test.ok(compliance.ethics_review_settings('a0000000-0000-0000-0000-000000000000') = '{"reviewer_roles": ["compliance_officer", "tenant_owner"], "min_reviewers": 2, "configured": false}',
  'unconfigured, compliance officers and tenant owners review, at least two');
SELECT test.fails($$SELECT compliance.request_ethics_review('coordinated_activity', 'Detect coordinated narratives about water supply', 'Topic level only, never individuals',
  '{11111111-0000-0000-0000-000000004802}', NULL)$$, '23514', 'fewer reviewers than required');
SELECT test.fails($$SELECT compliance.request_ethics_review('coordinated_activity', 'Detect coordinated narratives about water supply', 'Topic level only, never individuals',
  '{11111111-0000-0000-0000-000000004802,11111111-0000-0000-0000-000000004801}', NULL)$$, '23514', 'the requester is never a reviewer');
SELECT test.fails($$SELECT compliance.request_ethics_review('coordinated_activity', 'Detect coordinated narratives about water supply', 'Topic level only, never individuals',
  '{11111111-0000-0000-0000-000000004802,11111111-0000-0000-0000-000000004804}', NULL)$$, '23514', 'every reviewer holds a reviewer role');
SELECT set_config('test.rv', compliance.request_ethics_review('coordinated_activity', 'Detect coordinated narratives about water supply',
  'Topic level only, never individuals; reviewed every quarter', '{11111111-0000-0000-0000-000000004802,11111111-0000-0000-0000-000000004803}', current_date + 365)::text, true);
SELECT test.fails($$SELECT compliance.decide_ethics_review(current_setting('test.rv')::uuid, 'approve', 'I approve it', NULL)$$, '42501',
  'the requester does not decide');
RESET ROLE;
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000004802', 'tenant');
SELECT test.ok(compliance.decide_ethics_review(current_setting('test.rv')::uuid, 'approve', 'Proportionate and necessary', 'Report figures to the board quarterly')
  = 'in_review', 'one reviewer approves, with a condition: still in review');
SELECT test.fails($$SELECT compliance.decide_ethics_review(current_setting('test.rv')::uuid, 'approve', 'Again', NULL)$$, '23514', 'each reviewer decides once');
SELECT test.fails($$UPDATE compliance.ethics_review_votes SET comment = 'changed'$$, '42501', 'decisions are never changed');
RESET ROLE;
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000004801', 'tenant');
SELECT test.fails($$SELECT intelligence.set_feature('coordinated_activity', true, 'Monitoring a coordinated campaign')$$, '42501', 'not before every reviewer approved');
RESET ROLE;
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000004803', 'tenant');
SELECT test.ok(compliance.decide_ethics_review(current_setting('test.rv')::uuid, 'approve', 'Agreed with the safeguards', NULL) = 'approved',
  'the last named reviewer approves: approved');
SELECT test.ok((SELECT status = 'approved' AND conditions = 'Report figures to the board quarterly' FROM compliance.ethics_reviews WHERE id = current_setting('test.rv')::uuid),
  'the review carries its conditions');
RESET ROLE;
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000004801', 'tenant');
SELECT test.ok((intelligence.set_feature('coordinated_activity', true, 'Monitoring a coordinated campaign') ->> 'enabled')::boolean,
  'with the country''s permission and an approved review, the owner switches it on');
SELECT test.ok(intelligence.set_feature('coordinated_activity', false, 'Campaign over, switched off') IS NOT NULL, 'switching off never needs a review');
SELECT test.succeeds($$SELECT compliance.withdraw_ethics_review(current_setting('test.rv')::uuid, 'Purpose no longer applies')$$, 'the approval is withdrawn');
SELECT test.fails($$SELECT intelligence.set_feature('coordinated_activity', true, 'Monitoring again')$$, '42501', 'a withdrawn approval admits no new switch-on');
RESET ROLE;
-- The reviewer roles come from the national environment's configuration (an owner decision).
UPDATE national.environments SET configuration = configuration || '{"ethics_review": {"reviewer_roles": ["compliance_officer"], "min_reviewers": 1}}'
 WHERE id = 'e0000000-0000-0000-0000-000000000001';
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000004801', 'tenant');
SELECT test.ok((compliance.ethics_review_settings('a0000000-0000-0000-0000-000000000000') ->> 'configured')::boolean, 'configured per national environment');
SELECT test.fails($$SELECT compliance.request_ethics_review('guest_access', 'External counsel on the procurement case', 'Fourteen days, watermarked, one case',
  '{11111111-0000-0000-0000-000000004803}', NULL)$$, '23514', 'a tenant owner is no longer a reviewer there');
SELECT set_config('test.rv2', compliance.request_ethics_review('guest_access', 'External counsel on the procurement case', 'Fourteen days, watermarked, one case',
  '{11111111-0000-0000-0000-000000004802}', NULL)::text, true);
RESET ROLE;
SELECT test.as_actor('thyron_app', 'b0000000-0000-0000-0000-000000000000', NULL, '22222222-0000-0000-0000-000000004801', 'tenant');
SELECT test.ok((SELECT count(*) FROM compliance.ethics_reviews) = 0 AND (SELECT count(*) FROM compliance.ethics_review_votes) = 0,
  'another customer sees no review');
SELECT test.fails($$SELECT compliance.withdraw_ethics_review(current_setting('test.rv2')::uuid, 'Across tenants')$$, 'P0002', 'nor touches one');
SELECT test.ok(NOT compliance.ethics_review_approved('b0000000-0000-0000-0000-000000000000', 'coordinated_activity'), 'and has no approval of its own');
RESET ROLE;
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000004802', 'tenant');
SELECT test.ok(compliance.decide_ethics_review(current_setting('test.rv2')::uuid, 'reject', 'Counsel can be briefed without access', NULL) = 'rejected',
  'one rejection rejects');
RESET ROLE;

-- ================================================================ 2. audit chain export: fields exactly as hashed
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000004801', 'tenant');
INSERT INTO compliance.audit_events (tenant_id, workspace_id, actor_type, actor_id, action, object_type, object_id, outcome, reason, request_id, ip_address, details,
                                     chain_id, seq, prev_hash, row_hash)
VALUES ('a0000000-0000-0000-0000-000000000000', NULL, 'user', '11111111-0000-0000-0000-000000004801', 'trust.test.recorded', 'audit_log', NULL, 'success', NULL,
        'req-48-1', '192.0.2.7', '{"b": 1, "a": "é"}', '00000000-0000-0000-0000-000000000000', 0, '', ''),
       ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'user', '11111111-0000-0000-0000-000000004801', 'trust.test.recorded',
        'audit_log', NULL, 'denied', 'a reason', NULL, NULL, '{}', '00000000-0000-0000-0000-000000000000', 0, '', '');
SELECT test.fails($$SELECT * FROM compliance.export_audit_segment(1, 10)$$, '42501', 'only an auditor or a compliance officer exports the chain');
RESET ROLE;
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000004805', 'tenant');
SELECT test.fails($$SELECT * FROM compliance.export_audit_segment(5, 1)$$, '23514', 'a segment is a forward range');
SELECT test.ok((SELECT bool_and(encode(sha256(convert_to(concat_ws('|', chain_id, seq_text, tenant_id, workspace_id, actor_type, actor_id, action, object_type, object_id,
                  outcome, reason, request_id, ip_address, details, occurred_at, prev_hash), 'UTF8')), 'hex') = row_hash)
                  FROM compliance.export_audit_segment(1, 50000)), 'every exported row re-computes to its hash from the exported text');
SELECT test.ok((SELECT bool_and(e.prev_hash = (SELECT p.row_hash FROM compliance.export_audit_segment(1, 50000) p WHERE p.seq = e.seq - 1))
                  FROM compliance.export_audit_segment(2, 50000) e), 'and each names the previous row''s hash');
SELECT test.ok((SELECT ip_address = '192.0.2.7' FROM compliance.export_audit_segment(1, 50000) WHERE request_id = 'req-48-1'),
  'an address is exported as hashed (no prefix length)');
SELECT test.ok((SELECT max(seq) = max(head_seq) AND (array_agg(row_hash ORDER BY seq DESC))[1] = max(head_hash) FROM compliance.export_audit_segment(1, 50000)),
  'the head is exported with the segment');
RESET ROLE;
SELECT test.as_actor('thyron_app', 'b0000000-0000-0000-0000-000000000000', NULL, '22222222-0000-0000-0000-000000004801', 'tenant');
SELECT test.fails($$SELECT * FROM compliance.export_audit_segment(1, 10)$$, '42501', 'another customer exports nothing of this chain');
RESET ROLE;

-- ================================================================ 3. transparency
SET LOCAL ROLE thyron_platform_admin;
SELECT test.fails($$SELECT count(*) FROM global.transparency_requests$$, '42501', 'staff reach the records only through the functions');
SELECT set_config('app.actor_id', '99999999-0000-0000-0000-000000004803', true);
SELECT set_config('test.tr1', global.record_transparency_request('e0000000-0000-0000-0000-000000000001', current_date - 40, 'law_enforcement', 'customer_data', true,
  'LEG-2026-001')::text, true);
SELECT set_config('test.tr2', global.record_transparency_request('e0000000-0000-0000-0000-000000000001', current_date - 30, 'government_body', 'content_removal', false,
  'LEG-2026-002')::text, true);
SELECT set_config('test.tr3', global.record_transparency_request('e0000000-0000-0000-0000-000000000001', current_date - 20, 'court', 'customer_data', true,
  'LEG-2026-003')::text, true);
SELECT test.ok((SELECT bool_and(publication = 'not_decided') FROM global.list_transparency_requests()), 'a record is unpublished by default');
SELECT test.fails($$SELECT global.record_transparency_outcome(current_setting('test.tr2')::uuid, 'refused', NULL, false)$$, '23514', 'a refusal names its ground');
SELECT global.record_transparency_outcome(current_setting('test.tr1')::uuid, 'complied', NULL, true);
SELECT global.record_transparency_outcome(current_setting('test.tr2')::uuid, 'refused', 'no_legal_basis', false);
SELECT test.fails($$SELECT global.decide_transparency_publication(current_setting('test.tr1')::uuid, true, 'Reviewed by legal')$$, '42501',
  'an operator does not approve publication');
SELECT set_config('app.actor_id', '99999999-0000-0000-0000-000000004801', true);
SELECT test.fails($$SELECT global.decide_transparency_publication(current_setting('test.tr3')::uuid, true, 'Reviewed by legal')$$, '23514',
  'a pending request is not published');
SELECT global.decide_transparency_publication(current_setting('test.tr1')::uuid, true, 'Reviewed by legal');
SELECT global.decide_transparency_publication(current_setting('test.tr2')::uuid, true, 'Reviewed by legal');
SELECT global.record_transparency_outcome(current_setting('test.tr3')::uuid, 'complied', NULL, false);
SELECT global.decide_transparency_publication(current_setting('test.tr3')::uuid, false, 'Sealed by the court');
SELECT test.fails($$SELECT global.publish_transparency_report(current_date - 60, current_date, NULL)$$, '23514', 'publishing is off until configured');
SELECT test.fails($$SELECT global.set_transparency_publishing(true, NULL, 'Owner decided to publish')$$, '23514', 'publishing names its cadence');
SELECT global.set_transparency_publishing(true, 'quarterly', 'Owner decided to publish quarterly');
SELECT set_config('test.rep', global.publish_transparency_report(current_date - 60, current_date, NULL)::text, true);
SELECT test.ok((SELECT records = 2 AND figures -> 'by_outcome' = '{"refused": 1, "complied": 1}' AND figures -> 'refusal_grounds' = '{"no_legal_basis": 1}'
                  FROM global.published_transparency_reports() WHERE id = current_setting('test.rep')::uuid),
  'the report counts approved records only: the withheld one is not shown');
SELECT test.ok((SELECT NOT (figures::text LIKE '%LEG-2026%') FROM global.published_transparency_reports()), 'and never an internal reference');
SELECT test.fails($$SELECT global.record_transparency_outcome(current_setting('test.tr1')::uuid, 'refused', 'overbroad', false)$$, '23514',
  'a published record no longer changes');
SELECT set_config('app.actor_id', '99999999-0000-0000-0000-000000004802', true);
SELECT set_config('test.tr4', global.record_transparency_request('e0000000-0000-0000-0000-000000000001', current_date - 5, 'regulator', 'other', true, 'LEG-2026-004')::text, true);
SELECT global.record_transparency_outcome(current_setting('test.tr4')::uuid, 'withdrawn', NULL, NULL);
SELECT test.fails($$SELECT global.decide_transparency_publication(current_setting('test.tr4')::uuid, true, 'My own record')$$, '42501',
  'the recorder does not approve their own record');
SELECT global.set_transparency_publishing(false, NULL, 'Paused by the owner');
RESET ROLE;
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000004804');
SELECT test.ok((SELECT count(*) FROM global.published_transparency_reports()) = 0, 'while publishing is off customers see no report');
SELECT test.fails($$SELECT count(*) FROM global.transparency_reports$$, '42501', 'and no table');
RESET ROLE;

-- ================================================================ 4. policy documents
SET LOCAL ROLE thyron_platform_admin;
SELECT set_config('app.actor_id', '99999999-0000-0000-0000-000000004803', true);
SELECT test.fails($$SELECT global.write_policy_document('privacy', 'en', NULL, repeat('Legal text. ', 10), 'In short: what we keep and why.', current_date)$$, '42501',
  'an operator does not write policy');
SELECT set_config('app.actor_id', '99999999-0000-0000-0000-000000004801', true);
SELECT test.fails($$SELECT global.write_policy_document('privacy', 'en', NULL, repeat('Legal text. ', 10), 'short', current_date)$$, '23514', 'a summary is a real summary');
SELECT set_config('test.pd1', global.write_policy_document('privacy', 'en', NULL, repeat('Legal text version one. ', 10), 'In short: what we keep and why.', current_date)::text, true);
SELECT test.fails($$SELECT global.approve_policy_document(current_setting('test.pd1')::uuid)$$, '42501', 'the writer does not approve it');
RESET ROLE;
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000004804');
SELECT test.ok((SELECT count(*) FROM global.policies_in_force('a0000000-0000-0000-0000-000000000000')) = 0, 'an unapproved version is not in force');
RESET ROLE;
SET LOCAL ROLE thyron_platform_admin;
SELECT set_config('app.actor_id', '99999999-0000-0000-0000-000000004802', true);
SELECT global.approve_policy_document(current_setting('test.pd1')::uuid);
SELECT set_config('test.pd2', global.write_policy_document('privacy', 'en', 'e0000000-0000-0000-0000-000000000001', repeat('Testland legal text. ', 10),
  'In short, for Testland: what we keep and why.', current_date)::text, true);
SELECT set_config('app.actor_id', '99999999-0000-0000-0000-000000004801', true);
SELECT global.approve_policy_document(current_setting('test.pd2')::uuid);
RESET ROLE;
SELECT test.fails($$UPDATE global.policy_documents SET summary = 'Changed without review'$$, '23514', 'a version is never changed');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000004804');
SELECT test.ok((SELECT count(*) = 1 AND bool_and(country_specific AND legal_text LIKE 'Testland legal text.%' AND summary LIKE 'In short, for Testland%'
                         AND legal_text_sha256 = encode(sha256(convert_to(legal_text, 'UTF8')), 'hex'))
                  FROM global.policies_in_force('a0000000-0000-0000-0000-000000000000')),
  'the country''s own version is in force, its legal text always with its summary');
RESET ROLE;
ROLLBACK;
