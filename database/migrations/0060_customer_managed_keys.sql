-- THYRON database migration 0060: customer-managed encryption keys per
-- tenant ("bring your own key"; milestone M22, workstream B, D-45; premium
-- upgrade review item 204; specifications 08 §8.2, 20 NFR-SE-13, 21
-- THR-090 and THR-091, 22 §7).
--
--   * organisation.key_protection: one row per customer whose sensitive
--     stores are protected by its own key-encryption key (KEK), held in a key
--     service the deployment names (an HSM or KMS behind the key-service
--     interface of the API: Vault Transit first, a simulator for tests, no
--     cloud vendor by default). Status: active or revoked. No row: off.
--   * organisation.tenant_data_keys: the customer's data keys, each wrapped
--     (encrypted) by the KEK. Only the wrapped form is stored; it is useless
--     without the key service. A rotation of the KEK re-wraps these rows and
--     never re-encrypts the data. No staff role and no customer role reads
--     them; the API's key ring reads them through organisation.key_material.
--   * organisation.key_operations: every change (enable, rotate, revoke,
--     restore) is requested by a tenant owner and approved by a second
--     person (another tenant owner or the compliance officer, never the
--     requester) within 24 hours; revoke and restore also need the key's name
--     typed as confirmation. Every step (request, approval, refusal, a wrong
--     confirmation, cancellation, completion, failure) is written to the
--     customer's audit chain by the functions below, in the same transaction.
--   * The switch (owner decision D-45: which key services each country
--     accepts is open): OFF unless the tenant's national environment sets
--     configuration.feature_switches.customer_managed_keys to true, and then
--     only for a customer that enables it through the two-person procedure.
--     The deployment must also name a key service (KEY_SERVICE in the API).
--
-- Revocation makes the protected stores unreadable to everyone, THYRON staff
-- included: the key service no longer unwraps the data keys. It is reversed
-- only by restoring the key in the key service (the customer keeps the key's
-- backup; THYRON never holds it) and an approved restore. Metadata the
-- platform needs to run (identifiers, timestamps, hashes, sizes, statuses,
-- the audit chain, billing) stays readable; specification 08 §8.2 lists it.
SET ROLE thyron_owner;

CREATE TABLE organisation.key_protection (
    tenant_id     uuid PRIMARY KEY REFERENCES organisation.tenants(id),
    status        text NOT NULL CHECK (status IN ('active', 'revoked')),
    -- The key service adapter the deployment configured (for example vault_transit); never a default.
    key_service   text NOT NULL CHECK (key_service ~ '^[a-z][a-z0-9_]{1,30}$'),
    -- The KEK's name in the key service: an identifier, never key material.
    key_name      text NOT NULL CHECK (key_name ~ '^[A-Za-z0-9][A-Za-z0-9_.-]{2,127}$'),
    kek_version   integer NOT NULL CHECK (kek_version >= 1),
    enabled_at    timestamptz NOT NULL DEFAULT now(),
    rotated_at    timestamptz,
    revoked_at    timestamptz,
    restored_at   timestamptz,
    updated_at    timestamptz NOT NULL DEFAULT now(),
    CHECK ((status = 'revoked') = (revoked_at IS NOT NULL))
);
ALTER TABLE organisation.key_protection ENABLE ROW LEVEL SECURITY;
ALTER TABLE organisation.key_protection FORCE ROW LEVEL SECURITY;
REVOKE ALL ON organisation.key_protection FROM PUBLIC, thyron_app, thyron_worker;
CREATE POLICY tenant_read ON organisation.key_protection FOR SELECT TO thyron_app, thyron_worker
  USING (tenant_id = security.current_tenant_id());
-- THYRON staff see that a customer protects its data and the key's state, nothing else.
CREATE POLICY staff_read ON organisation.key_protection FOR SELECT TO thyron_platform_admin USING (true);
CREATE POLICY key_functions ON organisation.key_protection FOR ALL TO thyron_owner
  USING (current_setting('thyron.key_ops', true) = 'on') WITH CHECK (current_setting('thyron.key_ops', true) = 'on');
GRANT SELECT ON organisation.key_protection TO thyron_app, thyron_worker;
GRANT SELECT (tenant_id, status, key_service, kek_version, enabled_at, rotated_at, revoked_at, restored_at) ON organisation.key_protection TO thyron_platform_admin;

CREATE TABLE organisation.tenant_data_keys (
    tenant_id     uuid NOT NULL REFERENCES organisation.key_protection(tenant_id),
    version       integer NOT NULL CHECK (version >= 1),
    -- The data key as the key service wrapped it (its own ciphertext format).
    wrapped_key   text NOT NULL CHECK (length(wrapped_key) BETWEEN 16 AND 4096),
    kek_version   integer NOT NULL CHECK (kek_version >= 1),
    created_at    timestamptz NOT NULL DEFAULT now(),
    rewrapped_at  timestamptz,
    PRIMARY KEY (tenant_id, version)
);
ALTER TABLE organisation.tenant_data_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE organisation.tenant_data_keys FORCE ROW LEVEL SECURITY;
REVOKE ALL ON organisation.tenant_data_keys FROM PUBLIC, thyron_app, thyron_worker;
CREATE POLICY key_functions ON organisation.tenant_data_keys FOR ALL TO thyron_owner
  USING (current_setting('thyron.key_ops', true) = 'on') WITH CHECK (current_setting('thyron.key_ops', true) = 'on');
CREATE TRIGGER tenant_data_keys_no_delete BEFORE DELETE ON organisation.tenant_data_keys
  FOR EACH ROW EXECUTE FUNCTION security.forbid_change();

CREATE TABLE organisation.key_operations (
    id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id         uuid NOT NULL REFERENCES organisation.tenants(id),
    operation         text NOT NULL CHECK (operation IN ('enable', 'rotate', 'revoke', 'restore')),
    status            text NOT NULL DEFAULT 'requested'
                        CHECK (status IN ('requested', 'approved', 'refused', 'cancelled', 'expired', 'completed', 'failed')),
    key_service       text NOT NULL CHECK (key_service ~ '^[a-z][a-z0-9_]{1,30}$'),
    key_name          text NOT NULL CHECK (key_name ~ '^[A-Za-z0-9][A-Za-z0-9_.-]{2,127}$'),
    reason            text NOT NULL CHECK (length(btrim(reason)) BETWEEN 10 AND 1000),
    requested_by      uuid NOT NULL REFERENCES identity.users(id),
    requested_at      timestamptz NOT NULL DEFAULT now(),
    decided_by        uuid REFERENCES identity.users(id),
    decided_at        timestamptz,
    decision_reason   text CHECK (decision_reason IS NULL OR length(btrim(decision_reason)) BETWEEN 5 AND 500),
    completed_at      timestamptz,
    failure_code      text CHECK (failure_code IS NULL OR failure_code ~ '^[a-z][a-z0-9_.]{2,80}$'),
    kek_version_after integer,
    -- Two people: the approver is never the requester.
    CHECK (decided_by IS NULL OR decided_by <> requested_by),
    CHECK ((status IN ('requested', 'cancelled', 'expired')) OR decided_at IS NOT NULL),
    CHECK ((status IN ('completed', 'failed')) = (completed_at IS NOT NULL))
);
CREATE INDEX key_operations_tenant ON organisation.key_operations (tenant_id, requested_at DESC);
-- One operation in progress per customer.
CREATE UNIQUE INDEX key_operations_one_open ON organisation.key_operations (tenant_id) WHERE status IN ('requested', 'approved');
ALTER TABLE organisation.key_operations ENABLE ROW LEVEL SECURITY;
ALTER TABLE organisation.key_operations FORCE ROW LEVEL SECURITY;
REVOKE ALL ON organisation.key_operations FROM PUBLIC, thyron_app, thyron_worker;
CREATE POLICY tenant_read ON organisation.key_operations FOR SELECT TO thyron_app, thyron_worker
  USING (tenant_id = security.current_tenant_id());
CREATE POLICY key_functions ON organisation.key_operations FOR ALL TO thyron_owner
  USING (current_setting('thyron.key_ops', true) = 'on') WITH CHECK (current_setting('thyron.key_ops', true) = 'on');
GRANT SELECT ON organisation.key_operations TO thyron_app, thyron_worker;
CREATE TRIGGER key_operations_no_delete BEFORE DELETE ON organisation.key_operations
  FOR EACH ROW EXECUTE FUNCTION security.forbid_change();

-- The audit rows the functions below write, in the customer's own chain.
CREATE POLICY key_ops_audit ON compliance.audit_events FOR INSERT TO thyron_owner
  WITH CHECK (current_setting('thyron.key_ops', true) = 'on' AND tenant_id = security.current_tenant_id() AND action LIKE 'keys.%');

CREATE OR REPLACE FUNCTION organisation.audit_key_operation(o organisation.key_operations, p_action text, p_outcome text, p_details jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  INSERT INTO compliance.audit_events (tenant_id, workspace_id, actor_type, actor_id, action, object_type, object_id, outcome, details,
                                       chain_id, seq, prev_hash, row_hash)
  VALUES (o.tenant_id, NULL, CASE WHEN security.current_actor_id() IS NULL THEN 'service' ELSE 'user' END, security.current_actor_id(),
          p_action, 'key_operation', o.id, p_outcome,
          jsonb_build_object('operation', o.operation, 'status', o.status, 'key_service', o.key_service, 'key_name', o.key_name) || COALESCE(p_details, '{}'),
          '00000000-0000-0000-0000-000000000000', 0, '', '');
END
$$;
REVOKE ALL ON FUNCTION organisation.audit_key_operation(organisation.key_operations, text, text, jsonb) FROM PUBLIC;

-- Is the switch on for this customer's country? (Never on by default.)
CREATE OR REPLACE FUNCTION organisation.key_protection_available(p_tenant uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT national.feature_switch(p_tenant, 'customer_managed_keys')
$$;
REVOKE ALL ON FUNCTION organisation.key_protection_available(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION organisation.key_protection_available(uuid) TO thyron_app, thyron_worker;

-- A tenant owner asks for an operation. Enable names the key service and the
-- key; the others act on the customer's current key.
CREATE OR REPLACE FUNCTION organisation.request_key_operation(p_operation text, p_reason text, p_key_service text, p_key_name text)
RETURNS uuid LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE t uuid := security.current_tenant_id(); actor uuid := security.current_actor_id(); kp record; o organisation.key_operations;
BEGIN
  IF t IS NULL OR actor IS NULL OR NOT identity.actor_is_tenant_owner(t) THEN
    RAISE EXCEPTION 'a tenant owner asks for a key operation' USING ERRCODE = 'insufficient_privilege', HINT = 'keys.not_permitted';
  END IF;
  IF p_operation IS NULL OR p_operation NOT IN ('enable', 'rotate', 'revoke', 'restore') THEN
    RAISE EXCEPTION 'unknown key operation' USING ERRCODE = 'check_violation', HINT = 'keys.operation_invalid';
  END IF;
  PERFORM set_config('thyron.key_ops', 'on', true);
  -- An approval waits at most 24 hours.
  UPDATE organisation.key_operations SET status = 'expired' WHERE tenant_id = t AND status = 'requested' AND requested_at < now() - interval '24 hours';
  SELECT * INTO kp FROM organisation.key_protection WHERE tenant_id = t;
  IF p_operation = 'enable' THEN
    IF NOT national.feature_switch(t, 'customer_managed_keys') THEN
      PERFORM set_config('thyron.key_ops', '', true);
      RAISE EXCEPTION 'customer-managed keys are not switched on for this country' USING ERRCODE = 'insufficient_privilege', HINT = 'keys.switch_off';
    END IF;
    IF kp.tenant_id IS NOT NULL THEN
      PERFORM set_config('thyron.key_ops', '', true);
      RAISE EXCEPTION 'this customer''s data is already protected by its own key' USING ERRCODE = 'check_violation', HINT = 'keys.already_enabled';
    END IF;
  ELSE
    IF kp.tenant_id IS NULL THEN
      PERFORM set_config('thyron.key_ops', '', true);
      RAISE EXCEPTION 'this customer does not use its own key' USING ERRCODE = 'check_violation', HINT = 'keys.not_enabled';
    END IF;
    IF (p_operation IN ('rotate', 'revoke') AND kp.status <> 'active') OR (p_operation = 'restore' AND kp.status <> 'revoked') THEN
      PERFORM set_config('thyron.key_ops', '', true);
      RAISE EXCEPTION 'the key is %, so it cannot be %d', kp.status, p_operation USING ERRCODE = 'check_violation', HINT = 'keys.wrong_state';
    END IF;
    p_key_service := kp.key_service; p_key_name := kp.key_name;
  END IF;
  IF EXISTS (SELECT 1 FROM organisation.key_operations x WHERE x.tenant_id = t AND x.status IN ('requested', 'approved')) THEN
    PERFORM set_config('thyron.key_ops', '', true);
    RAISE EXCEPTION 'another key operation is in progress' USING ERRCODE = 'unique_violation', HINT = 'keys.operation_open';
  END IF;
  INSERT INTO organisation.key_operations (tenant_id, operation, key_service, key_name, reason, requested_by)
  VALUES (t, p_operation, p_key_service, p_key_name, btrim(p_reason), actor) RETURNING * INTO o;
  PERFORM organisation.audit_key_operation(o, 'keys.operation.requested', 'success', jsonb_build_object('reason', o.reason));
  PERFORM set_config('thyron.key_ops', '', true);
  RETURN o.id;
END
$$;

-- The second person decides. Revoke and restore need the key's name typed
-- exactly; a wrong confirmation is recorded (outcome denied) and changes nothing.
CREATE OR REPLACE FUNCTION organisation.decide_key_operation(p_id uuid, p_approve boolean, p_reason text, p_confirmation text)
RETURNS text LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE t uuid := security.current_tenant_id(); actor uuid := security.current_actor_id(); o organisation.key_operations;
BEGIN
  IF t IS NULL OR actor IS NULL OR NOT (identity.actor_is_tenant_owner(t) OR identity.actor_holds_role(t, NULL, ARRAY['compliance_officer'])) THEN
    RAISE EXCEPTION 'a tenant owner or the compliance officer decides key operations' USING ERRCODE = 'insufficient_privilege', HINT = 'keys.not_permitted';
  END IF;
  PERFORM set_config('thyron.key_ops', 'on', true);
  SELECT * INTO o FROM organisation.key_operations WHERE id = p_id AND tenant_id = t FOR UPDATE;
  IF o.id IS NULL THEN
    PERFORM set_config('thyron.key_ops', '', true);
    RAISE EXCEPTION 'no such key operation' USING ERRCODE = 'no_data_found', HINT = 'request.not_found';
  END IF;
  IF o.status = 'requested' AND o.requested_at < now() - interval '24 hours' THEN
    UPDATE organisation.key_operations SET status = 'expired' WHERE id = o.id RETURNING * INTO o;
    PERFORM organisation.audit_key_operation(o, 'keys.operation.expired', 'failure', '{}');
    PERFORM set_config('thyron.key_ops', '', true);
    RETURN 'expired';
  END IF;
  IF o.status <> 'requested' THEN
    PERFORM set_config('thyron.key_ops', '', true);
    RAISE EXCEPTION 'the operation is %', o.status USING ERRCODE = 'check_violation', HINT = 'keys.wrong_state';
  END IF;
  IF o.requested_by = actor THEN
    PERFORM organisation.audit_key_operation(o, 'keys.operation.self_approval_refused', 'denied', '{}');
    PERFORM set_config('thyron.key_ops', '', true);
    RETURN 'same_person';
  END IF;
  IF p_reason IS NULL OR length(btrim(p_reason)) < 5 THEN
    PERFORM set_config('thyron.key_ops', '', true);
    RAISE EXCEPTION 'a decision gives its reason' USING ERRCODE = 'check_violation', HINT = 'keys.reason_required';
  END IF;
  IF p_approve AND o.operation IN ('revoke', 'restore') AND p_confirmation IS DISTINCT FROM o.key_name THEN
    PERFORM organisation.audit_key_operation(o, 'keys.operation.confirmation_mismatch', 'denied', '{}');
    PERFORM set_config('thyron.key_ops', '', true);
    RETURN 'confirmation_mismatch';
  END IF;
  UPDATE organisation.key_operations SET status = CASE WHEN p_approve THEN 'approved' ELSE 'refused' END,
         decided_by = actor, decided_at = now(), decision_reason = btrim(p_reason)
   WHERE id = o.id RETURNING * INTO o;
  PERFORM organisation.audit_key_operation(o, CASE WHEN p_approve THEN 'keys.operation.approved' ELSE 'keys.operation.refused' END, 'success',
                                           jsonb_build_object('reason', o.decision_reason));
  PERFORM set_config('thyron.key_ops', '', true);
  RETURN o.status;
END
$$;

CREATE OR REPLACE FUNCTION organisation.cancel_key_operation(p_id uuid, p_reason text)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE t uuid := security.current_tenant_id(); actor uuid := security.current_actor_id(); o organisation.key_operations;
BEGIN
  PERFORM set_config('thyron.key_ops', 'on', true);
  SELECT * INTO o FROM organisation.key_operations WHERE id = p_id AND tenant_id = t FOR UPDATE;
  IF o.id IS NULL OR o.requested_by IS DISTINCT FROM actor THEN
    PERFORM set_config('thyron.key_ops', '', true);
    RAISE EXCEPTION 'only the requester cancels a key operation' USING ERRCODE = 'insufficient_privilege', HINT = 'keys.not_permitted';
  END IF;
  IF o.status <> 'requested' THEN
    PERFORM set_config('thyron.key_ops', '', true);
    RAISE EXCEPTION 'the operation is %', o.status USING ERRCODE = 'check_violation', HINT = 'keys.wrong_state';
  END IF;
  UPDATE organisation.key_operations SET status = 'cancelled' WHERE id = o.id RETURNING * INTO o;
  PERFORM organisation.audit_key_operation(o, 'keys.operation.cancelled', 'success', jsonb_build_object('reason', btrim(COALESCE(p_reason, ''))));
  PERFORM set_config('thyron.key_ops', '', true);
END
$$;

-- The API records the key service's result for an approved operation and
-- the database applies it: enable stores the first wrapped data key, rotate
-- the re-wrapped keys and the KEK's new version (no data is re-encrypted),
-- revoke and restore change the state. p_data_keys: [{"version", "wrapped_key", "kek_version"}].
CREATE OR REPLACE FUNCTION organisation.complete_key_operation(p_id uuid, p_succeeded boolean, p_failure_code text, p_kek_version integer, p_data_keys jsonb)
RETURNS text LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE t uuid := security.current_tenant_id(); o organisation.key_operations; k jsonb; n integer := 0; have integer;
BEGIN
  -- Only the API's role may execute this function (grants below).
  IF t IS NULL THEN
    RAISE EXCEPTION 'the API completes key operations in the customer''s context' USING ERRCODE = 'insufficient_privilege', HINT = 'keys.not_permitted';
  END IF;
  PERFORM set_config('thyron.key_ops', 'on', true);
  SELECT * INTO o FROM organisation.key_operations WHERE id = p_id AND tenant_id = t FOR UPDATE;
  IF o.id IS NULL OR o.status <> 'approved' THEN
    PERFORM set_config('thyron.key_ops', '', true);
    RAISE EXCEPTION 'only an approved operation is completed' USING ERRCODE = 'check_violation', HINT = 'keys.wrong_state';
  END IF;
  IF NOT p_succeeded THEN
    UPDATE organisation.key_operations SET status = 'failed', completed_at = now(), failure_code = COALESCE(p_failure_code, 'keys.service_failed')
     WHERE id = o.id RETURNING * INTO o;
    PERFORM organisation.audit_key_operation(o, 'keys.operation.failed', 'failure', jsonb_build_object('failure_code', o.failure_code));
    PERFORM set_config('thyron.key_ops', '', true);
    RETURN 'failed';
  END IF;
  IF o.operation = 'enable' THEN
    IF p_kek_version IS NULL OR jsonb_typeof(p_data_keys) <> 'array' OR jsonb_array_length(p_data_keys) <> 1 THEN
      RAISE EXCEPTION 'enable stores one wrapped data key' USING ERRCODE = 'check_violation', HINT = 'keys.data_key_invalid';
    END IF;
    INSERT INTO organisation.key_protection (tenant_id, status, key_service, key_name, kek_version) VALUES (t, 'active', o.key_service, o.key_name, p_kek_version);
    INSERT INTO organisation.tenant_data_keys (tenant_id, version, wrapped_key, kek_version)
    VALUES (t, 1, p_data_keys -> 0 ->> 'wrapped_key', p_kek_version);
  ELSIF o.operation = 'rotate' THEN
    SELECT count(*) INTO have FROM organisation.tenant_data_keys WHERE tenant_id = t;
    IF p_kek_version IS NULL OR jsonb_typeof(p_data_keys) <> 'array' OR jsonb_array_length(p_data_keys) <> have THEN
      RAISE EXCEPTION 'a rotation re-wraps every data key' USING ERRCODE = 'check_violation', HINT = 'keys.data_key_invalid';
    END IF;
    FOR k IN SELECT * FROM jsonb_array_elements(p_data_keys) LOOP
      UPDATE organisation.tenant_data_keys SET wrapped_key = k ->> 'wrapped_key', kek_version = p_kek_version, rewrapped_at = now()
       WHERE tenant_id = t AND version = (k ->> 'version')::integer;
      GET DIAGNOSTICS have = ROW_COUNT; n := n + have;
    END LOOP;
    IF n <> jsonb_array_length(p_data_keys) THEN
      RAISE EXCEPTION 'a re-wrapped key names an unknown version' USING ERRCODE = 'check_violation', HINT = 'keys.data_key_invalid';
    END IF;
    UPDATE organisation.key_protection SET kek_version = p_kek_version, rotated_at = now(), updated_at = now() WHERE tenant_id = t;
  ELSIF o.operation = 'revoke' THEN
    UPDATE organisation.key_protection SET status = 'revoked', revoked_at = now(), updated_at = now() WHERE tenant_id = t;
  ELSIF o.operation = 'restore' THEN
    UPDATE organisation.key_protection SET status = 'active', revoked_at = NULL, restored_at = now(), updated_at = now() WHERE tenant_id = t;
  END IF;
  UPDATE organisation.key_operations SET status = 'completed', completed_at = now(), kek_version_after = p_kek_version WHERE id = o.id RETURNING * INTO o;
  PERFORM organisation.audit_key_operation(o, 'keys.operation.completed', 'success',
    jsonb_build_object('kek_version', p_kek_version, 'data_keys', COALESCE(jsonb_array_length(p_data_keys), 0)));
  PERFORM set_config('thyron.key_ops', '', true);
  RETURN 'completed';
END
$$;

-- What the API's key ring needs for one customer: the state, the key and the
-- wrapped data keys (never the unwrapped ones: the database never sees them).
CREATE OR REPLACE FUNCTION organisation.key_material(p_tenant uuid)
RETURNS TABLE (status text, key_service text, key_name text, kek_version integer, data_keys jsonb)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  PERFORM set_config('thyron.key_ops', 'on', true);
  RETURN QUERY SELECT p.status, p.key_service, p.key_name, p.kek_version,
         COALESCE((SELECT jsonb_agg(jsonb_build_object('version', d.version, 'wrapped_key', d.wrapped_key, 'kek_version', d.kek_version) ORDER BY d.version)
                     FROM organisation.tenant_data_keys d WHERE d.tenant_id = p.tenant_id), '[]')
    FROM organisation.key_protection p WHERE p.tenant_id = p_tenant;
  PERFORM set_config('thyron.key_ops', '', true);
END
$$;

-- For the platform's monitoring and control evidence: counts only.
CREATE OR REPLACE FUNCTION organisation.key_protection_summary()
RETURNS TABLE (status text, tenants bigint, rotated_last_90_days bigint)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  PERFORM set_config('thyron.key_ops', 'on', true);
  RETURN QUERY SELECT p.status, count(*), count(*) FILTER (WHERE p.rotated_at > now() - interval '90 days')
    FROM organisation.key_protection p GROUP BY p.status ORDER BY p.status;
  PERFORM set_config('thyron.key_ops', '', true);
END
$$;

REVOKE ALL ON FUNCTION organisation.request_key_operation(text, text, text, text), organisation.decide_key_operation(uuid, boolean, text, text),
  organisation.cancel_key_operation(uuid, text), organisation.complete_key_operation(uuid, boolean, text, integer, jsonb),
  organisation.key_material(uuid), organisation.key_protection_summary() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION organisation.request_key_operation(text, text, text, text), organisation.decide_key_operation(uuid, boolean, text, text),
  organisation.cancel_key_operation(uuid, text), organisation.complete_key_operation(uuid, boolean, text, integer, jsonb) TO thyron_app;
GRANT EXECUTE ON FUNCTION organisation.key_material(uuid) TO thyron_app, thyron_worker;
GRANT EXECUTE ON FUNCTION organisation.key_protection_summary() TO thyron_platform_admin, thyron_worker;

RESET ROLE;

ALTER TABLE compliance.export_exclusions DISABLE TRIGGER USER;
INSERT INTO compliance.export_exclusions (table_name, column_name, reason) VALUES
  ('organisation.tenant_data_keys', 'wrapped_key', 'A data key wrapped by the customer''s own key; key material, never exported');
ALTER TABLE compliance.export_exclusions ENABLE TRIGGER USER;
