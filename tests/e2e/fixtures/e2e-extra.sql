-- Fixtures the end-to-end suite adds to database/tests/fixtures/seed.sql
-- (loaded by support/stack.ts after the shared seed). Test data only.
BEGIN;
-- A publishing operator in tenant A's Communications workspace (publishing needs its own role, ADR-0031).
INSERT INTO identity.users (id, external_identity_id, email, display_name)
VALUES ('11111111-0000-0000-0000-0000000000e1', 'idp|publisher', 'publisher@a.test', 'Publisher A');
INSERT INTO identity.memberships (tenant_id, user_id, workspace_id, role_code)
VALUES ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-0000000000e1', 'a0000000-0000-0000-0000-00000000a001', 'publishing_operator');
-- Tenant A also licenses the analytics module, so that the Analytics Studio has something to show.
INSERT INTO commercial.module_entitlements (tenant_id, licence_id, module_code)
VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-0000000e0001', 'analytics');
-- The seeded official account holds a platform authorisation; the token itself is in the (fake) vault.
INSERT INTO accounts.authorisations (tenant_id, workspace_id, account_id, token_reference, scopes)
VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'a0000000-0000-0000-0000-00000000ac01',
        'vault://accounts/a0000000-0000-0000-0000-00000000ac01/e2e', '{pages_manage_posts}');
-- Milestone M18 F, the intelligence workspace: people for every intelligence role in tenant A
-- (analysts and coordinators in the Intelligence workspace a002; officers and the auditor tenant-wide), the modules the screens use, and a pending invitation for a person
-- who is not a member yet (its one-time token is test data, written in the spec).
INSERT INTO identity.users (id, external_identity_id, email, display_name) VALUES
  ('11111111-0000-0000-0000-0000000000f1', 'idp|analyst', 'analyst@a.test', 'Analyst A'),
  ('11111111-0000-0000-0000-0000000000f2', 'idp|officer1', 'officer1@a.test', 'Authorisation Officer A1'),
  ('11111111-0000-0000-0000-0000000000f3', 'idp|officer2', 'officer2@a.test', 'Authorisation Officer A2'),
  ('11111111-0000-0000-0000-0000000000f4', 'idp|auditor', 'auditor@a.test', 'Auditor A'),
  ('11111111-0000-0000-0000-0000000000f5', 'idp|coordinator', 'coordinator@a.test', 'Incident Coordinator A'),
  ('11111111-0000-0000-0000-0000000000f6', 'idp|clientadmin', 'clientadmin@a.test', 'Client Administrator A');
INSERT INTO identity.memberships (tenant_id, user_id, workspace_id, role_code) VALUES
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-0000000000f1', 'a0000000-0000-0000-0000-00000000a002', 'analyst'),
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-0000000000f2', NULL, 'authorisation_officer'),
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-0000000000f3', NULL, 'authorisation_officer'),
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-0000000000f4', NULL, 'auditor'),
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-0000000000f5', 'a0000000-0000-0000-0000-00000000a002', 'incident_coordinator'),
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-0000000000f6', 'a0000000-0000-0000-0000-00000000a002', 'client_admin');
INSERT INTO commercial.module_entitlements (tenant_id, licence_id, module_code)
SELECT 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-0000000e0001', m FROM unnest(ARRAY['psi', 'threat_detection']) m;
INSERT INTO identity.invitations (tenant_id, workspace_id, email, role_code, token_sha256, expires_at, invited_by)
VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'invitee@a.test', 'content_creator',
        encode(sha256(convert_to('e2e-invitee-test-token-not-a-secret-0000000', 'UTF8')), 'hex'), now() + interval '30 days', '11111111-0000-0000-0000-0000000000f6');
-- Testland offers French and Arabic besides English: since the portals take the languages from the
-- national environment (G-1, GET /organisation/locale), the right-to-left and French screens need them offered.
UPDATE national.environments SET additional_languages = '{fr,ar}' WHERE id = 'e0000000-0000-0000-0000-000000000001';
COMMIT;
