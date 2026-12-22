-- Acceptance (specification 13 C-009 and C-010, M10): deployment
-- registrations record where data is stored, processed, backed up and
-- accessed, checked against the customer's national configuration, the
-- edition and the platform deployment; data exports cover all of one
-- tenant's data, never another's, leave credentials out and are delivered
-- only with a manifest the database checks.
BEGIN;
-- ---------------------------------------------------------------- fixtures (as the superuser)
INSERT INTO global.platform_operators (id, external_identity_id, display_name, kind, role_code, status) VALUES
  ('99999999-0000-0000-0000-000000001901', 'staff|commercial19', 'Commercial 19', 'human', 'commercial_admin', 'active'),
  ('99999999-0000-0000-0000-000000001902', 'staff|former19',     'Former 19',     'human', 'commercial_admin', 'revoked');
INSERT INTO global.countries (id, iso_code, name, status) VALUES
  ('c0000000-0000-0000-0000-000000001901', 'YY', 'Yland', 'supported'),
  ('c0000000-0000-0000-0000-000000001902', 'XQ', 'Xqland', 'supported');
-- Yland: data in yy-1 and yy-2 only, AI in yy-ai, no transfers abroad, customer-managed keys required.
INSERT INTO national.environments (id, country_id, name, default_language, default_currency, data_region, processing_regions, ai_processing_regions,
                                   cross_border_transfers, security_requirements) VALUES
  ('e0000000-0000-0000-0000-000000001901', 'c0000000-0000-0000-0000-000000001901', 'Yland national', 'en', 'EUR', 'yy-1', '{yy-1,yy-2}', '{yy-ai}',
   'prohibited', '{"customer_managed_keys": true}'),
-- Xqland: data in xq-1, transfers abroad with safeguards.
  ('e0000000-0000-0000-0000-000000001902', 'c0000000-0000-0000-0000-000000001902', 'Xqland national', 'en', 'EUR', 'xq-1', '{xq-1}', '{xq-ai}',
   'with_safeguards', '{}');
INSERT INTO organisation.tenants (id, national_environment_id, tenant_type, edition, legal_name, status) VALUES
  ('a1900000-0000-0000-0000-000000000001', 'e0000000-0000-0000-0000-000000001901', 'government', 'sovereign', 'Yland Interior', 'onboarding'),
  ('a1900000-0000-0000-0000-000000000002', 'e0000000-0000-0000-0000-000000001902', 'government', 'national',  'Xqland Health',   'onboarding'),
  ('a1900000-0000-0000-0000-000000000003', 'e0000000-0000-0000-0000-000000001901', 'enterprise', 'enterprise','Yland Telecom',   'onboarding');
INSERT INTO commercial.contracts (id, tenant_id, reference, contract_type, status, approval_authority, approved_by, signed_at, term_start) VALUES
  ('a1900000-0000-0000-0000-0000000c0001', 'a1900000-0000-0000-0000-000000000001', 'YI-1', 'programme', 'signed', 'commercial_and_legal', 'Legal', now(), current_date),
  ('a1900000-0000-0000-0000-0000000c0002', 'a1900000-0000-0000-0000-000000000001', 'YI-2', 'programme', 'signed', 'executive_legal_security', 'Board secretary', now(), current_date),
  ('a1900000-0000-0000-0000-0000000c0003', 'a1900000-0000-0000-0000-000000000002', 'XH-1', 'programme', 'signed', 'executive_and_legal', 'Legal', now(), current_date),
  ('a1900000-0000-0000-0000-0000000c0004', 'a1900000-0000-0000-0000-000000000003', 'YT-1', 'enterprise', 'signed', 'commercial_and_legal', 'Legal', now(), current_date);
INSERT INTO commercial.licences (id, tenant_id, contract_id, licence_model, edition, licensed_entity, term_months, term_start, term_end) VALUES
  ('a1900000-0000-0000-0000-0000000e0001', 'a1900000-0000-0000-0000-000000000001', 'a1900000-0000-0000-0000-0000000c0001', 'subscription', 'sovereign', 'Yland Interior', 12, current_date, (current_date + interval '12 months')::date),
  ('a1900000-0000-0000-0000-0000000e0002', 'a1900000-0000-0000-0000-000000000001', 'a1900000-0000-0000-0000-0000000c0002', 'subscription', 'sovereign', 'Yland Interior', 12, current_date, (current_date + interval '12 months')::date),
  ('a1900000-0000-0000-0000-0000000e0003', 'a1900000-0000-0000-0000-000000000002', 'a1900000-0000-0000-0000-0000000c0003', 'subscription', 'national',  'Xqland Health',  12, current_date, (current_date + interval '12 months')::date),
  ('a1900000-0000-0000-0000-0000000e0004', 'a1900000-0000-0000-0000-000000000003', 'a1900000-0000-0000-0000-0000000c0004', 'subscription', 'enterprise','Yland Telecom',  12, current_date, (current_date + interval '12 months')::date);
INSERT INTO commercial.licence_entitlements (licence_id, tenant_id, jurisdictions, environments, institutional_users, deployment_model, support_entitlement, audit_rights) VALUES
  ('a1900000-0000-0000-0000-0000000e0002', 'a1900000-0000-0000-0000-000000000001', '{YY}', 1, 100, 'customer_operated', 'Standard', 'Annual'),
  ('a1900000-0000-0000-0000-0000000e0003', 'a1900000-0000-0000-0000-000000000002', '{XQ}', 2, 100, 'hybrid', 'Standard', 'Annual');
INSERT INTO global.product_versions (id, version, channel) VALUES ('f1900000-0000-0000-0000-000000000001', '9.1.0', 'stable');
UPDATE global.product_versions SET released_at = now() WHERE id = 'f1900000-0000-0000-0000-000000000001';
INSERT INTO global.deployments (id, code, deployment_mode, region, product_version_id) VALUES
  ('f1900000-0000-0000-0000-0000000d0001', 'yy-private-1', 'private',         'yy-1',  'f1900000-0000-0000-0000-000000000001'),
  ('f1900000-0000-0000-0000-0000000d0002', 'yy-shared-1',  'shared_cloud',    'yy-1',  'f1900000-0000-0000-0000-000000000001'),
  ('f1900000-0000-0000-0000-0000000d0003', 'xq-hybrid-1',  'hybrid',          'xq-1',  'f1900000-0000-0000-0000-000000000001'),
  ('f1900000-0000-0000-0000-0000000d0004', 'xq-hybrid-2',  'hybrid',          'xq-1',  'f1900000-0000-0000-0000-000000000001'),
  ('f1900000-0000-0000-0000-0000000d0005', 'zz-dedicated', 'dedicated_cloud', 'zz-9',  'f1900000-0000-0000-0000-000000000001');
UPDATE global.deployments SET status = 'active' WHERE code IN ('yy-private-1', 'yy-shared-1', 'xq-hybrid-1', 'zz-dedicated');

-- Acting as a THYRON commercial administrator, as the staff API does.
CREATE FUNCTION pg_temp.staff(op text, why text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  RESET ROLE;
  PERFORM set_config('app.tenant_id', '', true), set_config('app.workspace_id', '', true), set_config('app.scope', '', true);
  PERFORM set_config('app.actor_id', op, true), set_config('app.change_reason', COALESCE(why, ''), true);
  SET LOCAL ROLE thyron_commercial_admin;
END $$;
CREATE FUNCTION pg_temp.registration(t text, lic text, model text, mode text, dep text, storage text, processing text, backup text, access text,
                                     ai text, cmk boolean, vendor text, cloud text, transfer text) RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  RETURN format($f$INSERT INTO commercial.deployment_registrations (tenant_id, licence_id, deployment_model, technical_mode, global_deployment_id,
    data_storage_locations, processing_locations, backup_locations, access_locations, ai_processing_locations, customer_managed_keys, vendor_access,
    cloud_plane_data, transfer_mechanism) VALUES (%L, %L, %L, %L, %L, %L, %L, %L, %L, %L, %L, %L, %L, %L)$f$,
    t, lic, model, mode, dep, storage, processing, backup, access, ai, cmk, vendor, cloud, transfer);
END $$;

-- ---------------------------------------------------------------- C-009: who registers
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000000001', 'tenant');
SELECT test.fails(pg_temp.registration('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-0000000e0001', 'vendor_operated',
  'dedicated_cloud', NULL, '{zz-9}', '{zz-9}', '{zz-9}', '{ZZ}', '{test-region}', false, 'just_in_time', '{}', NULL),
  '42501', 'a customer does not register its own deployment; THYRON commercial administration does');

-- ---------------------------------------------------------------- sovereign edition
SELECT pg_temp.staff('99999999-0000-0000-0000-000000001901', NULL);
SELECT test.fails(pg_temp.registration('a1900000-0000-0000-0000-000000000001', 'a1900000-0000-0000-0000-0000000e0001', 'customer_operated',
  'private', 'f1900000-0000-0000-0000-0000000d0001', '{yy-1}', '{yy-1}', '{yy-2}', '{YY}', '{yy-ai}', true, 'none', '{}', NULL),
  '23514', 'a sovereign deployment needs a contract approved by executive, legal and security [commercial.sovereign_approval_required]');
SELECT test.fails(pg_temp.registration('a1900000-0000-0000-0000-000000000001', 'a1900000-0000-0000-0000-0000000e0002', 'vendor_operated',
  'dedicated_cloud', NULL, '{yy-1}', '{yy-1}', '{yy-2}', '{YY}', '{yy-ai}', true, 'none', '{}', NULL),
  '23514', 'the deployment model must be the licence''s [commercial.deployment_model_mismatch]');
SELECT test.fails(pg_temp.registration('a1900000-0000-0000-0000-000000000001', 'a1900000-0000-0000-0000-0000000e0001', 'vendor_operated',
  'shared_cloud', NULL, '{yy-1}', '{yy-1}', '{yy-2}', '{YY}', '{yy-ai}', false, 'none', '{}', NULL),
  '23514', 'the sovereign edition never runs on the shared cloud [commercial.sovereign_mode_invalid]');
SELECT test.fails(pg_temp.registration('a1900000-0000-0000-0000-000000000001', 'a1900000-0000-0000-0000-0000000e0002', 'customer_operated',
  'private', NULL, '{yy-1}', '{yy-1}', '{yy-2}', '{YY}', '{yy-ai}', false, 'none', '{}', NULL),
  '23514', 'a sovereign deployment uses customer-managed keys [commercial.customer_managed_keys_required]');
SELECT test.fails(pg_temp.registration('a1900000-0000-0000-0000-000000000001', 'a1900000-0000-0000-0000-0000000e0002', 'customer_operated',
  'private', NULL, '{yy-1}', '{yy-1}', '{yy-2}', '{YY}', '{yy-ai}', true, 'standing', '{}', NULL),
  '23514', 'THYRON never records standing access to a customer-operated or sovereign deployment [commercial.standing_access_forbidden]');

-- ---------------------------------------------------------------- locations and residency
SELECT test.fails(pg_temp.registration('a1900000-0000-0000-0000-000000000001', 'a1900000-0000-0000-0000-0000000e0002', 'customer_operated',
  'private', NULL, '{yy-1}', '{yy-1}', '{yy-1}', '{}', '{yy-ai}', true, 'none', '{}', NULL),
  '23514', 'the access locations are never empty');
SELECT test.fails(pg_temp.registration('a1900000-0000-0000-0000-000000000001', 'a1900000-0000-0000-0000-0000000e0002', 'customer_operated',
  'private', NULL, '{yy-1}', '{}', '{yy-1}', '{YY}', '{yy-ai}', true, 'none', '{}', NULL),
  '23514', 'the processing locations are never empty');
SELECT test.fails(pg_temp.registration('a1900000-0000-0000-0000-000000000001', 'a1900000-0000-0000-0000-0000000e0002', 'customer_operated',
  'private', NULL, '{yy-1}', '{yy-1}', '{}', '{YY}', '{yy-ai}', true, 'none', '{}', NULL),
  '23514', 'the backup locations are never empty');
SELECT test.fails(pg_temp.registration('a1900000-0000-0000-0000-000000000001', 'a1900000-0000-0000-0000-0000000e0002', 'customer_operated',
  'private', NULL, '{yy-1," "}', '{yy-1}', '{yy-1}', '{YY}', '{yy-ai}', true, 'none', '{}', NULL),
  '23514', 'a location is a region code, not free text [commercial.locations_invalid]');
SELECT test.fails(pg_temp.registration('a1900000-0000-0000-0000-000000000001', 'a1900000-0000-0000-0000-0000000e0002', 'customer_operated',
  'private', NULL, '{yy-1}', '{yy-1}', '{eu-west}', '{YY}', '{yy-ai}', true, 'none', '{}', NULL),
  '23514', 'a backup abroad is refused where the country prohibits transfers [commercial.residency_violation]');
SELECT test.fails(pg_temp.registration('a1900000-0000-0000-0000-000000000001', 'a1900000-0000-0000-0000-0000000e0002', 'customer_operated',
  'private', NULL, '{yy-1}', '{yy-1}', '{yy-2}', '{YY}', '{us-ai}', true, 'none', '{}', 'Standard contractual clauses'),
  '23514', 'AI processing outside the country''s AI regions is refused, even with a transfer mechanism, where transfers are prohibited (NFR-DRS-03)');
SELECT test.fails(pg_temp.registration('a1900000-0000-0000-0000-000000000001', 'a1900000-0000-0000-0000-0000000e0002', 'customer_operated',
  'private', 'f1900000-0000-0000-0000-0000000d0002', '{yy-1}', '{yy-1}', '{yy-2}', '{YY}', '{yy-ai}', true, 'none', '{}', NULL),
  '23514', 'the platform deployment has the registration''s technical mode [commercial.deployment_mismatch]');
SELECT test.fails(pg_temp.registration('a1900000-0000-0000-0000-000000000001', 'a1900000-0000-0000-0000-0000000e0002', 'customer_operated',
  'private', NULL, '{yy-1}', '{yy-1}', '{yy-2}', '{YY}', '{yy-ai}', true, 'none', '{metadata}', NULL),
  '23514', 'only a hybrid deployment lists cloud-plane data [commercial.cloud_plane_data_invalid]');
SELECT test.fails($$INSERT INTO commercial.deployment_registrations (tenant_id, licence_id, deployment_model, technical_mode, data_storage_locations,
  processing_locations, backup_locations, access_locations, status) VALUES ('a1900000-0000-0000-0000-000000000001', 'a1900000-0000-0000-0000-0000000e0002',
  'customer_operated', 'private', '{yy-1}', '{yy-1}', '{yy-2}', '{YY}', 'active')$$, '42501', 'a registration cannot be written as already live');

SELECT test.succeeds(pg_temp.registration('a1900000-0000-0000-0000-000000000001', 'a1900000-0000-0000-0000-0000000e0002', 'customer_operated',
  'private', 'f1900000-0000-0000-0000-0000000d0001', '{yy-1}', '{yy-1}', '{yy-2}', '{YY}', '{yy-ai}', true, 'none', '{}', NULL),
  'a complete sovereign registration in the country, on its private platform deployment, with customer keys and no vendor access, is accepted (C-009)');
RESET ROLE;
SELECT test.ok((SELECT status = 'planned' AND registered_by = '99999999-0000-0000-0000-000000001901' AND activated_at IS NULL
                       AND cardinality(data_storage_locations) > 0 AND cardinality(processing_locations) > 0
                       AND cardinality(backup_locations) > 0 AND cardinality(access_locations) > 0
                  FROM commercial.deployment_registrations WHERE tenant_id = 'a1900000-0000-0000-0000-000000000001'),
  'it is planned, with who registered it and every location recorded');
SELECT test.ok((SELECT count(*) = 1 AND bool_and(change_type = 'registered' AND to_status = 'planned' AND actor_id = '99999999-0000-0000-0000-000000001901')
                  FROM commercial.deployment_registration_changes WHERE tenant_id = 'a1900000-0000-0000-0000-000000000001'),
  'the registration is the first entry of its log, written by the database');
CREATE TEMP TABLE r19 ON COMMIT DROP AS SELECT id FROM commercial.deployment_registrations WHERE tenant_id = 'a1900000-0000-0000-0000-000000000001';
GRANT SELECT ON r19 TO PUBLIC;

SELECT pg_temp.staff('99999999-0000-0000-0000-000000001901', NULL);
SELECT test.fails(pg_temp.registration('a1900000-0000-0000-0000-000000000001', 'a1900000-0000-0000-0000-0000000e0002', 'customer_operated',
  'private', NULL, '{yy-1}', '{yy-1}', '{yy-2}', '{YY}', '{yy-ai}', true, 'none', '{}', NULL),
  '23514', 'the licence covers one environment, already registered [commercial.environment_limit]');
SELECT test.fails(pg_temp.registration('a1900000-0000-0000-0000-000000000003', 'a1900000-0000-0000-0000-0000000e0004', 'vendor_operated',
  'dedicated_cloud', NULL, '{yy-1}', '{yy-1}', '{yy-2}', '{YY}', '{}', false, 'standing', '{}', NULL),
  '23514', 'a country that requires customer-managed keys gets them for every edition [commercial.customer_managed_keys_required]');
SELECT test.fails(pg_temp.registration('a1900000-0000-0000-0000-000000000003', 'a1900000-0000-0000-0000-0000000e0004', 'vendor_operated',
  'shared_cloud', NULL, '{yy-1}', '{yy-1}', '{yy-2}', '{YY}', '{}', true, 'standing', '{}', NULL),
  '23514', 'the shared cloud cannot offer customer-managed keys [commercial.customer_keys_unavailable]');

-- ---------------------------------------------------------------- lifecycle and the change log
SELECT test.fails($$UPDATE commercial.deployment_registrations SET status = 'provisioning' WHERE id = (SELECT id FROM r19)$$,
  '23514', 'every change gives its reason [commercial.reason_required]');
SELECT pg_temp.staff('99999999-0000-0000-0000-000000001902', 'Infrastructure handed over');
SELECT test.fails($$UPDATE commercial.deployment_registrations SET status = 'provisioning' WHERE id = (SELECT id FROM r19)$$,
  '42501', 'a revoked commercial administrator changes nothing');
SELECT pg_temp.staff('99999999-0000-0000-0000-000000001901', 'Infrastructure handed over');
SELECT test.fails($$UPDATE commercial.deployment_registrations SET status = 'active' WHERE id = (SELECT id FROM r19)$$,
  '23514', 'a planned deployment is provisioned before it goes live [commercial.invalid_transition]');
SELECT test.fails($$UPDATE commercial.deployment_registrations SET technical_mode = 'dedicated_cloud' WHERE id = (SELECT id FROM r19)$$,
  '42501', 'the technical mode is not the administrator''s to change');
SELECT test.succeeds($$UPDATE commercial.deployment_registrations SET status = 'provisioning' WHERE id = (SELECT id FROM r19)$$, 'it is provisioned');
SELECT pg_temp.staff('99999999-0000-0000-0000-000000001901', 'Acceptance tests passed on site');
SELECT test.succeeds($$UPDATE commercial.deployment_registrations SET status = 'active' WHERE id = (SELECT id FROM r19)$$,
  'it goes live on its active platform deployment');
SELECT pg_temp.staff('99999999-0000-0000-0000-000000001901', 'Second backup site in yy-2 commissioned');
SELECT test.fails($$UPDATE commercial.deployment_registrations SET backup_locations = '{eu-west}' WHERE id = (SELECT id FROM r19)$$,
  '23514', 'a live registration''s locations still obey the country''s residency [commercial.residency_violation]');
SELECT test.succeeds($$UPDATE commercial.deployment_registrations SET backup_locations = '{yy-1,yy-2}' WHERE id = (SELECT id FROM r19)$$,
  'a location changes with its reason');
RESET ROLE;
SELECT test.ok((SELECT status = 'active' AND activated_at IS NOT NULL FROM commercial.deployment_registrations WHERE id = (SELECT id FROM r19)), 'it is live');
SELECT test.ok((SELECT array_agg(change_type || ':' || to_status || ':' || reason ORDER BY id) = ARRAY[
                  'registered:planned:recorded by the platform', 'status_changed:provisioning:Infrastructure handed over',
                  'status_changed:active:Acceptance tests passed on site', 'changed:active:Second backup site in yy-2 commissioned']
                  FROM commercial.deployment_registration_changes WHERE registration_id = (SELECT id FROM r19)),
  'the log has every change with its reason');
SELECT test.ok((SELECT changed_fields = '{backup_locations}' AND previous = '{"backup_locations": ["yy-2"]}' AND actor_id = '99999999-0000-0000-0000-000000001901'
                  FROM commercial.deployment_registration_changes WHERE registration_id = (SELECT id FROM r19) AND change_type = 'changed'),
  'a change of location keeps the value it replaced');
SELECT test.fails($$UPDATE commercial.deployment_registration_changes SET reason = 'nothing happened'$$, '42501', 'the log is append-only');
SELECT pg_temp.staff('99999999-0000-0000-0000-000000001901', 'Forged entry');
SELECT test.fails($$INSERT INTO commercial.deployment_registration_changes (tenant_id, registration_id, change_type, to_status, reason)
  SELECT 'a1900000-0000-0000-0000-000000000001', id, 'changed', 'active', 'forged' FROM r19$$, '42501', 'commercial administration does not write the log');
RESET ROLE;
SELECT test.as_actor('thyron_owner', 'a1900000-0000-0000-0000-000000000001', NULL, NULL, 'tenant');
SELECT test.fails($$INSERT INTO commercial.deployment_registration_changes (tenant_id, registration_id, change_type, to_status, reason)
  SELECT 'a1900000-0000-0000-0000-000000000001', id, 'changed', 'active', 'forged' FROM r19$$, '42501', 'nor does the table owner: only the database''s log trigger');
RESET ROLE;
SELECT test.fails($$UPDATE commercial.deployment_registrations SET licence_id = 'a1900000-0000-0000-0000-0000000e0001' WHERE id = (SELECT id FROM r19)$$,
  '23514', 'a registration''s licence never changes, whoever asks [commercial.registration_immutable]');
SELECT test.fails($$DELETE FROM commercial.deployment_registrations WHERE id = (SELECT id FROM r19)$$, '42501', 'registrations are never deleted');
SELECT pg_temp.staff('99999999-0000-0000-0000-000000001901', 'Customer moved to a new data centre');
SELECT test.fails($$DELETE FROM commercial.deployment_registrations WHERE id = (SELECT id FROM r19)$$, '42501', 'not by commercial administration either');
SELECT test.fails($$UPDATE commercial.deployment_registrations SET status = 'decommissioned' WHERE id = (SELECT id FROM r19)$$,
  '23514', 'a live deployment is decommissioned in two steps');
SELECT test.succeeds($$UPDATE commercial.deployment_registrations SET status = 'decommissioning' WHERE id = (SELECT id FROM r19)$$, 'decommissioning starts');
SELECT test.fails($$UPDATE commercial.deployment_registrations SET access_locations = '{YY,XQ}' WHERE id = (SELECT id FROM r19)$$,
  '23514', 'a registration being decommissioned only moves on [commercial.registration_final]');
SELECT test.succeeds($$UPDATE commercial.deployment_registrations SET status = 'decommissioned' WHERE id = (SELECT id FROM r19)$$, 'it is decommissioned');
SELECT test.fails($$UPDATE commercial.deployment_registrations SET status = 'active' WHERE id = (SELECT id FROM r19)$$,
  '23514', 'a decommissioned registration is final [commercial.registration_final]');
RESET ROLE;
SELECT test.ok((SELECT decommissioned_at IS NOT NULL FROM commercial.deployment_registrations WHERE id = (SELECT id FROM r19)), 'with the time it ended');
SELECT pg_temp.staff('99999999-0000-0000-0000-000000001901', NULL);
SELECT test.succeeds(pg_temp.registration('a1900000-0000-0000-0000-000000000001', 'a1900000-0000-0000-0000-0000000e0002', 'customer_operated',
  'private', 'f1900000-0000-0000-0000-0000000d0001', '{yy-2}', '{yy-1,yy-2}', '{yy-1}', '{YY}', '{yy-ai}', true, 'just_in_time', '{}', NULL),
  'a decommissioned registration frees the licence''s environment: the new location is a new registration');

-- ---------------------------------------------------------------- hybrid
SELECT test.fails(pg_temp.registration('a1900000-0000-0000-0000-000000000002', 'a1900000-0000-0000-0000-0000000e0003', 'hybrid',
  'hybrid', 'f1900000-0000-0000-0000-0000000d0003', '{xq-1}', '{xq-1}', '{xq-1}', '{XQ}', '{xq-ai}', false, 'just_in_time', '{}', NULL),
  '23514', 'a hybrid deployment lists what its cloud plane holds [commercial.cloud_plane_data_invalid]');
SELECT test.fails(pg_temp.registration('a1900000-0000-0000-0000-000000000002', 'a1900000-0000-0000-0000-0000000e0003', 'hybrid',
  'hybrid', 'f1900000-0000-0000-0000-0000000d0003', '{xq-1}', '{xq-1}', '{xq-1}', '{XQ}', '{xq-ai}', false, 'standing', '{licences,configuration}', NULL),
  '23514', 'THYRON has no standing access to a hybrid deployment''s private plane [commercial.standing_access_forbidden]');
SELECT test.fails(pg_temp.registration('a1900000-0000-0000-0000-000000000002', 'a1900000-0000-0000-0000-0000000e0003', 'hybrid',
  'hybrid', 'f1900000-0000-0000-0000-0000000d0003', '{xq-1}', '{xq-1}', '{eu-west}', '{XQ}', '{xq-ai}', false, 'just_in_time', '{licences,configuration}', NULL),
  '23514', 'a backup abroad needs a documented transfer mechanism where transfers need safeguards [commercial.transfer_mechanism_required]');
SELECT test.succeeds(pg_temp.registration('a1900000-0000-0000-0000-000000000002', 'a1900000-0000-0000-0000-0000000e0003', 'hybrid',
  'hybrid', 'f1900000-0000-0000-0000-0000000d0003', '{xq-1}', '{xq-1}', '{eu-west}', '{XQ}', '{}', false, 'just_in_time', '{licences,configuration}',
  'Standard contractual clauses, 2027 schedule'),
  'with the mechanism recorded it is accepted');
SELECT test.succeeds(pg_temp.registration('a1900000-0000-0000-0000-000000000002', 'a1900000-0000-0000-0000-0000000e0003', 'hybrid',
  'hybrid', NULL, '{xq-1}', '{xq-1}', '{xq-1}', '{XQ}', '{}', false, 'none', '{licences}', NULL),
  'a second hybrid environment is planned before its platform deployment exists');
-- Tenant A (no residency rules in Testland, AI only in test-region) on Xqland's hybrid platform deployment.
SELECT test.fails(pg_temp.registration('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-0000000e0001', 'hybrid',
  'hybrid', 'f1900000-0000-0000-0000-0000000d0003', '{xq-1}', '{xq-1}', '{xq-1}', '{ZZ}', '{}', false, 'none', '{licences}', NULL),
  '23514', 'a hybrid platform deployment serves one customer [commercial.deployment_not_dedicated]');
SELECT pg_temp.staff('99999999-0000-0000-0000-000000001901', 'Private plane installed');
SELECT test.succeeds($$UPDATE commercial.deployment_registrations SET status = 'provisioning'
  WHERE tenant_id = 'a1900000-0000-0000-0000-000000000002' AND global_deployment_id IS NULL$$, 'the second is provisioned');
SELECT test.fails($$UPDATE commercial.deployment_registrations SET status = 'active'
  WHERE tenant_id = 'a1900000-0000-0000-0000-000000000002' AND global_deployment_id IS NULL$$,
  '23514', 'it goes live only on a registered platform deployment [commercial.deployment_link_required]');
SELECT test.fails($$UPDATE commercial.deployment_registrations SET status = 'active', global_deployment_id = 'f1900000-0000-0000-0000-0000000d0004'
  WHERE tenant_id = 'a1900000-0000-0000-0000-000000000002' AND global_deployment_id IS NULL$$,
  '23514', 'and only once that platform deployment is active [commercial.deployment_not_active]');
UPDATE commercial.deployment_registrations SET status = 'provisioning'
 WHERE tenant_id = 'a1900000-0000-0000-0000-000000000002' AND global_deployment_id = 'f1900000-0000-0000-0000-0000000d0003';
SELECT test.succeeds($$UPDATE commercial.deployment_registrations SET status = 'active'
  WHERE tenant_id = 'a1900000-0000-0000-0000-000000000002' AND global_deployment_id = 'f1900000-0000-0000-0000-0000000d0003'$$,
  'the first hybrid environment goes live without AI locations: none of its modules uses AI');
SELECT test.fails($$UPDATE commercial.deployment_registrations SET status = 'provisioning'
  WHERE tenant_id = 'a1900000-0000-0000-0000-000000000002' AND global_deployment_id = 'f1900000-0000-0000-0000-0000000d0003'$$,
  '23514', 'a live registration does not go back');
RESET ROLE;
INSERT INTO national.service_availability (environment_id, module_code, status)
VALUES ('e0000000-0000-0000-0000-000000001902', 'comms_ops', 'available');
SELECT pg_temp.staff('99999999-0000-0000-0000-000000001901', NULL);
SELECT test.fails($$INSERT INTO commercial.module_entitlements (tenant_id, licence_id, module_code)
  VALUES ('a1900000-0000-0000-0000-000000000002', 'a1900000-0000-0000-0000-0000000e0003', 'comms_ops')$$,
  '23514', 'an AI module waits until the live registration records where AI runs [commercial.ai_locations_required]');
SELECT pg_temp.staff('99999999-0000-0000-0000-000000001901', 'AI processing agreed in Xqland');
SELECT test.succeeds($$UPDATE commercial.deployment_registrations SET ai_processing_locations = '{xq-ai}'
  WHERE tenant_id = 'a1900000-0000-0000-0000-000000000002' AND status = 'active'$$, 'the AI location is recorded');
SELECT test.succeeds($$INSERT INTO commercial.module_entitlements (tenant_id, licence_id, module_code)
  VALUES ('a1900000-0000-0000-0000-000000000002', 'a1900000-0000-0000-0000-0000000e0003', 'comms_ops')$$, 'then the AI module is enabled');
SELECT test.fails($$UPDATE commercial.deployment_registrations SET ai_processing_locations = '{}'
  WHERE tenant_id = 'a1900000-0000-0000-0000-000000000002' AND status = 'active'$$,
  '23514', 'and the AI location cannot be removed while an AI module is enabled [commercial.ai_locations_required]');

-- ---------------------------------------------------------------- AI applies (tenant A uses comms_ops)
SELECT test.succeeds(pg_temp.registration('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-0000000e0001', 'vendor_operated',
  'dedicated_cloud', 'f1900000-0000-0000-0000-0000000d0005', '{zz-9}', '{zz-9}', '{zz-9}', '{ZZ}', '{}', false, 'just_in_time', '{}', NULL),
  'a dedicated registration for tenant A is planned');
SELECT pg_temp.staff('99999999-0000-0000-0000-000000001901', 'Cluster built');
SELECT test.succeeds($$UPDATE commercial.deployment_registrations SET status = 'provisioning' WHERE tenant_id = 'a0000000-0000-0000-0000-000000000000'
  AND global_deployment_id = 'f1900000-0000-0000-0000-0000000d0005'$$, 'and provisioned');
SELECT test.fails($$UPDATE commercial.deployment_registrations SET status = 'active' WHERE tenant_id = 'a0000000-0000-0000-0000-000000000000'
  AND global_deployment_id = 'f1900000-0000-0000-0000-0000000d0005'$$,
  '23514', 'a customer with AI modules goes live only with its AI processing locations [commercial.ai_locations_required]');
SELECT test.succeeds($$UPDATE commercial.deployment_registrations SET status = 'active', ai_processing_locations = '{test-region}'
  WHERE tenant_id = 'a0000000-0000-0000-0000-000000000000' AND global_deployment_id = 'f1900000-0000-0000-0000-0000000d0005'$$,
  'with them it goes live');
RESET ROLE;
SELECT test.ok(commercial.registered_ai_regions('a0000000-0000-0000-0000-000000000000') = '{test-region}'
               AND commercial.registered_ai_regions('b0000000-0000-0000-0000-000000000000') IS NULL,
  'AI tasks of tenant A are held to its registered AI locations; tenant B, with no live registration, to its country''s');

-- ---------------------------------------------------------------- customers read their own registrations
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000000001', 'tenant');
SELECT test.ok((SELECT count(*) = 1 FROM commercial.deployment_registrations) AND (SELECT count(*) >= 3 FROM commercial.deployment_registration_changes)
               AND NOT EXISTS (SELECT 1 FROM commercial.deployment_registration_changes WHERE tenant_id <> 'a0000000-0000-0000-0000-000000000000'),
  'a customer sees its own registrations and their log, and no other customer''s');
SELECT test.fails($$UPDATE commercial.deployment_registrations SET access_locations = '{ZZ,US}'$$, '42501', 'and changes none of them');
RESET ROLE;
ROLLBACK;

-- ================================================================ C-010: data export
BEGIN;
INSERT INTO identity.users (id, external_identity_id, email, display_name) VALUES
  ('11111111-0000-0000-0000-000000001910', 'idp|owner19',   'owner19@a.test',   'Owner A'),
  ('11111111-0000-0000-0000-000000001911', 'idp|officer19', 'officer19@a.test', 'Officer A'),
  ('22222222-0000-0000-0000-000000001910', 'idp|owner19b',  'owner19@b.test',   'Owner B');
INSERT INTO identity.memberships (tenant_id, user_id, workspace_id, role_code) VALUES
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000001910', NULL, 'tenant_owner'),
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000001911', NULL, 'compliance_officer'),
  ('b0000000-0000-0000-0000-000000000000', '22222222-0000-0000-0000-000000001910', NULL, 'tenant_owner');
-- Credential material that must not leave: a platform authorisation and an invitation of tenant A.
INSERT INTO accounts.authorisations (tenant_id, workspace_id, account_id, token_reference, scopes)
VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'a0000000-0000-0000-0000-00000000ac01', 'vault://tenants/a/linkedin', '{publish}');
INSERT INTO identity.invitations (tenant_id, email, role_code, invited_by, token_sha256)
VALUES ('a0000000-0000-0000-0000-000000000000', 'new19@a.test', 'auditor', '11111111-0000-0000-0000-000000001910', repeat('ab', 32));
-- Evidence of tenant A, with its custody log.
SELECT test.as_actor('thyron_owner', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-000000000004', 'tenant');
INSERT INTO intelligence.cases (id, tenant_id, workspace_id, case_number, case_type, title, lead_investigator)
VALUES ('a0000000-0000-0000-0000-0000001900ca', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'C-19', 'disinformation',
        'Flood rumours', '11111111-0000-0000-0000-000000000003');
INSERT INTO intelligence.evidence_items (id, tenant_id, workspace_id, case_id, evidence_number, description, storage_ref, sha256, size_bytes,
                                         acquired_at, acquired_by, acquisition_method)
VALUES ('a0000000-0000-0000-0000-0000001900e1', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-0000001900ca',
        'EV-19-1', 'Screenshot', 'worm://evidence/a0000000-0000-0000-0000-000000000000/' || encode(sha256('ev 19'), 'hex'), encode(sha256('ev 19'), 'hex'), 5,
        now(), '11111111-0000-0000-0000-000000000004', 'platform export');
RESET ROLE;

-- Audit events of both tenants.
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000001910', 'tenant');
INSERT INTO compliance.audit_events (tenant_id, actor_type, actor_id, action, object_type, outcome)
VALUES ('a0000000-0000-0000-0000-000000000000', 'user', '11111111-0000-0000-0000-000000001910', 'organisation.tenant.viewed', 'tenant', 'success');
RESET ROLE;
SELECT test.as_actor('thyron_app', 'b0000000-0000-0000-0000-000000000000', NULL, '22222222-0000-0000-0000-000000001910', 'tenant');
INSERT INTO compliance.audit_events (tenant_id, actor_type, actor_id, action, object_type, outcome)
VALUES ('b0000000-0000-0000-0000-000000000000', 'user', '22222222-0000-0000-0000-000000001910', 'organisation.tenant.viewed', 'tenant', 'success');
RESET ROLE;

CREATE FUNCTION pg_temp.owner_a() RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  RESET ROLE;
  PERFORM test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000001910', 'tenant');
END $$;
CREATE FUNCTION pg_temp.worker() RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  RESET ROLE;
  PERFORM test.as_actor('thyron_worker', NULL, NULL, NULL);
END $$;

-- ---------------------------------------------------------------- the request
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000001911', 'tenant');
INSERT INTO compliance.compliance_cases (id, tenant_id, case_type, subject_ref, description, owner_id) VALUES
  ('a0000000-0000-0000-0000-0000001900c1', 'a0000000-0000-0000-0000-000000000000', 'exit', 'Termination notice 2026-12', 'The ministry ends the programme', '11111111-0000-0000-0000-000000001911'),
  ('a0000000-0000-0000-0000-0000001900c2', 'a0000000-0000-0000-0000-000000000000', 'misuse_report', 'REP-19', 'A report about a post', '11111111-0000-0000-0000-000000001911');
SELECT test.fails($$INSERT INTO commercial.data_export_requests (tenant_id, requested_by) VALUES ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000001911')$$,
  '42501', 'a compliance officer does not export the customer''s data; its owner does');
SELECT pg_temp.owner_a();
SELECT test.fails($$INSERT INTO commercial.data_export_requests (tenant_id, requested_by, scope) VALUES ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000001910', 'content')$$,
  '23514', 'an export covers everything [compliance.export_scope_invalid]');
SELECT test.fails($$INSERT INTO commercial.data_export_requests (tenant_id, requested_by, format) VALUES ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000001910', 'sql_dump')$$,
  '23514', 'in open formats: JSON Lines with the original files [compliance.export_format_unsupported]');
SELECT test.fails($$INSERT INTO commercial.data_export_requests (tenant_id, requested_by, termination_related) VALUES ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000001910', true)$$,
  '23514', 'an export on termination names the exit case [compliance.exit_case_invalid]');
SELECT test.fails($$INSERT INTO commercial.data_export_requests (tenant_id, requested_by, termination_related, exit_case_id) VALUES ('a0000000-0000-0000-0000-000000000000',
  '11111111-0000-0000-0000-000000001910', true, 'a0000000-0000-0000-0000-0000001900c2')$$, '23514', 'of type exit [compliance.exit_case_invalid]');
SELECT test.fails($$INSERT INTO commercial.data_export_requests (tenant_id, requested_by, status) VALUES ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000001910', 'delivered')$$,
  '42501', 'a request cannot be written as delivered');
SELECT test.succeeds($$INSERT INTO commercial.data_export_requests (id, tenant_id, requested_by, termination_related, exit_case_id)
  VALUES ('a0000000-0000-0000-0000-0000001900f1', 'a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000001911', true,
          'a0000000-0000-0000-0000-0000001900c1')$$, 'the owner requests the exit export (C-010)');
SELECT test.ok((SELECT requested_by = '11111111-0000-0000-0000-000000001910' AND status = 'requested' AND due_at = requested_at + interval '30 days'
                  FROM commercial.data_export_requests WHERE id = 'a0000000-0000-0000-0000-0000001900f1'),
  'requested by the owner, whatever the request said, and due within 30 days (NFR-PO-03)');
SELECT test.fails($$INSERT INTO commercial.data_export_requests (tenant_id, requested_by) VALUES ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000001910')$$,
  '23514', 'one export at a time [compliance.export_in_progress]');
SELECT test.fails($$UPDATE commercial.data_export_requests SET status = 'delivered' WHERE id = 'a0000000-0000-0000-0000-0000001900f1'$$,
  '42501', 'the owner does not deliver it');
SELECT test.fails($$UPDATE commercial.data_export_requests SET confirmed_at = now() WHERE id = 'a0000000-0000-0000-0000-0000001900f1'$$,
  '23514', 'nor confirm it before delivery [compliance.export_not_delivered]');
SELECT test.fails($$SELECT * FROM compliance.next_data_export()$$, '42501', 'the application cannot take exports: it is not the worker');
RESET ROLE;
SELECT test.as_actor('thyron_app', 'b0000000-0000-0000-0000-000000000000', NULL, '22222222-0000-0000-0000-000000001910', 'tenant');
SELECT test.ok((SELECT count(*) = 0 FROM commercial.data_export_requests), 'another customer''s owner does not see the export');
SELECT test.succeeds($$INSERT INTO commercial.data_export_requests (id, tenant_id, requested_by)
  VALUES ('b0000000-0000-0000-0000-0000001900f1', 'b0000000-0000-0000-0000-000000000000', '22222222-0000-0000-0000-000000001910')$$,
  'tenant B''s owner asks for a portability export, outside any termination');

-- ---------------------------------------------------------------- what an export covers
RESET ROLE;
SELECT test.ok(NOT EXISTS (
  SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE c.relkind = 'r' AND n.nspname = ANY (compliance.export_schemas())
     AND n.nspname || '.' || c.relname NOT IN (SELECT table_name FROM compliance.export_tables())
     AND n.nspname || '.' || c.relname NOT IN (SELECT table_name FROM compliance.export_exclusions WHERE column_name IS NULL)),
  'every table of a customer schema is exported or excluded with its reason (NFR-PO-01)');
SELECT test.ok(NOT EXISTS (
  SELECT 1 FROM information_schema.columns c WHERE c.column_name = 'tenant_id' AND c.table_schema NOT IN ('test', 'pg_catalog', 'information_schema')
     AND c.table_schema <> ALL (compliance.export_schemas())
     AND EXISTS (SELECT 1 FROM pg_class k JOIN pg_namespace n ON n.oid = k.relnamespace WHERE n.nspname = c.table_schema AND k.relname = c.table_name AND k.relkind = 'r')),
  'no table holding tenant data lies outside the exported schemas');
SELECT test.ok((SELECT count(*) > 60 FROM compliance.export_tables())
               AND EXISTS (SELECT 1 FROM compliance.export_tables() WHERE table_name = 'intelligence.custody_events')
               AND EXISTS (SELECT 1 FROM compliance.export_tables() WHERE table_name = 'compliance.audit_events')
               AND EXISTS (SELECT 1 FROM compliance.export_tables() WHERE table_name = 'commercial.deployment_registration_changes')
               AND NOT EXISTS (SELECT 1 FROM compliance.export_tables() WHERE table_name IN ('accounts.oauth_states', 'events.outbox')),
  'records, evidence custody, the audit chain and the registrations are exported; sign-in state and the outbox are not');
SELECT test.ok((SELECT excluded_columns = '{token_reference}' FROM compliance.export_tables() WHERE table_name = 'accounts.authorisations')
               AND (SELECT excluded_columns = '{token_sha256}' FROM compliance.export_tables() WHERE table_name = 'identity.invitations'),
  'credential columns are left out by design');

-- ---------------------------------------------------------------- the worker
SELECT test.as_actor('thyron_worker', 'a0000000-0000-0000-0000-000000000000', NULL, NULL);
SELECT test.fails($$SELECT * FROM compliance.next_data_export()$$, '42501', 'the worker takes exports only outside a tenant context');
SELECT pg_temp.worker();
SELECT test.ok((SELECT export_id = 'a0000000-0000-0000-0000-0000001900f1' AND termination_related FROM compliance.next_data_export()),
  'the worker takes the oldest request');
SELECT test.fails($$UPDATE commercial.data_export_requests SET status = 'delivered'$$, '42501', 'and changes it only through its functions');
SELECT test.fails($$SELECT * FROM compliance.export_rows('a0000000-0000-0000-0000-0000001900f1', 'accounts.oauth_states', NULL, 10)$$,
  '23514', 'an excluded table cannot be read [compliance.export_invalid]');
SELECT test.fails($$SELECT * FROM compliance.export_rows('a0000000-0000-0000-0000-0000001900f1', 'global.platform_operators', NULL, 10)$$,
  '23514', 'nor a platform table');
SELECT test.fails($$SELECT * FROM compliance.export_rows('b0000000-0000-0000-0000-0000001900f1', 'content.assets', NULL, 10)$$,
  '23514', 'nor the rows of an export that is not in progress');
SELECT test.ok((SELECT count(*) = 1 AND bool_and(row_json::jsonb ->> 'id' = 'a0000000-0000-0000-0000-000000000000')
                  FROM compliance.export_rows('a0000000-0000-0000-0000-0000001900f1', 'organisation.tenants', NULL, 100)),
  'the customer record is the requesting tenant''s only');
SELECT test.ok((SELECT bool_and(row_json::jsonb ->> 'id' <> '22222222-0000-0000-0000-000000000001') AND bool_or(row_json::jsonb ->> 'id' = '11111111-0000-0000-0000-000000001910')
                  FROM compliance.export_rows('a0000000-0000-0000-0000-0000001900f1', 'identity.users', NULL, 1000)),
  'users are the tenant''s members, never another tenant''s');
SELECT test.ok((SELECT count(*) = 1 AND bool_and(NOT (row_json::jsonb ? 'token_reference')) AND bool_and(row_json::jsonb ->> 'scopes' = '["publish"]')
                  FROM compliance.export_rows('a0000000-0000-0000-0000-0000001900f1', 'accounts.authorisations', NULL, 100)),
  'a platform authorisation is exported without its vault reference');
SELECT test.ok((SELECT bool_and(NOT (row_json::jsonb ? 'token_sha256')) FROM compliance.export_rows('a0000000-0000-0000-0000-0000001900f1', 'identity.invitations', NULL, 100)),
  'an invitation without its token hash');
SELECT test.ok((SELECT count(*) > 0 AND bool_and((row_json::jsonb ->> 'tenant_id') = 'a0000000-0000-0000-0000-000000000000')
                  FROM compliance.export_rows('a0000000-0000-0000-0000-0000001900f1', 'compliance.audit_events', NULL, 5000)),
  'audit events of tenant A''s chain only, though the table owner can read every chain');
SELECT test.ok((SELECT count(*) = 2 FROM compliance.export_rows('a0000000-0000-0000-0000-0000001900f1', 'identity.memberships', NULL, 2))
               AND (SELECT count(*) >= 1 FROM compliance.export_rows('a0000000-0000-0000-0000-0000001900f1', 'identity.memberships',
                      (SELECT max(row_key) FROM compliance.export_rows('a0000000-0000-0000-0000-0000001900f1', 'identity.memberships', NULL, 2)), 1000)),
  'rows are read in pages, in key order');
SELECT test.ok(COALESCE(current_setting('app.tenant_id', true), '') = '' AND COALESCE(current_setting('app.scope', true), '') = '', 'the worker session is left without a tenant context');

-- Every table: the worker reads exactly the rows the tenant has, and none of another tenant.
CREATE FUNCTION pg_temp.export_mismatches(p_export uuid, p_tenant uuid) RETURNS text[] LANGUAGE plpgsql AS $$
DECLARE t record; got bigint; foreign_rows bigint; want bigint; bad text[] := '{}';
BEGIN
  FOR t IN SELECT * FROM compliance.export_tables() LOOP
    EXECUTE 'SET LOCAL ROLE thyron_worker';
    SELECT count(*), count(*) FILTER (WHERE t.tenant_column IS NOT NULL AND (row_json::jsonb ->> t.tenant_column)::uuid <> p_tenant)
      INTO got, foreign_rows FROM compliance.export_rows(p_export, t.table_name, NULL, 5000);
    EXECUTE 'RESET ROLE';
    EXECUTE 'SELECT count(*) ' || compliance.export_source(t.table_name, t.tenant_column) INTO want USING p_tenant;
    IF got <> want OR foreign_rows > 0 THEN bad := bad || (t.table_name || ':' || got || '/' || want); END IF;
  END LOOP;
  RETURN bad;
END $$;
RESET ROLE;
SELECT test.ok(pg_temp.export_mismatches('a0000000-0000-0000-0000-0000001900f1', 'a0000000-0000-0000-0000-000000000000') = '{}',
  'for every exported table the export holds all of tenant A''s rows and no other tenant''s (C-010)');
SELECT test.ok((SELECT count(*) FROM content.assets WHERE tenant_id = 'a0000000-0000-0000-0000-000000000000') > 0
               AND (SELECT count(*) FROM accounts.social_accounts WHERE tenant_id = 'b0000000-0000-0000-0000-000000000000') > 0,
  '(the fixtures give both tenants data, so the comparison means something)');

-- ---------------------------------------------------------------- delivery
CREATE FUNCTION pg_temp.manifest(p_export uuid, p_tenant uuid, p_skip text, p_off integer, p_files jsonb) RETURNS text LANGUAGE plpgsql AS $$
DECLARE t record; n bigint; tables jsonb := '[]';
BEGIN
  FOR t IN SELECT * FROM compliance.export_tables() LOOP
    CONTINUE WHEN t.table_name = p_skip;
    EXECUTE 'SELECT count(*) ' || compliance.export_source(t.table_name, t.tenant_column) INTO n USING p_tenant;
    tables := tables || jsonb_build_object('table', t.table_name, 'file', 'tables/' || t.table_name || '.jsonl', 'rows', n + p_off, 'bytes', 10, 'sha256', repeat('c', 64));
  END LOOP;
  RETURN jsonb_build_object('format', 'thyron.data-export/1', 'export_id', p_export, 'tenant_id', p_tenant, 'tables', tables, 'files', p_files)::text;
END $$;
CREATE FUNCTION pg_temp.ref(p_tenant uuid, m text) RETURNS text LANGUAGE sql AS $$
  SELECT 'worm://evidence/' || p_tenant || '/' || encode(sha256(convert_to(m, 'UTF8')), 'hex') $$;
CREATE TEMP TABLE m19 ON COMMIT DROP AS SELECT
  pg_temp.manifest('a0000000-0000-0000-0000-0000001900f1', 'a0000000-0000-0000-0000-000000000000', NULL, 0,
    jsonb_build_array(jsonb_build_object('kind', 'evidence', 'evidence_id', 'a0000000-0000-0000-0000-0000001900e1', 'file', 'files/evidence/a0000000-0000-0000-0000-0000001900e1',
                                         'sha256', encode(sha256('ev 19'), 'hex'), 'bytes', 5))) AS good,
  pg_temp.manifest('a0000000-0000-0000-0000-0000001900f1', 'a0000000-0000-0000-0000-000000000000', 'content.assets', 0, '[]') AS missing,
  pg_temp.manifest('a0000000-0000-0000-0000-0000001900f1', 'a0000000-0000-0000-0000-000000000000', NULL, 1, '[]') AS miscounted,
  pg_temp.manifest('a0000000-0000-0000-0000-0000001900f1', 'b0000000-0000-0000-0000-000000000000', NULL, 0, '[]') AS other_tenant,
  pg_temp.manifest('a0000000-0000-0000-0000-0000001900f1', 'a0000000-0000-0000-0000-000000000000', NULL, 0,
    jsonb_build_array(jsonb_build_object('kind', 'evidence', 'evidence_id', 'a0000000-0000-0000-0000-0000001900e1', 'sha256', repeat('d', 64), 'bytes', 5))) AS bad_file;
GRANT SELECT ON m19 TO PUBLIC;
SELECT pg_temp.worker();
SELECT test.fails($$SELECT compliance.deliver_data_export('a0000000-0000-0000-0000-0000001900f1', 'not json', 'worm://evidence/x')$$,
  '23514', 'a manifest is JSON [compliance.export_invalid]');
SELECT test.fails($$SELECT compliance.deliver_data_export('a0000000-0000-0000-0000-0000001900f1', missing, pg_temp.ref('a0000000-0000-0000-0000-000000000000', missing)) FROM m19$$,
  '23514', 'a manifest that leaves a table out is refused [compliance.export_incomplete]');
SELECT test.fails($$SELECT compliance.deliver_data_export('a0000000-0000-0000-0000-0000001900f1', miscounted, pg_temp.ref('a0000000-0000-0000-0000-000000000000', miscounted)) FROM m19$$,
  '23514', 'so is one whose row counts are not the tenant''s [compliance.export_incomplete]');
SELECT test.fails($$SELECT compliance.deliver_data_export('a0000000-0000-0000-0000-0000001900f1', other_tenant, pg_temp.ref('a0000000-0000-0000-0000-000000000000', other_tenant)) FROM m19$$,
  '23514', 'or one that describes another tenant [compliance.export_invalid]');
SELECT test.fails($$SELECT compliance.deliver_data_export('a0000000-0000-0000-0000-0000001900f1', bad_file, pg_temp.ref('a0000000-0000-0000-0000-000000000000', bad_file)) FROM m19$$,
  '23514', 'or one whose evidence file does not have its registered hash [compliance.export_invalid]');
SELECT test.fails($$SELECT compliance.deliver_data_export('a0000000-0000-0000-0000-0000001900f1', good, 'worm://evidence/a0000000-0000-0000-0000-000000000000/' || repeat('e', 64)) FROM m19$$,
  '23514', 'the manifest is stored under its own hash [compliance.export_invalid]');
SELECT test.ok((SELECT compliance.deliver_data_export('a0000000-0000-0000-0000-0000001900f1', good, pg_temp.ref('a0000000-0000-0000-0000-000000000000', good))
                       = encode(sha256(convert_to(good, 'UTF8')), 'hex') FROM m19),
  'a complete manifest is accepted; its hash is the SHA-256 of its exact text');
RESET ROLE;
SELECT test.ok((SELECT status = 'delivered' AND delivered_at IS NOT NULL AND manifest_sha256 = encode(sha256(convert_to((SELECT good FROM m19), 'UTF8')), 'hex')
                       AND table_count = (SELECT count(*) FROM compliance.export_tables()) AND file_count = 1 AND row_count > 0 AND manifest ->> 'tenant_id' = tenant_id::text
                  FROM commercial.data_export_requests WHERE id = 'a0000000-0000-0000-0000-0000001900f1'),
  'the delivery is recorded with the manifest, its hash and the counts');
SELECT test.ok((SELECT action = 'exported' AND actor_id = '11111111-0000-0000-0000-000000001910' AND reason LIKE 'Data export % on termination'
                       AND intelligence.verify_custody_chain(evidence_id) IS NULL
                  FROM intelligence.custody_events WHERE evidence_id = 'a0000000-0000-0000-0000-0000001900e1' ORDER BY seq DESC LIMIT 1),
  'the evidence copy is a custody event of its item, and the chain still verifies');
SELECT pg_temp.worker();
SELECT test.fails($$SELECT * FROM compliance.export_rows('a0000000-0000-0000-0000-0000001900f1', 'content.assets', NULL, 10)$$,
  '23514', 'a delivered export is read no more');
SELECT test.ok((SELECT export_id = 'b0000000-0000-0000-0000-0000001900f1' FROM compliance.next_data_export()), 'the worker takes tenant B''s export next');
SELECT test.succeeds($$SELECT compliance.fail_data_export('b0000000-0000-0000-0000-0000001900f1', 'object store unavailable')$$, 'and records its failure');
RESET ROLE;
SELECT test.ok((SELECT status = 'failed' AND failure_reason = 'object store unavailable' AND failed_at IS NOT NULL
                  FROM commercial.data_export_requests WHERE id = 'b0000000-0000-0000-0000-0000001900f1'), 'with the reason');

-- ---------------------------------------------------------------- receipt, and the deletion clock of an exit
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000001911', 'tenant');
SELECT test.fails($$UPDATE commercial.data_export_requests SET confirmed_at = now() WHERE id = 'a0000000-0000-0000-0000-0000001900f1'$$,
  '42501', 'only the owner confirms receipt');
SELECT pg_temp.owner_a();
SELECT test.succeeds($$UPDATE commercial.data_export_requests SET confirmed_at = now() - interval '9 days' WHERE id = 'a0000000-0000-0000-0000-0000001900f1'$$,
  'the owner confirms receipt');
SELECT test.ok((SELECT confirmed_by = '11111111-0000-0000-0000-000000001910' AND confirmed_at = now() AND deletion_due_at = confirmed_at + interval '30 days'
                  FROM commercial.data_export_requests WHERE id = 'a0000000-0000-0000-0000-0000001900f1'),
  'now, by the owner, starting the 30-day deletion clock of the exit (NFR-PO-04)');
SELECT test.fails($$UPDATE commercial.data_export_requests SET confirmed_at = now() WHERE id = 'a0000000-0000-0000-0000-0000001900f1'$$,
  '23514', 'receipt is confirmed once [compliance.export_confirmed]');
SELECT test.fails($$DELETE FROM commercial.data_export_requests WHERE id = 'a0000000-0000-0000-0000-0000001900f1'$$, '42501', 'exports are never deleted');
SELECT test.succeeds($$INSERT INTO commercial.data_export_requests (tenant_id, requested_by) VALUES ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000001910')$$,
  'once delivered, a new export can be requested');
RESET ROLE;
SELECT test.fails($$DELETE FROM commercial.data_export_requests$$, '42501', 'not even by the database owner');
ROLLBACK;
