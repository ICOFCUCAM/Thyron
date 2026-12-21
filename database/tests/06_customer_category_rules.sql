-- Owner decisions D-12 and D-13: six customer categories; political
-- organisations are vetted and barred from intelligence and evidence modules.
BEGIN;
SELECT test.fails($$INSERT INTO organisation.tenants (national_environment_id, tenant_type, edition, legal_name, status)
  VALUES ('e0000000-0000-0000-0000-000000000001', 'political_organisation', 'institutional', 'Party P', 'active')$$,
  '23514', 'a political organisation cannot be active without enhanced vetting');
INSERT INTO organisation.tenants (id, national_environment_id, tenant_type, edition, legal_name)
VALUES ('c1000000-0000-0000-0000-000000000000', 'e0000000-0000-0000-0000-000000000001', 'political_organisation', 'institutional', 'Party P');
SELECT test.fails($$UPDATE organisation.tenants SET status = 'active', vetting_level = 'standard', vetted_by = 'Sales', vetted_at = now()
  WHERE id = 'c1000000-0000-0000-0000-000000000000'$$,
  '23514', 'standard vetting is not enough for a political organisation');
SELECT test.succeeds($$UPDATE organisation.tenants SET status = 'active', vetting_level = 'enhanced',
  vetted_by = 'Compliance and legal', vetted_at = now() WHERE id = 'c1000000-0000-0000-0000-000000000000'$$,
  'a political organisation with enhanced vetting can go live');

INSERT INTO commercial.contracts (id, tenant_id, reference, contract_type, status, approval_authority, approved_by, signed_at)
VALUES ('c1000000-0000-0000-0000-0000000c0001', 'c1000000-0000-0000-0000-000000000000', 'P-1', 'enterprise', 'active',
        'commercial_and_legal', 'Commercial and legal', now());
INSERT INTO commercial.licences (id, tenant_id, contract_id, licence_model, edition, licensed_entity, term_months, term_start, term_end)
VALUES ('c1000000-0000-0000-0000-0000000e0001', 'c1000000-0000-0000-0000-000000000000', 'c1000000-0000-0000-0000-0000000c0001',
        'subscription', 'institutional', 'Party P', 12, current_date - 1, (current_date - 1 + interval '12 months')::date);
SELECT test.succeeds($$INSERT INTO commercial.module_entitlements (tenant_id, licence_id, module_code)
  SELECT 'c1000000-0000-0000-0000-000000000000', 'c1000000-0000-0000-0000-0000000e0001', m
    FROM unnest(ARRAY['comms_ops', 'analytics', 'governance', 'incident']) AS m$$,
  'a political organisation can license communications, analytics, governance and incident modules');
SELECT test.fails($$INSERT INTO commercial.module_entitlements (tenant_id, licence_id, module_code)
  VALUES ('c1000000-0000-0000-0000-000000000000', 'c1000000-0000-0000-0000-0000000e0001', 'psi')$$,
  '42501', 'a political organisation cannot license public source intelligence');
SELECT test.fails($$INSERT INTO commercial.module_entitlements (tenant_id, licence_id, module_code)
  VALUES ('c1000000-0000-0000-0000-000000000000', 'c1000000-0000-0000-0000-0000000e0001', 'threat_detection')$$,
  '42501', 'nor threat detection');
SELECT test.fails($$INSERT INTO commercial.module_entitlements (tenant_id, licence_id, module_code)
  VALUES ('c1000000-0000-0000-0000-000000000000', 'c1000000-0000-0000-0000-0000000e0001', 'crime_intel')$$,
  '42501', 'nor crime intelligence');
SELECT test.fails($$INSERT INTO commercial.module_entitlements (tenant_id, licence_id, module_code)
  VALUES ('c1000000-0000-0000-0000-000000000000', 'c1000000-0000-0000-0000-0000000e0001', 'media_monitoring')$$,
  '42501', 'nor media monitoring');
SELECT test.fails($$INSERT INTO commercial.module_entitlements (tenant_id, licence_id, module_code)
  VALUES ('c1000000-0000-0000-0000-000000000000', 'c1000000-0000-0000-0000-0000000e0001', 'evidence')$$,
  '42501', 'nor evidence management');
SELECT test.fails($$UPDATE commercial.module_entitlements SET module_code = 'psi'
  WHERE tenant_id = 'c1000000-0000-0000-0000-000000000000' AND module_code = 'analytics'$$,
  '42501', 'an existing entitlement cannot be switched to a barred module');
SELECT test.fails($$UPDATE organisation.tenants SET tenant_type = 'political_organisation', vetting_level = 'enhanced',
  vetted_by = 'x', vetted_at = now() WHERE id = 'a0000000-0000-0000-0000-000000000000'$$,
  '42501', 'a government tenant holding crime intelligence cannot be re-typed as a political organisation');

-- Defence in depth: even a row slipped past the trigger is not usable.
ALTER TABLE commercial.module_entitlements DISABLE TRIGGER module_entitlements_category;
INSERT INTO commercial.module_entitlements (tenant_id, licence_id, module_code)
VALUES ('c1000000-0000-0000-0000-000000000000', 'c1000000-0000-0000-0000-0000000e0001', 'psi');
ALTER TABLE commercial.module_entitlements ENABLE TRIGGER module_entitlements_category;
SELECT test.as_actor('thyron_app', 'c1000000-0000-0000-0000-000000000000', NULL, NULL, 'tenant');
SELECT test.ok(security.module_enabled('comms_ops'), 'communications operations is enabled for the political organisation');
SELECT test.ok(NOT security.module_enabled('psi'), 'a barred module stays disabled even if an entitlement row exists');
ROLLBACK;

-- All six adopted categories exist as tenant types.
SELECT test.ok((SELECT count(*) FROM unnest(ARRAY['government', 'political_organisation', 'public_institution', 'agency',
                  'ngo', 'international_organisation', 'enterprise']) AS t(v)
                WHERE NOT EXISTS (
                  SELECT 1 FROM pg_constraint c
                   WHERE c.conrelid = 'organisation.tenants'::regclass AND c.contype = 'c'
                     AND pg_get_constraintdef(c.oid) LIKE '%' || quote_literal(t.v) || '%')) = 0,
               'every adopted customer category is an allowed tenant type');
