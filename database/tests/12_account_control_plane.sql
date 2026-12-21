-- Milestone M5 (migration 0016): the account control plane.
-- F-006 (registration pending), F-007 (authorised connection), S-003 (a
-- revoked token gives no further access), ownership, OAuth state, health and
-- the rate-limit registry.
BEGIN;
INSERT INTO identity.users (id, external_identity_id, email, display_name) VALUES
  ('11111111-0000-0000-0000-0000000005a0', 'idp|acc-owner', 'acc-owner@a.test', 'Owner A'),
  ('11111111-0000-0000-0000-0000000005a1', 'idp|acc-admin', 'acc-admin@a.test', 'Comms admin A'),
  ('11111111-0000-0000-0000-0000000005a2', 'idp|acc-ws2',   'acc-ws2@a.test',   'Security admin A');
INSERT INTO identity.memberships (tenant_id, user_id, workspace_id, role_code) VALUES
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-0000000005a0', NULL, 'tenant_owner'),
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-0000000005a1', 'a0000000-0000-0000-0000-00000000a001', 'client_admin'),
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-0000000005a2', 'a0000000-0000-0000-0000-00000000a002', 'client_admin');
CREATE TEMP TABLE ids (k text PRIMARY KEY, v uuid) ON COMMIT DROP;
GRANT SELECT ON ids TO thyron_app;
INSERT INTO ids VALUES ('linkedin', (SELECT id FROM global.platforms WHERE code = 'linkedin')),
                       ('tiktok', (SELECT id FROM global.platforms WHERE code = 'tiktok'));

-- ---------------------------------------------------------------- registration (F-006)
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000001');
SELECT test.fails($$INSERT INTO accounts.social_accounts (tenant_id, workspace_id, platform_id, account_name, account_type, public_identity)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', (SELECT v FROM ids WHERE k = 'linkedin'), 'Ministry', 'official_page', 'Ministry (official)')$$,
  '42501', 'a content creator cannot register an account');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-0000000005a1');
SELECT test.succeeds($$INSERT INTO accounts.social_accounts (id, tenant_id, workspace_id, platform_id, account_name, account_type, public_identity)
  VALUES ('a0000000-0000-0000-0000-0000000005c1', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001',
          (SELECT v FROM ids WHERE k = 'linkedin'), 'Ministry of Information', 'official_page', 'Ministry of Information (official page)')$$,
  'a client administrator registers an account in its workspace');
SELECT test.ok((SELECT ownership_status = 'pending' AND connection_status = 'disconnected' AND registered_by = '11111111-0000-0000-0000-0000000005a1'
  FROM accounts.social_accounts WHERE id = 'a0000000-0000-0000-0000-0000000005c1'), 'it starts pending and disconnected, with who registered it (F-006)');
SELECT test.fails($$INSERT INTO accounts.social_accounts (tenant_id, workspace_id, platform_id, account_name, account_type, public_identity, ownership_status)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', (SELECT v FROM ids WHERE k = 'linkedin'), 'X', 'official_page', 'X official', 'verified')$$,
  '42501', 'the application cannot register an account as already verified');
SELECT test.fails($$INSERT INTO accounts.social_accounts (tenant_id, workspace_id, platform_id, account_name, account_type, public_identity)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', (SELECT v FROM ids WHERE k = 'linkedin'), 'Other', 'official_page', 'Other official')$$,
  '42501', 'nor in another workspace');
SELECT test.fails($$UPDATE accounts.social_accounts SET ownership_status = 'verified' WHERE id = 'a0000000-0000-0000-0000-0000000005c1'$$,
  '42501', 'ownership is never set directly');
SELECT test.fails($$UPDATE accounts.social_accounts SET connection_status = 'connected' WHERE id = 'a0000000-0000-0000-0000-0000000005c1'$$,
  '23514', 'an unverified account cannot connect');
-- The workspace without comms_ops cannot hold accounts.
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-0000000005a2');
RESET ROLE;
-- comms_ops for the Communications workspace only, instead of tenant-wide.
INSERT INTO commercial.module_entitlements (tenant_id, licence_id, module_code, workspace_id)
SELECT tenant_id, licence_id, module_code, 'a0000000-0000-0000-0000-00000000a001' FROM commercial.module_entitlements
 WHERE tenant_id = 'a0000000-0000-0000-0000-000000000000' AND module_code = 'comms_ops' AND workspace_id IS NULL;
UPDATE commercial.module_entitlements SET enabled = false
 WHERE tenant_id = 'a0000000-0000-0000-0000-000000000000' AND module_code = 'comms_ops' AND workspace_id IS NULL;
SET LOCAL ROLE thyron_app;
SELECT test.fails($$INSERT INTO accounts.social_accounts (tenant_id, workspace_id, platform_id, account_name, account_type, public_identity)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', (SELECT v FROM ids WHERE k = 'linkedin'), 'Security', 'official_page', 'Security official')$$,
  '42501', 'a workspace without the comms_ops module cannot register accounts');
RESET ROLE;
UPDATE global.platforms SET status = 'suspended' WHERE code = 'tiktok';
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-0000000005a1');
SELECT test.fails($$INSERT INTO accounts.social_accounts (tenant_id, workspace_id, platform_id, account_name, account_type, public_identity)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', (SELECT v FROM ids WHERE k = 'tiktok'), 'Video', 'channel', 'Ministry video')$$,
  '23514', 'no account on a suspended platform');

-- ---------------------------------------------------------------- ownership
SELECT test.fails($$INSERT INTO accounts.authorisations (tenant_id, workspace_id, account_id, token_reference, scopes)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'a0000000-0000-0000-0000-0000000005c1', 'vault://accounts/x', '{w_organization_social}')$$,
  '23514', 'no authorisation before ownership is verified');
SELECT test.fails($$INSERT INTO accounts.oauth_states (tenant_id, workspace_id, account_id, state_sha256, redirect_uri, scopes, verifier_reference, expires_at)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'a0000000-0000-0000-0000-0000000005c1', repeat('a', 64),
          'https://app.thyron.test/accounts/callback', '{w_organization_social}', 'vault://oauth/a', now() + interval '10 minutes')$$,
  '23514', 'nor a consent flow');
SELECT test.succeeds($$INSERT INTO accounts.ownership_verifications (tenant_id, workspace_id, account_id, method, evidence_ref, decision)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'a0000000-0000-0000-0000-0000000005c1',
          'platform_admin_role', 'Page admin role seen by the client administrator, ticket 41', 'verified')$$, 'the client administrator verifies ownership');
SELECT test.ok((SELECT ownership_status = 'verified' FROM accounts.social_accounts WHERE id = 'a0000000-0000-0000-0000-0000000005c1'), 'the account follows the decision');
SELECT test.ok((SELECT verified_by = '11111111-0000-0000-0000-0000000005a1' FROM accounts.ownership_verifications WHERE account_id = 'a0000000-0000-0000-0000-0000000005c1'),
  'the verifier is recorded by the database');
SELECT test.fails($$UPDATE accounts.ownership_verifications SET decision = 'rejected' WHERE account_id = 'a0000000-0000-0000-0000-0000000005c1'$$,
  '42501', 'a verification is never edited');

-- ---------------------------------------------------------------- OAuth state
SELECT test.fails($$INSERT INTO accounts.oauth_states (tenant_id, workspace_id, account_id, state_sha256, redirect_uri, scopes, verifier_reference, expires_at)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'a0000000-0000-0000-0000-0000000005c1', repeat('b', 64),
          'http://app.thyron.test/accounts/callback', '{w_organization_social}', 'vault://oauth/b', now() + interval '10 minutes')$$,
  '23514', 'a consent flow returns only to an https address');
SELECT test.fails($$INSERT INTO accounts.oauth_states (tenant_id, workspace_id, account_id, state_sha256, redirect_uri, scopes, verifier_reference, expires_at)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'a0000000-0000-0000-0000-0000000005c1', repeat('b', 64),
          'https://app.thyron.test/accounts/callback', '{w_organization_social}', 'vault://oauth/b', now() + interval '1 hour')$$,
  '23514', 'and lasts at most 15 minutes');
SELECT test.succeeds($$INSERT INTO accounts.oauth_states (tenant_id, workspace_id, account_id, state_sha256, redirect_uri, scopes, verifier_reference, expires_at)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'a0000000-0000-0000-0000-0000000005c1', repeat('c', 64),
          'https://app.thyron.test/accounts/callback', '{w_organization_social}', 'vault://oauth/c', now() + interval '10 minutes')$$, 'a consent flow starts');
SELECT test.succeeds($$UPDATE accounts.oauth_states SET used_at = now() WHERE state_sha256 = repeat('c', 64)$$, 'its state is used');
SELECT test.fails($$UPDATE accounts.oauth_states SET used_at = now() WHERE state_sha256 = repeat('c', 64)$$, '23514', 'once');

-- ---------------------------------------------------------------- authorisation and connection (F-007)
SELECT test.fails($$INSERT INTO accounts.authorisations (tenant_id, workspace_id, account_id, token_reference, scopes)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'a0000000-0000-0000-0000-0000000005c1', 'AQX-real-token', '{w_organization_social}')$$,
  '23514', 'only a vault reference is stored, never the token');
SELECT test.succeeds($$INSERT INTO accounts.authorisations (id, tenant_id, workspace_id, account_id, token_reference, scopes, expires_at)
  VALUES ('a0000000-0000-0000-0000-0000000005d1', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'a0000000-0000-0000-0000-0000000005c1',
          'vault://accounts/a0000000-0000-0000-0000-0000000005c1/1', '{w_organization_social}', now() + interval '60 days')$$, 'the authorisation is recorded as a vault reference');
SELECT test.fails($$INSERT INTO accounts.authorisations (tenant_id, workspace_id, account_id, token_reference, scopes)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'a0000000-0000-0000-0000-0000000005c1', 'vault://accounts/second', '{w_organization_social}')$$,
  '23505', 'one active authorisation per account');
SELECT test.fails($$UPDATE accounts.social_accounts SET connection_status = 'connected' WHERE id = 'a0000000-0000-0000-0000-0000000005c1'$$,
  '23514', 'a platform not yet available cannot be connected');
RESET ROLE;
UPDATE global.platforms SET status = 'available' WHERE code = 'linkedin';
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-0000000005a1');
SELECT test.fails($$UPDATE accounts.social_accounts SET connection_status = 'connected' WHERE id = 'a0000000-0000-0000-0000-0000000005c1'$$,
  '23514', 'nor one the country has not verified');
RESET ROLE;
INSERT INTO national.platform_availability (environment_id, platform_id, status)
VALUES ('e0000000-0000-0000-0000-000000000001', (SELECT v FROM ids WHERE k = 'linkedin'), 'restricted')
ON CONFLICT (environment_id, platform_id) DO UPDATE SET status = 'restricted';
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-0000000005a1');
SELECT test.succeeds($$UPDATE accounts.social_accounts SET connection_status = 'connected', external_account_id = 'urn:li:organization:5', permission_scope = '{w_organization_social}'
  WHERE id = 'a0000000-0000-0000-0000-0000000005c1'$$, 'a verified, authorised account on an available platform connects (F-007)');
SELECT test.ok((SELECT connected_at IS NOT NULL FROM accounts.social_accounts WHERE id = 'a0000000-0000-0000-0000-0000000005c1'), 'when is recorded');
SELECT test.fails($$UPDATE accounts.social_accounts SET external_account_id = 'urn:li:organization:6' WHERE id = 'a0000000-0000-0000-0000-0000000005c1'$$,
  '23514', 'the platform identity never changes');
SELECT test.fails($$UPDATE accounts.authorisations SET scopes = '{everything}' WHERE id = 'a0000000-0000-0000-0000-0000000005d1'$$,
  '42501', 'an authorisation''s scopes are never widened');
SELECT test.fails($$UPDATE accounts.social_accounts SET connection_status = 'revoked' WHERE id = 'a0000000-0000-0000-0000-0000000005c1'$$,
  '23514', 'an account is not marked revoked while its authorisation is active');

-- ---------------------------------------------------------------- health
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000002');
SELECT test.fails($$INSERT INTO accounts.health_checks (tenant_id, workspace_id, account_id, status) VALUES
  ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'a0000000-0000-0000-0000-0000000005c1', 'healthy')$$,
  '42501', 'health is not written directly');
SELECT test.ok((SELECT status FROM accounts.record_health('a0000000-0000-0000-0000-0000000005c1', 'healthy', 'Profile read')) = 'healthy', 'a health check is recorded');
SELECT test.ok((SELECT last_health_status = 'healthy' AND connection_status = 'connected' FROM accounts.social_accounts WHERE id = 'a0000000-0000-0000-0000-0000000005c1'),
  'the account keeps its last health');

-- ---------------------------------------------------------------- revocation (S-003)
SELECT test.fails($$UPDATE accounts.authorisations SET status = 'revoked' WHERE id = 'a0000000-0000-0000-0000-0000000005d1'$$,
  '42501', 'an editorial manager cannot revoke');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-0000000005a1');
SELECT test.succeeds($$UPDATE accounts.authorisations SET status = 'revoked' WHERE id = 'a0000000-0000-0000-0000-0000000005d1'$$, 'the client administrator revokes');
SELECT test.ok((SELECT connection_status = 'revoked' AND permission_scope = '{}' FROM accounts.social_accounts WHERE id = 'a0000000-0000-0000-0000-0000000005c1'),
  'the account is revoked with it, at once');
SELECT test.ok((SELECT revoked_by = '11111111-0000-0000-0000-0000000005a1' AND revoked_at IS NOT NULL FROM accounts.authorisations WHERE id = 'a0000000-0000-0000-0000-0000000005d1'),
  'who revoked it is recorded');
SELECT test.fails($$UPDATE accounts.authorisations SET status = 'active' WHERE id = 'a0000000-0000-0000-0000-0000000005d1'$$, '23514', 'a revoked authorisation stays revoked');
SELECT test.fails($$UPDATE accounts.social_accounts SET connection_status = 'connected' WHERE id = 'a0000000-0000-0000-0000-0000000005c1'$$,
  '23514', 'a revoked account cannot reconnect without a new authorisation (S-003)');
SELECT test.fails($$DELETE FROM accounts.authorisations WHERE id = 'a0000000-0000-0000-0000-0000000005d1'$$, '42501', 'authorisations are kept as history');
-- Reconnecting with a new authorisation, then losing the permission at the platform.
SELECT test.succeeds($$INSERT INTO accounts.authorisations (id, tenant_id, workspace_id, account_id, token_reference, scopes)
  VALUES ('a0000000-0000-0000-0000-0000000005d2', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'a0000000-0000-0000-0000-0000000005c1',
          'vault://accounts/a0000000-0000-0000-0000-0000000005c1/2', '{w_organization_social}')$$, 'a new authorisation');
SELECT test.succeeds($$UPDATE accounts.social_accounts SET connection_status = 'connected' WHERE id = 'a0000000-0000-0000-0000-0000000005c1'$$, 'reconnects the account');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000002');
SELECT test.ok((SELECT status FROM accounts.record_health('a0000000-0000-0000-0000-0000000005c1', 'permission_lost', 'The page admin role was removed')) = 'permission_lost',
  'a health check finds the permission lost');
SELECT test.ok((SELECT connection_status = 'expired' FROM accounts.social_accounts WHERE id = 'a0000000-0000-0000-0000-0000000005c1')
  AND (SELECT status = 'expired' FROM accounts.authorisations WHERE id = 'a0000000-0000-0000-0000-0000000005d2'), 'the account and its authorisation expire');

-- A rejected ownership suspends a connected account.
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-0000000005a0', 'tenant');
SELECT test.succeeds($$INSERT INTO accounts.ownership_verifications (tenant_id, workspace_id, account_id, method, evidence_ref, decision)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'a0000000-0000-0000-0000-00000000ac01',
          'signed_declaration', 'Platform says the page now belongs to someone else', 'rejected')$$, 'the owner records a rejection');
SELECT test.ok((SELECT ownership_status = 'rejected' AND connection_status = 'suspended' FROM accounts.social_accounts WHERE id = 'a0000000-0000-0000-0000-00000000ac01'),
  'the connected account is suspended');

-- ---------------------------------------------------------------- isolation and the registry
SELECT test.as_actor('thyron_app', 'b0000000-0000-0000-0000-000000000000', 'b0000000-0000-0000-0000-00000000b001', '22222222-0000-0000-0000-000000000001');
SELECT test.ok((SELECT count(*) FROM accounts.oauth_states) = 0 AND (SELECT count(*) FROM accounts.authorisations) = 0, 'tenant B sees none of tenant A''s flows or authorisations');
SELECT test.ok((SELECT count(*) FROM accounts.record_health('a0000000-0000-0000-0000-0000000005c1', 'healthy', 'x')) = 0, 'nor can it record health for them');
SELECT test.fails($$INSERT INTO global.platform_rate_limits (platform_id, scope, operation, window_seconds, max_requests, source)
  VALUES ((SELECT v FROM ids WHERE k = 'linkedin'), 'per_account', 'publish', 86400, 150, 'Provider documentation')$$, '42501', 'customers cannot write the rate-limit registry');
RESET ROLE;
SET LOCAL ROLE thyron_platform_admin;
SELECT test.succeeds($$INSERT INTO global.platform_rate_limits (platform_id, scope, operation, window_seconds, max_requests, source)
  VALUES ((SELECT id FROM global.platforms WHERE code = 'linkedin'), 'per_account', 'publish', 86400, 150, 'Provider documentation, checked by platform administration')$$,
  'platform administration records a platform''s published limit');
SELECT test.fails($$SELECT count(*) FROM accounts.authorisations$$, '42501', 'staff cannot read customer authorisations');
RESET ROLE;
SET LOCAL ROLE thyron_app;
SELECT test.ok((SELECT count(*) FROM global.platform_rate_limits) = 1, 'every service reads the registry');
RESET ROLE;
ROLLBACK;
