-- Milestone M2: the global control plane. THYRON staff manage the catalogue
-- (countries, versions, modules, connectors, deployments) and see platform
-- health, but have no access to customer content or credentials.
BEGIN;
INSERT INTO global.platform_operators (id, external_identity_id, display_name, kind, role_code, status) VALUES
  ('99999999-0000-0000-0000-000000000001', 'staff|admin',    'Staff Admin',     'human',   'platform_super_admin', 'active'),
  ('99999999-0000-0000-0000-000000000002', 'staff|reporter', 'Reporter (eu-1)', 'service', 'deployment_reporter',  'active'),
  ('99999999-0000-0000-0000-000000000003', 'staff|former',   'Former Staff',    'human',   'platform_operator',    'revoked');
SELECT test.fails($$INSERT INTO global.platform_operators (external_identity_id, display_name, kind, role_code)
  VALUES ('svc|x', 'Service', 'service', 'platform_super_admin')$$, '23514', 'a service account cannot be an administrator');

-- The customer-facing application cannot see or act as staff.
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, NULL, 'tenant');
SELECT test.fails($$SELECT count(*) FROM global.platform_operators$$, '42501', 'the application cannot list THYRON staff');
SELECT test.fails($$SELECT * FROM global.resolve_platform_operator('staff|admin')$$, '42501', 'the application cannot resolve a staff identity');
SELECT test.fails($$INSERT INTO global.countries (iso_code, name) VALUES ('QQ', 'Q')$$, '42501', 'the application cannot register countries');
SELECT test.fails($$SELECT count(*) FROM global.deployment_health$$, '42501', 'customers do not see platform-wide operations');
SELECT test.ok((SELECT count(*) FROM global.countries) >= 1, 'the application still reads the public catalogue');
RESET ROLE;

SET LOCAL ROLE thyron_platform_admin;
SELECT test.ok((SELECT role_code FROM global.resolve_platform_operator('staff|admin')) = 'platform_super_admin', 'an active staff identity resolves');
SELECT test.ok((SELECT count(*) FROM global.resolve_platform_operator('staff|former')) = 0, 'a revoked staff identity does not resolve');
SELECT test.fails($$SELECT count(*) FROM global.platform_operators$$, '42501', 'staff cannot list other staff accounts');

-- No customer content or credentials (specification 02 section 1.1).
SELECT test.fails($$SELECT count(*) FROM content.versions$$, '42501', 'staff cannot read customer content');
SELECT test.fails($$SELECT count(*) FROM accounts.social_accounts$$, '42501', 'staff cannot read customer accounts or credential references');
SELECT test.fails($$SELECT count(*) FROM identity.users$$, '42501', 'staff cannot read customer users');
SELECT test.fails($$SELECT count(*) FROM intelligence.cases$$, '42501', 'staff cannot read cases');
SELECT test.fails($$SELECT count(*) FROM commercial.licences$$, '42501', 'staff cannot read licences through this role');
SELECT test.fails($$SELECT count(*) FROM compliance.audit_events$$, '42501', 'staff cannot read audit logs through this role');
SELECT test.ok(NOT pg_has_role('thyron_platform_admin', 'thyron_app', 'MEMBER') AND NOT pg_has_role('thyron_platform_admin', 'thyron_owner', 'MEMBER')
               AND NOT pg_has_role('thyron_platform_admin', 'thyron_authn', 'MEMBER'), 'the staff role cannot assume any other role');

-- Country registry.
SELECT test.succeeds($$INSERT INTO global.countries (iso_code, name) VALUES ('QQ', 'Qualand')$$, 'staff register a country');
SELECT test.ok((SELECT status FROM global.countries WHERE iso_code = 'QQ') = 'pending', 'a new country starts pending');
SELECT test.fails($$UPDATE global.countries SET status = 'suspended' WHERE iso_code = 'QQ'$$, '23514', 'a pending country cannot be suspended');
SELECT test.succeeds($$UPDATE global.countries SET status = 'supported' WHERE iso_code = 'QQ'$$, 'a pending country becomes supported');
SELECT test.fails($$UPDATE global.countries SET iso_code = 'QR' WHERE iso_code = 'QQ'$$, '42501', 'the ISO code cannot be changed');
SELECT test.fails($$UPDATE global.countries SET status = 'withdrawn' WHERE iso_code = 'ZZ'$$, '23514', 'a country with an active national environment cannot be withdrawn');
SELECT test.succeeds($$UPDATE global.countries SET status = 'withdrawn' WHERE iso_code = 'QQ'$$, 'a country without environments can be withdrawn');
SELECT test.fails($$UPDATE global.countries SET status = 'supported' WHERE iso_code = 'QQ'$$, '23514', 'withdrawal is final');

-- Module registry: staff change status and version; owner-decided rules only by migration.
SELECT test.succeeds($$UPDATE global.service_modules SET version = '1.1.0' WHERE code = 'analytics'$$, 'staff update a module version');
SELECT test.fails($$UPDATE global.service_modules SET barred_tenant_types = '{}' WHERE code = 'psi'$$, '42501', 'staff cannot lift the bar on political organisations (D-13)');
SELECT test.fails($$UPDATE global.service_modules SET requires_platform_approval = false WHERE code = 'own_mention_monitoring'$$, '42501', 'staff cannot remove the add-on approval rule (D-14)');
SELECT test.fails($$UPDATE global.service_modules SET requires_legal_authorisation = false WHERE code = 'crime_intel'$$, '42501', 'staff cannot remove the legal authorisation rule');

-- Connector registry.
SELECT test.succeeds($$INSERT INTO global.platforms (code, name, capabilities, condition, status) VALUES ('mastodon', 'Mastodon', '{"publish": true}', 'Instance dependent', 'pending_approval')$$,
  'staff register a connector');
SELECT test.succeeds($$UPDATE global.platforms SET status = 'available' WHERE code = 'linkedin'$$, 'staff change a connector''s status');

-- Software versions and deployment registry.
SELECT test.succeeds($$INSERT INTO global.product_versions (version, channel) VALUES ('1.0.0', 'stable')$$, 'staff add a version');
SELECT test.succeeds($$INSERT INTO global.deployments (code, deployment_mode, region, product_version_id)
  SELECT 'eu-shared-1', 'shared_cloud', 'eu-west', id FROM global.product_versions WHERE version = '1.0.0'$$, 'staff register a deployment');
SELECT test.fails($$INSERT INTO global.deployments (code, deployment_mode, region, status) VALUES ('eu-shared-2', 'shared_cloud', 'eu-west', 'active')$$,
  '23514', 'a deployment is registered as planned');
SELECT test.fails($$UPDATE global.deployments SET status = 'active' WHERE code = 'eu-shared-1'$$, '23514', 'an unreleased version cannot run in an active deployment');
UPDATE global.product_versions SET released_at = now() WHERE version = '1.0.0';
SELECT test.fails($$UPDATE global.product_versions SET version = '1.0.1' WHERE version = '1.0.0'$$, '42501', 'a version number cannot be changed');
SELECT test.fails($$UPDATE global.product_versions SET released_at = now() - interval '1 day' WHERE version = '1.0.0'$$, '23514', 'a release time is fixed once released');
SELECT test.succeeds($$UPDATE global.deployments SET status = 'active' WHERE code = 'eu-shared-1'$$, 'a released version can run in an active deployment');
SELECT test.fails($$UPDATE global.deployments SET status = 'planned' WHERE code = 'eu-shared-1'$$, '23514', 'an active deployment cannot return to planned');

-- Global operational monitoring.
SELECT test.ok((SELECT health FROM global.deployment_health WHERE code = 'eu-shared-1') = 'stale', 'an active deployment that has not reported reads as stale');
SELECT test.fails($$INSERT INTO global.deployment_heartbeats (deployment_id, reported_by, product_version, status, metrics)
  SELECT id, '99999999-0000-0000-0000-000000000002', '1.0.0', 'healthy', '{"tenant_name": "Ministry"}' FROM global.deployments WHERE code = 'eu-shared-1'$$,
  '23514', 'a health report cannot carry customer data');
SELECT test.fails($$INSERT INTO global.deployment_heartbeats (deployment_id, reported_by, product_version, status, metrics)
  SELECT id, '99999999-0000-0000-0000-000000000002', '1.0.0', 'healthy', '{"cpu_pct": "high"}' FROM global.deployments WHERE code = 'eu-shared-1'$$,
  '23514', 'metric values are numbers');
SELECT test.succeeds($$INSERT INTO global.deployment_heartbeats (deployment_id, reported_by, product_version, status, metrics)
  SELECT id, '99999999-0000-0000-0000-000000000002', '1.0.1', 'degraded', '{"cpu_pct": 91.5, "outbox_lag_seconds": 12}' FROM global.deployments WHERE code = 'eu-shared-1'$$,
  'a deployment reports its health');
SELECT test.ok((SELECT health = 'degraded' AND version_drift FROM global.deployment_health WHERE code = 'eu-shared-1'),
  'the latest report shows, with version drift against the registry');
SELECT test.fails($$UPDATE global.deployment_heartbeats SET status = 'healthy'$$, '42501', 'health reports cannot be changed');

-- Platform audit chain and platform events.
SELECT test.succeeds($$INSERT INTO compliance.audit_events (tenant_id, actor_type, actor_id, action, object_type, outcome, chain_id, seq, prev_hash, row_hash)
  VALUES (NULL, 'user', '99999999-0000-0000-0000-000000000001', 'global.country.registered', 'country', 'success', gen_random_uuid(), 0, '', '')$$,
  'staff actions go to the platform audit chain');
SELECT test.fails($$INSERT INTO compliance.audit_events (tenant_id, actor_type, action, object_type, outcome, chain_id, seq, prev_hash, row_hash)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'user', 'tenant.forged', 'tenant', 'success', gen_random_uuid(), 0, '', '')$$,
  '42501', 'staff cannot write into a customer''s audit chain');
SELECT test.succeeds($$INSERT INTO events.outbox (event_type, aggregate_type, aggregate_id, actor_type, actor_id, payload)
  VALUES ('global.country.registered', 'country', 'c0000000-0000-0000-0000-0000000000aa', 'user', '99999999-0000-0000-0000-000000000001', '{}')$$,
  'staff actions publish platform events');

-- The add-on switch (D-14): only for an eligible, vetted customer; approvals are not edited.
RESET ROLE;
INSERT INTO organisation.tenants (id, national_environment_id, tenant_type, edition, legal_name, status) VALUES
  ('c3000000-0000-0000-0000-000000000000', 'e0000000-0000-0000-0000-000000000001', 'political_organisation', 'institutional', 'Party R (unvetted)', 'onboarding');
SET LOCAL ROLE thyron_platform_admin;
SELECT test.fails($$INSERT INTO commercial.platform_addon_approvals (tenant_id, module_code, approved_by, reason)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'own_mention_monitoring', 'Staff Admin', 'Request')$$, '23514', 'a government customer is not eligible for the political add-on');
SELECT test.fails($$INSERT INTO commercial.platform_addon_approvals (tenant_id, module_code, approved_by, reason)
  VALUES ('c3000000-0000-0000-0000-000000000000', 'own_mention_monitoring', 'Staff Admin', 'Request')$$, '23514', 'an unvetted political organisation cannot get the add-on');
SELECT test.fails($$INSERT INTO commercial.platform_addon_approvals (tenant_id, module_code, approved_by, reason)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'analytics', 'Staff Admin', 'Request')$$, '23514', 'only modules that need platform approval have a switch');
RESET ROLE;
UPDATE organisation.tenants SET vetting_level = 'enhanced', vetted_by = 'Compliance and legal', vetted_at = now() WHERE id = 'c3000000-0000-0000-0000-000000000000';
SET LOCAL ROLE thyron_platform_admin;
SELECT test.succeeds($$INSERT INTO commercial.platform_addon_approvals (tenant_id, module_code, approved_by, reason)
  VALUES ('c3000000-0000-0000-0000-000000000000', 'own_mention_monitoring', 'Staff Admin', 'Ticked before deployment')$$, 'a vetted political organisation can be switched on before deployment');
SELECT test.fails($$UPDATE commercial.platform_addon_approvals SET reason = 'Edited' WHERE tenant_id = 'c3000000-0000-0000-0000-000000000000'$$, '23514', 'an approval cannot be edited');
SELECT test.succeeds($$UPDATE commercial.platform_addon_approvals SET revoked_at = now(), revoked_by = 'Staff Admin', revoke_reason = 'Customer request'
  WHERE tenant_id = 'c3000000-0000-0000-0000-000000000000'$$, 'an approval can be revoked');
SELECT test.fails($$UPDATE commercial.platform_addon_approvals SET revoked_at = NULL, revoked_by = NULL, revoke_reason = NULL
  WHERE tenant_id = 'c3000000-0000-0000-0000-000000000000'$$, '23514', 'a revocation is final; switching on again creates a new approval');
RESET ROLE;
SELECT test.ok(compliance.verify_audit_chain('00000000-0000-0000-0000-000000000000') IS NULL, 'the platform audit chain verifies');
ROLLBACK;
