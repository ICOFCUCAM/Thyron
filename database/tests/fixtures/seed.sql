-- Test fixtures, loaded by the superuser (who is not subject to RLS).
-- Fixed identifiers keep the tests readable:
--   tenant A  = a0000000-...   (government, has comms_ops, crime_intel, evidence, incident)
--   tenant B  = b0000000-...   (enterprise, has no modules)
BEGIN;
INSERT INTO global.countries (id, iso_code, name, status)
VALUES ('c0000000-0000-0000-0000-000000000001', 'ZZ', 'Testland', 'supported');

INSERT INTO national.environments (id, country_id, name, default_language, default_currency, status, ai_processing_regions)
VALUES ('e0000000-0000-0000-0000-000000000001', 'c0000000-0000-0000-0000-000000000001', 'Testland national', 'en', 'USD', 'pending', '{test-region}');
INSERT INTO national.jurisdictions (id, environment_id, code, name, level)
VALUES ('d0000000-0000-0000-0000-000000000001', 'e0000000-0000-0000-0000-000000000001', 'ZZ', 'Testland', 'national');
INSERT INTO national.jurisdiction_profiles (jurisdiction_id, profile_type, version, review_status, reviewed_by, reviewed_at, effective_from)
VALUES ('d0000000-0000-0000-0000-000000000001', 'data_protection', 1, 'approved', 'Counsel of record', now(), current_date);
UPDATE national.environments SET status = 'active' WHERE id = 'e0000000-0000-0000-0000-000000000001';
-- Testland makes every module available (migration 0015: entitlements need
-- national availability); modules needing legal authorisation need an
-- approved intelligence-law profile first (migration 0014).
INSERT INTO national.jurisdiction_profiles (jurisdiction_id, profile_type, version, review_status, reviewed_by, reviewed_at, effective_from)
VALUES ('d0000000-0000-0000-0000-000000000001', 'intelligence_law', 1, 'approved', 'Counsel of record', now(), current_date);
INSERT INTO national.service_availability (environment_id, module_code, status)
SELECT 'e0000000-0000-0000-0000-000000000001', code, 'available' FROM global.service_modules;

INSERT INTO organisation.tenants (id, national_environment_id, tenant_type, edition, legal_name, status) VALUES
  ('a0000000-0000-0000-0000-000000000000', 'e0000000-0000-0000-0000-000000000001', 'government', 'national',   'Tenant A Ministry', 'active'),
  ('b0000000-0000-0000-0000-000000000000', 'e0000000-0000-0000-0000-000000000001', 'enterprise', 'enterprise', 'Tenant B Company',  'active');

INSERT INTO organisation.organisations (id, tenant_id, organisation_type, legal_name, status) VALUES
  ('a0000000-0000-0000-0000-0000000000a1', 'a0000000-0000-0000-0000-000000000000', 'ministry',   'Ministry of Information', 'active'),
  ('b0000000-0000-0000-0000-0000000000b1', 'b0000000-0000-0000-0000-000000000000', 'enterprise', 'B Company',               'active');

INSERT INTO organisation.workspaces (id, tenant_id, organisation_id, name) VALUES
  ('a0000000-0000-0000-0000-00000000a001', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-0000000000a1', 'Communications'),
  ('a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-0000000000a1', 'Intelligence'),
  ('b0000000-0000-0000-0000-00000000b001', 'b0000000-0000-0000-0000-000000000000', 'b0000000-0000-0000-0000-0000000000b1', 'Corporate affairs');

INSERT INTO identity.users (id, external_identity_id, email, display_name) VALUES
  ('11111111-0000-0000-0000-000000000001', 'idp|author',       'author@a.test',       'Author A'),
  ('11111111-0000-0000-0000-000000000002', 'idp|reviewer',     'reviewer@a.test',     'Reviewer A'),
  ('11111111-0000-0000-0000-000000000003', 'idp|investigator', 'investigator@a.test', 'Investigator A'),
  ('11111111-0000-0000-0000-000000000004', 'idp|custodian',    'custodian@a.test',    'Custodian A'),
  ('22222222-0000-0000-0000-000000000001', 'idp|b-user',       'user@b.test',         'User B');

INSERT INTO identity.memberships (tenant_id, user_id, workspace_id, role_code) VALUES
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-00000000a001', 'content_creator'),
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000000002', 'a0000000-0000-0000-0000-00000000a001', 'editorial_manager'),
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000000003', 'a0000000-0000-0000-0000-00000000a002', 'case_investigator'),
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000000004', 'a0000000-0000-0000-0000-00000000a002', 'evidence_custodian'),
  ('b0000000-0000-0000-0000-000000000000', '22222222-0000-0000-0000-000000000001', 'b0000000-0000-0000-0000-00000000b001', 'content_creator');

-- Tenant A: signed contract, active 12-month subscription, four modules.
INSERT INTO commercial.contracts (id, tenant_id, reference, contract_type, status, approval_authority, approved_by, signed_at, term_start)
VALUES ('a0000000-0000-0000-0000-0000000c0001', 'a0000000-0000-0000-0000-000000000000', 'A-MSA-001', 'master_services',
        'active', 'commercial_and_legal', 'Commercial and legal', now(), current_date - 1);
INSERT INTO commercial.licences (id, tenant_id, contract_id, licence_model, edition, licensed_entity, term_months, term_start, term_end)
VALUES ('a0000000-0000-0000-0000-0000000e0001', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-0000000c0001',
        'subscription', 'national', 'Ministry of Information', 12, current_date - 1, (current_date - 1 + interval '12 months')::date);
INSERT INTO commercial.module_entitlements (tenant_id, licence_id, module_code)
SELECT 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-0000000e0001', m
  FROM unnest(ARRAY['comms_ops', 'crime_intel', 'evidence', 'incident']) AS m;

-- Tenant A: one verified, connected official account in the Communications workspace.
INSERT INTO accounts.social_accounts (id, tenant_id, workspace_id, platform_id, external_account_id, account_name,
                                      account_type, public_identity, ownership_status, connection_status)
SELECT 'a0000000-0000-0000-0000-00000000ac01', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001',
       p.id, 'ext-1', 'Ministry of Information', 'official_page', 'Ministry of Information (official)', 'verified', 'connected'
  FROM global.platforms p ORDER BY p.code LIMIT 1;
-- Tenant B: one account too, so isolation tests have something to miss.
INSERT INTO accounts.social_accounts (id, tenant_id, workspace_id, platform_id, external_account_id, account_name,
                                      account_type, public_identity, ownership_status, connection_status)
SELECT 'b0000000-0000-0000-0000-00000000bc01', 'b0000000-0000-0000-0000-000000000000', 'b0000000-0000-0000-0000-00000000b001',
       p.id, 'ext-2', 'B Company', 'organisation_profile', 'B Company (official)', 'verified', 'connected'
  FROM global.platforms p ORDER BY p.code LIMIT 1;

-- Tenant A: one content asset with one version written by the author.
INSERT INTO content.assets (id, tenant_id, workspace_id, content_type, responsible_organisation_id, created_by)
VALUES ('a0000000-0000-0000-0000-00000000c001', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001',
        'public_announcement', 'a0000000-0000-0000-0000-0000000000a1', '11111111-0000-0000-0000-000000000001');
INSERT INTO content.versions (id, tenant_id, workspace_id, asset_id, version_number, title, body, language, created_by)
VALUES ('a0000000-0000-0000-0000-00000000c101', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001',
        'a0000000-0000-0000-0000-00000000c001', 1, 'Road closure', 'Main Street is closed on Monday.', 'en',
        '11111111-0000-0000-0000-000000000001'),
       ('a0000000-0000-0000-0000-00000000c102', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001',
        'a0000000-0000-0000-0000-00000000c001', 2, 'Road closure', 'Main Street is closed on Monday and Tuesday.', 'en',
        '11111111-0000-0000-0000-000000000001');
-- Tenant B: one asset.
INSERT INTO content.assets (id, tenant_id, workspace_id, content_type, responsible_organisation_id)
VALUES ('b0000000-0000-0000-0000-00000000c001', 'b0000000-0000-0000-0000-000000000000', 'b0000000-0000-0000-0000-00000000b001',
        'press_release', 'b0000000-0000-0000-0000-0000000000b1');
-- Invoicing in Testland (migration 0071): an approved country configuration,
-- recorded and approved by two different people, so that invoices can be issued.
INSERT INTO global.platform_operators (id, external_identity_id, display_name, kind, role_code, status) VALUES
  ('99999999-0000-0000-0000-00000000f071', 'staff|fixture-finance-recorder', 'Fixture finance recorder', 'human', 'commercial_admin', 'active'),
  ('99999999-0000-0000-0000-00000000f072', 'staff|fixture-finance-approver', 'Fixture finance approver', 'human', 'commercial_admin', 'active');
DO $$ BEGIN PERFORM set_config('app.actor_id', '99999999-0000-0000-0000-00000000f071', true); END $$;
INSERT INTO global.invoice_country_configs (id, country_code, version, legal_entity, tax_identifiers, tax_rules, invoice_language, invoice_wording,
    currencies, number_prefix, number_padding)
VALUES ('f0710000-0000-0000-0000-000000000001', 'ZZ', 1, '{"name": "THYRON Testland Ltd", "address": "1 Test Street, Testland"}',
        '[{"scheme": "TTIN", "value": "ZZ-000000"}]', '[]', 'en', '{"title": "Invoice", "lines": ["Testland fixture wording"]}', '{USD,EUR}', 'INV', 6);
DO $$ BEGIN PERFORM set_config('app.actor_id', '99999999-0000-0000-0000-00000000f072', true); END $$;
UPDATE global.invoice_country_configs SET status = 'approved', counsel_confirmed_by = 'Fixture counsel', accountant_confirmed_by = 'Fixture accountant'
 WHERE id = 'f0710000-0000-0000-0000-000000000001';
DO $$ BEGIN PERFORM set_config('app.actor_id', '', true); END $$;

COMMIT;
