-- Milestone M4 (migration 0015): agency and multi-tenant management, the
-- module entitlement engine and membership authority.
-- F-002, F-003, F-004, F-005, F-013, S-007, C-004.
BEGIN;
-- People: an owner of tenant A, a client administrator of A's Communications
-- workspace, and THYRON staff.
INSERT INTO identity.users (id, external_identity_id, email, display_name) VALUES
  ('11111111-0000-0000-0000-0000000000f0', 'idp|owner',    'owner@a.test',    'Owner A'),
  ('11111111-0000-0000-0000-0000000000f1', 'idp|ws-admin', 'wsadmin@a.test',  'Workspace admin A');
INSERT INTO identity.memberships (tenant_id, user_id, workspace_id, role_code) VALUES
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-0000000000f0', NULL, 'tenant_owner'),
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-0000000000f1', 'a0000000-0000-0000-0000-00000000a001', 'client_admin');
INSERT INTO global.platform_operators (id, external_identity_id, display_name, kind, role_code) VALUES
  ('99999999-0000-0000-0000-0000000000f1', 'staff|super',      'Super',      'human', 'platform_super_admin'),
  ('99999999-0000-0000-0000-0000000000f2', 'staff|operator',   'Operator',   'human', 'platform_operator'),
  ('99999999-0000-0000-0000-0000000000f3', 'staff|commercial', 'Commercial', 'human', 'commercial_admin');
SELECT test.fails($$INSERT INTO global.platform_operators (external_identity_id, display_name, kind, role_code) VALUES ('svc|c', 'C', 'service', 'commercial_admin')$$,
  '23514', 'a commercial administrator is a person');

-- ---------------------------------------------------------------- onboarding (F-002)
SET LOCAL ROLE thyron_platform_admin;
SELECT set_config('app.actor_id', '99999999-0000-0000-0000-0000000000f2', true);
SELECT test.fails($$SELECT * FROM global.onboard_tenant('e0000000-0000-0000-0000-000000000001', 'agency', 'agency', 'Agency X', 'ZZ',
  'boss@x.test', repeat('a', 64), now() + interval '7 days')$$, '42501', 'a platform operator cannot onboard customers');
SELECT set_config('app.actor_id', '99999999-0000-0000-0000-0000000000f1', true);
SELECT test.succeeds($$SELECT * FROM global.onboard_tenant('e0000000-0000-0000-0000-000000000001', 'agency', 'agency', 'Agency X', 'ZZ',
  'Boss@X.test', repeat('a', 64), now() + interval '7 days')$$, 'a super administrator onboards an agency');
SELECT test.succeeds($$SELECT * FROM global.onboard_tenant('e0000000-0000-0000-0000-000000000001', 'agency', 'agency', 'Agency Y', 'ZZ',
  'boss@y.test', repeat('b', 64), now() + interval '7 days')$$, 'and a second, independent agency');
SELECT test.ok(current_setting('app.tenant_id', true) IS NULL OR current_setting('app.tenant_id', true) = '', 'onboarding leaves no tenant context behind');
SELECT test.fails($$UPDATE organisation.tenants SET national_environment_id = national_environment_id WHERE legal_name = 'Agency X'$$,
  '42501', 'staff cannot move a customer to another country');
SELECT test.fails($$UPDATE organisation.tenants SET status = 'suspended' WHERE legal_name = 'Agency X'$$,
  '23514', 'an onboarding customer cannot be suspended');
SELECT test.succeeds($$UPDATE organisation.tenants SET status = 'active' WHERE legal_name = 'Agency X'$$, 'staff take a customer live');
SELECT test.fails($$UPDATE organisation.tenants SET status = 'onboarding' WHERE legal_name = 'Agency X'$$, '23514', 'a live customer does not go back to onboarding');
RESET ROLE;
SELECT test.ok((SELECT count(*) FROM organisation.tenants WHERE legal_name IN ('Agency X', 'Agency Y') AND tenant_type = 'agency') = 2
  AND (SELECT count(*) FROM organisation.organisations o JOIN organisation.tenants t ON t.id = o.tenant_id WHERE t.legal_name IN ('Agency X', 'Agency Y')) = 2,
  'each agency has its own record and root organisation');
SELECT test.ok((SELECT email = 'boss@x.test' AND role_code = 'tenant_owner' AND invited_by_operator = '99999999-0000-0000-0000-0000000000f1' AND invited_by IS NULL
  FROM identity.invitations WHERE token_sha256 = repeat('a', 64)), 'the owner''s invitation is recorded, by staff, with a normalised address');
INSERT INTO national.environments (id, country_id, name, default_language) VALUES ('e0000000-0000-0000-0000-0000000000f9', 'c0000000-0000-0000-0000-000000000001', 'Second', 'en');
SELECT test.fails($$UPDATE organisation.tenants SET national_environment_id = 'e0000000-0000-0000-0000-0000000000f9' WHERE legal_name = 'Agency Y'$$,
  '23514', 'a customer''s national environment never changes');
SELECT test.fails($$INSERT INTO organisation.tenants (national_environment_id, tenant_type, edition, legal_name, status)
  VALUES ('e0000000-0000-0000-0000-0000000000f9', 'enterprise', 'enterprise', 'Early', 'active')$$,
  '23514', 'a customer goes live only in an active national environment');

-- ---------------------------------------------------------------- accepting an invitation
SET LOCAL ROLE thyron_app;
SELECT test.fails($$SELECT * FROM identity.accept_invitation(repeat('a', 64), 'idp|boss-x', 'someone@else.test', 'Boss')$$,
  '42501', 'an invitation is accepted only with the invited address');
SELECT test.fails($$SELECT * FROM identity.accept_invitation(repeat('c', 64), 'idp|boss-x', 'boss@x.test', 'Boss')$$,
  '42501', 'an unknown token is refused');
SELECT test.succeeds($$SELECT * FROM identity.accept_invitation(repeat('a', 64), 'idp|boss-x', 'BOSS@x.test', 'Boss X')$$,
  'the invited owner accepts, with the token and the verified address');
SELECT test.fails($$SELECT * FROM identity.accept_invitation(repeat('a', 64), 'idp|boss-x', 'boss@x.test', 'Boss')$$,
  '42501', 'a token works once');
RESET ROLE;
SELECT test.ok((SELECT m.role_code = 'tenant_owner' AND m.status = 'active' AND u.email = 'boss@x.test'
  FROM identity.memberships m JOIN identity.users u ON u.id = m.user_id JOIN organisation.tenants t ON t.id = m.tenant_id
  WHERE u.external_identity_id = 'idp|boss-x' AND t.legal_name = 'Agency X'), 'the new user holds the owner role of Agency X only');
-- An invitation past its expiry (written around the rules, as time passing would).
ALTER TABLE identity.invitations DISABLE TRIGGER invitations_rules;
INSERT INTO identity.invitations (tenant_id, email, role_code, invited_by_operator, token_sha256, expires_at)
VALUES ((SELECT id FROM organisation.tenants WHERE legal_name = 'Agency Y'), 'late@y.test', 'auditor', '99999999-0000-0000-0000-0000000000f1',
        repeat('d', 64), now() - interval '1 hour');
ALTER TABLE identity.invitations ENABLE TRIGGER invitations_rules;
SET LOCAL ROLE thyron_app;
SELECT test.ok((SELECT count(*) FROM identity.accept_invitation(repeat('d', 64), 'idp|late', 'late@y.test', 'Late')) = 0, 'an expired invitation gives nothing');
RESET ROLE;
SELECT test.ok((SELECT status FROM identity.invitations WHERE token_sha256 = repeat('d', 64)) = 'expired', 'and is marked expired');

-- ---------------------------------------------------------------- invitations and grants (S-007)
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000001');
SELECT test.fails($$INSERT INTO identity.invitations (tenant_id, workspace_id, email, role_code, token_sha256, expires_at)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'friend@a.test', 'editorial_manager', repeat('e', 64), now() + interval '7 days')$$,
  '42501', 'a content creator cannot invite anyone');
SELECT test.fails($$INSERT INTO identity.memberships (tenant_id, user_id, workspace_id, role_code)
  VALUES ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-00000000a001', 'client_admin')$$,
  '42501', 'nobody writes a membership directly');
SELECT test.fails($$UPDATE identity.memberships SET role_code = 'client_admin' WHERE user_id = '11111111-0000-0000-0000-000000000001'$$,
  '42501', 'nor changes a role');

SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-0000000000f1');
SELECT test.succeeds($$INSERT INTO identity.invitations (tenant_id, workspace_id, email, role_code, token_sha256, expires_at)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'analyst@a.test', 'analyst', repeat('f', 64), now() + interval '7 days')$$,
  'a client administrator invites an analyst to its own workspace');
SELECT test.ok((SELECT invited_by = '11111111-0000-0000-0000-0000000000f1' FROM identity.invitations WHERE token_sha256 = repeat('f', 64)), 'the inviter is recorded by the database');
SELECT test.fails($$INSERT INTO identity.invitations (tenant_id, workspace_id, email, role_code, token_sha256, expires_at)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'peer@a.test', 'client_admin', repeat('1', 64), now() + interval '7 days')$$,
  '42501', 'but not another client administrator');
SELECT test.fails($$INSERT INTO identity.invitations (tenant_id, email, role_code, token_sha256, expires_at)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'boss@a.test', 'tenant_owner', repeat('2', 64), now() + interval '7 days')$$,
  '42501', 'nor a tenant owner');
SELECT test.fails($$INSERT INTO identity.invitations (tenant_id, workspace_id, email, role_code, token_sha256, expires_at)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'spy@a.test', 'case_investigator', repeat('3', 64), now() + interval '7 days')$$,
  '42501', 'nor anyone in another workspace');
SELECT test.fails($$INSERT INTO identity.invitations (tenant_id, workspace_id, email, role_code, token_sha256, expires_at)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'wsadmin@a.test', 'analyst', repeat('4', 64), now() + interval '7 days')$$,
  '42501', 'nobody invites themselves');
SELECT test.fails($$INSERT INTO identity.invitations (tenant_id, email, role_code, token_sha256, expires_at)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'x@a.test', 'platform_super_admin', repeat('5', 64), now() + interval '7 days')$$,
  '42501', 'a platform role is never granted to a customer user');

SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-0000000000f0', 'tenant');
SELECT test.succeeds($$INSERT INTO identity.invitations (tenant_id, workspace_id, email, role_code, token_sha256, expires_at)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'investigator2@a.test', 'case_investigator', repeat('6', 64), now() + interval '7 days')$$,
  'a tenant owner invites to any workspace');
SELECT test.fails($$INSERT INTO identity.invitations (tenant_id, workspace_id, email, role_code, token_sha256, expires_at)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'investigator2@a.test', 'case_investigator', repeat('7', 64), now() + interval '7 days')$$,
  '23505', 'one pending invitation per person, place and role');
SELECT test.fails($$INSERT INTO identity.invitations (tenant_id, email, role_code, token_sha256, expires_at)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'long@a.test', 'auditor', repeat('8', 64), now() + interval '60 days')$$,
  '23514', 'an invitation expires within 30 days');
SELECT test.fails($$INSERT INTO identity.invitations (tenant_id, email, role_code, token_sha256, expires_at)
  VALUES ('b0000000-0000-0000-0000-000000000000', 'x@b.test', 'auditor', repeat('9', 64), now() + interval '7 days')$$,
  '42501', 'an owner of tenant A cannot invite into tenant B');
SELECT test.succeeds($$UPDATE identity.invitations SET status = 'revoked' WHERE token_sha256 = repeat('6', 64)$$, 'the owner revokes a pending invitation');
SELECT test.ok((SELECT revoked_by = '11111111-0000-0000-0000-0000000000f0' AND revoked_at IS NOT NULL FROM identity.invitations WHERE token_sha256 = repeat('6', 64)),
  'who revoked it is recorded');
SELECT test.fails($$UPDATE identity.invitations SET status = 'pending' WHERE token_sha256 = repeat('6', 64)$$, '23514', 'a revoked invitation stays revoked');

-- Memberships: suspend, restore, revoke; never yourself; never the last owner.
SELECT test.succeeds($$UPDATE identity.memberships SET status = 'suspended' WHERE user_id = '11111111-0000-0000-0000-000000000001'$$,
  'the owner suspends a member');
SELECT test.succeeds($$UPDATE identity.memberships SET status = 'active' WHERE user_id = '11111111-0000-0000-0000-000000000001'$$, 'and restores them');
SELECT test.fails($$UPDATE identity.memberships SET status = 'suspended' WHERE user_id = '11111111-0000-0000-0000-0000000000f0'$$,
  '42501', 'nobody changes their own membership');
RESET ROLE;
SELECT test.fails($$UPDATE identity.memberships SET status = 'revoked' WHERE user_id = '11111111-0000-0000-0000-0000000000f0'$$,
  '23514', 'the last active owner stays');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-0000000000f1');
SELECT test.succeeds($$UPDATE identity.memberships SET status = 'revoked' WHERE user_id = '11111111-0000-0000-0000-000000000002'$$,
  'a client administrator revokes a workspace role in its workspace');
RESET ROLE;
SELECT test.ok((SELECT revoked_by = '11111111-0000-0000-0000-0000000000f1' FROM identity.memberships WHERE user_id = '11111111-0000-0000-0000-000000000002'),
  'the revocation is recorded with who did it');
SELECT test.fails($$UPDATE identity.memberships SET status = 'active' WHERE user_id = '11111111-0000-0000-0000-000000000002'$$, '23514', 'revocation is final');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-0000000000f1');
SELECT test.succeeds($$INSERT INTO identity.invitations (tenant_id, workspace_id, email, role_code, token_sha256, expires_at)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'reviewer@a.test', 'editorial_manager', repeat('0', 64), now() + interval '7 days')$$,
  'a revoked member can be invited again');
SELECT test.succeeds($$SELECT * FROM identity.accept_invitation(repeat('0', 64), 'idp|reviewer', 'reviewer@a.test', NULL)$$, 'and accepts, as the same user');
RESET ROLE;
SELECT test.ok((SELECT count(*) FROM identity.memberships WHERE user_id = '11111111-0000-0000-0000-000000000002') = 2
  AND (SELECT count(*) FROM identity.memberships WHERE user_id = '11111111-0000-0000-0000-000000000002' AND status = 'active') = 1,
  'the revoked membership stays as history beside the new one');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-0000000000f1');
SELECT test.fails($$UPDATE identity.memberships SET status = 'suspended' WHERE user_id = '11111111-0000-0000-0000-000000000003'$$,
  '42501', 'a client administrator cannot touch another workspace''s members');

-- ---------------------------------------------------------------- organisation structure (F-003, F-013)
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-0000000000f1');
SELECT test.fails($$INSERT INTO organisation.organisations (tenant_id, organisation_type, legal_name) VALUES ('a0000000-0000-0000-0000-000000000000', 'agency_body', 'Mine')$$,
  '42501', 'only the owner changes the organisation structure');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-0000000000f0', 'tenant');
SELECT test.succeeds($$INSERT INTO organisation.organisations (id, tenant_id, parent_organisation_id, organisation_type, legal_name, status) VALUES
  ('a0000000-0000-0000-0000-0000000000a2', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-0000000000a1', 'agency_body', 'Statistics Office', 'active')$$,
  'the owner adds a body under the ministry');
SELECT test.fails($$INSERT INTO organisation.organisations (tenant_id, organisation_type, legal_name, is_agency_client) VALUES ('a0000000-0000-0000-0000-000000000000', 'client', 'A client', true)$$,
  '23514', 'only an agency has client organisations');
-- Two organisations, two different hierarchies.
INSERT INTO organisation.unit_levels (id, tenant_id, organisation_id, level_order, label) VALUES
  ('a0000000-0000-0000-0000-0000000001a1', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-0000000000a1', 1, 'Directorate'),
  ('a0000000-0000-0000-0000-0000000001a2', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-0000000000a1', 2, 'Department'),
  ('a0000000-0000-0000-0000-0000000001b1', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-0000000000a2', 1, 'Region'),
  ('a0000000-0000-0000-0000-0000000001b2', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-0000000000a2', 2, 'Office'),
  ('a0000000-0000-0000-0000-0000000001b3', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-0000000000a2', 3, 'Team');
INSERT INTO organisation.units (id, tenant_id, organisation_id, parent_id, level_id, name) VALUES
  ('a0000000-0000-0000-0000-0000000002a1', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-0000000000a1', NULL, 'a0000000-0000-0000-0000-0000000001a1', 'Public Communication'),
  ('a0000000-0000-0000-0000-0000000002b1', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-0000000000a2', NULL, 'a0000000-0000-0000-0000-0000000001b1', 'North'),
  ('a0000000-0000-0000-0000-0000000002b2', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-0000000000a2', 'a0000000-0000-0000-0000-0000000002b1', 'a0000000-0000-0000-0000-0000000001b2', 'Tromsø');
SELECT test.succeeds($$INSERT INTO organisation.workspaces (id, tenant_id, organisation_id, unit_id, name) VALUES
  ('a0000000-0000-0000-0000-00000000a003', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-0000000000a2', 'a0000000-0000-0000-0000-0000000002b2', 'Northern statistics')$$,
  'a workspace sits in a unit of its organisation');
SELECT test.fails($$INSERT INTO organisation.workspaces (tenant_id, organisation_id, unit_id, name) VALUES
  ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-0000000000a1', 'a0000000-0000-0000-0000-0000000002b2', 'Crossed')$$,
  '23514', 'but not in another organisation''s unit');
SELECT test.ok((SELECT array_agg(label ORDER BY level_order) FROM organisation.unit_levels WHERE organisation_id = 'a0000000-0000-0000-0000-0000000000a1') = '{Directorate,Department}'
  AND (SELECT array_agg(label ORDER BY level_order) FROM organisation.unit_levels WHERE organisation_id = 'a0000000-0000-0000-0000-0000000000a2') = '{Region,Office,Team}',
  'two organisations keep two different hierarchies');
SELECT test.succeeds($$UPDATE organisation.workspaces SET status = 'archived' WHERE id = 'a0000000-0000-0000-0000-00000000a003'$$, 'a workspace is archived');
SELECT test.fails($$UPDATE organisation.workspaces SET status = 'active' WHERE id = 'a0000000-0000-0000-0000-00000000a003'$$, '23514', 'archiving is final');
SELECT test.as_actor('thyron_app', 'b0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-0000000000f0', 'tenant');
SELECT test.ok((SELECT count(*) FROM organisation.unit_levels) = 0, 'tenant B sees none of tenant A''s hierarchy');
SELECT test.fails($$INSERT INTO organisation.organisations (tenant_id, organisation_type, legal_name) VALUES ('b0000000-0000-0000-0000-000000000000', 'subsidiary', 'B2')$$,
  '42501', 'and A''s owner has no say in tenant B');
RESET ROLE;

-- Agency clients (F-003): Agency X serves two clients, each with its own engagement.
SELECT set_config('app.agency', (SELECT id::text FROM organisation.tenants WHERE legal_name = 'Agency X'), true);
SELECT set_config('app.agency_owner', (SELECT id::text FROM identity.users WHERE external_identity_id = 'idp|boss-x'), true);
SELECT test.as_actor('thyron_app', current_setting('app.agency')::uuid, NULL, current_setting('app.agency_owner')::uuid, 'tenant');
SELECT test.succeeds($$INSERT INTO organisation.organisations (id, tenant_id, organisation_type, legal_name, is_agency_client, status) VALUES
  ('f0000000-0000-0000-0000-0000000000c1', current_setting('app.agency')::uuid, 'client', 'Client One', true, 'active'),
  ('f0000000-0000-0000-0000-0000000000c2', current_setting('app.agency')::uuid, 'client', 'Client Two', true, 'active')$$, 'the agency registers two clients');
SELECT test.succeeds($$INSERT INTO agency.client_engagements (tenant_id, client_organisation_id, services, scope, starts_on) VALUES
  (current_setting('app.agency')::uuid, 'f0000000-0000-0000-0000-0000000000c1', '{comms_ops}', 'Press office support', current_date),
  (current_setting('app.agency')::uuid, 'f0000000-0000-0000-0000-0000000000c2', '{analytics}', 'Reporting', current_date)$$, 'each with its own engagement');
SELECT test.fails($$INSERT INTO agency.client_engagements (tenant_id, client_organisation_id, scope, starts_on)
  SELECT current_setting('app.agency')::uuid, id, 'Self', current_date FROM organisation.organisations WHERE NOT is_agency_client$$,
  '23514', 'an engagement is with a client, not the agency itself');
SELECT test.succeeds($$INSERT INTO organisation.workspaces (id, tenant_id, organisation_id, name) VALUES
  ('f0000000-0000-0000-0000-00000000c101', current_setting('app.agency')::uuid, 'f0000000-0000-0000-0000-0000000000c1', 'Client One desk'),
  ('f0000000-0000-0000-0000-00000000c201', current_setting('app.agency')::uuid, 'f0000000-0000-0000-0000-0000000000c2', 'Client Two desk')$$, 'each client gets a workspace');
SELECT test.as_actor('thyron_app', current_setting('app.agency')::uuid, 'f0000000-0000-0000-0000-00000000c101', current_setting('app.agency_owner')::uuid);
SELECT test.ok((SELECT count(*) FROM organisation.workspaces WHERE id = 'f0000000-0000-0000-0000-00000000c201') = 1, 'workspaces are tenant rows: the owner sees both');
RESET ROLE;

-- ---------------------------------------------------------------- commercial administration (F-004, F-005, C-004)
SET LOCAL ROLE thyron_commercial_admin;
SELECT set_config('app.actor_id', '99999999-0000-0000-0000-0000000000f3', true);
SELECT test.fails($$SELECT count(*) FROM content.assets$$, '42501', 'commercial staff cannot read customer content');
SELECT test.fails($$SELECT count(*) FROM identity.users$$, '42501', 'nor customer users');
SELECT test.fails($$SELECT count(*) FROM intelligence.cases$$, '42501', 'nor cases');
SELECT test.succeeds($$INSERT INTO commercial.contracts (id, tenant_id, reference, contract_type, approval_authority)
  VALUES ('f0000000-0000-0000-0000-0000000c0001', current_setting('app.agency')::uuid, 'X-1', 'agency_partner', 'commercial_and_legal')$$, 'a contract is drafted');
SELECT test.fails($$INSERT INTO commercial.contracts (tenant_id, reference, contract_type, approval_authority, status, approved_by, signed_at)
  VALUES (current_setting('app.agency')::uuid, 'X-2', 'agency_partner', 'commercial_and_legal', 'active', 'x', now())$$, '23514', 'not recorded as already active');
SELECT test.fails($$INSERT INTO commercial.licences (tenant_id, contract_id, licence_model, edition, licensed_entity, term_months, term_start, term_end)
  VALUES (current_setting('app.agency')::uuid, 'f0000000-0000-0000-0000-0000000c0001', 'subscription', 'agency', 'Agency X', 12, current_date, (current_date + interval '12 months')::date)$$,
  '23514', 'no licence under an unsigned contract');
SELECT test.fails($$UPDATE commercial.contracts SET status = 'signed' WHERE id = 'f0000000-0000-0000-0000-0000000c0001'$$, '23514', 'signing needs the contract''s documents (migration 0035)');
INSERT INTO commercial.contract_documents (contract_id, tenant_id, document_type, storage_key, content_sha256)
SELECT 'f0000000-0000-0000-0000-0000000c0001', current_setting('app.agency')::uuid, d, 'contracts/x-1/' || d || '.pdf', repeat('a', 64)
  FROM unnest(ARRAY['master_services_agreement', 'software_licence_agreement', 'data_processing_agreement', 'exit_transition_schedule']) d;
SELECT test.fails($$UPDATE commercial.contracts SET status = 'signed' WHERE id = 'f0000000-0000-0000-0000-0000000c0001'$$, '23514', 'and the approvals its authority needs');
RESET ROLE;
INSERT INTO global.platform_operators (id, external_identity_id, display_name, kind, role_code) VALUES
  ('99999999-0000-0000-0000-0000000000f4', 'staff|counsel', 'Counsel', 'human', 'commercial_admin');
INSERT INTO global.approver_capacities (operator_id, capacity, title, granted_by, grant_reason) VALUES
  ('99999999-0000-0000-0000-0000000000f4', 'commercial', 'Head of commercial', '99999999-0000-0000-0000-0000000000f1', 'Approver for the test'),
  ('99999999-0000-0000-0000-0000000000f4', 'legal', 'General counsel', '99999999-0000-0000-0000-0000000000f1', 'Approver for the test');
SET LOCAL ROLE thyron_commercial_admin;
SELECT set_config('app.actor_id', '99999999-0000-0000-0000-0000000000f4', true);
INSERT INTO commercial.contract_approvals (contract_id, tenant_id, capacity, decision, approver_id, approver_name, approver_title, terms_digest)
SELECT 'f0000000-0000-0000-0000-0000000c0001', current_setting('app.agency')::uuid, c, 'approved', '99999999-0000-0000-0000-0000000000f4', '-', '-', repeat('0', 64)
  FROM unnest(ARRAY['commercial', 'legal']) c;
SELECT set_config('app.actor_id', '99999999-0000-0000-0000-0000000000f3', true);
SELECT test.fails($$UPDATE commercial.contracts SET approved_by = 'Commercial and legal' WHERE id = 'f0000000-0000-0000-0000-0000000c0001'$$, '23514', 'nobody types who approved a contract');
SELECT test.succeeds($$UPDATE commercial.contracts SET status = 'signed' WHERE id = 'f0000000-0000-0000-0000-0000000c0001'$$, 'the contract is signed');
SELECT test.ok((SELECT approved_by = 'commercial: Counsel (Head of commercial); legal: Counsel (General counsel)' AND signed_at IS NOT NULL
  FROM commercial.contracts WHERE id = 'f0000000-0000-0000-0000-0000000c0001'), 'who approved it is written from the approvals');
SELECT test.fails($$UPDATE commercial.contracts SET total_contract_value_minor = 1 WHERE id = 'f0000000-0000-0000-0000-0000000c0001'$$, '23514', 'signed terms change only by amendment');
SELECT test.succeeds($$INSERT INTO commercial.licences (id, tenant_id, contract_id, licence_model, edition, licensed_entity, term_months, term_start, term_end)
  VALUES ('f0000000-0000-0000-0000-0000000e0001', current_setting('app.agency')::uuid, 'f0000000-0000-0000-0000-0000000c0001', 'subscription', 'agency', 'Agency X', 12, current_date - 1, (current_date - 1 + interval '12 months')::date)$$,
  'a licence is issued under the signed contract');
SELECT test.fails($$UPDATE commercial.licences SET term_months = 36 WHERE id = 'f0000000-0000-0000-0000-0000000e0001'$$, '23514', 'a licence''s terms never change');
SELECT test.succeeds($$INSERT INTO commercial.module_entitlements (id, tenant_id, licence_id, module_code, workspace_id)
  VALUES ('f0000000-0000-0000-0000-0000000f0001', current_setting('app.agency')::uuid, 'f0000000-0000-0000-0000-0000000e0001', 'comms_ops', 'f0000000-0000-0000-0000-00000000c101')$$,
  'a module is activated for one client workspace (F-004)');
RESET ROLE;
UPDATE organisation.tenants SET status = 'active' WHERE legal_name = 'Agency X' AND status <> 'active';
SELECT test.as_actor('thyron_app', current_setting('app.agency')::uuid, 'f0000000-0000-0000-0000-00000000c101', current_setting('app.agency_owner')::uuid);
SELECT test.ok(security.module_enabled('comms_ops'), 'the entitlement is available in that workspace');
SELECT test.as_actor('thyron_app', current_setting('app.agency')::uuid, 'f0000000-0000-0000-0000-00000000c201', current_setting('app.agency_owner')::uuid);
SELECT test.ok(NOT security.module_enabled('comms_ops'), 'and only there (C-004)');
RESET ROLE;
SET LOCAL ROLE thyron_commercial_admin;
SELECT test.succeeds($$UPDATE commercial.module_entitlements SET enabled = false WHERE id = 'f0000000-0000-0000-0000-0000000f0001'$$, 'the module is deactivated (F-005)');
SELECT test.ok((SELECT deactivated_at IS NOT NULL FROM commercial.module_entitlements WHERE id = 'f0000000-0000-0000-0000-0000000f0001'), 'when is recorded');
RESET ROLE;
SELECT test.as_actor('thyron_app', current_setting('app.agency')::uuid, 'f0000000-0000-0000-0000-00000000c101', current_setting('app.agency_owner')::uuid);
SELECT test.ok(NOT security.module_enabled('comms_ops'), 'access is revoked at once');
RESET ROLE;
SET LOCAL ROLE thyron_commercial_admin;
SELECT test.succeeds($$UPDATE commercial.module_entitlements SET enabled = true WHERE id = 'f0000000-0000-0000-0000-0000000f0001'$$, 'and reactivated');
SELECT test.fails($$UPDATE commercial.module_entitlements SET module_code = 'analytics' WHERE id = 'f0000000-0000-0000-0000-0000000f0001'$$, '23514', 'an entitlement''s module never changes');
RESET ROLE;
-- The country decides what can be sold and used.
UPDATE national.service_availability SET status = 'unavailable' WHERE environment_id = 'e0000000-0000-0000-0000-000000000001' AND module_code = 'analytics';
SET LOCAL ROLE thyron_commercial_admin;
SELECT test.fails($$INSERT INTO commercial.module_entitlements (tenant_id, licence_id, module_code)
  VALUES (current_setting('app.agency')::uuid, 'f0000000-0000-0000-0000-0000000e0001', 'analytics')$$, '23514', 'a module unavailable in the country cannot be activated');
RESET ROLE;
UPDATE national.service_availability SET status = 'unavailable' WHERE environment_id = 'e0000000-0000-0000-0000-000000000001' AND module_code = 'comms_ops';
SELECT test.as_actor('thyron_app', current_setting('app.agency')::uuid, 'f0000000-0000-0000-0000-00000000c101', current_setting('app.agency_owner')::uuid);
SELECT test.ok(NOT security.module_enabled('comms_ops'), 'a module the country withdraws stops working at once');
RESET ROLE;
UPDATE national.service_availability SET status = 'available' WHERE environment_id = 'e0000000-0000-0000-0000-000000000001' AND module_code = 'comms_ops';
SET LOCAL ROLE thyron_platform_admin;
SELECT set_config('app.actor_id', '99999999-0000-0000-0000-0000000000f1', true);
SELECT test.succeeds($$UPDATE organisation.tenants SET status = 'suspended' WHERE legal_name = 'Agency X'$$, 'staff suspend a customer');
RESET ROLE;
SELECT test.as_actor('thyron_app', current_setting('app.agency')::uuid, 'f0000000-0000-0000-0000-00000000c101', current_setting('app.agency_owner')::uuid);
SELECT test.ok(NOT security.module_enabled('comms_ops'), 'a suspended customer''s modules stop');
RESET ROLE;
SET LOCAL ROLE thyron_platform_admin;
SELECT test.fails($$SELECT count(*) FROM commercial.licences$$, '42501', 'super administrators still have no access to licences (ADR-0025)');
RESET ROLE;
ROLLBACK;
