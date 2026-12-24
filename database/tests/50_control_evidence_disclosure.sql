-- Acceptance (migrations 0061 and 0062; M22 workstream B, D-45, review
-- items 206, 208, 209): automatic control evidence (a catalogue of controls
-- mapped to real mechanisms, evidence timestamped, hashed and chained, never
-- changed, the database collectors' counts), the assurance records they read
-- (access reviews, training by someone other than the person trained), the
-- vulnerability disclosure intake (triage path, every change logged, the
-- reporter's contact erased at closure) and security engagements (public
-- summary drafted by one person, approved by another, only for a completed
-- engagement). None of it is readable by customers.
BEGIN;
INSERT INTO global.platform_operators (id, external_identity_id, display_name, kind, role_code, status) VALUES
  ('99999999-0000-0000-0000-000000005001', 'staff|sa50a', 'Super Admin 50 A', 'human', 'platform_super_admin', 'active'),
  ('99999999-0000-0000-0000-000000005002', 'staff|sa50b', 'Super Admin 50 B', 'human', 'platform_super_admin', 'active'),
  ('99999999-0000-0000-0000-000000005003', 'staff|op50', 'Operator 50', 'human', 'platform_operator', 'active');

-- ================================================================ 1. the catalogue
SELECT test.ok((SELECT count(*) FROM global.control_mechanisms) = 10, 'ten mechanisms produce evidence');
SELECT test.ok(NOT EXISTS (SELECT 1 FROM global.control_mechanisms m WHERE NOT EXISTS (SELECT 1 FROM global.control_catalogue c WHERE c.mechanism = m.code)),
  'each gives evidence for at least one control');
SELECT test.ok((SELECT count(DISTINCT control_id) FROM global.control_catalogue WHERE framework = 'iso27001_2022') = 15
               AND (SELECT count(DISTINCT control_id) FROM global.control_catalogue WHERE framework = 'soc2_tsc') = 10, 'ISO/IEC 27001 Annex A and SOC 2 controls are mapped');

-- ================================================================ 2. nobody outside THYRON's platform staff reads it
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, NULL, 'tenant');
SELECT test.fails($$SELECT * FROM global.control_evidence$$, '42501', 'customers cannot read control evidence');
SELECT test.fails($$SELECT * FROM global.vulnerability_reports$$, '42501', 'nor vulnerability reports');
SELECT test.fails($$SELECT * FROM global.security_engagements$$, '42501', 'nor security engagements');
RESET ROLE;
SET LOCAL ROLE thyron_national_admin;
SELECT test.fails($$SELECT * FROM global.control_evidence$$, '42501', 'nor national administrators');
SELECT test.fails($$SELECT * FROM global.vulnerability_reports$$, '42501', 'who cannot read reports either');
RESET ROLE;

-- ================================================================ 3. evidence: hashed, chained, append-only
SET LOCAL ROLE thyron_platform_admin;
SELECT set_config('app.actor_id', '', true);
SELECT test.ok((SELECT status = 'missing' FROM global.collect_control_evidence_db('training_records')), 'no training record yet: evidence is missing, not invented');
SELECT test.ok((SELECT status = 'missing' FROM global.collect_control_evidence_db('access_reviews')), 'no access review yet: missing');
SELECT test.ok((SELECT status = 'collected' AND (summary ->> 'chains_broken')::int = 0 FROM global.collect_control_evidence_db('audit_chain')), 'the audit chains verify');
SELECT test.ok((SELECT status = 'collected' FROM global.collect_control_evidence_db('change_approvals')), 'change approvals are counted');
SELECT test.ok((SELECT summary ? 'tenants_by_status' FROM global.collect_control_evidence_db('key_management')), 'key management is counted');
SELECT test.fails($$SELECT * FROM global.collect_control_evidence_db('backups')$$, '23514', 'backups come from artefacts, not the database');
SELECT set_config('test.e1', (global.record_control_evidence('audit_chain', 'collected', 'database', '{"chains_verified": 3, "chains_broken": 0}')).sha256, true);
SELECT test.ok((SELECT seq = 1 AND prev_sha256 = repeat('0', 64) AND collected_by IS NULL AND sha256 = global.control_evidence_hash(e)
                  FROM global.control_evidence e WHERE sha256 = current_setting('test.e1')), 'the scheduler''s first item is hashed and starts the chain');
SELECT test.ok((SELECT prev_sha256 = current_setting('test.e1') AND seq = 2
                  FROM global.record_control_evidence('policy_checks', 'missing', 'artefacts/1.0.0/suites/infra-policies.json', '{"reason": "no artefact"}')),
  'the next names its hash');
SELECT test.fails($$SELECT global.record_control_evidence('policy_checks', 'collected', '/etc/passwd', '{}')$$, '23514', 'a source is a relative artefact path');
SELECT test.fails($$SELECT global.record_control_evidence('policy_checks', 'certified', 'database', '{}')$$, '23514', 'there is no "certified" status');
SELECT test.fails($$UPDATE global.control_evidence SET status = 'collected'$$, '42501', 'evidence is never changed');
SELECT test.fails($$DELETE FROM global.control_evidence$$, '42501', 'nor deleted');
SELECT set_config('app.actor_id', '99999999-0000-0000-0000-000000005003', true);
SELECT test.fails($$SELECT global.record_control_evidence('policy_checks', 'collected', 'database', '{}')$$, '42501', 'an operator cannot record evidence');
SELECT test.ok(global.verify_control_evidence() IS NULL, 'the evidence chain verifies');
RESET ROLE;
SAVEPOINT tamper;
ALTER TABLE global.control_evidence DISABLE TRIGGER control_evidence_append_only;
UPDATE global.control_evidence SET summary = '{"chains_verified": 3, "chains_broken": 1}' WHERE seq = 1;
SELECT test.ok(global.verify_control_evidence() = 1, 'an altered item is found by the verification');
ROLLBACK TO SAVEPOINT tamper;

-- ================================================================ 4. the records two collectors read
SET LOCAL ROLE thyron_platform_admin;
SELECT set_config('app.actor_id', '99999999-0000-0000-0000-000000005003', true);
SELECT test.fails($$INSERT INTO global.access_reviews (scope, reviewed_on, accounts_reviewed, changes_made, notes)
  VALUES ('platform_operators', current_date, 3, 0, 'Reviewed every staff account and role')$$, '42501', 'an operator cannot record an access review');
SELECT set_config('app.actor_id', '99999999-0000-0000-0000-000000005001', true);
INSERT INTO global.access_reviews (scope, reviewed_on, accounts_reviewed, changes_made, notes)
  VALUES ('platform_operators', current_date, 3, 1, 'Reviewed every staff account and role; one role reduced');
SELECT test.ok((SELECT reviewer = '99999999-0000-0000-0000-000000005001' FROM global.access_reviews), 'a super administrator records an access review, as themselves');
SELECT test.ok((SELECT status = 'collected' FROM global.collect_control_evidence_db('access_reviews')), 'and the access review evidence is collected');
SELECT test.fails($$INSERT INTO global.staff_training_records (operator_id, course, completed_on, evidence_note)
  VALUES ('99999999-0000-0000-0000-000000005001', 'Secure development', current_date, 'Certificate SD-1')$$, '23514', 'nobody records their own training');
INSERT INTO global.staff_training_records (operator_id, course, completed_on, evidence_note)
  VALUES ('99999999-0000-0000-0000-000000005003', 'Security awareness', current_date - 3, 'Provider record SA-2026-17');
SELECT test.ok((SELECT status = 'attention' AND (summary ->> 'trained_last_365_days')::int = 1 FROM global.collect_control_evidence_db('training_records')),
  'training of only some staff needs attention');
SELECT test.fails($$UPDATE global.staff_training_records SET course = 'Other'$$, '42501', 'training records are never changed');

-- ================================================================ 5. vulnerability disclosure intake
SELECT set_config('app.actor_id', '99999999-0000-0000-0000-000000005003', true);
INSERT INTO global.vulnerability_reports (received_at, channel, title, summary, affected_component, reporter_contact, reporter_credit)
  VALUES (now() - interval '1 hour', 'security_contact', 'Reflected input on the sign-in page', 'The error parameter of the sign-in page is echoed without encoding.',
          'client portal', 'researcher@example.test', 'A. Researcher');
SELECT set_config('test.vr', (SELECT id::text FROM global.vulnerability_reports), true);
SELECT test.ok((SELECT reference ~ '^VR-[0-9]{4}-0001$' AND status = 'received' AND contains_personal_data AND recorded_by = '99999999-0000-0000-0000-000000005003'
                  FROM global.vulnerability_reports), 'an operator records a report: numbered, received, flagged as holding personal data');
SELECT test.fails($$UPDATE global.vulnerability_reports SET status = 'fixed'$$, '23514', 'a report moves only through triage');
SELECT set_config('thyron.triage_note', 'Reproduced on staging with synthetic data', true);
UPDATE global.vulnerability_reports SET status = 'triaging', severity = 'medium';
UPDATE global.vulnerability_reports SET status = 'confirmed';
UPDATE global.vulnerability_reports SET status = 'fixed';
UPDATE global.vulnerability_reports SET status = 'closed';
SELECT test.ok((SELECT reporter_contact IS NULL AND NOT contains_personal_data AND reporter_credit = 'A. Researcher' AND closed_at IS NOT NULL
                  FROM global.vulnerability_reports), 'closing erases the reporter''s contact and keeps the credit');
SELECT test.ok((SELECT array_agg(to_status ORDER BY id) = ARRAY['received', 'triaging', 'confirmed', 'fixed', 'closed']
                  FROM global.vulnerability_report_events WHERE report_id = current_setting('test.vr')::uuid), 'every change is logged');
SELECT test.ok((SELECT count(*) = 4 FROM global.vulnerability_report_events WHERE note = 'Reproduced on staging with synthetic data'), 'with its note');
SELECT test.fails($$UPDATE global.vulnerability_reports SET severity = 'high'$$, '23514', 'a closed report stays closed');
SELECT test.fails($$UPDATE global.vulnerability_report_events SET note = 'changed note'$$, '42501', 'the log is never changed');
SELECT test.fails($$DELETE FROM global.vulnerability_reports$$, '42501', 'reports are never deleted');
INSERT INTO global.vulnerability_reports (received_at, channel, title, summary) VALUES (now(), 'support', 'Same issue again', 'Same reflected input as the first report.');
SELECT test.fails($$UPDATE global.vulnerability_reports SET status = 'duplicate' WHERE title = 'Same issue again'$$, '23514', 'a duplicate names its original');
UPDATE global.vulnerability_reports SET status = 'duplicate', duplicate_of = current_setting('test.vr')::uuid WHERE title = 'Same issue again';
SELECT test.ok((SELECT (global.vulnerability_report_summary() ->> 'received_90_days')::int = 2), 'the summary counts reports for the evidence');

-- ================================================================ 6. security engagements and their public summaries
SELECT test.fails($$INSERT INTO global.security_engagements (kind, provider_name, scope, starts_on) VALUES ('penetration_test', 'Firm', 'The client portal and API', current_date)$$,
  '42501', 'an operator cannot record an engagement');
SELECT set_config('app.actor_id', '99999999-0000-0000-0000-000000005001', true);
SELECT test.ok((SELECT count(*) = 0 FROM global.public_security_summaries()), 'nothing is published while there is no engagement');
INSERT INTO global.security_engagements (kind, provider_name, scope, starts_on, status) VALUES
  ('penetration_test', 'Example Assessors (test fixture)', 'The client portal, staff console and API on synthetic data', current_date - 20, 'planned');
UPDATE global.security_engagements SET public_summary = repeat('An independent test of the client portal and API found issues, all fixed. ', 2), summary_language = 'en';
SELECT test.ok((SELECT summary_status = 'draft' AND summary_drafted_by = '99999999-0000-0000-0000-000000005001' FROM global.security_engagements), 'a summary starts as a draft');
SELECT test.fails($$UPDATE global.security_engagements SET summary_status = 'approved'$$, '23514', 'a summary is approved only for a completed engagement');
UPDATE global.security_engagements SET status = 'in_progress';
UPDATE global.security_engagements SET status = 'completed', ends_on = current_date - 2;
SELECT test.fails($$UPDATE global.security_engagements SET summary_status = 'approved'$$, '42501', 'its drafter cannot approve it');
SELECT test.ok((SELECT count(*) = 0 FROM global.public_security_summaries()), 'the website shows nothing until a summary is approved');
SELECT set_config('app.actor_id', '99999999-0000-0000-0000-000000005002', true);
UPDATE global.security_engagements SET summary_status = 'approved';
SELECT test.ok((SELECT count(*) = 1 FROM global.public_security_summaries()), 'a second super administrator approves it, and it becomes public');
SELECT test.fails($$UPDATE global.security_engagements SET status = 'planned'$$, '23514', 'an engagement only moves forward');
UPDATE global.security_engagements SET public_summary = repeat('A corrected summary of the independent test of the client portal. ', 2);
SELECT test.ok((SELECT summary_status = 'draft' AND summary_approved_by IS NULL FROM global.security_engagements)
               AND (SELECT count(*) = 0 FROM global.public_security_summaries()), 'a changed summary is a draft again, unpublished until approved');
RESET ROLE;

ROLLBACK;
