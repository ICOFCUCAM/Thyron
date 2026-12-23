-- End-to-end fixtures for the THYRON staff console (apps/global-admin), loaded
-- after the shared fixtures (database/tests/fixtures/seed.sql) when the suite
-- runs with THYRON_E2E_STAFF=1. Synthetic data only.
--
--  * the staff database login (as in production: NOINHERIT, no privileges of
--    its own; each transaction takes one staff role with SET LOCAL ROLE);
--  * THYRON staff accounts whose subjects are in tools/dev-idp/staff-users.json;
--  * a second national environment after Testland: Ghana, the second worked
--    example (tools/pilot/countries/gh.json), still pending validation with no
--    approved data-protection profile, so its activation is blocked;
--  * a customer onboarding in Ghana, and two platform deployments.

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'thyron_e2e_staff') THEN
    CREATE ROLE thyron_e2e_staff LOGIN NOINHERIT PASSWORD 'e2e-local-only';
  END IF;
END $$;
ALTER ROLE thyron_e2e_staff NOINHERIT;
GRANT thyron_platform_admin, thyron_national_admin, thyron_commercial_admin TO thyron_e2e_staff WITH INHERIT FALSE, SET TRUE;

-- A released version and two platform deployments.
INSERT INTO global.product_versions (id, version, channel, released_at, notes) VALUES
  ('f1000000-0000-4000-8000-000000000001', '1.0.0', 'stable', now() - interval '10 days', 'First release (e2e fixture)');
INSERT INTO global.deployments (id, code, deployment_mode, region, product_version_id, status) VALUES
  ('f2000000-0000-4000-8000-000000000001', 'af-shared-1', 'shared_cloud', 'af-south-1', 'f1000000-0000-4000-8000-000000000001', 'planned'),
  ('f2000000-0000-4000-8000-000000000002', 'zz-dedicated-1', 'dedicated_cloud', 'test-region', 'f1000000-0000-4000-8000-000000000001', 'planned');
UPDATE global.deployments SET status = 'active' WHERE id = 'f2000000-0000-4000-8000-000000000001';

-- Ghana: supported country, national environment pending validation.
INSERT INTO global.countries (id, iso_code, name, status) VALUES
  ('c0000000-0000-4000-8000-0000000000a1', 'GH', 'Ghana', 'supported');
INSERT INTO national.environments (id, country_id, name, default_language, additional_languages, default_currency, time_zones,
                                   data_region, processing_regions, ai_processing_regions, cross_border_transfers, status)
VALUES ('e0000000-0000-4000-8000-0000000000a1', 'c0000000-0000-4000-8000-0000000000a1', 'Ghana national', 'en', '{}', 'GHS', '{Africa/Accra}',
        'af-south-1', '{af-south-1}', '{af-south-1}', 'with_safeguards', 'pending_validation');
INSERT INTO national.jurisdictions (id, environment_id, parent_id, code, name, level) VALUES
  ('d0000000-0000-4000-8000-0000000000a1', 'e0000000-0000-4000-8000-0000000000a1', NULL, 'GH', 'Ghana (national)', 'national');
INSERT INTO national.jurisdictions (id, environment_id, parent_id, code, name, level) VALUES
  ('d0000000-0000-4000-8000-0000000000a2', 'e0000000-0000-4000-8000-0000000000a1', 'd0000000-0000-4000-8000-0000000000a1', 'GH-AA', 'Greater Accra', 'region'),
  ('d0000000-0000-4000-8000-0000000000a3', 'e0000000-0000-4000-8000-0000000000a1', 'd0000000-0000-4000-8000-0000000000a1', 'GH-AH', 'Ashanti', 'region');

-- THYRON staff (global.platform_operators); subjects as in tools/dev-idp/staff-users.json.
INSERT INTO global.platform_operators (id, external_identity_id, display_name, kind, role_code, status, environment_id) VALUES
  ('98000000-0000-4000-8000-000000000001', 'staff|super-a',      'Super Administrator A',          'human', 'platform_super_admin', 'active', NULL),
  ('98000000-0000-4000-8000-000000000002', 'staff|super-b',      'Super Administrator B',          'human', 'platform_super_admin', 'active', NULL),
  ('98000000-0000-4000-8000-000000000003', 'staff|operator',     'Platform Operator',              'human', 'platform_operator',    'active', NULL),
  ('98000000-0000-4000-8000-000000000004', 'staff|commercial',   'Commercial Administrator',       'human', 'commercial_admin',     'active', NULL),
  ('98000000-0000-4000-8000-000000000005', 'staff|national-gh',  'National Administrator (Ghana)', 'human', 'national_admin',       'active', 'e0000000-0000-4000-8000-0000000000a1'),
  ('98000000-0000-4000-8000-000000000006', 'staff|super-no-mfa', 'Super Administrator without MFA','human', 'platform_super_admin', 'active', NULL);

-- A customer onboarding in Ghana (contracts take the environment's currency, migration 0027).
INSERT INTO organisation.tenants (id, national_environment_id, tenant_type, edition, legal_name, status) VALUES
  ('a1000000-0000-4000-8000-000000000000', 'e0000000-0000-4000-8000-0000000000a1', 'government', 'national', 'Ghana Example Ministry', 'onboarding');

-- The certified-partner programme (M15, migration 0030): one active partner
-- serving Ghana, with a named engineer and installation certifications for
-- the organisation and the engineer (proposed by super-a, issued by super-b).
-- Synthetic; the agreement is named by reference only.
BEGIN;
SELECT set_config('app.actor_id', '98000000-0000-4000-8000-000000000001', true), set_config('app.change_reason', 'e2e fixture: partner programme', true);
INSERT INTO global.partners (id, code, legal_name, registration_reference, headquarters_country_id, contact_reference, agreement_reference, commercial_terms_status) VALUES
  ('f5000000-0000-4000-8000-000000000001', 'accra-integration', 'Accra Integration Ltd', 'GH-CS-0001', 'c0000000-0000-4000-8000-0000000000a1',
   'desk@partner.example', 'PA-GH-001', 'signed');
INSERT INTO global.partner_countries (partner_id, country_id) VALUES ('f5000000-0000-4000-8000-000000000001', 'c0000000-0000-4000-8000-0000000000a1');
UPDATE global.partners SET status = 'active' WHERE id = 'f5000000-0000-4000-8000-000000000001';
INSERT INTO global.partner_engineers (id, partner_id, display_name, partner_staff_reference) VALUES
  ('f5100000-0000-4000-8000-000000000001', 'f5000000-0000-4000-8000-000000000001', 'K. Engineer', 'AI-0001');
INSERT INTO global.partner_certifications (id, partner_id, engineer_id, scope, level, valid_from, expires_on, evidence_reference, issuer, proposed_by) VALUES
  ('f5200000-0000-4000-8000-000000000001', 'f5000000-0000-4000-8000-000000000001', NULL, 'installation', 'professional', current_date - 30, current_date + 335,
   'cert://e2e/accra-integration/installation', 'THYRON Partner Assurance', '98000000-0000-4000-8000-000000000001'),
  ('f5200000-0000-4000-8000-000000000002', 'f5000000-0000-4000-8000-000000000001', 'f5100000-0000-4000-8000-000000000001', 'installation', 'associate',
   current_date - 30, current_date + 20, 'cert://e2e/accra-integration/ai-0001/installation', 'THYRON Partner Assurance', '98000000-0000-4000-8000-000000000001');
SELECT set_config('app.actor_id', '98000000-0000-4000-8000-000000000002', true);
UPDATE global.partner_certifications SET status = 'active', issued_by = '98000000-0000-4000-8000-000000000002'
 WHERE id IN ('f5200000-0000-4000-8000-000000000001', 'f5200000-0000-4000-8000-000000000002');
COMMIT;
