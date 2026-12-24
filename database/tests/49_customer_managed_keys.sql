-- Acceptance (migration 0060; M22 workstream B, D-45, review item 204):
-- customer-managed keys per tenant. Off until the country switches it on;
-- every operation asked for by a tenant owner and approved by a second
-- person (never the requester), revoke and restore with the key's name typed;
-- every step, refusals included, in the customer's audit chain; wrapped data
-- keys readable by no customer or staff role; rotation re-wraps the data keys
-- and keeps their versions; revocation reversible only through an approved
-- restore; another customer sees nothing.
BEGIN;
-- ---------------------------------------------------------------- fixtures (as the superuser)
INSERT INTO identity.users (id, external_identity_id, email, display_name) VALUES
  ('11111111-0000-0000-0000-000000004901', 'idp|own49a', 'own49a@a.test', 'Owner 49 A'),
  ('11111111-0000-0000-0000-000000004902', 'idp|own49b', 'own49b@a.test', 'Owner 49 B'),
  ('11111111-0000-0000-0000-000000004903', 'idp|co49', 'co49@a.test', 'Compliance 49'),
  ('11111111-0000-0000-0000-000000004904', 'idp|an49', 'an49@a.test', 'Analyst 49'),
  ('22222222-0000-0000-0000-000000004901', 'idp|ownb49', 'ownb49@b.test', 'Owner B 49');
INSERT INTO identity.memberships (tenant_id, user_id, workspace_id, role_code) VALUES
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000004901', NULL, 'tenant_owner'),
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000004902', NULL, 'tenant_owner'),
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000004903', NULL, 'compliance_officer'),
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000004904', 'a0000000-0000-0000-0000-00000000a002', 'analyst'),
  ('b0000000-0000-0000-0000-000000000000', '22222222-0000-0000-0000-000000004901', NULL, 'tenant_owner');
INSERT INTO global.platform_operators (id, external_identity_id, display_name, kind, role_code, status) VALUES
  ('99999999-0000-0000-0000-000000004901', 'staff|sa49', 'Super Admin 49', 'human', 'platform_super_admin', 'active');

-- ================================================================ 1. off by default
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000004901', 'tenant');
SELECT test.ok(NOT organisation.key_protection_available('a0000000-0000-0000-0000-000000000000'), 'customer-managed keys are off unless the country switches them on');
SELECT test.fails($$SELECT organisation.request_key_operation('enable', 'Protect our evidence with our own HSM key', 'vault_transit', 'tenant-a-kek')$$,
  '42501', 'so a tenant owner cannot enable them');
RESET ROLE;
UPDATE national.environments SET configuration = configuration || '{"feature_switches": {"customer_managed_keys": true}}' WHERE id = 'e0000000-0000-0000-0000-000000000001';

-- ================================================================ 2. enable: two people
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-000000004904', 'workspace');
SELECT test.fails($$SELECT organisation.request_key_operation('enable', 'Protect our evidence with our own HSM key', 'vault_transit', 'tenant-a-kek')$$,
  '42501', 'an analyst cannot ask for a key operation');
RESET ROLE;
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000004901', 'tenant');
SELECT test.fails($$SELECT organisation.request_key_operation('rotate', 'Rotate before anything is enabled', 'vault_transit', 'tenant-a-kek')$$,
  '23514', 'nothing but enable before the customer uses its own key');
SELECT test.fails($$SELECT organisation.request_key_operation('enable', 'short', 'vault_transit', 'tenant-a-kek')$$, '23514', 'a request gives its reason');
SELECT test.fails($$SELECT organisation.request_key_operation('enable', 'Protect our evidence with our own HSM key', 'vault_transit', '../etc')$$,
  '23514', 'a key name is an identifier');
SELECT set_config('test.op', organisation.request_key_operation('enable', 'Protect our evidence with our own HSM key', 'vault_transit', 'tenant-a-kek')::text, true);
SELECT test.ok((SELECT status = 'requested' AND requested_by = '11111111-0000-0000-0000-000000004901' FROM organisation.key_operations WHERE id = current_setting('test.op')::uuid),
  'the request waits for a second person');
SELECT test.fails($$SELECT organisation.request_key_operation('enable', 'A second request at the same time', 'vault_transit', 'tenant-a-kek-2')$$,
  '23505', 'one operation in progress per customer');
SELECT test.ok(organisation.decide_key_operation(current_setting('test.op')::uuid, true, 'I approve my own request', NULL) = 'same_person',
  'the requester cannot approve their own request');
SELECT test.ok((SELECT status = 'requested' FROM organisation.key_operations WHERE id = current_setting('test.op')::uuid), 'which stays requested');
SELECT test.fails($$INSERT INTO organisation.key_protection (tenant_id, status, key_service, key_name, kek_version)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'active', 'vault_transit', 'tenant-a-kek', 1)$$, '42501', 'the API cannot write the key state directly');
SELECT test.fails($$UPDATE organisation.key_operations SET status = 'approved'$$, '42501', 'nor approve by writing the table');
SELECT test.fails($$SELECT organisation.complete_key_operation(current_setting('test.op')::uuid, true, NULL, 1, '[{"version": 1, "wrapped_key": "sim:v1:AAAAAAAAAAAAAAAAAAAAAAAA"}]')$$,
  '23514', 'nothing is completed before it is approved');
RESET ROLE;
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-000000004904', 'workspace');
SELECT test.fails($$SELECT organisation.decide_key_operation(current_setting('test.op')::uuid, true, 'Looks right to me', NULL)$$, '42501', 'an analyst cannot decide');
RESET ROLE;
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000004902', 'tenant');
SELECT test.fails($$SELECT organisation.decide_key_operation(current_setting('test.op')::uuid, true, '', NULL)$$, '23514', 'a decision gives its reason');
SELECT test.ok(organisation.decide_key_operation(current_setting('test.op')::uuid, true, 'Agreed with the security board', NULL) = 'approved',
  'a second tenant owner approves');
SELECT test.ok(organisation.complete_key_operation(current_setting('test.op')::uuid, true, NULL, 1,
  '[{"version": 1, "wrapped_key": "sim:v1:d3JhcHBlZC1kYXRhLWtleS0x"}]') = 'completed', 'the API records the key service''s wrapped data key');
SELECT test.ok((SELECT status = 'active' AND kek_version = 1 AND key_name = 'tenant-a-kek' FROM organisation.key_protection), 'the customer''s data is protected by its own key');
SELECT test.fails($$SELECT * FROM organisation.tenant_data_keys$$, '42501', 'the API role never reads the wrapped data keys as a table');
SELECT test.ok((SELECT status = 'active' AND jsonb_array_length(data_keys) = 1 AND data_keys -> 0 ->> 'wrapped_key' = 'sim:v1:d3JhcHBlZC1kYXRhLWtleS0x'
                  FROM organisation.key_material('a0000000-0000-0000-0000-000000000000')), 'the key ring reads them through key_material');
SELECT test.ok((SELECT count(*) = 0 FROM organisation.key_material('b0000000-0000-0000-0000-000000000000')), 'another customer has no key material');
RESET ROLE;

-- Staff: the state, never the key's name or the wrapped keys.
SET LOCAL ROLE thyron_platform_admin;
SELECT set_config('app.actor_id', '99999999-0000-0000-0000-000000004901', true);
SELECT test.ok((SELECT status = 'active' AND kek_version = 1 FROM (SELECT tenant_id, status, kek_version FROM organisation.key_protection) x
                 WHERE tenant_id = 'a0000000-0000-0000-0000-000000000000'), 'THYRON staff see that the customer uses its own key');
SELECT test.fails($$SELECT key_name FROM organisation.key_protection$$, '42501', 'but not the key''s name');
SELECT test.fails($$SELECT wrapped_key FROM organisation.tenant_data_keys$$, '42501', 'nor any wrapped data key');
SELECT test.fails($$SELECT * FROM organisation.key_material('a0000000-0000-0000-0000-000000000000')$$, '42501', 'nor the key ring''s function');
SELECT test.fails($$SELECT * FROM organisation.key_operations$$, '42501', 'nor the customer''s key operations');
RESET ROLE;

SELECT test.as_actor('thyron_app', 'b0000000-0000-0000-0000-000000000000', NULL, '22222222-0000-0000-0000-000000004901', 'tenant');
SELECT test.ok((SELECT count(*) FROM organisation.key_protection) = 0 AND (SELECT count(*) FROM organisation.key_operations) = 0,
  'another customer sees nothing of it');
SELECT test.fails($$SELECT organisation.decide_key_operation(current_setting('test.op')::uuid, true, 'Approving from another customer', NULL)$$,
  'P0002', 'and cannot find, let alone decide, its operations');
RESET ROLE;

-- ================================================================ 3. rotation re-wraps without re-encrypting
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000004901', 'tenant');
SELECT test.fails($$SELECT organisation.request_key_operation('enable', 'Enable a second time on purpose', 'vault_transit', 'tenant-a-kek')$$, '23514', 'enabled once');
SELECT set_config('test.op', organisation.request_key_operation('rotate', 'Yearly rotation of the key-encryption key', NULL, NULL)::text, true);
RESET ROLE;
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000004903', 'tenant');
SELECT test.ok(organisation.decide_key_operation(current_setting('test.op')::uuid, true, 'Rotation is due', NULL) = 'approved', 'the compliance officer approves a rotation');
SELECT test.fails($$SELECT organisation.complete_key_operation(current_setting('test.op')::uuid, true, NULL, 2, '[]')$$, '23514', 'a rotation re-wraps every data key');
SELECT test.ok(organisation.complete_key_operation(current_setting('test.op')::uuid, true, NULL, 2,
  '[{"version": 1, "wrapped_key": "sim:v2:cmV3cmFwcGVkLWRhdGEta2V5LTE="}]') = 'completed', 'the re-wrapped data key is recorded');
SELECT test.ok((SELECT kek_version = 2 AND rotated_at IS NOT NULL FROM organisation.key_protection), 'the key-encryption key''s version moves on');
SELECT test.ok((SELECT jsonb_array_length(data_keys) = 1 AND (data_keys -> 0 ->> 'version')::int = 1 AND (data_keys -> 0 ->> 'kek_version')::int = 2
                  FROM organisation.key_material('a0000000-0000-0000-0000-000000000000')), 'the data key keeps its version: no data is re-encrypted');
RESET ROLE;

-- ================================================================ 4. revocation: two people and the key's name typed
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000004902', 'tenant');
SELECT set_config('test.op', organisation.request_key_operation('revoke', 'Contract ends: make our data unreadable', NULL, NULL)::text, true);
RESET ROLE;
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000004901', 'tenant');
SELECT test.ok(organisation.decide_key_operation(current_setting('test.op')::uuid, true, 'Confirmed with the board', 'tenant-a') = 'confirmation_mismatch',
  'a revocation is not approved without the key''s name typed exactly');
SELECT test.ok((SELECT status = 'requested' FROM organisation.key_operations WHERE id = current_setting('test.op')::uuid), 'a wrong confirmation changes nothing');
SELECT test.ok(organisation.decide_key_operation(current_setting('test.op')::uuid, true, 'Confirmed with the board', 'tenant-a-kek') = 'approved',
  'it is approved with the key''s name');
SELECT test.ok(organisation.complete_key_operation(current_setting('test.op')::uuid, true, NULL, NULL, NULL) = 'completed', 'the key service revoked the key');
SELECT test.ok((SELECT status = 'revoked' AND revoked_at IS NOT NULL FROM organisation.key_protection), 'the customer''s key is revoked');
SELECT test.fails($$SELECT organisation.request_key_operation('rotate', 'Rotate a revoked key on purpose', NULL, NULL)$$, '23514', 'a revoked key is not rotated');
RESET ROLE;
-- Not even the database owner's API role can turn it back on without an approved restore.
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000004901', 'tenant');
SELECT test.fails($$UPDATE organisation.key_protection SET status = 'active', revoked_at = NULL$$, '42501', 'a revocation is not undone by writing the table');

-- ================================================================ 5. restore, a failure, an expiry, a cancellation
SELECT set_config('test.op', organisation.request_key_operation('restore', 'The key was restored in our key service', NULL, NULL)::text, true);
RESET ROLE;
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000004902', 'tenant');
SELECT test.ok(organisation.decide_key_operation(current_setting('test.op')::uuid, true, 'The key is back in the HSM', 'tenant-a-kek') = 'approved', 'a restore is approved');
SELECT test.ok(organisation.complete_key_operation(current_setting('test.op')::uuid, false, 'keys.revoked', NULL, NULL) = 'failed',
  'a restore whose key the key service still refuses fails');
SELECT test.ok((SELECT status = 'revoked' FROM organisation.key_protection), 'and the key stays revoked');
SELECT set_config('test.op', organisation.request_key_operation('restore', 'Second attempt after the restore', NULL, NULL)::text, true);
RESET ROLE;
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000004901', 'tenant');
SELECT test.ok(organisation.decide_key_operation(current_setting('test.op')::uuid, true, 'The key unwraps again', 'tenant-a-kek') = 'approved', 'approved again');
SELECT test.ok(organisation.complete_key_operation(current_setting('test.op')::uuid, true, NULL, NULL, NULL) = 'completed', 'restored');
SELECT test.ok((SELECT status = 'active' AND restored_at IS NOT NULL AND revoked_at IS NULL FROM organisation.key_protection), 'the key is active again');
SELECT set_config('test.op', organisation.request_key_operation('rotate', 'A rotation nobody approves in time', NULL, NULL)::text, true);
RESET ROLE;
UPDATE organisation.key_operations SET requested_at = now() - interval '25 hours' WHERE id = current_setting('test.op')::uuid;
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000004902', 'tenant');
SELECT test.ok(organisation.decide_key_operation(current_setting('test.op')::uuid, true, 'Too late to approve this', NULL) = 'expired', 'an approval waits at most 24 hours');
SELECT set_config('test.op', organisation.request_key_operation('rotate', 'A rotation its requester cancels', NULL, NULL)::text, true);
RESET ROLE;
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000004901', 'tenant');
SELECT test.fails($$SELECT organisation.cancel_key_operation(current_setting('test.op')::uuid, 'Not mine to cancel')$$, '42501', 'only the requester cancels');
RESET ROLE;
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000004902', 'tenant');
SELECT test.succeeds($$SELECT organisation.cancel_key_operation(current_setting('test.op')::uuid, 'Changed my mind')$$, 'the requester cancels');
RESET ROLE;

-- ================================================================ 6. every step audited, chain intact
SELECT test.ok((SELECT array_agg(action ORDER BY seq) FROM compliance.audit_events WHERE tenant_id = 'a0000000-0000-0000-0000-000000000000' AND action LIKE 'keys.%')
  = ARRAY['keys.operation.requested', 'keys.operation.self_approval_refused', 'keys.operation.approved', 'keys.operation.completed',
          'keys.operation.requested', 'keys.operation.approved', 'keys.operation.completed',
          'keys.operation.requested', 'keys.operation.confirmation_mismatch', 'keys.operation.approved', 'keys.operation.completed',
          'keys.operation.requested', 'keys.operation.approved', 'keys.operation.failed',
          'keys.operation.requested', 'keys.operation.approved', 'keys.operation.completed',
          'keys.operation.requested', 'keys.operation.expired', 'keys.operation.requested', 'keys.operation.cancelled'],
  'every step of every key operation is in the customer''s audit chain, refusals included');
SELECT test.ok((SELECT count(*) FROM compliance.audit_events WHERE action LIKE 'keys.%' AND outcome = 'denied') = 2, 'refusals are recorded as denied');
SELECT test.ok((SELECT bool_and(actor_type = 'user' AND actor_id IS NOT NULL AND details ? 'key_name') FROM compliance.audit_events WHERE action LIKE 'keys.%'),
  'each names the person and the key');
SELECT test.ok(compliance.verify_audit_chain('a0000000-0000-0000-0000-000000000000') IS NULL, 'and the chain verifies');
SELECT test.fails($$DELETE FROM organisation.key_operations$$, '42501', 'key operations are never deleted');
SELECT test.fails($$DELETE FROM organisation.tenant_data_keys$$, '42501', 'nor data keys');

ROLLBACK;
