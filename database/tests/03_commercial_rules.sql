-- Acceptance C-001..C-011 (specification 13 section 7): licence terms, board
-- approval, milestone gating, module entitlement checks.
BEGIN;
-- Commercial records are written by THYRON commercial administration (migration 0015).
SET LOCAL ROLE thyron_commercial_admin;
SELECT test.fails($$INSERT INTO commercial.licences (tenant_id, contract_id, licence_model, edition, licensed_entity,
                     licensed_version_scope, term_start, term_end)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-0000000c0001', 'perpetual', 'institutional',
          'Ministry', '3.x', current_date, current_date + 365)$$,
  '23514', 'a perpetual licence cannot have an end date');
SELECT test.fails($$INSERT INTO commercial.licences (tenant_id, contract_id, licence_model, edition, licensed_entity,
                     term_months, term_start, term_end)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-0000000c0001', 'subscription', 'institutional',
          'Ministry', 24, current_date, (current_date + interval '24 months')::date)$$,
  '23514', 'subscriptions run for 12, 36 or 60 months only');
SELECT test.fails($$INSERT INTO commercial.licences (tenant_id, contract_id, licence_model, edition, licensed_entity,
                     licensed_version_scope, term_start)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-0000000c0001', 'perpetual', 'national',
          'Ministry', '3.x', current_date)$$,
  '42501', 'a perpetual national licence needs board approval');
SELECT test.fails($$INSERT INTO commercial.licences (tenant_id, contract_id, licence_model, edition, licensed_entity,
                     term_months, term_start, term_end, exclusive)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-0000000c0001', 'subscription', 'national',
          'Ministry', 36, current_date, (current_date + interval '36 months')::date, true)$$,
  '42501', 'an exclusive licence needs board approval');
SELECT test.succeeds($$INSERT INTO commercial.licences (tenant_id, contract_id, licence_model, edition, licensed_entity,
                     licensed_version_scope, term_start)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-0000000c0001', 'perpetual', 'institutional',
          'Ministry', '3.x', current_date - 2000)$$,
  'a perpetual institutional licence is accepted without an end date');
RESET ROLE;
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000000002', 'tenant');
SELECT test.ok(security.module_enabled('comms_ops'), 'comms_ops is enabled under the active licence');
SELECT test.ok(NOT security.module_enabled('media_monitoring'), 'an unlicensed module is not enabled');
SELECT test.fails($$INSERT INTO commercial.licences (tenant_id, contract_id, licence_model, edition, licensed_entity, licensed_version_scope, term_start)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-0000000c0001', 'perpetual', 'institutional', 'Ministry', '3.x', current_date)$$,
  '42501', 'a customer cannot issue itself a licence');
SELECT test.fails($$UPDATE commercial.module_entitlements SET enabled = true WHERE tenant_id = 'a0000000-0000-0000-0000-000000000000'$$,
  '42501', 'nor change its module entitlements');
RESET ROLE;
SET LOCAL ROLE thyron_commercial_admin;

INSERT INTO commercial.contract_milestones (id, tenant_id, contract_id, sequence, name, payment_percentage, acceptance_criteria)
VALUES ('a0000000-0000-0000-0000-0000000d0001', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-0000000c0001',
        1, 'Platform installed', 20, 'Installation test report signed');
SELECT test.fails($$INSERT INTO billing.invoices (tenant_id, contract_id, milestone_id, invoice_type, amount_minor, currency, due_at)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-0000000c0001', 'a0000000-0000-0000-0000-0000000d0001',
          'implementation', 100000, 'USD', current_date + 30)$$,
  '23514', 'an unaccepted milestone cannot be invoiced');
RESET ROLE;
INSERT INTO identity.memberships (tenant_id, user_id, workspace_id, role_code)
VALUES ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000000002', NULL, 'contract_manager');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000000002', 'tenant');
SELECT test.fails($$UPDATE commercial.contract_milestones SET accepted_at = now(), accepted_by = 'Customer programme board'
 WHERE id = 'a0000000-0000-0000-0000-0000000d0001'$$, '42501', 'a customer never types an acceptance in (migration 0035)');
SELECT test.succeeds($$SELECT commercial.accept_milestone('a0000000-0000-0000-0000-0000000d0001', 'Installation report IR-7', NULL)$$,
  'the customer''s contract manager records its acceptance of a milestone');
SELECT test.fails($$UPDATE commercial.contract_milestones SET payment_percentage = 1 WHERE id = 'a0000000-0000-0000-0000-0000000d0001'$$,
  '42501', 'but cannot change the milestone itself');
RESET ROLE;
SET LOCAL ROLE thyron_commercial_admin;
SELECT test.succeeds($$INSERT INTO billing.invoices (tenant_id, contract_id, milestone_id, invoice_type, amount_minor, currency, due_at)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-0000000c0001', 'a0000000-0000-0000-0000-0000000d0001',
          'implementation', 100000, 'USD', current_date + 30)$$,
  'an accepted milestone can be invoiced');
SELECT test.fails($$INSERT INTO commercial.deployment_registrations (tenant_id, licence_id, deployment_model, technical_mode,
  data_storage_locations, processing_locations, backup_locations, access_locations)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-0000000e0001', 'customer_operated', 'shared_cloud',
          '{US}', '{US}', '{US}', '{US}')$$,
  '23514', 'a customer-operated licence cannot be registered on the shared cloud');
SELECT test.fails($$INSERT INTO commercial.deployment_registrations (tenant_id, licence_id, deployment_model, technical_mode,
  data_storage_locations, processing_locations, backup_locations, access_locations)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-0000000e0001', 'vendor_operated', 'dedicated_cloud',
          '{}', '{US}', '{US}', '{US}')$$,
  '23514', 'a deployment registration must state where data is stored');
SELECT test.succeeds($$INSERT INTO commercial.deployment_registrations (tenant_id, licence_id, deployment_model, technical_mode,
  data_storage_locations, processing_locations, backup_locations, access_locations)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-0000000e0001', 'vendor_operated', 'dedicated_cloud',
          '{us-east-1}', '{us-east-1}', '{us-west-2}', '{US}')$$,
  'a complete, consistent deployment registration is accepted');
ROLLBACK;

-- A lapsed subscription switches modules off; a suspended licence does too.
BEGIN;
UPDATE commercial.licences SET status = 'suspended' WHERE id = 'a0000000-0000-0000-0000-0000000e0001';
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000002');
SELECT test.ok(NOT security.module_enabled('comms_ops'), 'a suspended licence disables its modules');
ROLLBACK;

-- An environment cannot be activated without an approved jurisdiction profile.
BEGIN;
SELECT test.fails($$INSERT INTO national.environments (country_id, name, default_language, status)
  VALUES ('c0000000-0000-0000-0000-000000000001', 'Second environment', 'en', 'active')$$,
  '23514', 'activation needs an approved jurisdiction profile');
ROLLBACK;
