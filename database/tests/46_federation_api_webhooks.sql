-- Acceptance (migrations 0055 and 0056; M21 workstream E, D-43): single
-- sign-on with the customer's identity provider (requested, approved by a
-- second THYRON super administrator, public settings only), SCIM 2.0
-- provisioning through hashed bearer tokens (create, update, deactivate,
-- groups mapped to roles by the tenant owner, never the owner role), the
-- public API's workspace keys (off until the country switches it on,
-- hashed, scoped read-only, revocable, cases' metadata without titles),
-- signed outbound webhooks (queue, back-off, delivery log, refusal of
-- private addresses), governed automation (closed action list, two people,
-- every run recorded and audited) and the partner portal's sign-in.
BEGIN;
-- ---------------------------------------------------------------- fixtures (as the superuser)
INSERT INTO identity.users (id, external_identity_id, email, display_name) VALUES
  ('11111111-0000-0000-0000-000000004601', 'idp|own46', 'owner46@a.test', 'Owner 46'),
  ('11111111-0000-0000-0000-000000004602', 'idp|adm46', 'adm46@a.test', 'Admin 46'),
  ('11111111-0000-0000-0000-000000004603', 'idp|adm46b', 'adm46b@a.test', 'Admin 46 B'),
  ('11111111-0000-0000-0000-000000004604', 'idp|an46', 'an46@a.test', 'Analyst 46'),
  ('22222222-0000-0000-0000-000000004601', 'idp|ownb46', 'ownerb46@b.test', 'Owner B 46');
INSERT INTO identity.memberships (tenant_id, user_id, workspace_id, role_code) VALUES
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000004601', NULL, 'tenant_owner'),
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000004602', 'a0000000-0000-0000-0000-00000000a002', 'client_admin'),
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000004603', 'a0000000-0000-0000-0000-00000000a002', 'client_admin'),
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000004604', 'a0000000-0000-0000-0000-00000000a002', 'analyst'),
  ('b0000000-0000-0000-0000-000000000000', '22222222-0000-0000-0000-000000004601', NULL, 'tenant_owner');
INSERT INTO global.platform_operators (id, external_identity_id, display_name, kind, role_code, status) VALUES
  ('99999999-0000-0000-0000-000000004601', 'staff|sa46a', 'Super Admin A', 'human', 'platform_super_admin', 'active'),
  ('99999999-0000-0000-0000-000000004602', 'staff|sa46b', 'Super Admin B', 'human', 'platform_super_admin', 'active'),
  ('99999999-0000-0000-0000-000000004603', 'staff|op46', 'Operator 46', 'human', 'platform_operator', 'active');

-- ================================================================ 1. the customer's identity provider
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000004602', 'tenant');
SELECT test.fails($$SELECT identity.request_identity_provider('oidc', 'Ministry Entra', '{"issuer": "https://login.example.test/t1", "client_id": "thyron"}', NULL, '{ministry.example.test}')$$,
  '42501', 'only the tenant owner asks for single sign-on');
RESET ROLE;
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000004601', 'tenant');
SELECT test.fails($$SELECT identity.request_identity_provider('oidc', 'Ministry Entra', '{"issuer": "http://login.example.test/t1", "client_id": "thyron"}', NULL, '{}')$$,
  '23514', 'an issuer is https');
SELECT test.fails($$SELECT identity.request_identity_provider('oidc', 'Ministry Entra', '{"issuer": "https://login.example.test/t1", "client_id": "thyron", "client_secret": "s3cr3t"}', NULL, '{}')$$,
  '23514', 'a secret is never stored as a setting: it is a vault reference');
SELECT test.fails($$SELECT identity.request_identity_provider('saml', 'Ministry ADFS', '{"entity_id": "urn:ministry", "sso_url": "https://adfs.example.test/sso"}', NULL, '{}')$$,
  '23514', 'a SAML provider names its signing certificate''s fingerprint');
SELECT set_config('test.idp', identity.request_identity_provider('oidc', 'Ministry Entra', '{"issuer": "https://login.example.test/t1", "client_id": "thyron"}',
  'vault://tenants/a/idp/entra', '{Ministry.Example.test}')::text, true);
SELECT test.ok((SELECT status = 'requested' AND alias LIKE 'ta0000000-ministry-entra-%' AND email_domains = '{ministry.example.test}'
                  FROM identity.identity_providers WHERE id = current_setting('test.idp')::uuid), 'the owner''s request waits for THYRON''s approval');
SELECT test.fails($$UPDATE identity.identity_providers SET status = 'active'$$, '42501', 'the customer cannot approve it');
SELECT test.fails($$INSERT INTO identity.scim_tokens (tenant_id, identity_provider_id, token_sha256, token_prefix)
  VALUES ('a0000000-0000-0000-0000-000000000000', current_setting('test.idp')::uuid, encode(sha256('scim-a'), 'hex'), 'thyscim_abcd')$$,
  '23514', 'SCIM needs an active provider');
RESET ROLE;
SELECT test.as_actor('thyron_app', 'b0000000-0000-0000-0000-000000000000', NULL, '22222222-0000-0000-0000-000000004601', 'tenant');
SELECT test.ok((SELECT count(*) FROM identity.identity_providers) = 0, 'another customer does not see it');
RESET ROLE;

SET LOCAL ROLE thyron_platform_admin;
SELECT set_config('app.actor_id', '99999999-0000-0000-0000-000000004603', true);
SELECT test.ok((SELECT count(*) FROM global.list_identity_provider_requests('requested') WHERE id = current_setting('test.idp')::uuid) = 1,
  'THYRON staff see the request, with its public settings');
SELECT test.ok((SELECT has_client_secret AND NOT settings ? 'client_secret' FROM global.list_identity_provider_requests('requested')
                 WHERE id = current_setting('test.idp')::uuid), 'and whether it has a secret, never the secret');
SELECT test.fails($$SELECT * FROM global.decide_identity_provider(current_setting('test.idp')::uuid, true, 'Checked with the ministry')$$, '42501',
  'an operator does not decide; a super administrator does');
SELECT set_config('app.actor_id', '99999999-0000-0000-0000-000000004601', true);
SELECT test.fails($$SELECT * FROM global.decide_identity_provider(current_setting('test.idp')::uuid, true, 'ok')$$, '23514', 'a decision gives its reason');
SELECT test.ok((SELECT status = 'approved' FROM global.decide_identity_provider(current_setting('test.idp')::uuid, true, 'Checked with the ministry''s IT')),
  'a super administrator approves');
SELECT test.ok(global.record_identity_provider_applied(current_setting('test.idp')::uuid, false, 'broker unreachable') = 'failed', 'a failed application is recorded');
SELECT test.ok(global.record_identity_provider_applied(current_setting('test.idp')::uuid, true, NULL) = 'active', 'and a retry makes it active');
-- On the customer's behalf: requested by one super administrator, decided by another.
SELECT set_config('test.idp2', global.request_identity_provider('a0000000-0000-0000-0000-000000000000', 'saml', 'Ministry ADFS',
  jsonb_build_object('entity_id', 'urn:ministry:adfs', 'sso_url', 'https://adfs.example.test/sso', 'signing_certificate_sha256', repeat('ab', 32)), NULL, '{}')::text, true);
SELECT test.fails($$SELECT * FROM global.decide_identity_provider(current_setting('test.idp2')::uuid, true, 'My own request')$$, '42501',
  'the requester does not approve their own request');
SELECT set_config('app.actor_id', '99999999-0000-0000-0000-000000004602', true);
SELECT test.ok((SELECT status = 'refused' FROM global.decide_identity_provider(current_setting('test.idp2')::uuid, false, 'The customer uses OIDC instead')),
  'a second super administrator decides');
RESET ROLE;
SELECT set_config('app.actor_id', '', true);

-- ================================================================ 2. SCIM tokens and provisioning
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000004601', 'tenant');
SELECT test.succeeds($$INSERT INTO identity.scim_tokens (tenant_id, identity_provider_id, token_sha256, token_prefix)
  VALUES ('a0000000-0000-0000-0000-000000000000', current_setting('test.idp')::uuid, encode(sha256('scim-a'), 'hex'), 'thyscim_abcd')$$,
  'the owner makes a SCIM token for the active provider');
SELECT test.fails($$SELECT token_sha256 FROM identity.scim_tokens$$, '42501', 'its hash is never read back');
SELECT test.succeeds($$INSERT INTO identity.scim_tokens (tenant_id, identity_provider_id, token_sha256, token_prefix)
  VALUES ('a0000000-0000-0000-0000-000000000000', current_setting('test.idp')::uuid, encode(sha256('scim-a2'), 'hex'), 'thyscim_efgh')$$, 'a second for rotation');
SELECT test.fails($$INSERT INTO identity.scim_tokens (tenant_id, identity_provider_id, token_sha256, token_prefix)
  VALUES ('a0000000-0000-0000-0000-000000000000', current_setting('test.idp')::uuid, encode(sha256('scim-a3'), 'hex'), 'thyscim_ijkl')$$,
  '23514', 'but not a third');
RESET ROLE;

SELECT test.as_actor('thyron_app', NULL, NULL, NULL);
SELECT test.ok(NOT EXISTS (SELECT 1 FROM identity.resolve_scim_token(encode(sha256('not-a-token'), 'hex'))), 'an unknown token resolves to nothing');
SELECT test.fails($$SELECT * FROM identity.scim_put_user(encode(sha256('not-a-token'), 'hex'), NULL, 'idp|x', 'x', NULL, 'X', 'x@ministry.example.test', true)$$,
  '42501', 'and can provision nothing');
SELECT test.ok((SELECT tenant_id = 'a0000000-0000-0000-0000-000000000000' FROM identity.resolve_scim_token(encode(sha256('scim-a'), 'hex'))),
  'a live token resolves to its own tenant only');
SELECT set_config('test.su', (SELECT id::text FROM identity.scim_put_user(encode(sha256('scim-a'), 'hex'), NULL, 'broker|amara', 'amara@ministry.example.test',
  'ext-1', 'Amara N', 'Amara@Ministry.example.test', true)), true);
SELECT test.ok(current_setting('test.su') <> '', 'SCIM creates a user');
SELECT test.fails($$SELECT * FROM identity.scim_put_user(encode(sha256('scim-a'), 'hex'), NULL, 'broker|amara2', 'amara@ministry.example.test', NULL, 'Amara', 'a2@ministry.example.test', true)$$,
  '23505', 'a userName is unique in the tenant');
SELECT set_config('test.grp', (SELECT id::text FROM identity.scim_put_group(encode(sha256('scim-a'), 'hex'), NULL, 'Analysts', 'g-1',
  ARRAY[current_setting('test.su')::uuid])), true);
SELECT test.ok(current_setting('test.grp') <> '', 'SCIM creates a group with the user in it');
RESET ROLE;
SELECT test.ok((SELECT email = 'amara@ministry.example.test' FROM identity.users WHERE external_identity_id = 'broker|amara'), 'the person exists, e-mail normalised');
SELECT test.ok(NOT EXISTS (SELECT 1 FROM identity.memberships m JOIN identity.users u ON u.id = m.user_id WHERE u.external_identity_id = 'broker|amara'),
  'but a group grants nothing until the tenant owner maps it');

SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000004602', 'tenant');
SELECT test.fails($$UPDATE identity.scim_groups SET role_code = 'analyst', workspace_id = 'a0000000-0000-0000-0000-00000000a002' WHERE id = current_setting('test.grp')::uuid$$,
  '42501', 'only the tenant owner maps a group');
RESET ROLE;
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000004601', 'tenant');
SELECT test.fails($$UPDATE identity.scim_groups SET role_code = 'tenant_owner' WHERE id = current_setting('test.grp')::uuid$$, '23514', 'never to the tenant owner role');
SELECT test.fails($$UPDATE identity.scim_groups SET role_code = 'external_counsel', workspace_id = 'a0000000-0000-0000-0000-00000000a002' WHERE id = current_setting('test.grp')::uuid$$,
  '23514', 'nor the guest role');
SELECT test.fails($$UPDATE identity.scim_groups SET role_code = 'analyst' WHERE id = current_setting('test.grp')::uuid$$, '23514', 'a workspace role names its workspace');
SELECT test.succeeds($$UPDATE identity.scim_groups SET role_code = 'analyst', workspace_id = 'a0000000-0000-0000-0000-00000000a002' WHERE id = current_setting('test.grp')::uuid$$,
  'the owner maps Analysts to the analyst role in the investigations workspace');
SELECT test.ok(current_setting('app.scope') = 'tenant' AND current_setting('app.tenant_id') = 'a0000000-0000-0000-0000-000000000000',
  'and the owner''s own context is intact after the members are reconciled');
RESET ROLE;
SELECT test.ok((SELECT count(*) = 1 AND bool_and(m.role_code = 'analyst' AND m.status = 'active' AND m.provisioned_by = 'scim')
                  FROM identity.memberships m JOIN identity.users u ON u.id = m.user_id WHERE u.external_identity_id = 'broker|amara'),
  'and the group''s members get that membership, marked as provisioned');

SELECT test.as_actor('thyron_app', NULL, NULL, NULL);
SELECT test.ok(identity.scim_set_active(encode(sha256('scim-a'), 'hex'), current_setting('test.su')::uuid, false) = 1, 'SCIM deactivates the user');
RESET ROLE;
SELECT test.ok((SELECT bool_and(m.status = 'revoked') FROM identity.memberships m JOIN identity.users u ON u.id = m.user_id WHERE u.external_identity_id = 'broker|amara'),
  'which revokes the memberships SCIM gave at once');
SELECT test.as_actor('thyron_app', NULL, NULL, NULL);
SELECT test.ok((SELECT NOT created AND active AND version = 3 FROM identity.scim_put_user(encode(sha256('scim-a'), 'hex'), current_setting('test.su')::uuid, 'broker|amara',
  'amara@ministry.example.test', 'ext-1', 'Amara Nakato', 'amara@ministry.example.test', true)), 'SCIM updates and reactivates the user');
RESET ROLE;
SELECT test.ok((SELECT count(*) = 1 FROM identity.memberships m JOIN identity.users u ON u.id = m.user_id
                 WHERE u.external_identity_id = 'broker|amara' AND m.status = 'active'), 'who gets the group''s membership again');
SELECT test.as_actor('thyron_app', NULL, NULL, NULL);
SELECT test.ok((SELECT cardinality(members) = 0 FROM identity.scim_put_group(encode(sha256('scim-a'), 'hex'), current_setting('test.grp')::uuid, 'Analysts', 'g-1', '{}')),
  'SCIM removes the user from the group');
RESET ROLE;
SELECT test.ok(NOT EXISTS (SELECT 1 FROM identity.memberships m JOIN identity.users u ON u.id = m.user_id
                 WHERE u.external_identity_id = 'broker|amara' AND m.status = 'active'), 'and the membership ends');
SELECT test.as_actor('thyron_app', NULL, NULL, NULL);
SELECT test.ok((SELECT total = 1 FROM identity.scim_list_users(encode(sha256('scim-a'), 'hex'), 'AMARA@ministry.example.test', 1, 10)), 'SCIM filters users by userName');
SELECT test.ok((SELECT user_name = 'amara@ministry.example.test' FROM identity.scim_get_user(encode(sha256('scim-a'), 'hex'), current_setting('test.su')::uuid)),
               'SCIM reads one user by id');
SELECT test.ok(EXISTS (SELECT 1 FROM identity.scim_get_group(encode(sha256('scim-a'), 'hex'), current_setting('test.grp')::uuid)), 'and one group by id');
SELECT test.fails($$SELECT * FROM identity.scim_get_user(encode(sha256('scim-b'), 'hex'), '00000000-0000-0000-0000-000000000001')$$, '42501',
                  'an unknown token reads nothing');
RESET ROLE;
-- Invitation memberships are never touched by SCIM.
SELECT test.ok((SELECT status = 'active' FROM identity.memberships WHERE user_id = '11111111-0000-0000-0000-000000004604'), 'invited members are untouched');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000004601', 'tenant');
SELECT test.succeeds($$UPDATE identity.scim_tokens SET revoked_at = now(), revoke_reason = 'Rotated to the second token' WHERE token_prefix = 'thyscim_abcd'$$,
  'the owner revokes the first token');
RESET ROLE;
SELECT test.as_actor('thyron_app', NULL, NULL, NULL);
SELECT test.ok(NOT EXISTS (SELECT 1 FROM identity.resolve_scim_token(encode(sha256('scim-a'), 'hex'))), 'a revoked token stops working');
RESET ROLE;

-- ================================================================ 3. the public API's workspace keys
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-000000004602');
SELECT test.fails($$INSERT INTO organisation.api_keys (tenant_id, workspace_id, name, key_prefix, secret_sha256, scopes)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'SIEM', 'thyk_abcdef', encode(sha256('key-1'), 'hex'), '{alerts:read}')$$,
  '42501', 'no key while the country has the public API off (D-43)');
RESET ROLE;
SELECT set_config('app.change_reason', 'Public API preview for the pilot', true);
UPDATE national.environments SET configuration = configuration || '{"feature_switches": {"public_api": true}}' WHERE id = 'e0000000-0000-0000-0000-000000000001';
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-000000004604');
SELECT test.fails($$INSERT INTO organisation.api_keys (tenant_id, workspace_id, name, key_prefix, secret_sha256, scopes)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'SIEM', 'thyk_abcdef', encode(sha256('key-1'), 'hex'), '{alerts:read}')$$,
  '42501', 'an analyst makes no keys');
RESET ROLE;
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-000000004602');
SELECT test.fails($$INSERT INTO organisation.api_keys (tenant_id, workspace_id, name, key_prefix, secret_sha256, scopes)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'SIEM', 'thyk_abcdef', encode(sha256('key-1'), 'hex'), '{alerts:write}')$$,
  '23514', 'the first scopes are read-only');
SELECT test.fails($$INSERT INTO organisation.api_keys (tenant_id, workspace_id, name, key_prefix, secret_sha256, scopes, expires_at)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'SIEM', 'thyk_abcdef', encode(sha256('key-1'), 'hex'), '{alerts:read}', now() + interval '2 years')$$,
  '23514', 'a key expires within a year');
SELECT test.succeeds($$INSERT INTO organisation.api_keys (tenant_id, workspace_id, name, key_prefix, secret_sha256, scopes, rate_limit_per_minute)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'SIEM', 'thyk_abcdef', encode(sha256('key-1'), 'hex'), '{alerts:read,incidents:read}', 30)$$,
  'the workspace''s administrator makes a key');
SELECT test.succeeds($$INSERT INTO organisation.api_keys (tenant_id, workspace_id, name, key_prefix, secret_sha256, scopes)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'Case board', 'thyk_ghijkl', encode(sha256('key-2'), 'hex'), '{cases:read}')$$,
  'and another for cases');
SELECT test.fails($$SELECT secret_sha256 FROM organisation.api_keys$$, '42501', 'a key''s hash is never read back');
SELECT test.fails($$UPDATE organisation.api_keys SET scopes = '{alerts:read,cases:read}' WHERE key_prefix = 'thyk_abcdef'$$, '42501', 'a key''s scopes never change');
SELECT test.ok((SELECT scopes = '{alerts:read,incidents:read}' AND rate_limit_per_minute = 30 AND workspace_id = 'a0000000-0000-0000-0000-00000000a002'
                  FROM organisation.resolve_api_key(encode(sha256('key-1'), 'hex'))), 'a key resolves to its workspace, scopes and rate');
RESET ROLE;
-- Cases' metadata, without titles, through a key that holds cases:read.
SELECT set_config('app.tenant_id', 'a0000000-0000-0000-0000-000000000000', true), set_config('app.workspace_id', 'a0000000-0000-0000-0000-00000000a002', true);
INSERT INTO intelligence.cases (id, tenant_id, workspace_id, case_number, case_type, title, lead_investigator)
VALUES ('46000000-0000-0000-0000-0000000000c1', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '2026-46',
        'disinformation', 'Named suspects', '11111111-0000-0000-0000-000000000003');
SELECT set_config('app.tenant_id', '', true), set_config('app.workspace_id', '', true);
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', NULL);
SELECT set_config('app.api_key_id', (SELECT key_id::text FROM organisation.resolve_api_key(encode(sha256('key-1'), 'hex'))), true);
SELECT test.fails($$SELECT * FROM intelligence.api_case_metadata(NULL, 10)$$, '42501', 'a key without cases:read reads no cases');
SELECT set_config('app.api_key_id', (SELECT key_id::text FROM organisation.resolve_api_key(encode(sha256('key-2'), 'hex'))), true);
SELECT test.ok((SELECT count(*) FROM intelligence.api_case_metadata(NULL, 10) WHERE case_number = '2026-46') = 1, 'a cases:read key lists case numbers and status');
SELECT test.ok(NOT EXISTS (SELECT 1 FROM pg_proc p, unnest(p.proargnames) a WHERE p.proname = 'api_case_metadata' AND a IN ('title', 'lead_investigator', 'summary')),
  'never titles or people');
SELECT set_config('app.api_key_id', '', true);
RESET ROLE;
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-000000004603');
SELECT test.fails($$UPDATE organisation.api_keys SET revoked_at = now() WHERE key_prefix = 'thyk_abcdef'$$, '23514', 'a revocation gives its reason');
SELECT test.succeeds($$UPDATE organisation.api_keys SET revoked_at = now(), revoke_reason = 'SIEM replaced' WHERE key_prefix = 'thyk_abcdef'$$, 'another administrator revokes it');
SELECT test.ok(NOT EXISTS (SELECT 1 FROM organisation.resolve_api_key(encode(sha256('key-1'), 'hex'))), 'a revoked key resolves to nothing');
SELECT test.succeeds($$UPDATE organisation.api_keys SET expires_at = now() + interval '1 day' WHERE key_prefix = 'thyk_ghijkl'$$,
  'rotation: the old key is given one more day');
SELECT test.fails($$UPDATE organisation.api_keys SET expires_at = now() + interval '30 days' WHERE key_prefix = 'thyk_ghijkl'$$, '23514', 'a key''s life is only shortened');
RESET ROLE;
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000001');
SELECT test.ok((SELECT count(*) FROM organisation.api_keys) = 0, 'another workspace does not see the keys');
RESET ROLE;

-- ================================================================ 4. signed outbound webhooks
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-000000004604');
SELECT test.fails($$INSERT INTO events.webhook_endpoints (tenant_id, workspace_id, url, event_types, secret_ref)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'https://hooks.example.test/in', '{intelligence.alert.raised}', 'vault://t/a/wh/1')$$,
  '42501', 'an analyst subscribes no endpoint');
RESET ROLE;
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-000000004602');
SELECT test.fails($$INSERT INTO events.webhook_endpoints (tenant_id, workspace_id, url, event_types, secret_ref)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'http://hooks.example.test/in', '{intelligence.alert.raised}', 'vault://t/a/wh/1')$$,
  '23514', 'an endpoint is https');
SELECT test.fails($$INSERT INTO events.webhook_endpoints (tenant_id, workspace_id, url, event_types, secret_ref)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'https://user:pw@hooks.example.test/in', '{intelligence.alert.raised}', 'vault://t/a/wh/1')$$,
  '23514', 'without credentials in the address');
SELECT test.fails($$INSERT INTO events.webhook_endpoints (tenant_id, workspace_id, url, event_types, secret_ref)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'https://hooks.example.test/in', '{global.version.released}', 'vault://t/a/wh/1')$$,
  '23514', 'a customer subscribes to its own events only');
SELECT test.fails($$INSERT INTO events.webhook_endpoints (tenant_id, workspace_id, url, event_types, secret_ref)
  VALUES ('a0000000-0000-0000-0000-000000000000', NULL, 'https://hooks.example.test/in', '{intelligence.alert.raised}', 'vault://t/a/wh/1')$$,
  '42501', 'a workspace administrator subscribes their workspace only');
SELECT test.succeeds($$INSERT INTO events.webhook_endpoints (tenant_id, workspace_id, url, event_types, secret_ref, description)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'https://hooks.example.test/in', '{intelligence.alert.raised,incident.declared}',
          'vault://t/a/wh/1', 'SOC ticketing')$$, 'the administrator subscribes the SOC''s ticketing system');
SELECT set_config('test.ep', (SELECT id::text FROM events.webhook_endpoints WHERE description = 'SOC ticketing'), true);
SELECT test.fails($$INSERT INTO events.webhook_deliveries (tenant_id, endpoint_id, event_id, event_type)
  VALUES ('a0000000-0000-0000-0000-000000000000', current_setting('test.ep')::uuid, gen_random_uuid(), 'incident.declared')$$,
  '42501', 'deliveries are queued by the relay, not by the application');
SELECT test.succeeds($$UPDATE events.webhook_endpoints SET previous_secret_ref = secret_ref, previous_secret_expires_at = now() + interval '1 day',
  secret_ref = 'vault://t/a/wh/2' WHERE id = current_setting('test.ep')::uuid$$, 'the secret is rotated with a day''s overlap');
SELECT test.ok((SELECT secret_version = 2 FROM events.webhook_endpoints WHERE id = current_setting('test.ep')::uuid), 'and its version counted');
RESET ROLE;

INSERT INTO events.outbox (id, tenant_id, workspace_id, event_type, aggregate_type, aggregate_id, actor_type, actor_id, payload) VALUES
  ('46000000-0000-0000-0000-0000000000e1', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'intelligence.alert.raised', 'alert',
   '46000000-0000-0000-0000-0000000000a1', 'system', NULL, '{"severity": "high", "category": "coordinated_inauthentic"}'),
  ('46000000-0000-0000-0000-0000000000e2', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'intelligence.alert.raised', 'alert',
   '46000000-0000-0000-0000-0000000000a2', 'system', NULL, '{"severity": "low"}'),
  ('46000000-0000-0000-0000-0000000000e3', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'content.approved', 'content',
   '46000000-0000-0000-0000-0000000000a3', 'system', NULL, '{}');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000004601', 'tenant');
SELECT test.fails($$SELECT events.enqueue_webhooks('46000000-0000-0000-0000-0000000000e1')$$, '42501', 'the application does not queue deliveries');
RESET ROLE;
SELECT test.as_actor('thyron_worker', NULL, NULL, NULL);
SELECT test.ok(events.enqueue_webhooks('46000000-0000-0000-0000-0000000000e1') = 1, 'an alert of the workspace is queued for the endpoint');
SELECT test.ok(events.enqueue_webhooks('46000000-0000-0000-0000-0000000000e1') = 0, 'once');
SELECT test.ok(events.enqueue_webhooks('46000000-0000-0000-0000-0000000000e2') = 0, 'an alert of another workspace is not');
SELECT test.ok(events.enqueue_webhooks('46000000-0000-0000-0000-0000000000e3') = 0, 'nor an event type it did not subscribe to');
SELECT set_config('test.del', (SELECT delivery_id::text FROM events.claim_webhook_deliveries(5)), true);
SELECT test.ok(current_setting('test.del') <> '', 'the sender claims the delivery');
SELECT test.ok((SELECT count(*) FROM events.claim_webhook_deliveries(5)) = 0, 'which no other sender takes meanwhile');
SELECT test.ok(events.record_webhook_attempt(current_setting('test.del')::uuid, 'retry', 503, 120, 'HTTP 503', NULL) = 'pending', 'a 503 is retried');
RESET ROLE;
SELECT test.ok((SELECT next_attempt_at BETWEEN now() + interval '29 seconds' AND now() + interval '31 seconds' AND attempts = 1
                  FROM events.webhook_deliveries WHERE id = current_setting('test.del')::uuid), 'after 30 seconds');
UPDATE events.webhook_deliveries SET next_attempt_at = now() WHERE id = current_setting('test.del')::uuid;
SELECT test.as_actor('thyron_worker', NULL, NULL, NULL);
SELECT test.ok((SELECT previous_secret_ref = 'vault://t/a/wh/1' AND secret_ref = 'vault://t/a/wh/2' AND attempt = 2 FROM events.claim_webhook_deliveries(5)),
  'during a rotation both secrets sign');
SELECT test.ok(events.record_webhook_attempt(current_setting('test.del')::uuid, 'retry', 429, 80, 'HTTP 429', 600) = 'pending', 'a 429 waits as asked');
RESET ROLE;
SELECT test.ok((SELECT next_attempt_at BETWEEN now() + interval '599 seconds' AND now() + interval '601 seconds'
                  FROM events.webhook_deliveries WHERE id = current_setting('test.del')::uuid), 'honouring Retry-After');
UPDATE events.webhook_deliveries SET next_attempt_at = now() WHERE id = current_setting('test.del')::uuid;
SELECT test.as_actor('thyron_worker', NULL, NULL, NULL);
SELECT test.ok((SELECT count(*) FROM events.claim_webhook_deliveries(5)) = 1, 'the third attempt is claimed');
SELECT test.ok(events.record_webhook_attempt(current_setting('test.del')::uuid, 'refused', NULL, 2, 'resolves to 10.0.0.5', NULL) = 'failed',
  'an address that resolves to a private network is refused, never retried');
SELECT test.ok((SELECT pending_due = 0 AND failed_24h = 1 FROM events.webhook_health()), 'the queue''s health counts the failure');
RESET ROLE;
SELECT test.ok((SELECT status = 'paused' AND status_reason LIKE '%private%' FROM events.webhook_endpoints WHERE id = current_setting('test.ep')::uuid),
  'and the endpoint is paused until someone fixes it');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-000000004602');
SELECT test.ok((SELECT array_agg(outcome ORDER BY attempt_no) = '{retry,retry,refused}' FROM events.webhook_attempts WHERE delivery_id = current_setting('test.del')::uuid),
  'the administrator reads the delivery log');
SELECT test.fails($$UPDATE events.webhook_endpoints SET status = 'disabled', status_reason = NULL WHERE id = current_setting('test.ep')::uuid$$, '23514', 'disabling gives a reason');
SELECT test.succeeds($$UPDATE events.webhook_endpoints SET status = 'active', status_reason = NULL WHERE id = current_setting('test.ep')::uuid$$, 'and resumes it');
RESET ROLE;
SELECT test.as_actor('thyron_app', 'b0000000-0000-0000-0000-000000000000', NULL, '22222222-0000-0000-0000-000000004601', 'tenant');
SELECT test.ok((SELECT count(*) FROM events.webhook_endpoints) = 0 AND (SELECT count(*) FROM events.webhook_deliveries) = 0, 'another tenant sees none of it');
RESET ROLE;

-- ================================================================ 5. governed automation
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-000000004602');
SELECT test.fails($$INSERT INTO organisation.automation_rules (tenant_id, workspace_id, name, trigger_event, action, action_params)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'Auto publish', 'content.approved', 'publish', '{}')$$,
  '23514', 'automation cannot publish');
SELECT test.fails($$INSERT INTO organisation.automation_rules (tenant_id, workspace_id, name, trigger_event, action, action_params)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'Auto approve', 'content.approved', 'approve', '{}')$$,
  '23514', 'nor approve');
SELECT test.fails($$INSERT INTO organisation.automation_rules (tenant_id, workspace_id, name, trigger_event, action, action_params)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'Auto delete', 'intelligence.alert.raised', 'delete_record', '{}')$$,
  '23514', 'nor delete');
SELECT test.fails($$INSERT INTO organisation.automation_rules (tenant_id, workspace_id, name, trigger_event, action, action_params)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'Odd', 'intelligence.alert.raised', 'notify_role', '{"role": "analyst", "sql": "drop"}')$$,
  '23514', 'parameters are a closed list');
SELECT test.succeeds($$INSERT INTO organisation.automation_rules (tenant_id, workspace_id, name, trigger_event, conditions, action, action_params)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'High alerts to analysts', 'intelligence.alert.raised',
          '{"severity": "high"}', 'notify_role', '{"role": "analyst", "severity": "warning"}')$$, 'the administrator drafts "when a high alert, tell the analysts"');
SELECT set_config('test.rule', (SELECT id::text FROM organisation.automation_rules WHERE name = 'High alerts to analysts'), true);
SELECT test.fails($$UPDATE organisation.automation_rules SET status = 'active' WHERE id = current_setting('test.rule')::uuid$$, '42501', 'the drafter does not activate it');
RESET ROLE;
SELECT test.as_actor('thyron_worker', NULL, NULL, NULL);
SELECT test.ok(organisation.run_automations('46000000-0000-0000-0000-0000000000e1') = 0, 'a draft never runs');
RESET ROLE;
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-000000004603');
SELECT test.succeeds($$UPDATE organisation.automation_rules SET status = 'active' WHERE id = current_setting('test.rule')::uuid$$, 'a second administrator activates it');
SELECT test.fails($$UPDATE organisation.automation_rules SET action_params = '{"role": "client_admin"}' WHERE id = current_setting('test.rule')::uuid$$, '42501',
  'an active rule is never edited');
RESET ROLE;
SELECT test.as_actor('thyron_worker', NULL, NULL, NULL);
SELECT test.ok(organisation.run_automations('46000000-0000-0000-0000-0000000000e1') = 1, 'a high alert runs the rule');
SELECT test.ok(organisation.run_automations('46000000-0000-0000-0000-0000000000e1') = 0, 'once per event');
SELECT test.ok(organisation.run_automations('46000000-0000-0000-0000-0000000000e2') = 0, 'a low alert of another workspace does not');
RESET ROLE;
SELECT test.ok((SELECT count(*) FROM notifications.notifications WHERE kind = 'automation.notice' AND event_id = '46000000-0000-0000-0000-0000000000e1'
                  AND user_id = '11111111-0000-0000-0000-000000004604') = 1, 'the analyst is told');
SELECT test.ok((SELECT outcome = 'done' FROM organisation.automation_runs WHERE rule_id = current_setting('test.rule')::uuid), 'the run is recorded');
SELECT test.ok((SELECT count(*) FROM compliance.audit_events WHERE action = 'organisation.automation.ran' AND object_id = current_setting('test.rule')::uuid) = 1,
  'and written to the audit chain');
SELECT test.fails($$UPDATE organisation.automation_runs SET outcome = 'skipped'$$, '42501', 'runs are never changed');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-000000004602');
SELECT test.fails($$UPDATE organisation.automation_rules SET status = 'retired' WHERE id = current_setting('test.rule')::uuid$$, '23514', 'retiring gives a reason');
SELECT test.succeeds($$UPDATE organisation.automation_rules SET status = 'retired', retire_reason = 'Replaced by the SOC''s own rules' WHERE id = current_setting('test.rule')::uuid$$,
  'a rule is retired');
SELECT test.fails($$UPDATE organisation.automation_rules SET status = 'active' WHERE id = current_setting('test.rule')::uuid$$, '23514', 'for good');
RESET ROLE;

-- ================================================================ 6. the partner portal
SET LOCAL session_replication_role = replica;
INSERT INTO global.partners (id, code, legal_name, headquarters_country_id, contact_reference, status, commercial_terms_status, agreement_reference) VALUES
  ('46000000-0000-0000-0000-0000000000b1', 'kampala-systems', 'Kampala Systems Ltd', 'c0000000-0000-0000-0000-000000000001', 'partners@ks.test', 'active', 'signed', 'PA-46');
INSERT INTO global.partner_engineers (id, partner_id, display_name, partner_staff_reference, status) VALUES
  ('46000000-0000-0000-0000-0000000000b2', '46000000-0000-0000-0000-0000000000b1', 'Engineer K', 'KS-001', 'active');
SET LOCAL session_replication_role = origin;
SET LOCAL ROLE thyron_platform_admin;
SELECT set_config('app.actor_id', '99999999-0000-0000-0000-000000004603', true);
SELECT test.fails($$SELECT global.set_partner_portal_access('46000000-0000-0000-0000-0000000000b2', encode(sha256('partner-idp|k'), 'hex'))$$, '42501',
  'an operator does not grant portal access');
SELECT set_config('app.actor_id', '99999999-0000-0000-0000-000000004601', true);
SELECT test.succeeds($$SELECT global.set_partner_portal_access('46000000-0000-0000-0000-0000000000b2', encode(sha256('partner-idp|k'), 'hex'))$$,
  'a super administrator links the engineer''s portal sign-in');
RESET ROLE;
SELECT set_config('app.actor_id', '', true);
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000004601', 'tenant');
SELECT test.fails($$SELECT * FROM global.resolve_partner_engineer(encode(sha256('partner-idp|k'), 'hex'))$$, '42501', 'the customer plane cannot read partners');
RESET ROLE;
SET LOCAL ROLE thyron_partner_portal;
SELECT test.ok((SELECT partner_code = 'kampala-systems' FROM global.resolve_partner_engineer(encode(sha256('partner-idp|k'), 'hex'))), 'the engineer signs in to the portal');
SELECT test.ok((SELECT NOT (global.partner_portal_overview('46000000-0000-0000-0000-0000000000b2') -> 'partner') ?| ARRAY['commercial_terms_status', 'agreement_reference']
                   AND global.partner_portal_overview('46000000-0000-0000-0000-0000000000b2') ? 'certifications'),
  'and sees certifications and support, never commercial terms');
SELECT test.fails($$SELECT * FROM global.partners$$, '42501', 'and nothing else of the control plane');
RESET ROLE;
ROLLBACK;
