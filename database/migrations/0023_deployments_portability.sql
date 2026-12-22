-- THYRON database migration 0023: deployment registrations and tenant data
-- portability (milestone M10; specification 10 §1–§2, §6; 11 §3, §17;
-- 22 §6, §7, §9; NFR-DRS-01..03, NFR-PO-01..04; C-009, C-010).
--   * deployment registrations kept by THYRON commercial administrators:
--     planned -> provisioning -> active -> decommissioning -> decommissioned,
--     or cancelled before going live; never deleted; their customer,
--     licence, model and mode never change (a new registration does);
--     every change gives its reason and is written to an append-only log by
--     the database, with the values it replaced;
--   * where data is stored, processed, backed up and accessed always
--     recorded, AI processing locations too once an AI module applies; the
--     locations checked against the customer's national configuration
--     (data region, processing and AI regions, cross-border transfers): a
--     location outside it is refused where transfers are prohibited and
--     needs a recorded transfer mechanism where they need safeguards;
--   * the sovereign edition only on a dedicated cloud or a private
--     deployment, with customer-managed keys, no standing vendor access and
--     a contract approved by executive, legal and security (or the board);
--     customer-operated and hybrid deployments never record standing THYRON
--     access; a hybrid deployment lists what its cloud plane holds;
--   * a registration linked to its platform deployment (global.deployments)
--     of the same mode, in a processing location, active when the
--     registration goes live, and dedicated to one customer unless it is the
--     shared cloud; AI tasks of a customer with a live registration run
--     only in its registered AI locations;
--   * data exports requested by the tenant owner, at any time (portability)
--     or bound to an open `exit` compliance case (termination), one at a
--     time, due within 30 days (NFR-PO-03); produced by the worker from one
--     database snapshot through functions that read only the requesting
--     tenant's rows, cover every table holding tenant data and leave out,
--     by design, credential material; delivered only with a manifest whose
--     hash and per-table row counts the database checks; evidence included
--     with its custody log and an `exported` custody event; receipt
--     confirmed by the tenant owner, which starts the 30-day deletion clock
--     of an exit (NFR-PO-04; the deletion itself is not built here).
SET ROLE thyron_owner;

-- ================================================================ deployment registrations
CREATE OR REPLACE FUNCTION commercial.valid_locations(a text[]) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$
  SELECT a IS NOT NULL AND cardinality(a) <= 20 AND array_position(a, NULL) IS NULL
     AND NOT EXISTS (SELECT 1 FROM unnest(a) x WHERE x !~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,62}$')
     AND cardinality(a) = (SELECT count(DISTINCT x) FROM unnest(a) x)
$$;

ALTER TABLE commercial.deployment_registrations
  ADD COLUMN status             text NOT NULL DEFAULT 'planned'
    CHECK (status IN ('planned', 'provisioning', 'active', 'decommissioning', 'decommissioned', 'cancelled')),
  -- THYRON's access to the environment holding customer data: standing, just in time (granted by the customer, logged) or none.
  ADD COLUMN vendor_access      text NOT NULL DEFAULT 'just_in_time' CHECK (vendor_access IN ('standing', 'just_in_time', 'none')),
  -- Hybrid only: what the THYRON cloud plane holds (specification 22 §6).
  ADD COLUMN cloud_plane_data   text[] NOT NULL DEFAULT '{}',
  -- The documented mechanism for a transfer out of the country (specification 22 §6), for example standard contractual clauses.
  ADD COLUMN transfer_mechanism text CHECK (length(transfer_mechanism) BETWEEN 5 AND 500),
  ADD COLUMN registered_by      uuid REFERENCES global.platform_operators(id),
  ADD COLUMN status_changed_at  timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN activated_at       timestamptz,
  ADD COLUMN decommissioned_at  timestamptz,
  ADD COLUMN updated_at         timestamptz NOT NULL DEFAULT now(),
  ADD CONSTRAINT deployment_registrations_locations CHECK (
    commercial.valid_locations(data_storage_locations) AND commercial.valid_locations(processing_locations)
    AND commercial.valid_locations(backup_locations) AND commercial.valid_locations(access_locations)
    AND commercial.valid_locations(ai_processing_locations)),
  ADD CONSTRAINT deployment_registrations_cloud_plane CHECK (cardinality(cloud_plane_data) <= 30 AND array_position(cloud_plane_data, NULL) IS NULL),
  ADD CONSTRAINT deployment_registrations_activated CHECK (status NOT IN ('active', 'decommissioning', 'decommissioned') OR activated_at IS NOT NULL),
  ADD CONSTRAINT deployment_registrations_decommissioned CHECK ((status = 'decommissioned') = (decommissioned_at IS NOT NULL)),
  ADD CONSTRAINT deployment_registrations_id_tenant UNIQUE (id, tenant_id);
CREATE INDEX deployment_registrations_licence ON commercial.deployment_registrations (licence_id, status);
CREATE INDEX deployment_registrations_platform ON commercial.deployment_registrations (global_deployment_id) WHERE global_deployment_id IS NOT NULL;

-- The append-only log of every registration and change, written by the database.
CREATE TABLE commercial.deployment_registration_changes (
    id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    tenant_id        uuid NOT NULL,
    registration_id  uuid NOT NULL,
    change_type      text NOT NULL CHECK (change_type IN ('registered', 'status_changed', 'changed')),
    from_status      text,
    to_status        text NOT NULL,
    changed_fields   text[] NOT NULL DEFAULT '{}',
    previous         jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(previous) = 'object'),
    reason           text NOT NULL CHECK (length(reason) BETWEEN 1 AND 500),
    actor_id         uuid REFERENCES global.platform_operators(id),
    occurred_at      timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (registration_id, tenant_id) REFERENCES commercial.deployment_registrations(id, tenant_id)
);
CREATE INDEX deployment_registration_changes_registration ON commercial.deployment_registration_changes (registration_id, id);
CREATE TRIGGER deployment_registration_changes_append_only BEFORE UPDATE OR DELETE ON commercial.deployment_registration_changes
  FOR EACH ROW EXECUTE FUNCTION security.forbid_change();
ALTER TABLE commercial.deployment_registration_changes ENABLE ROW LEVEL SECURITY;
ALTER TABLE commercial.deployment_registration_changes FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON commercial.deployment_registration_changes FOR SELECT TO thyron_app, thyron_owner, thyron_worker
  USING (tenant_id = security.current_tenant_id());
CREATE POLICY commercial_admin_read ON commercial.deployment_registration_changes FOR SELECT TO thyron_commercial_admin USING (true);
-- Only the log trigger (a definer function of thyron_owner) writes it.
CREATE POLICY log_write ON commercial.deployment_registration_changes FOR INSERT TO thyron_owner
  WITH CHECK (COALESCE(current_setting('thyron.registration_log', true), '') = registration_id::text);

-- The reason a staff change gives (StaffDbService sets app.change_reason).
CREATE OR REPLACE FUNCTION commercial.change_reason() RETURNS text
LANGUAGE sql STABLE AS $$ SELECT NULLIF(btrim(current_setting('app.change_reason', true)), '') $$;

-- True when one of the customer's enabled modules has AI task types (the AI
-- orchestration applies to it, migration 0017).
CREATE OR REPLACE FUNCTION commercial.ai_applies(p_tenant uuid) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM commercial.module_entitlements e
                  WHERE e.tenant_id = p_tenant AND e.enabled
                    AND EXISTS (SELECT 1 FROM global.ai_task_types t WHERE t.module_code = e.module_code))
$$;

CREATE OR REPLACE FUNCTION commercial.check_deployment_registration() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid;
  staff boolean := current_user = 'thyron_commercial_admin';
  lic record; env record; dep record; ent record; t_status text;
  regions text[]; ai_regions text[]; outside text[] := '{}'; cmk_required boolean;
  live boolean;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'deployment registrations are decommissioned, never deleted' USING ERRCODE = 'insufficient_privilege', HINT = 'commercial.immutable';
  END IF;
  -- Only thyron_commercial_admin may write (privileges below). The staff API
  -- always names its actor: a change must come from an active commercial
  -- administrator, and a registration records who registered it.
  IF staff AND TG_OP = 'UPDATE' AND NOT global.actor_is_operator('commercial_admin') THEN
    RAISE EXCEPTION 'only an active THYRON commercial administrator changes deployment registrations' USING ERRCODE = 'insufficient_privilege', HINT = 'commercial.not_permitted';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF staff THEN NEW.registered_by := CASE WHEN global.actor_is_operator('commercial_admin') THEN actor END; END IF;
    NEW.status := 'planned'; NEW.registered_at := now(); NEW.status_changed_at := now(); NEW.updated_at := now();
    NEW.activated_at := NULL; NEW.decommissioned_at := NULL;
    SELECT status INTO t_status FROM organisation.tenants WHERE id = NEW.tenant_id;
    IF t_status = 'terminated' THEN
      RAISE EXCEPTION 'the customer is terminated' USING ERRCODE = 'check_violation', HINT = 'commercial.customer_terminated';
    END IF;
  ELSE
    IF NEW.tenant_id <> OLD.tenant_id OR NEW.licence_id <> OLD.licence_id OR NEW.deployment_model <> OLD.deployment_model
       OR NEW.technical_mode <> OLD.technical_mode OR NEW.registered_at <> OLD.registered_at
       OR NEW.registered_by IS DISTINCT FROM OLD.registered_by THEN
      RAISE EXCEPTION 'a registration''s customer, licence, deployment model and technical mode never change; register a new deployment'
        USING ERRCODE = 'check_violation', HINT = 'commercial.registration_immutable';
    END IF;
    IF OLD.status IN ('decommissioned', 'cancelled') THEN
      RAISE EXCEPTION 'a % registration is final', OLD.status USING ERRCODE = 'check_violation', HINT = 'commercial.registration_final';
    END IF;
    IF staff AND COALESCE(length(commercial.change_reason()), 0) < 5 THEN
      RAISE EXCEPTION 'every change to a deployment registration gives its reason' USING ERRCODE = 'check_violation', HINT = 'commercial.reason_required';
    END IF;
    IF NEW.status <> OLD.status THEN
      IF NOT ((OLD.status = 'planned'         AND NEW.status IN ('provisioning', 'cancelled'))
           OR (OLD.status = 'provisioning'    AND NEW.status IN ('active', 'cancelled'))
           OR (OLD.status = 'active'          AND NEW.status = 'decommissioning')
           OR (OLD.status = 'decommissioning' AND NEW.status = 'decommissioned')) THEN
        RAISE EXCEPTION 'a registration goes from planned to provisioning to active, then decommissioning and decommissioned; it may be cancelled before it goes live'
          USING ERRCODE = 'check_violation', HINT = 'commercial.invalid_transition';
      END IF;
      NEW.status_changed_at := now();
      IF NEW.status = 'active' THEN NEW.activated_at := now(); ELSE NEW.activated_at := OLD.activated_at; END IF;
      IF NEW.status = 'decommissioned' THEN NEW.decommissioned_at := now(); END IF;
    ELSE
      NEW.status_changed_at := OLD.status_changed_at; NEW.activated_at := OLD.activated_at; NEW.decommissioned_at := OLD.decommissioned_at;
    END IF;
    IF OLD.status = 'decommissioning' AND ROW(NEW.global_deployment_id, NEW.data_storage_locations, NEW.processing_locations, NEW.backup_locations,
         NEW.access_locations, NEW.ai_processing_locations, NEW.customer_managed_keys, NEW.vendor_access, NEW.cloud_plane_data, NEW.transfer_mechanism)
       IS DISTINCT FROM ROW(OLD.global_deployment_id, OLD.data_storage_locations, OLD.processing_locations, OLD.backup_locations,
         OLD.access_locations, OLD.ai_processing_locations, OLD.customer_managed_keys, OLD.vendor_access, OLD.cloud_plane_data, OLD.transfer_mechanism) THEN
      RAISE EXCEPTION 'a registration being decommissioned only moves to decommissioned' USING ERRCODE = 'check_violation', HINT = 'commercial.registration_final';
    END IF;
    NEW.updated_at := now();
  END IF;

  IF NOT (commercial.valid_locations(NEW.data_storage_locations) AND commercial.valid_locations(NEW.processing_locations)
          AND commercial.valid_locations(NEW.backup_locations) AND commercial.valid_locations(NEW.access_locations)
          AND commercial.valid_locations(NEW.ai_processing_locations))
     OR cardinality(NEW.data_storage_locations) = 0 OR cardinality(NEW.processing_locations) = 0
     OR cardinality(NEW.backup_locations) = 0 OR cardinality(NEW.access_locations) = 0 THEN
    RAISE EXCEPTION 'storage, processing, backup and access locations are each one or more distinct region codes'
      USING ERRCODE = 'check_violation', HINT = 'commercial.locations_invalid';
  END IF;

  -- Ending a registration is never blocked by the rules for running one.
  IF NEW.status NOT IN ('planned', 'provisioning', 'active') THEN
    RETURN NEW;
  END IF;
  live := NEW.status = 'active';

  SELECT l.status, l.edition, l.term_end, c.approval_authority INTO lic
    FROM commercial.licences l JOIN commercial.contracts c ON c.id = l.contract_id WHERE l.id = NEW.licence_id AND l.tenant_id = NEW.tenant_id;
  IF lic.status IS NULL OR lic.status NOT IN ('pending', 'active') OR (live AND (lic.status <> 'active' OR (lic.term_end IS NOT NULL AND lic.term_end <= current_date))) THEN
    RAISE EXCEPTION 'a deployment is registered under a pending or active licence, and goes live only under an active one'
      USING ERRCODE = 'check_violation', HINT = 'commercial.licence_not_active';
  END IF;
  SELECT deployment_model, environments INTO ent FROM commercial.licence_entitlements WHERE licence_id = NEW.licence_id;
  IF ent.deployment_model IS NOT NULL AND ent.deployment_model <> NEW.deployment_model THEN
    RAISE EXCEPTION 'the licence is for % deployment', replace(ent.deployment_model, '_', '-')
      USING ERRCODE = 'check_violation', HINT = 'commercial.deployment_model_mismatch';
  END IF;
  IF TG_OP = 'INSERT' AND ent.environments IS NOT NULL AND (
       SELECT count(*) FROM commercial.deployment_registrations r
        WHERE r.licence_id = NEW.licence_id AND r.status IN ('planned', 'provisioning', 'active', 'decommissioning')) >= ent.environments THEN
    RAISE EXCEPTION 'the licence covers % environment(s), all registered', ent.environments USING ERRCODE = 'check_violation', HINT = 'commercial.environment_limit';
  END IF;

  -- Sovereign edition (specification 10 §1, §6; 11 §16; 22 §7).
  IF lic.edition = 'sovereign' THEN
    IF NEW.technical_mode NOT IN ('dedicated_cloud', 'private') THEN
      RAISE EXCEPTION 'the sovereign edition runs on a dedicated cloud or a private deployment' USING ERRCODE = 'check_violation', HINT = 'commercial.sovereign_mode_invalid';
    END IF;
    IF lic.approval_authority NOT IN ('executive_legal_security', 'board') THEN
      RAISE EXCEPTION 'a sovereign deployment needs a contract approved by executive, legal and security (or the board)'
        USING ERRCODE = 'check_violation', HINT = 'commercial.sovereign_approval_required';
    END IF;
  END IF;

  SELECT e.data_region, e.processing_regions, e.ai_processing_regions, e.cross_border_transfers, e.security_requirements INTO env
    FROM organisation.tenants t JOIN national.environments e ON e.id = t.national_environment_id WHERE t.id = NEW.tenant_id;

  -- Keys (specification 22 §7): the shared cloud uses THYRON's KMS; sovereign and countries that require it use customer-managed keys.
  cmk_required := lic.edition = 'sovereign' OR COALESCE((env.security_requirements ->> 'customer_managed_keys')::boolean, false);
  IF cmk_required AND NOT NEW.customer_managed_keys THEN
    RAISE EXCEPTION 'this deployment must use customer-managed keys' USING ERRCODE = 'check_violation', HINT = 'commercial.customer_managed_keys_required';
  END IF;
  IF NEW.customer_managed_keys AND NEW.technical_mode = 'shared_cloud' THEN
    RAISE EXCEPTION 'the shared cloud uses THYRON''s key management; customer-managed keys need a dedicated, hybrid or private deployment'
      USING ERRCODE = 'check_violation', HINT = 'commercial.customer_keys_unavailable';
  END IF;

  -- Operational control (specification 10 §2, §6.3): where customer data is in the customer's environment, THYRON has no standing access.
  IF NEW.vendor_access = 'standing' AND (NEW.deployment_model IN ('customer_operated', 'hybrid') OR lic.edition = 'sovereign') THEN
    RAISE EXCEPTION 'THYRON has no standing access to a customer-operated, hybrid or sovereign deployment; support access is just in time, granted by the customer'
      USING ERRCODE = 'check_violation', HINT = 'commercial.standing_access_forbidden';
  END IF;
  IF (NEW.deployment_model = 'hybrid') <> (cardinality(NEW.cloud_plane_data) > 0)
     OR EXISTS (SELECT 1 FROM unnest(NEW.cloud_plane_data) x WHERE x !~ '^[a-z][a-z0-9_]{1,63}$') THEN
    RAISE EXCEPTION 'a hybrid deployment lists the data its cloud plane holds; other deployments list none'
      USING ERRCODE = 'check_violation', HINT = 'commercial.cloud_plane_data_invalid';
  END IF;

  -- Residency against the national configuration (specification 22 §6; NFR-DRS-01..03).
  regions := array_remove(ARRAY[env.data_region] || COALESCE(env.processing_regions, '{}'), NULL);
  IF cardinality(regions) > 0 THEN
    outside := ARRAY(SELECT DISTINCT x FROM unnest(NEW.data_storage_locations || NEW.processing_locations || NEW.backup_locations) x
                      WHERE NOT (x = ANY (regions)) ORDER BY 1);
  END IF;
  ai_regions := COALESCE(env.ai_processing_regions, '{}');
  IF cardinality(ai_regions) > 0 THEN
    outside := outside || ARRAY(SELECT DISTINCT x FROM unnest(NEW.ai_processing_locations) x WHERE NOT (x = ANY (ai_regions)) ORDER BY 1);
  END IF;
  IF cardinality(outside) > 0 THEN
    IF env.cross_border_transfers = 'prohibited' THEN
      RAISE EXCEPTION 'the customer''s country does not allow data outside its regions: %', array_to_string(outside, ', ')
        USING ERRCODE = 'check_violation', HINT = 'commercial.residency_violation';
    ELSIF env.cross_border_transfers = 'with_safeguards' AND NEW.transfer_mechanism IS NULL THEN
      RAISE EXCEPTION 'locations outside the country''s regions (%) need a documented transfer mechanism', array_to_string(outside, ', ')
        USING ERRCODE = 'check_violation', HINT = 'commercial.transfer_mechanism_required';
    END IF;
  END IF;

  -- The platform deployment it runs on.
  IF NEW.global_deployment_id IS NOT NULL THEN
    SELECT id, deployment_mode, region, status INTO dep FROM global.deployments WHERE id = NEW.global_deployment_id;
    IF dep.deployment_mode IS DISTINCT FROM NEW.technical_mode OR NOT (dep.region = ANY (NEW.processing_locations)) THEN
      RAISE EXCEPTION 'the platform deployment must have the same mode and run in one of the processing locations'
        USING ERRCODE = 'check_violation', HINT = 'commercial.deployment_mismatch';
    END IF;
    IF dep.status = 'retired' AND (TG_OP = 'INSERT' OR NEW.global_deployment_id IS DISTINCT FROM OLD.global_deployment_id OR NEW.status <> OLD.status) THEN
      RAISE EXCEPTION 'the platform deployment is retired' USING ERRCODE = 'check_violation', HINT = 'commercial.deployment_retired';
    END IF;
    IF NEW.technical_mode <> 'shared_cloud' AND EXISTS (
         SELECT 1 FROM commercial.deployment_registrations r WHERE r.global_deployment_id = NEW.global_deployment_id AND r.tenant_id <> NEW.tenant_id
            AND r.status IN ('planned', 'provisioning', 'active', 'decommissioning')) THEN
      RAISE EXCEPTION 'a dedicated, private or hybrid platform deployment serves one customer' USING ERRCODE = 'check_violation', HINT = 'commercial.deployment_not_dedicated';
    END IF;
  END IF;

  IF live THEN
    IF NEW.global_deployment_id IS NULL THEN
      RAISE EXCEPTION 'a registration goes live on a registered platform deployment' USING ERRCODE = 'check_violation', HINT = 'commercial.deployment_link_required';
    END IF;
    IF (TG_OP = 'INSERT' OR OLD.status <> 'active' OR NEW.global_deployment_id IS DISTINCT FROM OLD.global_deployment_id) AND dep.status IS DISTINCT FROM 'active' THEN
      RAISE EXCEPTION 'the platform deployment is not active' USING ERRCODE = 'check_violation', HINT = 'commercial.deployment_not_active';
    END IF;
    IF cardinality(NEW.ai_processing_locations) = 0 AND commercial.ai_applies(NEW.tenant_id) THEN
      RAISE EXCEPTION 'the customer uses AI modules: record where AI processing happens' USING ERRCODE = 'check_violation', HINT = 'commercial.ai_locations_required';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER deployment_registrations_rules BEFORE INSERT OR UPDATE OR DELETE ON commercial.deployment_registrations
  FOR EACH ROW EXECUTE FUNCTION commercial.check_deployment_registration();

-- The database writes the log of every registration and change.
CREATE OR REPLACE FUNCTION commercial.log_deployment_registration() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid;
  why text := COALESCE(left(commercial.change_reason(), 500), 'recorded by the platform');
  fields text[] := '{}'; prev jsonb := '{}'; o jsonb; n jsonb; k text;
BEGIN
  IF actor IS NOT NULL AND NOT EXISTS (SELECT 1 FROM global.platform_operators WHERE id = actor) THEN actor := NULL; END IF;
  PERFORM set_config('thyron.registration_log', NEW.id::text, true);
  IF TG_OP = 'INSERT' THEN
    INSERT INTO commercial.deployment_registration_changes (tenant_id, registration_id, change_type, to_status, reason, actor_id)
    VALUES (NEW.tenant_id, NEW.id, 'registered', NEW.status, why, actor);
  ELSE
    o := to_jsonb(OLD); n := to_jsonb(NEW);
    FOREACH k IN ARRAY ARRAY['global_deployment_id', 'data_storage_locations', 'processing_locations', 'backup_locations', 'access_locations',
                             'ai_processing_locations', 'customer_managed_keys', 'vendor_access', 'cloud_plane_data', 'transfer_mechanism'] LOOP
      IF o -> k IS DISTINCT FROM n -> k THEN fields := fields || k; prev := prev || jsonb_build_object(k, o -> k); END IF;
    END LOOP;
    IF NEW.status <> OLD.status OR cardinality(fields) > 0 THEN
      INSERT INTO commercial.deployment_registration_changes (tenant_id, registration_id, change_type, from_status, to_status, changed_fields, previous, reason, actor_id)
      VALUES (NEW.tenant_id, NEW.id, CASE WHEN NEW.status <> OLD.status THEN 'status_changed' ELSE 'changed' END, OLD.status, NEW.status, fields, prev, why, actor);
    END IF;
  END IF;
  PERFORM set_config('thyron.registration_log', '', true);
  RETURN NULL;
END
$$;
CREATE TRIGGER deployment_registrations_log AFTER INSERT OR UPDATE ON commercial.deployment_registrations
  FOR EACH ROW EXECUTE FUNCTION commercial.log_deployment_registration();

-- An AI module is enabled only where the live registration says where AI runs.
CREATE OR REPLACE FUNCTION commercial.check_entitlement_ai_location() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.enabled AND (TG_OP = 'INSERT' OR NOT OLD.enabled)
     AND EXISTS (SELECT 1 FROM global.ai_task_types t WHERE t.module_code = NEW.module_code)
     AND EXISTS (SELECT 1 FROM commercial.deployment_registrations r WHERE r.tenant_id = NEW.tenant_id AND r.status = 'active'
                    AND cardinality(r.ai_processing_locations) = 0) THEN
    RAISE EXCEPTION 'module % uses AI: record the AI processing locations on the customer''s live deployment registration first', NEW.module_code
      USING ERRCODE = 'check_violation', HINT = 'commercial.ai_locations_required';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER module_entitlements_ai_location BEFORE INSERT OR UPDATE ON commercial.module_entitlements
  FOR EACH ROW EXECUTE FUNCTION commercial.check_entitlement_ai_location();

-- The AI locations of the customer's live registrations, or NULL when it has
-- none (then the national AI regions alone apply, migration 0017).
CREATE OR REPLACE FUNCTION commercial.registered_ai_regions(p_tenant uuid) RETURNS text[]
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE r text[]; was_tenant text := current_setting('app.tenant_id', true); was_scope text := current_setting('app.scope', true);
BEGIN
  PERFORM set_config('app.tenant_id', p_tenant::text, true), set_config('app.scope', 'tenant', true);
  SELECT CASE WHEN count(*) = 0 THEN NULL ELSE COALESCE(array_agg(DISTINCT x) FILTER (WHERE x IS NOT NULL), '{}') END INTO r
    FROM commercial.deployment_registrations d LEFT JOIN LATERAL unnest(d.ai_processing_locations) x ON true
   WHERE d.tenant_id = p_tenant AND d.status = 'active';
  PERFORM set_config('app.tenant_id', COALESCE(was_tenant, ''), true), set_config('app.scope', COALESCE(was_scope, ''), true);
  RETURN r;
END
$$;
REVOKE ALL ON FUNCTION commercial.registered_ai_regions(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION commercial.registered_ai_regions(uuid) TO thyron_app, thyron_worker, thyron_owner;

-- NFR-DRS-03: an AI task of a customer with a live registration runs only in a registered AI location.
CREATE OR REPLACE FUNCTION ai.check_registered_region() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE allowed text[];
BEGIN
  IF NEW.model_region IS NOT NULL AND NEW.model_region IS DISTINCT FROM OLD.model_region THEN
    allowed := commercial.registered_ai_regions(NEW.tenant_id);
    IF allowed IS NOT NULL AND NOT (NEW.model_region = ANY (allowed)) THEN
      RAISE EXCEPTION 'the model must run in an AI processing location of the customer''s deployment registration'
        USING ERRCODE = 'check_violation', HINT = 'ai.region_not_registered';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER tasks_registered_region BEFORE UPDATE ON ai.tasks
  FOR EACH ROW EXECUTE FUNCTION ai.check_registered_region();

-- Privileges: commercial administrators write only the columns they own,
-- and read the national residency settings, the platform deployments and
-- the AI task catalogue the rules need. Customers read their registrations
-- and the log; nobody else writes either.
REVOKE INSERT, UPDATE ON commercial.deployment_registrations FROM thyron_commercial_admin, thyron_worker, thyron_app;
GRANT INSERT (tenant_id, licence_id, deployment_model, technical_mode, global_deployment_id, data_storage_locations, processing_locations,
              backup_locations, access_locations, ai_processing_locations, customer_managed_keys, vendor_access, cloud_plane_data, transfer_mechanism)
  ON commercial.deployment_registrations TO thyron_commercial_admin;
GRANT UPDATE (status, global_deployment_id, data_storage_locations, processing_locations, backup_locations, access_locations,
              ai_processing_locations, customer_managed_keys, vendor_access, cloud_plane_data, transfer_mechanism)
  ON commercial.deployment_registrations TO thyron_commercial_admin;
GRANT SELECT ON commercial.deployment_registration_changes TO thyron_app, thyron_commercial_admin;
GRANT SELECT (id, code, deployment_mode, region, status) ON global.deployments TO thyron_commercial_admin;
GRANT SELECT (code, module_code) ON global.ai_task_types TO thyron_commercial_admin;
GRANT SELECT (data_region, processing_regions, ai_processing_regions, cross_border_transfers, security_requirements)
  ON national.environments TO thyron_commercial_admin;

-- ================================================================ data export (portability and exit)
ALTER TABLE commercial.data_export_requests
  ADD COLUMN exit_case_id    uuid,
  ADD COLUMN idempotency_key text CHECK (idempotency_key ~ '^[A-Za-z0-9._:-]{8,128}$'),
  ADD COLUMN due_at          timestamptz,
  ADD COLUMN started_at      timestamptz,
  ADD COLUMN failed_at       timestamptz,
  ADD COLUMN failure_reason  text CHECK (length(failure_reason) BETWEEN 1 AND 1000),
  ADD COLUMN manifest        jsonb CHECK (manifest IS NULL OR jsonb_typeof(manifest) = 'object'),
  ADD COLUMN manifest_ref    text CHECK (manifest_ref ~ '^worm://[a-z]+/[0-9a-f-]{36}/[0-9a-f]{64}$'),
  ADD COLUMN table_count     integer CHECK (table_count >= 0),
  ADD COLUMN file_count      integer CHECK (file_count >= 0),
  ADD COLUMN row_count       bigint CHECK (row_count >= 0),
  ADD COLUMN total_bytes     bigint CHECK (total_bytes >= 0),
  ADD COLUMN confirmed_at    timestamptz,
  ADD COLUMN confirmed_by    uuid REFERENCES identity.users(id),
  ADD COLUMN deletion_due_at timestamptz,
  ADD CONSTRAINT data_export_requests_requester FOREIGN KEY (requested_by) REFERENCES identity.users(id),
  ADD CONSTRAINT data_export_requests_exit_case FOREIGN KEY (exit_case_id, tenant_id) REFERENCES compliance.compliance_cases(id, tenant_id),
  ADD CONSTRAINT data_export_requests_exit CHECK (termination_related = (exit_case_id IS NOT NULL)),
  ADD CONSTRAINT data_export_requests_failed CHECK ((status = 'failed') = (failed_at IS NOT NULL AND failure_reason IS NOT NULL)),
  ADD CONSTRAINT data_export_requests_delivered CHECK (status <> 'delivered' OR (manifest IS NOT NULL AND manifest_ref IS NOT NULL AND table_count IS NOT NULL)),
  ADD CONSTRAINT data_export_requests_confirmed CHECK ((confirmed_at IS NULL) = (confirmed_by IS NULL) AND (confirmed_at IS NULL OR status = 'delivered')),
  ADD CONSTRAINT data_export_requests_deletion CHECK (deletion_due_at IS NULL OR (termination_related AND confirmed_at IS NOT NULL)),
  ADD CONSTRAINT data_export_requests_id_tenant UNIQUE (id, tenant_id);
CREATE UNIQUE INDEX data_export_requests_idempotency ON commercial.data_export_requests (tenant_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE UNIQUE INDEX data_export_requests_one_open ON commercial.data_export_requests (tenant_id) WHERE status IN ('requested', 'in_progress');

CREATE OR REPLACE FUNCTION compliance.check_data_export() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid; app boolean := current_user = 'thyron_app'; k record;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'data exports are never deleted' USING ERRCODE = 'insufficient_privilege', HINT = 'compliance.immutable';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF app THEN
      IF actor IS NULL OR NOT identity.actor_is_tenant_owner(NEW.tenant_id) THEN
        RAISE EXCEPTION 'only the customer''s owner requests a data export' USING ERRCODE = 'insufficient_privilege', HINT = 'compliance.not_permitted';
      END IF;
      NEW.requested_by := actor;
    END IF;
    IF NEW.scope <> 'full' THEN
      RAISE EXCEPTION 'an export covers all of the customer''s data (scope full)' USING ERRCODE = 'check_violation', HINT = 'compliance.export_scope_invalid';
    END IF;
    IF NEW.format <> 'jsonl+files' THEN
      RAISE EXCEPTION 'exports are produced as JSON Lines with the original files (jsonl+files)' USING ERRCODE = 'check_violation', HINT = 'compliance.export_format_unsupported';
    END IF;
    IF NEW.termination_related THEN
      SELECT case_type, status INTO k FROM compliance.compliance_cases WHERE id = NEW.exit_case_id AND tenant_id = NEW.tenant_id;
      IF k.case_type IS DISTINCT FROM 'exit' OR k.status = 'closed' THEN
        RAISE EXCEPTION 'an export on termination names the customer''s open exit compliance case' USING ERRCODE = 'check_violation', HINT = 'compliance.exit_case_invalid';
      END IF;
    ELSIF NEW.exit_case_id IS NOT NULL THEN
      RAISE EXCEPTION 'only an export on termination names an exit case' USING ERRCODE = 'check_violation', HINT = 'compliance.exit_case_invalid';
    END IF;
    IF EXISTS (SELECT 1 FROM commercial.data_export_requests x WHERE x.tenant_id = NEW.tenant_id AND x.status IN ('requested', 'in_progress')) THEN
      RAISE EXCEPTION 'an export is already being produced' USING ERRCODE = 'check_violation', HINT = 'compliance.export_in_progress';
    END IF;
    NEW.status := 'requested'; NEW.requested_at := now(); NEW.due_at := now() + interval '30 days';
    NEW.started_at := NULL; NEW.delivered_at := NULL; NEW.failed_at := NULL; NEW.failure_reason := NULL; NEW.manifest := NULL; NEW.manifest_ref := NULL;
    NEW.manifest_sha256 := NULL; NEW.table_count := NULL; NEW.file_count := NULL; NEW.row_count := NULL; NEW.total_bytes := NULL;
    NEW.confirmed_at := NULL; NEW.confirmed_by := NULL; NEW.deletion_due_at := NULL;
    RETURN NEW;
  END IF;

  IF NEW.tenant_id <> OLD.tenant_id OR NEW.requested_by <> OLD.requested_by OR NEW.termination_related <> OLD.termination_related
     OR NEW.exit_case_id IS DISTINCT FROM OLD.exit_case_id OR NEW.scope <> OLD.scope OR NEW.format <> OLD.format
     OR NEW.requested_at <> OLD.requested_at OR NEW.due_at IS DISTINCT FROM OLD.due_at OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key THEN
    RAISE EXCEPTION 'an export''s request never changes' USING ERRCODE = 'check_violation', HINT = 'compliance.immutable';
  END IF;
  -- The worker's steps (claim, delivery, failure) run in its functions below.
  IF COALESCE(current_setting('thyron.data_export', true), '') = OLD.id::text THEN
    IF NOT ((OLD.status = 'requested' AND NEW.status IN ('in_progress', 'failed')) OR (OLD.status = 'in_progress' AND NEW.status IN ('delivered', 'failed'))) THEN
      RAISE EXCEPTION 'an export goes from requested to in progress to delivered or failed' USING ERRCODE = 'check_violation', HINT = 'compliance.invalid_transition';
    END IF;
    RETURN NEW;
  END IF;
  -- Otherwise only the owner's confirmation of receipt.
  IF ROW(NEW.status, NEW.started_at, NEW.delivered_at, NEW.failed_at, NEW.failure_reason, NEW.manifest, NEW.manifest_ref, NEW.manifest_sha256,
         NEW.table_count, NEW.file_count, NEW.row_count, NEW.total_bytes)
     IS DISTINCT FROM ROW(OLD.status, OLD.started_at, OLD.delivered_at, OLD.failed_at, OLD.failure_reason, OLD.manifest, OLD.manifest_ref, OLD.manifest_sha256,
         OLD.table_count, OLD.file_count, OLD.row_count, OLD.total_bytes) THEN
    RAISE EXCEPTION 'exports are produced only by the export worker' USING ERRCODE = 'insufficient_privilege', HINT = 'compliance.immutable';
  END IF;
  IF app AND (actor IS NULL OR NOT identity.actor_is_tenant_owner(OLD.tenant_id)) THEN
    RAISE EXCEPTION 'only the customer''s owner confirms receipt of an export' USING ERRCODE = 'insufficient_privilege', HINT = 'compliance.not_permitted';
  END IF;
  IF OLD.confirmed_at IS NOT NULL THEN
    RAISE EXCEPTION 'receipt of the export is already confirmed' USING ERRCODE = 'check_violation', HINT = 'compliance.export_confirmed';
  END IF;
  IF OLD.status <> 'delivered' THEN
    RAISE EXCEPTION 'only a delivered export is confirmed' USING ERRCODE = 'check_violation', HINT = 'compliance.export_not_delivered';
  END IF;
  IF NEW.confirmed_at IS NULL THEN
    RETURN NEW;
  END IF;
  NEW.confirmed_at := now(); NEW.confirmed_by := COALESCE(actor, NEW.confirmed_by);
  -- NFR-PO-04: after an exit, live data is deleted within 30 days of the confirmation (outside legal holds and statutory records).
  NEW.deletion_due_at := CASE WHEN OLD.termination_related THEN NEW.confirmed_at + interval '30 days' END;
  RETURN NEW;
END
$$;
CREATE TRIGGER data_export_requests_rules BEFORE INSERT OR UPDATE OR DELETE ON commercial.data_export_requests
  FOR EACH ROW EXECUTE FUNCTION compliance.check_data_export();

-- ---------------------------------------------------------------- what an export covers
-- Every table of a customer schema is exported or excluded here with its
-- reason; whole tables when column_name is NULL. Test 19 checks that no
-- table is forgotten.
CREATE TABLE compliance.export_exclusions (
    table_name  text NOT NULL CHECK (table_name ~ '^[a-z_]+\.[a-z][a-z0-9_]*$'),
    column_name text CHECK (column_name ~ '^[a-z][a-z0-9_]*$'),
    reason      text NOT NULL CHECK (length(reason) BETWEEN 10 AND 500),
    UNIQUE NULLS NOT DISTINCT (table_name, column_name)
);
INSERT INTO compliance.export_exclusions (table_name, column_name, reason) VALUES
  ('accounts.oauth_states', NULL, 'Short-lived platform sign-in state: a hash of the OAuth state and a reference to the PKCE verifier in the credential vault (credential material)'),
  ('accounts.authorisations', 'token_reference', 'Reference to the platform token in the credential vault; tokens never leave the vault'),
  ('identity.invitations', 'token_sha256', 'Hash of a one-time invitation token (credential material)'),
  ('events.outbox', NULL, 'Transport copy of changes for other services; the changes themselves are exported as records and audit events'),
  ('events.processed_events', NULL, 'Consumer bookkeeping of the event relay; no customer data'),
  ('identity.roles', NULL, 'The platform''s role catalogue; not customer data'),
  ('compliance.export_exclusions', NULL, 'This catalogue of exclusions; not customer data');
REVOKE ALL ON compliance.export_exclusions FROM PUBLIC;
GRANT SELECT ON compliance.export_exclusions TO thyron_app, thyron_worker;

-- The schemas holding customer data.
CREATE OR REPLACE FUNCTION compliance.export_schemas() RETURNS text[]
LANGUAGE sql IMMUTABLE AS $$
  SELECT ARRAY['organisation', 'identity', 'agency', 'accounts', 'content', 'ai', 'editorial', 'publishing', 'intelligence',
               'analytics', 'compliance', 'commercial', 'billing', 'events']
$$;

-- The tables an export holds, with the column naming the tenant, the key it
-- is read in order of, and the columns left out.
CREATE OR REPLACE FUNCTION compliance.export_tables()
RETURNS TABLE (table_name text, tenant_column text, key_column text, excluded_columns text[])
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT n.nspname || '.' || c.relname,
         CASE WHEN n.nspname || '.' || c.relname = 'organisation.tenants' THEN 'id'
              WHEN n.nspname || '.' || c.relname = 'identity.users' THEN NULL
              WHEN n.nspname || '.' || c.relname = 'compliance.audit_chain_heads' THEN 'chain_id'
              ELSE 'tenant_id' END,
         (SELECT a.attname::text FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = i.indkey[0]
           WHERE i.indrelid = c.oid AND i.indisprimary),
         COALESCE((SELECT array_agg(x.column_name ORDER BY x.column_name) FROM compliance.export_exclusions x
                    WHERE x.table_name = n.nspname || '.' || c.relname AND x.column_name IS NOT NULL), '{}')
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE c.relkind = 'r' AND n.nspname = ANY (compliance.export_schemas())
     AND (EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped)
          OR n.nspname || '.' || c.relname IN ('organisation.tenants', 'identity.users', 'compliance.audit_chain_heads'))
     AND NOT EXISTS (SELECT 1 FROM compliance.export_exclusions x WHERE x.table_name = n.nspname || '.' || c.relname AND x.column_name IS NULL)
   ORDER BY 1
$$;
REVOKE ALL ON FUNCTION compliance.export_tables() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION compliance.export_tables() TO thyron_worker, thyron_app;

-- The worker's queue: it sees requested and running exports only in a worker session (no tenant context).
CREATE POLICY queue_read ON commercial.data_export_requests FOR SELECT TO thyron_owner
  USING (status IN ('requested', 'in_progress') AND security.worker_session());
CREATE POLICY queue_lock ON commercial.data_export_requests FOR UPDATE TO thyron_owner
  USING (status IN ('requested', 'in_progress') AND security.worker_session()) WITH CHECK (security.worker_session());

-- Takes the oldest requested export and marks it in progress.
CREATE OR REPLACE FUNCTION compliance.next_data_export()
RETURNS TABLE (export_id uuid, tenant_id uuid, requested_by uuid, termination_related boolean, exit_case_id uuid, requested_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE x record;
BEGIN
  IF NOT security.worker_session() THEN
    RAISE EXCEPTION 'exports are taken by the worker, outside any tenant context' USING ERRCODE = 'insufficient_privilege', HINT = 'compliance.not_permitted';
  END IF;
  SELECT r.* INTO x FROM commercial.data_export_requests r WHERE r.status = 'requested' ORDER BY r.requested_at, r.id LIMIT 1 FOR UPDATE SKIP LOCKED;
  IF x.id IS NULL THEN RETURN; END IF;
  PERFORM set_config('thyron.data_export', x.id::text, true);
  UPDATE commercial.data_export_requests r SET status = 'in_progress', started_at = now() WHERE r.id = x.id;
  PERFORM set_config('thyron.data_export', '', true);
  RETURN QUERY SELECT x.id, x.tenant_id, x.requested_by, x.termination_related, x.exit_case_id, x.requested_at;
END
$$;

-- The running export of the worker session, or an error.
CREATE OR REPLACE FUNCTION compliance.running_export(p_export uuid) RETURNS commercial.data_export_requests
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE x commercial.data_export_requests;
BEGIN
  IF NOT security.worker_session() THEN
    RAISE EXCEPTION 'exports are produced by the worker, outside any tenant context' USING ERRCODE = 'insufficient_privilege', HINT = 'compliance.not_permitted';
  END IF;
  SELECT * INTO x FROM commercial.data_export_requests WHERE id = p_export AND status = 'in_progress';
  IF x.id IS NULL THEN
    RAISE EXCEPTION 'no such export in progress' USING ERRCODE = 'check_violation', HINT = 'compliance.export_invalid';
  END IF;
  RETURN x;
END
$$;
REVOKE ALL ON FUNCTION compliance.running_export(uuid) FROM PUBLIC;

-- The SQL that selects one table's rows of a tenant (identifiers quoted, the tenant a parameter).
CREATE OR REPLACE FUNCTION compliance.export_source(p_table text, p_tenant_column text) RETURNS text
LANGUAGE sql IMMUTABLE AS $$
  SELECT format('FROM %s t WHERE ', (SELECT format('%I.%I', split_part(p_table, '.', 1), split_part(p_table, '.', 2))))
      || CASE WHEN p_table = 'identity.users' THEN 't.id IN (SELECT m.user_id FROM identity.memberships m WHERE m.tenant_id = $1)'
              ELSE format('t.%I = $1', p_tenant_column) END
$$;

-- One page of a table of the export's tenant, in key order: each row as JSON
-- text without the excluded columns, and its key. Only the tenant's rows: the
-- query names the tenant, and row-level security is set to it as well.
CREATE OR REPLACE FUNCTION compliance.export_rows(p_export uuid, p_table text, p_after text, p_limit integer)
RETURNS TABLE (row_json text, row_key text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE x commercial.data_export_requests := compliance.running_export(p_export); t record; key_type text;
BEGIN
  SELECT * INTO t FROM compliance.export_tables() e WHERE e.table_name = p_table;
  IF t.table_name IS NULL THEN
    RAISE EXCEPTION 'table % is not part of an export', p_table USING ERRCODE = 'check_violation', HINT = 'compliance.export_invalid';
  END IF;
  SELECT format_type(a.atttypid, a.atttypmod) INTO key_type FROM pg_attribute a
   WHERE a.attrelid = p_table::regclass AND a.attname = t.key_column;
  PERFORM set_config('app.tenant_id', x.tenant_id::text, true), set_config('app.scope', 'tenant', true),
          set_config('app.workspace_id', '', true), set_config('app.actor_id', '', true);
  RETURN QUERY EXECUTE format('SELECT (to_jsonb(t) - $2::text[])::text, t.%1$I::text %2$s AND ($3::text IS NULL OR t.%1$I > $3::%3$s) ORDER BY t.%1$I LIMIT $4',
                              t.key_column, compliance.export_source(p_table, t.tenant_column), key_type)
    USING x.tenant_id, t.excluded_columns, p_after, LEAST(GREATEST(COALESCE(p_limit, 500), 1), 5000);
  PERFORM set_config('app.tenant_id', '', true), set_config('app.scope', '', true);
END
$$;

-- Fails an export with its reason.
CREATE OR REPLACE FUNCTION compliance.fail_data_export(p_export uuid, p_reason text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE x commercial.data_export_requests := compliance.running_export(p_export);
BEGIN
  PERFORM set_config('thyron.data_export', x.id::text, true), set_config('app.tenant_id', x.tenant_id::text, true), set_config('app.scope', 'tenant', true);
  UPDATE commercial.data_export_requests SET status = 'failed', failed_at = now(),
         failure_reason = left(COALESCE(NULLIF(btrim(p_reason), ''), 'unknown failure'), 1000) WHERE id = x.id;
  PERFORM set_config('thyron.data_export', '', true), set_config('app.tenant_id', '', true), set_config('app.scope', '', true);
END
$$;

-- Records the delivery. The manifest is passed as the exact text whose
-- SHA-256 is its hash; the database checks it names this export and tenant,
-- lists every exported table once with the number of rows the tenant has in
-- this transaction's snapshot, and lists only evidence of the tenant with its
-- registered hash. Each evidence item delivered gets an `exported` custody
-- event, after the counts. Returns the manifest hash.
CREATE OR REPLACE FUNCTION compliance.deliver_data_export(p_export uuid, p_manifest text, p_manifest_ref text) RETURNS char(64)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  x commercial.data_export_requests := compliance.running_export(p_export);
  m jsonb; h char(64); t record; entry jsonb; n bigint; rows_total bigint := 0; bytes_total bigint := 0; f jsonb; ev record;
BEGIN
  BEGIN
    m := p_manifest::jsonb;
  EXCEPTION WHEN others THEN
    RAISE EXCEPTION 'the manifest is not JSON' USING ERRCODE = 'check_violation', HINT = 'compliance.export_invalid';
  END;
  h := encode(sha256(convert_to(p_manifest, 'UTF8')), 'hex');
  IF jsonb_typeof(m) <> 'object' OR m ->> 'format' IS DISTINCT FROM 'thyron.data-export/1' OR m ->> 'export_id' IS DISTINCT FROM x.id::text
     OR m ->> 'tenant_id' IS DISTINCT FROM x.tenant_id::text OR jsonb_typeof(m -> 'tables') <> 'array' OR jsonb_typeof(m -> 'files') <> 'array' THEN
    RAISE EXCEPTION 'the manifest does not describe this export' USING ERRCODE = 'check_violation', HINT = 'compliance.export_invalid';
  END IF;
  IF p_manifest_ref IS DISTINCT FROM 'worm://evidence/' || x.tenant_id || '/' || h THEN
    RAISE EXCEPTION 'the manifest is stored write-once under its own hash' USING ERRCODE = 'check_violation', HINT = 'compliance.export_invalid';
  END IF;
  IF jsonb_array_length(m -> 'tables') <> (SELECT count(*) FROM compliance.export_tables()) THEN
    RAISE EXCEPTION 'the manifest does not list every exported table once' USING ERRCODE = 'check_violation', HINT = 'compliance.export_incomplete';
  END IF;
  PERFORM set_config('app.tenant_id', x.tenant_id::text, true), set_config('app.scope', 'tenant', true),
          set_config('app.workspace_id', '', true), set_config('app.actor_id', '', true);
  FOR t IN SELECT * FROM compliance.export_tables() LOOP
    SELECT e INTO entry FROM jsonb_array_elements(m -> 'tables') e WHERE e ->> 'table' = t.table_name;
    EXECUTE 'SELECT count(*) ' || compliance.export_source(t.table_name, t.tenant_column) INTO n USING x.tenant_id;
    IF entry IS NULL OR jsonb_typeof(entry -> 'rows') <> 'number' OR (entry ->> 'rows')::bigint <> n
       OR COALESCE(entry ->> 'sha256', '') !~ '^[0-9a-f]{64}$' OR jsonb_typeof(entry -> 'bytes') <> 'number' THEN
      RAISE EXCEPTION 'the manifest''s entry for % does not match the tenant''s % rows', t.table_name, n
        USING ERRCODE = 'check_violation', HINT = 'compliance.export_incomplete';
    END IF;
    rows_total := rows_total + n; bytes_total := bytes_total + (entry ->> 'bytes')::bigint;
  END LOOP;
  FOR f IN SELECT * FROM jsonb_array_elements(m -> 'files') LOOP
    SELECT e.id, e.sha256 INTO ev FROM intelligence.evidence_items e WHERE e.id::text = f ->> 'evidence_id' AND e.tenant_id = x.tenant_id;
    IF f ->> 'kind' IS DISTINCT FROM 'evidence' OR ev.id IS NULL OR ev.sha256 IS DISTINCT FROM f ->> 'sha256' OR jsonb_typeof(f -> 'bytes') <> 'number' THEN
      RAISE EXCEPTION 'the manifest lists a file that is not evidence of the tenant with its registered hash' USING ERRCODE = 'check_violation', HINT = 'compliance.export_invalid';
    END IF;
    bytes_total := bytes_total + (f ->> 'bytes')::bigint;
  END LOOP;
  -- The copies leave THYRON: each is a custody event of its item (specification 22 §2).
  FOR ev IN SELECT e.id, e.sha256 FROM intelligence.evidence_items e
             WHERE e.tenant_id = x.tenant_id AND e.id::text IN (SELECT f2 ->> 'evidence_id' FROM jsonb_array_elements(m -> 'files') f2) LOOP
    INSERT INTO intelligence.custody_events (tenant_id, workspace_id, evidence_id, action, actor_id, observed_sha256, reason, seq, prev_hash, row_hash)
    SELECT e.tenant_id, e.workspace_id, e.id, 'exported', x.requested_by, e.sha256, 'Data export ' || x.id || CASE WHEN x.termination_related THEN ' on termination' ELSE '' END,
           0, '', '' FROM intelligence.evidence_items e WHERE e.id = ev.id;
  END LOOP;
  -- In the tenant's context: the worker's queue policies cover only exports still to produce.
  PERFORM set_config('thyron.data_export', x.id::text, true);
  UPDATE commercial.data_export_requests SET status = 'delivered', delivered_at = now(), manifest = m, manifest_sha256 = h, manifest_ref = p_manifest_ref,
         table_count = jsonb_array_length(m -> 'tables'), file_count = jsonb_array_length(m -> 'files'), row_count = rows_total, total_bytes = bytes_total
   WHERE id = x.id;
  PERFORM set_config('thyron.data_export', '', true);
  PERFORM set_config('app.tenant_id', '', true), set_config('app.scope', '', true);
  RETURN h;
END
$$;
REVOKE ALL ON FUNCTION compliance.next_data_export(), compliance.export_rows(uuid, text, text, integer), compliance.fail_data_export(uuid, text),
  compliance.deliver_data_export(uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION compliance.next_data_export(), compliance.export_rows(uuid, text, text, integer), compliance.fail_data_export(uuid, text),
  compliance.deliver_data_export(uuid, text, text) TO thyron_worker;

-- Privileges: the tenant owner asks for exports and confirms receipt; the
-- worker changes them only through its functions.
REVOKE INSERT, UPDATE ON commercial.data_export_requests FROM thyron_app, thyron_worker;
GRANT INSERT (id, tenant_id, requested_by, termination_related, exit_case_id, scope, format, idempotency_key) ON commercial.data_export_requests TO thyron_app;
GRANT UPDATE (confirmed_at) ON commercial.data_export_requests TO thyron_app;

RESET ROLE;
