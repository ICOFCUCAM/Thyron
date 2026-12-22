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
COMMIT;
