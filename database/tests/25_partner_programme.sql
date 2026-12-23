-- Milestone M15 (migration 0030): the certified-partner programme and
-- in-country support arrangements. Partners, the countries they serve, their
-- engineers and certification records are kept by THYRON super
-- administrators, with a second person to issue a certification; the
-- partner agreement and support arrangements by commercial administrators.
-- An expired, suspended or revoked certification, a suspended partner or an
-- unserved country refuses an assignment; the expiry check marks expired
-- records and announces coming expiries; national administrators see only
-- their own country's part; every change is logged with its reason.
BEGIN;
CREATE FUNCTION test.as_staff(p_role text, p_actor uuid, p_reason text DEFAULT '', p_env uuid DEFAULT NULL) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  RESET ROLE;
  PERFORM set_config('app.tenant_id', '', true), set_config('app.workspace_id', '', true), set_config('app.scope', '', true),
          set_config('app.actor_id', COALESCE(p_actor::text, ''), true), set_config('app.change_reason', COALESCE(p_reason, ''), true),
          set_config('app.environment_id', COALESCE(p_env::text, ''), true);
  EXECUTE format('SET LOCAL ROLE %I', p_role);
END $$;

-- ---------------------------------------------------------------- fixtures (as the superuser)
INSERT INTO global.platform_operators (id, external_identity_id, display_name, kind, role_code, status) VALUES
  ('99999999-0000-0000-0000-000000003001', 'staff|super30a',  'Super 30 A',   'human', 'platform_super_admin', 'active'),
  ('99999999-0000-0000-0000-000000003002', 'staff|super30b',  'Super 30 B',   'human', 'platform_super_admin', 'active'),
  ('99999999-0000-0000-0000-000000003003', 'staff|op30',      'Operator 30',  'human', 'platform_operator',    'active'),
  ('99999999-0000-0000-0000-000000003004', 'staff|comm30',    'Commercial 30','human', 'commercial_admin',     'active');
INSERT INTO global.countries (id, iso_code, name, status) VALUES
  ('c0000000-0000-0000-0000-000000003001', 'QP', 'Qpland', 'supported');
INSERT INTO national.environments (id, country_id, name, default_language, default_currency, status) VALUES
  ('e0000000-0000-0000-0000-000000003001', 'c0000000-0000-0000-0000-000000003001', 'Qpland national', 'en', 'EUR', 'pending');
INSERT INTO global.platform_operators (id, external_identity_id, display_name, kind, role_code, status, environment_id) VALUES
  ('99999999-0000-0000-0000-000000003005', 'staff|nat30zz', 'National ZZ', 'human', 'national_admin', 'active', 'e0000000-0000-0000-0000-000000000001'),
  ('99999999-0000-0000-0000-000000003006', 'staff|nat30qp', 'National QP', 'human', 'national_admin', 'active', 'e0000000-0000-0000-0000-000000003001');

-- ---------------------------------------------------------------- who may do what
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, NULL, 'tenant');
SELECT test.fails($$SELECT count(*) FROM global.partners$$, '42501', 'the customer-facing application cannot read the partner registry');
SELECT test.fails($$SELECT count(*) FROM commercial.partner_support_arrangements$$, '42501', 'the application cannot read support arrangements');
RESET ROLE;
SET LOCAL ROLE thyron_worker;
SELECT test.fails($$SELECT count(*) FROM global.partner_certifications$$, '42501', 'workers cannot read certifications (they only run the expiry check)');
RESET ROLE;

SELECT test.as_staff('thyron_platform_admin', '99999999-0000-0000-0000-000000003003');
SELECT test.fails($$INSERT INTO global.partners (code, legal_name, headquarters_country_id) VALUES ('op-partner', 'Op Partner Ltd', 'c0000000-0000-0000-0000-000000000001')$$,
  '42501', 'a platform operator reads the registry but cannot register a partner');
SELECT test.as_staff('thyron_platform_admin', '99999999-0000-0000-0000-000000003001');
SELECT test.fails($$INSERT INTO global.partners (code, legal_name, headquarters_country_id, status) VALUES ('acme', 'Acme', 'c0000000-0000-0000-0000-000000000001', 'active')$$,
  '42501', 'staff cannot choose the initial status');
SELECT test.succeeds($$INSERT INTO global.partners (code, legal_name, headquarters_country_id, contact_reference)
  VALUES ('acme-integration', 'Acme Integration Ltd', 'c0000000-0000-0000-0000-000000000001', 'support@acme.example')$$,
  'a super administrator registers a partner');
SELECT test.ok((SELECT status = 'onboarding' AND commercial_terms_status = 'none' AND created_by = '99999999-0000-0000-0000-000000003001'
                  FROM global.partners WHERE id = (SELECT id FROM global.partners WHERE code = 'acme-integration')), 'a new partner is onboarding, with no agreement, and records who registered it');
SELECT test.fails($$INSERT INTO global.partners (code, legal_name, headquarters_country_id) VALUES ('Bad Code', 'Bad', 'c0000000-0000-0000-0000-000000000001')$$,
  '23514', 'a partner code is a lower-case slug');
SELECT test.fails($$UPDATE global.partners SET agreement_reference = 'PA-1', commercial_terms_status = 'signed' WHERE id = (SELECT id FROM global.partners WHERE code = 'acme-integration')$$,
  '42501', 'super administrators do not record commercial terms');
SELECT test.fails($$UPDATE global.partners SET legal_name = 'Acme Integration Limited' WHERE id = (SELECT id FROM global.partners WHERE code = 'acme-integration')$$,
  '23514', 'a change needs a reason');
SELECT test.as_staff('thyron_platform_admin', '99999999-0000-0000-0000-000000003001', 'Registry name corrected');
SELECT test.succeeds($$UPDATE global.partners SET legal_name = 'Acme Integration Limited' WHERE id = (SELECT id FROM global.partners WHERE code = 'acme-integration')$$, 'with a reason it changes');
SELECT test.fails($$UPDATE global.partners SET status = 'active' WHERE id = (SELECT id FROM global.partners WHERE code = 'acme-integration')$$,
  '23514', 'a partner without a signed agreement cannot be activated');

-- The partner agreement: commercial administrators; references only, no amounts.
SELECT test.ok(NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'global' AND table_name LIKE 'partner%'
                            AND (column_name ~ '(price|fee|amount|share|percent|value|currency)')),
               'the registry holds no price, fee, amount or revenue share (the owner''s open decision)');
SELECT test.as_staff('thyron_commercial_admin', '99999999-0000-0000-0000-000000003004');
SELECT test.fails($$UPDATE global.partners SET agreement_reference = 'PA-2026-001', commercial_terms_status = 'signed' WHERE id = (SELECT id FROM global.partners WHERE code = 'acme-integration')$$,
  '23514', 'recording the agreement needs a reason');
SELECT test.as_staff('thyron_commercial_admin', '99999999-0000-0000-0000-000000003004', 'Partner agreement countersigned');
SELECT test.fails($$UPDATE global.partners SET commercial_terms_status = 'signed' WHERE id = (SELECT id FROM global.partners WHERE code = 'acme-integration')$$,
  '23514', 'a signed agreement names its reference');
SELECT test.succeeds($$UPDATE global.partners SET agreement_reference = 'PA-2026-001', commercial_terms_status = 'signed' WHERE id = (SELECT id FROM global.partners WHERE code = 'acme-integration')$$,
  'a commercial administrator records the signed partner agreement');
SELECT test.fails($$UPDATE global.partners SET status = 'active' WHERE id = (SELECT id FROM global.partners WHERE code = 'acme-integration')$$,
  '42501', 'commercial administrators do not activate partners');

-- Countries served.
SELECT test.as_staff('thyron_platform_admin', '99999999-0000-0000-0000-000000003001', 'Partner activation');
SELECT test.fails($$UPDATE global.partners SET status = 'active' WHERE id = (SELECT id FROM global.partners WHERE code = 'acme-integration')$$,
  '23514', 'a partner serving no country cannot be activated');
SELECT test.succeeds($$INSERT INTO global.partner_countries (partner_id, country_id) VALUES ((SELECT id FROM global.partners WHERE code = 'acme-integration'), 'c0000000-0000-0000-0000-000000000001')$$,
  'the partner may serve Testland');
SELECT test.succeeds($$UPDATE global.partners SET status = 'active' WHERE id = (SELECT id FROM global.partners WHERE code = 'acme-integration')$$, 'with an agreement and a country it becomes active');
SELECT test.fails($$UPDATE global.partners SET code = 'acme' WHERE id = (SELECT id FROM global.partners WHERE code = 'acme-integration')$$, '42501', 'the code never changes');
SELECT test.fails($$UPDATE global.partner_countries SET status = 'withdrawn' WHERE partner_id = (SELECT id FROM global.partners WHERE code = 'acme-integration')$$,
  '23514', 'an active partner keeps at least one country');
SELECT test.as_staff('thyron_commercial_admin', '99999999-0000-0000-0000-000000003004', 'Agreement lapsed');
SELECT test.fails($$UPDATE global.partners SET commercial_terms_status = 'negotiation' WHERE id = (SELECT id FROM global.partners WHERE code = 'acme-integration')$$,
  '23514', 'an active partner keeps its signed agreement');

-- Engineers.
SELECT test.as_staff('thyron_platform_admin', '99999999-0000-0000-0000-000000003001', 'Engineer enrolled');
SELECT test.succeeds($$INSERT INTO global.partner_engineers (partner_id, display_name, partner_staff_reference) VALUES
  ((SELECT id FROM global.partners WHERE code = 'acme-integration'), 'Engineer One', 'ACME-0001'),
  ((SELECT id FROM global.partners WHERE code = 'acme-integration'), 'Engineer Two', 'ACME-0002')$$, 'named engineers are enrolled');
SELECT test.fails($$INSERT INTO global.partner_engineers (partner_id, display_name, partner_staff_reference) VALUES
  ((SELECT id FROM global.partners WHERE code = 'acme-integration'), 'Duplicate', 'ACME-0001')$$, '23505', 'a staff reference is enrolled once per partner');

-- ---------------------------------------------------------------- certifications: two-person rule
SELECT test.succeeds($$INSERT INTO global.partner_certifications (partner_id, scope, level, support_tiers, valid_from, expires_on, evidence_reference, issuer) VALUES
  ((SELECT id FROM global.partners WHERE code = 'acme-integration'), 'support', 'professional', '{standard,extended_hours}', current_date, current_date + 365,
   'assessment://partner/acme/2026-support', 'THYRON partner assurance'),
  ((SELECT id FROM global.partners WHERE code = 'acme-integration'), 'installation', 'expert', '{}', current_date, current_date + 365,
   'assessment://partner/acme/2026-install', 'THYRON partner assurance')$$, 'super administrator A proposes organisation certifications');
SELECT test.ok((SELECT bool_and(status = 'pending' AND proposed_by = '99999999-0000-0000-0000-000000003001') FROM global.partner_certifications
                 WHERE partner_id = (SELECT id FROM global.partners WHERE code = 'acme-integration')), 'a proposed certification is pending and records who proposed it');
SELECT test.fails($$INSERT INTO global.partner_certifications (partner_id, scope, level, support_tiers, valid_from, expires_on, evidence_reference, issuer) VALUES
  ((SELECT id FROM global.partners WHERE code = 'acme-integration'), 'installation', 'expert', '{standard}', current_date, current_date + 30, 'assessment://x', 'THYRON')$$,
  '23514', 'support tiers belong to a support certification only');
SELECT test.fails($$INSERT INTO global.partner_certifications (partner_id, scope, level, support_tiers, valid_from, expires_on, evidence_reference, issuer) VALUES
  ((SELECT id FROM global.partners WHERE code = 'acme-integration'), 'sovereign_operation', 'expert', '{}', current_date, current_date + 1200, 'assessment://x', 'THYRON')$$,
  '23514', 'a certification lasts at most three years');
SELECT test.fails($$INSERT INTO global.partner_certifications (partner_id, scope, level, support_tiers, valid_from, expires_on, evidence_reference, issuer) VALUES
  ((SELECT id FROM global.partners WHERE code = 'acme-integration'), 'sovereign_operation', 'expert', '{}', current_date - 400, current_date - 1, 'assessment://x', 'THYRON')$$,
  '23514', 'an already-expired certification cannot be recorded');
SELECT test.fails($$INSERT INTO global.partner_certifications (partner_id, scope, level, support_tiers, valid_from, expires_on, evidence_reference, issuer) VALUES
  ((SELECT id FROM global.partners WHERE code = 'acme-integration'), 'support', 'expert', '{standard}', current_date, current_date + 30, 'assessment://x', 'THYRON')$$,
  '23505', 'one proposal at a time per holder and scope');
SELECT test.as_staff('thyron_platform_admin', '99999999-0000-0000-0000-000000003001', 'Assessment passed');
SELECT test.fails($$UPDATE global.partner_certifications SET status = 'active' WHERE id = (SELECT id FROM global.partner_certifications WHERE evidence_reference = 'assessment://partner/acme/2026-support')$$,
  '23514', 'the proposer cannot issue it (two-person rule)');
SELECT test.as_staff('thyron_platform_admin', '99999999-0000-0000-0000-000000003003', 'Assessment passed');
SELECT test.fails($$UPDATE global.partner_certifications SET status = 'active' WHERE id = (SELECT id FROM global.partner_certifications WHERE evidence_reference = 'assessment://partner/acme/2026-support')$$,
  '42501', 'an operator cannot issue it');
SELECT test.as_staff('thyron_platform_admin', '99999999-0000-0000-0000-000000003002', 'Assessment passed');
SELECT test.succeeds($$UPDATE global.partner_certifications SET status = 'active' WHERE id IN ((SELECT id FROM global.partner_certifications WHERE evidence_reference = 'assessment://partner/acme/2026-support'), (SELECT id FROM global.partner_certifications WHERE evidence_reference = 'assessment://partner/acme/2026-install'))$$,
  'a second super administrator issues them');
SELECT test.ok((SELECT bool_and(issued_by = '99999999-0000-0000-0000-000000003002' AND issued_at IS NOT NULL) FROM global.partner_certifications
                 WHERE id IN ((SELECT id FROM global.partner_certifications WHERE evidence_reference = 'assessment://partner/acme/2026-support'), (SELECT id FROM global.partner_certifications WHERE evidence_reference = 'assessment://partner/acme/2026-install'))), 'the issuer is recorded by the database');
SELECT test.fails($$UPDATE global.partner_certifications SET expires_on = current_date + 900 WHERE id = (SELECT id FROM global.partner_certifications WHERE evidence_reference = 'assessment://partner/acme/2026-support')$$,
  '42501', 'a certification record''s terms never change');
SELECT test.fails($$UPDATE global.partner_certifications SET status = 'expired' WHERE id = (SELECT id FROM global.partner_certifications WHERE evidence_reference = 'assessment://partner/acme/2026-support')$$,
  '23514', 'staff cannot expire a certification by hand');
-- Engineer certifications (A proposes, B issues).
SELECT test.as_staff('thyron_platform_admin', '99999999-0000-0000-0000-000000003001', 'Examination passed');
SELECT test.succeeds($$INSERT INTO global.partner_certifications (partner_id, engineer_id, scope, level, support_tiers, valid_from, expires_on, evidence_reference, issuer) VALUES
  ((SELECT id FROM global.partners WHERE code = 'acme-integration'), (SELECT id FROM global.partner_engineers WHERE partner_staff_reference = 'ACME-0001'), 'support', 'professional', '{standard}', current_date, current_date + 20,
   'exam://acme/0001/support', 'Accredited examiner'),
  ((SELECT id FROM global.partners WHERE code = 'acme-integration'), (SELECT id FROM global.partner_engineers WHERE partner_staff_reference = 'ACME-0002'), 'installation', 'associate', '{}', current_date, current_date + 365,
   'exam://acme/0002/install', 'Accredited examiner')$$, 'engineer certifications are proposed');
SELECT test.as_staff('thyron_platform_admin', '99999999-0000-0000-0000-000000003002', 'Examination passed');
SELECT test.succeeds($$UPDATE global.partner_certifications SET status = 'active' WHERE id IN ((SELECT id FROM global.partner_certifications WHERE evidence_reference = 'exam://acme/0001/support'), (SELECT id FROM global.partner_certifications WHERE evidence_reference = 'exam://acme/0002/install'))$$,
  'and issued by the second person');

-- ---------------------------------------------------------------- support arrangements
SELECT test.as_staff('thyron_platform_admin', '99999999-0000-0000-0000-000000003001', 'Planning support');
SELECT test.fails($$INSERT INTO commercial.partner_support_arrangements (partner_id, environment_id, scopes, support_tier, starts_on)
  VALUES ((SELECT id FROM global.partners WHERE code = 'acme-integration'), 'e0000000-0000-0000-0000-000000000001', '{support}', 'standard', current_date)$$,
  '42501', 'super administrators do not make support arrangements');
SELECT test.as_staff('thyron_commercial_admin', '99999999-0000-0000-0000-000000003004', 'In-country support for Tenant A');
SELECT test.fails($$INSERT INTO commercial.partner_support_arrangements (partner_id, environment_id, scopes, support_tier, starts_on)
  VALUES ((SELECT id FROM global.partners WHERE code = 'acme-integration'), 'e0000000-0000-0000-0000-000000003001', '{support}', 'standard', current_date)$$,
  '23514', 'a partner is not assigned in a country it does not serve');
SELECT test.fails($$INSERT INTO commercial.partner_support_arrangements (partner_id, environment_id, scopes, support_tier, starts_on)
  VALUES ((SELECT id FROM global.partners WHERE code = 'acme-integration'), 'e0000000-0000-0000-0000-000000000001', '{support}', 'platform_24x7', current_date)$$,
  '23514', 'a partner is not assigned for a support tier it is not certified for');
SELECT test.fails($$INSERT INTO commercial.partner_support_arrangements (partner_id, environment_id, scopes, starts_on)
  VALUES ((SELECT id FROM global.partners WHERE code = 'acme-integration'), 'e0000000-0000-0000-0000-000000000001', '{sovereign_operation}', current_date)$$,
  '23514', 'a partner is not assigned for a scope it is not certified for');
SELECT test.fails($$INSERT INTO commercial.partner_support_arrangements (partner_id, environment_id, scopes, starts_on)
  VALUES ((SELECT id FROM global.partners WHERE code = 'acme-integration'), 'e0000000-0000-0000-0000-000000000001', '{support}', current_date)$$,
  '23514', 'support names its tier');
SELECT test.fails($$INSERT INTO commercial.partner_support_arrangements (partner_id, environment_id, tenant_id, scopes, support_tier, starts_on)
  VALUES ((SELECT id FROM global.partners WHERE code = 'acme-integration'), 'e0000000-0000-0000-0000-000000003001', 'a0000000-0000-0000-0000-000000000000', '{installation}', NULL, current_date)$$,
  '23514', 'the customer must be in the arrangement''s environment');
SELECT test.fails($$INSERT INTO commercial.partner_support_arrangements (partner_id, environment_id, scopes, support_tier, starts_on)
  VALUES ((SELECT id FROM global.partners WHERE code = 'acme-integration'), 'e0000000-0000-0000-0000-000000000001', '{support}', 'standard', current_date + 30)$$,
  '23514', 'a certification that expires before the arrangement starts does not cover it (the engineer''s expires in 20 days)');
SELECT test.succeeds($$INSERT INTO commercial.partner_support_arrangements (partner_id, environment_id, tenant_id, scopes, support_tier, starts_on, agreement_reference)
  VALUES ((SELECT id FROM global.partners WHERE code = 'acme-integration'), 'e0000000-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000000',
          '{support,installation}', 'standard', current_date, 'SA-2026-014')$$, 'a certified partner is assigned to support a customer in its country');
SELECT test.ok((SELECT status = 'planned' AND created_by = '99999999-0000-0000-0000-000000003004' FROM commercial.partner_support_arrangements
                 WHERE id = (SELECT id FROM commercial.partner_support_arrangements WHERE agreement_reference = 'SA-2026-014')), 'an arrangement starts planned and records who made it');
SELECT test.as_staff('thyron_commercial_admin', '99999999-0000-0000-0000-000000003004', '');
SELECT test.fails($$UPDATE commercial.partner_support_arrangements SET status = 'active' WHERE id = (SELECT id FROM commercial.partner_support_arrangements WHERE agreement_reference = 'SA-2026-014')$$, '23514', 'going live needs a reason');
SELECT test.as_staff('thyron_commercial_admin', '99999999-0000-0000-0000-000000003004', 'Support starts');
SELECT test.succeeds($$UPDATE commercial.partner_support_arrangements SET status = 'active' WHERE id = (SELECT id FROM commercial.partner_support_arrangements WHERE agreement_reference = 'SA-2026-014')$$, 'the arrangement goes live');
SELECT test.fails($$UPDATE commercial.partner_support_arrangements SET status = 'cancelled' WHERE id = (SELECT id FROM commercial.partner_support_arrangements WHERE agreement_reference = 'SA-2026-014')$$,
  '23514', 'a live arrangement ends; it is not cancelled');
SELECT test.fails($$UPDATE commercial.partner_support_arrangements SET starts_on = current_date + 1 WHERE id = (SELECT id FROM commercial.partner_support_arrangements WHERE agreement_reference = 'SA-2026-014')$$,
  '23514', 'the start date is fixed once live');
SELECT test.ok(global.support_arrangement_gaps((SELECT id FROM commercial.partner_support_arrangements WHERE agreement_reference = 'SA-2026-014')) = '{}', 'the live arrangement is covered');

-- The partner cannot be terminated, nor the country withdrawn, while support is live.
SELECT test.as_staff('thyron_platform_admin', '99999999-0000-0000-0000-000000003001', 'Partner exits the programme');
SELECT test.fails($$UPDATE global.partners SET status = 'terminated' WHERE id = (SELECT id FROM global.partners WHERE code = 'acme-integration')$$,
  '23514', 'a partner with live support arrangements is not terminated');

-- Suspension: flagged on the live arrangement; resuming or a new assignment is refused.
SELECT test.as_staff('thyron_platform_admin', '99999999-0000-0000-0000-000000003001', 'Engineer under investigation');
SELECT test.succeeds($$UPDATE global.partner_certifications SET status = 'suspended' WHERE id = (SELECT id FROM global.partner_certifications WHERE evidence_reference = 'exam://acme/0001/support')$$, 'a certification is suspended with a reason');
SELECT test.ok((SELECT suspended_by = '99999999-0000-0000-0000-000000003001' AND status_reason = 'Engineer under investigation'
                  FROM global.partner_certifications WHERE id = (SELECT id FROM global.partner_certifications WHERE evidence_reference = 'exam://acme/0001/support')), 'who suspended it and why are recorded');
SELECT test.ok(global.support_arrangement_gaps((SELECT id FROM commercial.partner_support_arrangements WHERE agreement_reference = 'SA-2026-014')) = '{support}', 'the live arrangement is flagged: support no longer covered');
SELECT test.as_staff('thyron_commercial_admin', '99999999-0000-0000-0000-000000003004', 'Support for Tenant B');
SELECT test.fails($$INSERT INTO commercial.partner_support_arrangements (partner_id, environment_id, tenant_id, scopes, support_tier, starts_on)
  VALUES ((SELECT id FROM global.partners WHERE code = 'acme-integration'), 'e0000000-0000-0000-0000-000000000001', 'b0000000-0000-0000-0000-000000000000', '{support}', 'standard', current_date)$$,
  '23514', 'a partner whose only certified support engineer is suspended is not assigned');
SELECT test.succeeds($$UPDATE commercial.partner_support_arrangements SET status = 'suspended' WHERE id = (SELECT id FROM commercial.partner_support_arrangements WHERE agreement_reference = 'SA-2026-014')$$,
  'the commercial administrator suspends the arrangement');
SELECT test.fails($$UPDATE commercial.partner_support_arrangements SET status = 'active' WHERE id = (SELECT id FROM commercial.partner_support_arrangements WHERE agreement_reference = 'SA-2026-014')$$,
  '23514', 'it does not resume while the cover is missing');
SELECT test.as_staff('thyron_platform_admin', '99999999-0000-0000-0000-000000003001', 'Investigation closed');
SELECT test.fails($$UPDATE global.partner_certifications SET status = 'active' WHERE id = (SELECT id FROM global.partner_certifications WHERE evidence_reference = 'exam://acme/0001/support')$$,
  '23514', 'the person who suspended it cannot reinstate it');
SELECT test.as_staff('thyron_platform_admin', '99999999-0000-0000-0000-000000003002', 'Investigation closed');
SELECT test.succeeds($$UPDATE global.partner_certifications SET status = 'active' WHERE id = (SELECT id FROM global.partner_certifications WHERE evidence_reference = 'exam://acme/0001/support')$$, 'a second person reinstates it');
SELECT test.as_staff('thyron_commercial_admin', '99999999-0000-0000-0000-000000003004', 'Support resumes');
SELECT test.succeeds($$UPDATE commercial.partner_support_arrangements SET status = 'active' WHERE id = (SELECT id FROM commercial.partner_support_arrangements WHERE agreement_reference = 'SA-2026-014')$$, 'with cover restored it resumes');

-- Partner suspension refuses assignment too.
SELECT test.as_staff('thyron_platform_admin', '99999999-0000-0000-0000-000000003001', 'Audit finding');
SELECT test.succeeds($$UPDATE global.partners SET status = 'suspended' WHERE id = (SELECT id FROM global.partners WHERE code = 'acme-integration')$$, 'a partner is suspended with a reason');
SELECT test.as_staff('thyron_commercial_admin', '99999999-0000-0000-0000-000000003004', 'Installation for Tenant B');
SELECT test.fails($$INSERT INTO commercial.partner_support_arrangements (partner_id, environment_id, scopes, starts_on)
  VALUES ((SELECT id FROM global.partners WHERE code = 'acme-integration'), 'e0000000-0000-0000-0000-000000000001', '{installation}', current_date)$$,
  '23514', 'a suspended partner is not assigned');
SELECT test.ok(global.support_arrangement_gaps((SELECT id FROM commercial.partner_support_arrangements WHERE agreement_reference = 'SA-2026-014')) @> '{partner_not_active}', 'and its live arrangements are flagged');
SELECT test.as_staff('thyron_platform_admin', '99999999-0000-0000-0000-000000003001', 'Finding resolved');
SELECT test.succeeds($$UPDATE global.partners SET status = 'active' WHERE id = (SELECT id FROM global.partners WHERE code = 'acme-integration')$$, 'the partner is restored');

-- ---------------------------------------------------------------- national administrators
SELECT test.as_staff('thyron_national_admin', '99999999-0000-0000-0000-000000003005', '', 'e0000000-0000-0000-0000-000000000001');
SELECT test.ok((SELECT count(*) FROM global.partners) = 1 AND (SELECT count(*) FROM global.partner_certifications) = 4
               AND (SELECT count(*) FROM commercial.partner_support_arrangements) = 1, 'Testland''s administrator sees the partner serving Testland, its certifications and arrangements');
SELECT test.fails($$UPDATE global.partners SET legal_name = 'X' WHERE true$$, '42501', 'national administrators only read the registry');
SELECT test.as_staff('thyron_national_admin', '99999999-0000-0000-0000-000000003006', '', 'e0000000-0000-0000-0000-000000003001');
SELECT test.ok((SELECT count(*) FROM global.partners) = 0 AND (SELECT count(*) FROM global.partner_certifications) = 0
               AND (SELECT count(*) FROM commercial.partner_support_arrangements) = 0 AND (SELECT count(*) FROM global.partner_registry_changes) = 0,
               'Qpland''s administrator sees nothing of a partner that does not serve Qpland');
SELECT test.as_staff('thyron_national_admin', '99999999-0000-0000-0000-000000003006', '', NULL);
SELECT test.ok((SELECT count(*) FROM global.partners) = 0, 'with no environment, nothing (fails closed)');

-- ---------------------------------------------------------------- renewal
SELECT test.as_staff('thyron_platform_admin', '99999999-0000-0000-0000-000000003001', 'Renewal assessment');
SELECT test.fails($$INSERT INTO global.partner_certifications (partner_id, scope, level, valid_from, expires_on, evidence_reference, issuer, renews_id) VALUES
  ((SELECT id FROM global.partners WHERE code = 'acme-integration'), 'installation', 'expert', current_date, current_date + 700, 'assessment://acme/renewal', 'THYRON', (SELECT id FROM global.partner_certifications WHERE evidence_reference = 'assessment://partner/acme/2026-support'))$$,
  '23514', 'a renewal is for the same holder and scope');
SELECT test.succeeds($$INSERT INTO global.partner_certifications (partner_id, scope, level, valid_from, expires_on, evidence_reference, issuer, renews_id) VALUES
  ((SELECT id FROM global.partners WHERE code = 'acme-integration'), 'installation', 'expert', current_date, current_date + 700, 'assessment://acme/renewal', 'THYRON partner assurance',
   (SELECT id FROM global.partner_certifications WHERE evidence_reference = 'assessment://partner/acme/2026-install'))$$, 'a renewal is proposed');
SELECT test.succeeds($$INSERT INTO global.partner_certifications (partner_id, scope, level, support_tiers, valid_from, expires_on, evidence_reference, issuer) VALUES
  ((SELECT id FROM global.partners WHERE code = 'acme-integration'), 'support', 'expert', '{standard}', current_date, current_date + 700, 'assessment://acme/again', 'THYRON')$$,
  'a second, unrelated proposal for a scope already certified can be recorded');
SELECT test.as_staff('thyron_platform_admin', '99999999-0000-0000-0000-000000003002', 'Renewal assessment passed');
SELECT test.fails($$UPDATE global.partner_certifications SET status = 'active' WHERE id = (SELECT id FROM global.partner_certifications WHERE evidence_reference = 'assessment://acme/again')$$,
  '23514', 'but not issued beside the current one: it must renew it');
SELECT test.succeeds($$UPDATE global.partner_certifications SET status = 'withdrawn' WHERE id = (SELECT id FROM global.partner_certifications WHERE evidence_reference = 'assessment://acme/again')$$, 'the stray proposal is withdrawn');
SELECT test.succeeds($$UPDATE global.partner_certifications SET status = 'active' WHERE id = (SELECT id FROM global.partner_certifications WHERE evidence_reference = 'assessment://acme/renewal')$$, 'the renewal is issued');
SELECT test.ok((SELECT status FROM global.partner_certifications WHERE id = (SELECT id FROM global.partner_certifications WHERE evidence_reference = 'assessment://partner/acme/2026-install')) = 'superseded', 'the renewed record is superseded');
SELECT test.fails($$UPDATE global.partner_certifications SET status = 'active' WHERE id = (SELECT id FROM global.partner_certifications WHERE evidence_reference = 'assessment://partner/acme/2026-install')$$, '23514', 'a superseded record is final');

-- ---------------------------------------------------------------- expiry check
RESET ROLE;
-- Time passes for engineer one's support certification (expiring) and the engineer two's installation one (expired).
ALTER TABLE global.partner_certifications DISABLE TRIGGER partner_certifications_rules;
UPDATE global.partner_certifications SET valid_from = current_date - 400, expires_on = current_date - 1 WHERE id = (SELECT id FROM global.partner_certifications WHERE evidence_reference = 'exam://acme/0002/install');
ALTER TABLE global.partner_certifications ENABLE TRIGGER partner_certifications_rules;
SET LOCAL ROLE thyron_app;
SELECT test.fails($$SELECT * FROM global.expire_partner_certifications(30)$$, '42501', 'the application cannot run the expiry check');
RESET ROLE;
SELECT test.as_staff('thyron_platform_admin', '99999999-0000-0000-0000-000000003003');
SELECT test.fails($$SELECT * FROM global.expire_partner_certifications(30)$$, '42501', 'an operator cannot run the expiry check');
SELECT test.as_staff('thyron_platform_admin', '99999999-0000-0000-0000-000000003001');
SELECT test.fails($$SELECT * FROM global.expire_partner_certifications(0)$$, '23514', 'the notice period is at least a day');
CREATE TEMP TABLE expiry_run ON COMMIT DROP AS SELECT * FROM global.expire_partner_certifications(30);
SELECT test.ok((SELECT outcome FROM expiry_run WHERE certification_id = (SELECT id FROM global.partner_certifications WHERE evidence_reference = 'exam://acme/0002/install')) = 'expired', 'a certification past its date is expired');
SELECT test.ok((SELECT outcome = 'expiring' AND live_arrangements = 1 FROM expiry_run WHERE certification_id = (SELECT id FROM global.partner_certifications WHERE evidence_reference = 'exam://acme/0001/support')),
               'one expiring within the notice period is announced, with the live arrangements it supports');
SELECT test.ok((SELECT count(*) FROM expiry_run) = 2, 'nothing else is due');
SELECT test.ok((SELECT count(*) FROM global.expire_partner_certifications(30)) = 0, 'a second run announces nothing again');
SELECT test.ok((SELECT status FROM global.partner_certifications WHERE id = (SELECT id FROM global.partner_certifications WHERE evidence_reference = 'exam://acme/0002/install')) = 'expired', 'the record reads as expired');
RESET ROLE;
SELECT test.ok((SELECT count(*) FROM events.outbox WHERE tenant_id IS NULL AND event_type IN ('partner.certification.expired', 'partner.certification.expiring')
                  AND aggregate_id IN ((SELECT id FROM global.partner_certifications WHERE evidence_reference = 'exam://acme/0001/support'), (SELECT id FROM global.partner_certifications WHERE evidence_reference = 'exam://acme/0002/install'))) = 2, 'both are platform events');
SELECT test.ok(global.support_arrangement_gaps((SELECT id FROM commercial.partner_support_arrangements WHERE agreement_reference = 'SA-2026-014')) = '{installation}',
               'the arrangement is flagged: no certified installation engineer remains');
SELECT test.as_staff('thyron_commercial_admin', '99999999-0000-0000-0000-000000003004', 'Support for Tenant B');
SELECT test.fails($$INSERT INTO commercial.partner_support_arrangements (partner_id, environment_id, scopes, starts_on)
  VALUES ((SELECT id FROM global.partners WHERE code = 'acme-integration'), 'e0000000-0000-0000-0000-000000000001', '{installation}', current_date)$$,
  '23514', 'a partner whose certified engineer''s certification expired is not assigned');
SELECT test.as_staff('thyron_worker', NULL);
-- Since migration 0032 the scheduled check runs on the control plane with its own login (27_partner_expiry_control_plane.sql).
SELECT test.fails($$SELECT * FROM global.expire_partner_certifications(30)$$, '42501', 'the workers no longer run the expiry check');
RESET ROLE;

-- ---------------------------------------------------------------- revocation and the log
SELECT test.as_staff('thyron_platform_admin', '99999999-0000-0000-0000-000000003001', 'Evidence found to be falsified');
SELECT test.succeeds($$UPDATE global.partner_certifications SET status = 'revoked' WHERE id = (SELECT id FROM global.partner_certifications WHERE evidence_reference = 'assessment://partner/acme/2026-support')$$, 'a certification is revoked with a reason');
SELECT test.fails($$UPDATE global.partner_certifications SET status = 'active' WHERE id = (SELECT id FROM global.partner_certifications WHERE evidence_reference = 'assessment://partner/acme/2026-support')$$, '23514', 'revocation is final');
SELECT test.ok((SELECT revoked_by = '99999999-0000-0000-0000-000000003001' AND revoked_at IS NOT NULL FROM global.partner_certifications
                 WHERE id = (SELECT id FROM global.partner_certifications WHERE evidence_reference = 'assessment://partner/acme/2026-support')), 'who revoked it and when are recorded');
SELECT test.fails($$DELETE FROM global.partner_certifications$$, '42501', 'certification records are never deleted');
SELECT test.ok((SELECT reason = 'Evidence found to be falsified' AND from_status = 'active' AND to_status = 'revoked' AND actor_id = '99999999-0000-0000-0000-000000003001'
                  FROM global.partner_registry_changes WHERE object_id = (SELECT id FROM global.partner_certifications WHERE evidence_reference = 'assessment://partner/acme/2026-support') ORDER BY id DESC LIMIT 1),
               'the log records the revocation, its reason and who made it');
SELECT test.ok((SELECT count(*) FROM global.partner_registry_changes WHERE object_id = (SELECT id FROM global.partner_certifications WHERE evidence_reference = 'assessment://partner/acme/2026-install') AND to_status = 'superseded') = 1,
               'the log records the supersession');
SELECT test.ok((SELECT changed_fields = '{legal_name}' AND previous ->> 'legal_name' = 'Acme Integration Ltd' FROM global.partner_registry_changes
                 WHERE object_id = (SELECT id FROM global.partners WHERE code = 'acme-integration') AND change_type = 'changed' ORDER BY id LIMIT 1),
               'the log keeps the value a change replaced');
SELECT test.fails($$UPDATE global.partner_registry_changes SET reason = 'edited'$$, '42501', 'the log is append-only');
SELECT test.fails($$INSERT INTO global.partner_registry_changes (object_type, object_id, partner_id, change_type, to_status, reason)
  VALUES ('partner', (SELECT id FROM global.partners WHERE code = 'acme-integration'), (SELECT id FROM global.partners WHERE code = 'acme-integration'), 'created', 'active', 'forged')$$, '42501', 'staff cannot write the log');

-- Ending: the arrangement, then the partner.
SELECT test.as_staff('thyron_commercial_admin', '99999999-0000-0000-0000-000000003004', 'Contract ended');
SELECT test.succeeds($$UPDATE commercial.partner_support_arrangements SET status = 'ended' WHERE id = (SELECT id FROM commercial.partner_support_arrangements WHERE agreement_reference = 'SA-2026-014')$$, 'the arrangement ends');
SELECT test.fails($$UPDATE commercial.partner_support_arrangements SET status = 'active' WHERE id = (SELECT id FROM commercial.partner_support_arrangements WHERE agreement_reference = 'SA-2026-014')$$, '23514', 'an ended arrangement is final');
SELECT test.fails($$DELETE FROM commercial.partner_support_arrangements$$, '42501', 'arrangements are never deleted');
SELECT test.as_staff('thyron_platform_admin', '99999999-0000-0000-0000-000000003001', 'Partner exits the programme');
SELECT test.succeeds($$UPDATE global.partners SET status = 'terminated' WHERE id = (SELECT id FROM global.partners WHERE code = 'acme-integration')$$, 'then the partner is terminated');
SELECT test.fails($$UPDATE global.partners SET status = 'active' WHERE id = (SELECT id FROM global.partners WHERE code = 'acme-integration')$$, '23514', 'termination is final');
SELECT test.as_staff('thyron_commercial_admin', '99999999-0000-0000-0000-000000003004', 'Agreement closed');
SELECT test.succeeds($$UPDATE global.partners SET commercial_terms_status = 'terminated' WHERE id = (SELECT id FROM global.partners WHERE code = 'acme-integration')$$,
  'the commercial administrator closes the partner agreement');
RESET ROLE;
ROLLBACK;
