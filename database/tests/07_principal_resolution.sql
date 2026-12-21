-- Milestone M1: the API resolves a signed-in subject to a user and active
-- memberships without any tenant context, and learns nothing else.
BEGIN;
SELECT test.as_actor('thyron_app', NULL, NULL, NULL);
SELECT test.ok((SELECT count(*) FROM identity.resolve_principal('idp|author')) = 1, 'a known subject resolves to its memberships');
SELECT test.ok((SELECT tenant_id FROM identity.resolve_principal('idp|author')) = 'a0000000-0000-0000-0000-000000000000',
               'the membership names the tenant');
SELECT test.ok((SELECT count(*) FROM identity.resolve_principal('idp|nobody')) = 0, 'an unknown subject resolves to nothing');
SELECT test.ok((SELECT count(*) FROM identity.users) = 0, 'the application still cannot list users without a tenant context');
SELECT test.ok(NOT pg_has_role('thyron_app', 'thyron_authn', 'MEMBER') AND NOT pg_has_role('thyron_worker', 'thyron_authn', 'MEMBER'),
               'no application role can assume the authentication role');
RESET ROLE;
UPDATE identity.memberships SET status = 'suspended' WHERE user_id = '11111111-0000-0000-0000-000000000001';
SELECT test.as_actor('thyron_app', NULL, NULL, NULL);
SELECT test.ok((SELECT count(*) FROM identity.resolve_principal('idp|author')) = 0, 'a suspended membership does not resolve');
RESET ROLE;
UPDATE identity.memberships SET status = 'active', expires_at = now() - interval '1 minute' WHERE user_id = '11111111-0000-0000-0000-000000000001';
SELECT test.as_actor('thyron_app', NULL, NULL, NULL);
SELECT test.ok((SELECT count(*) FROM identity.resolve_principal('idp|author')) = 0, 'an expired membership does not resolve');
RESET ROLE;
UPDATE identity.users SET status = 'suspended' WHERE id = '11111111-0000-0000-0000-000000000002';
UPDATE organisation.tenants SET status = 'suspended' WHERE id = 'b0000000-0000-0000-0000-000000000000';
SELECT test.as_actor('thyron_app', NULL, NULL, NULL);
SELECT test.ok((SELECT count(*) FROM identity.resolve_principal('idp|reviewer')) = 0, 'a suspended user does not resolve');
SELECT test.ok((SELECT count(*) FROM identity.resolve_principal('idp|b-user')) = 0, 'a member of a suspended tenant does not resolve');
ROLLBACK;
