-- Acceptance S-001, S-002, F-001..F-003: tenant and workspace isolation, fail-closed context.
BEGIN;
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001',
                     '11111111-0000-0000-0000-000000000001');
SELECT test.ok((SELECT count(*) FROM organisation.tenants) = 1, 'tenant A sees only its own tenant row');
SELECT test.ok((SELECT count(*) FROM content.assets WHERE tenant_id = 'b0000000-0000-0000-0000-000000000000') = 0,
               'tenant A cannot read tenant B content');
SELECT test.ok((SELECT count(*) FROM accounts.social_accounts) = 1, 'tenant A sees only its own account');
SELECT test.fails($$INSERT INTO content.assets (tenant_id, workspace_id, content_type, responsible_organisation_id)
                    VALUES ('b0000000-0000-0000-0000-000000000000', 'b0000000-0000-0000-0000-00000000b001',
                            'press_release', 'b0000000-0000-0000-0000-0000000000b1')$$,
                  '42501', 'tenant A cannot write a row into tenant B');
SELECT test.fails($$INSERT INTO content.assets (tenant_id, workspace_id, content_type, responsible_organisation_id)
                    VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002',
                            'press_release', 'a0000000-0000-0000-0000-0000000000a1')$$,
                  '42501', 'a workspace-scoped session cannot write into another workspace');
SELECT test.ok((SELECT count(*) FROM identity.users WHERE id = '22222222-0000-0000-0000-000000000001') = 0,
               'users of other tenants are invisible');
SELECT test.ok((SELECT count(*) FROM identity.users) = 2, 'users who share the workspace are visible, others are not');
ROLLBACK;

-- Cross-tenant references are impossible even for the superuser (composite keys).
BEGIN;
SELECT test.fails($$INSERT INTO content.assets (tenant_id, workspace_id, content_type, responsible_organisation_id)
                    VALUES ('a0000000-0000-0000-0000-000000000000', 'b0000000-0000-0000-0000-00000000b001',
                            'press_release', 'a0000000-0000-0000-0000-0000000000a1')$$,
                  '23503', 'a tenant A row cannot point at a tenant B workspace');
ROLLBACK;

-- Unset context fails closed: no rows and no error.
BEGIN;
SELECT test.as_actor('thyron_app', NULL, NULL, NULL);
SELECT test.ok((SELECT count(*) FROM content.assets) = 0, 'no tenant context returns no content rows');
SELECT test.ok((SELECT count(*) FROM organisation.workspaces) = 0, 'no tenant context returns no workspaces');
SELECT test.fails($$INSERT INTO content.assets (tenant_id, workspace_id, content_type, responsible_organisation_id)
                    VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001',
                            'press_release', 'a0000000-0000-0000-0000-0000000000a1')$$,
                  '42501', 'no tenant context refuses writes');
ROLLBACK;

-- Tenant scope (tenant-level roles) sees every workspace of its own tenant only.
BEGIN;
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000000002', 'tenant');
SELECT test.ok((SELECT count(*) FROM organisation.workspaces) = 2, 'tenant scope sees both tenant A workspaces');
SELECT test.ok((SELECT count(*) FROM content.assets) = 1, 'tenant scope still excludes tenant B');
SELECT test.ok((SELECT count(*) FROM identity.users) = 4, 'tenant scope sees every user of the tenant');
ROLLBACK;

-- The owner role is filtered too (FORCE), and no THYRON role bypasses RLS.
BEGIN;
SELECT test.as_actor('thyron_owner', NULL, NULL, NULL);
SELECT test.ok((SELECT count(*) FROM content.assets) = 0, 'table owner without context sees no rows (FORCE RLS)');
ROLLBACK;
SELECT test.ok(NOT EXISTS (
  SELECT 1 FROM information_schema.columns c
    JOIN pg_class k ON k.relname = c.table_name
    JOIN pg_namespace n ON n.oid = k.relnamespace AND n.nspname = c.table_schema
   WHERE c.column_name = 'tenant_id' AND k.relkind = 'r'
     AND c.table_schema NOT IN ('test', 'pg_catalog', 'information_schema')
     AND NOT (k.relrowsecurity AND k.relforcerowsecurity)),
  'every table with tenant_id has RLS enabled and forced');
SELECT test.ok(NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname LIKE 'thyron_%' AND (rolbypassrls OR rolsuper)),
               'no THYRON role is superuser or BYPASSRLS');
SELECT test.ok(NOT EXISTS (
  SELECT 1 FROM pg_tables WHERE schemaname IN ('content', 'publishing', 'intelligence', 'commercial', 'compliance')
     AND tableowner IN ('thyron_app', 'thyron_worker')),
  'application roles own no tables');
