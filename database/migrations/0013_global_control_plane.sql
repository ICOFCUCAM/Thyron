-- THYRON database migration 0013: the global control plane (milestone M2).
--
-- Specification 02 section 1.1: country registry, module registry, connector
-- registry, software versions, deployment registry and global operational
-- monitoring, run by THYRON staff. "Global administrators must not
-- automatically have unrestricted access to customer content or
-- credentials": the staff database role, thyron_platform_admin, can change
-- the global catalogue and read the tenant list, and nothing else. It has no
-- privilege on content, accounts, intelligence, identity or billing tables,
-- and no role it can assume has either.
--
-- Staff sign in through THYRON's own identity provider, not a customer's.
-- They are listed in global.platform_operators, resolved before any context
-- exists by a SECURITY DEFINER function owned by thyron_authn (as 0010).
SET ROLE thyron_owner;

-- ---------------------------------------------------------------- staff
CREATE TABLE global.platform_operators (
    id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    external_identity_id text NOT NULL UNIQUE CHECK (length(external_identity_id) BETWEEN 1 AND 255),
    display_name         text NOT NULL,
    kind                 text NOT NULL DEFAULT 'human' CHECK (kind IN ('human', 'service')),
    role_code            text NOT NULL CHECK (role_code IN ('platform_super_admin', 'platform_operator', 'deployment_reporter')),
    status               text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'revoked')),
    created_at           timestamptz NOT NULL DEFAULT now(),
    -- A service account (a deployment's health reporter) may only report health.
    CHECK (kind = 'human' OR role_code = 'deployment_reporter'),
    CHECK (kind = 'service' OR role_code <> 'deployment_reporter')
);
COMMENT ON TABLE global.platform_operators IS
  'THYRON staff and service accounts of the global control plane. Managed by migrations or the owner; never by customers.';
REVOKE ALL ON global.platform_operators FROM thyron_app, thyron_worker;

GRANT USAGE ON SCHEMA global TO thyron_authn;
GRANT SELECT ON global.platform_operators TO thyron_authn;

CREATE OR REPLACE FUNCTION global.resolve_platform_operator(p_subject text)
RETURNS TABLE (operator_id uuid, display_name text, kind text, role_code text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT o.id, o.display_name, o.kind, o.role_code
    FROM global.platform_operators o
   WHERE o.external_identity_id = p_subject AND o.status = 'active'
$$;
GRANT CREATE ON SCHEMA global TO thyron_authn;
ALTER FUNCTION global.resolve_platform_operator(text) OWNER TO thyron_authn;
REVOKE CREATE ON SCHEMA global FROM thyron_authn;
REVOKE ALL ON FUNCTION global.resolve_platform_operator(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION global.resolve_platform_operator(text) TO thyron_platform_admin;

-- ---------------------------------------------------------------- lifecycle rules
-- Countries: pending -> supported | withdrawn; supported <-> suspended;
-- supported | suspended -> withdrawn (final). A country with a live
-- national environment cannot be withdrawn.
CREATE OR REPLACE FUNCTION global.check_country_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.iso_code IS DISTINCT FROM OLD.iso_code THEN
    RAISE EXCEPTION 'a country''s ISO code cannot change' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status = 'pending'   AND NEW.status IN ('supported', 'withdrawn')) OR
       (OLD.status = 'supported' AND NEW.status IN ('suspended', 'withdrawn')) OR
       (OLD.status = 'suspended' AND NEW.status IN ('supported', 'withdrawn'))) THEN
    RAISE EXCEPTION 'country status cannot change from % to %', OLD.status, NEW.status USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = 'withdrawn' AND EXISTS (
       SELECT 1 FROM national.environments e WHERE e.country_id = NEW.id AND e.status IN ('pending_validation', 'active', 'suspended')) THEN
    RAISE EXCEPTION 'retire the country''s national environments before withdrawing it' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER countries_lifecycle BEFORE UPDATE ON global.countries
  FOR EACH ROW EXECUTE FUNCTION global.check_country_change();

-- Product versions: once released, the version number and release time are fixed.
CREATE OR REPLACE FUNCTION global.check_version_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.released_at IS NOT NULL AND (NEW.version IS DISTINCT FROM OLD.version OR NEW.released_at IS DISTINCT FROM OLD.released_at) THEN
    RAISE EXCEPTION 'a released version cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.end_of_support IS NOT NULL AND NEW.released_at IS NOT NULL AND NEW.end_of_support < NEW.released_at::date THEN
    RAISE EXCEPTION 'end of support precedes the release' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER product_versions_immutable BEFORE INSERT OR UPDATE ON global.product_versions
  FOR EACH ROW EXECUTE FUNCTION global.check_version_change();

-- Deployments: planned -> active | retired; active <-> maintenance;
-- active | maintenance -> retired (final). An active deployment runs a
-- released, supported version.
CREATE OR REPLACE FUNCTION global.check_deployment_change() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE v record;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.code IS DISTINCT FROM OLD.code OR NEW.deployment_mode IS DISTINCT FROM OLD.deployment_mode THEN
      RAISE EXCEPTION 'a deployment''s code and mode cannot change; register a new deployment' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
         (OLD.status = 'planned'     AND NEW.status IN ('active', 'retired')) OR
         (OLD.status = 'active'      AND NEW.status IN ('maintenance', 'retired')) OR
         (OLD.status = 'maintenance' AND NEW.status IN ('active', 'retired'))) THEN
      RAISE EXCEPTION 'deployment status cannot change from % to %', OLD.status, NEW.status USING ERRCODE = 'check_violation';
    END IF;
  ELSIF NEW.status <> 'planned' THEN
    RAISE EXCEPTION 'a deployment is registered as planned' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = 'active' THEN
    SELECT released_at, end_of_support INTO v FROM global.product_versions WHERE id = NEW.product_version_id;
    IF NOT FOUND OR v.released_at IS NULL OR (v.end_of_support IS NOT NULL AND v.end_of_support < current_date) THEN
      RAISE EXCEPTION 'an active deployment must run a released, supported product version' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER deployments_lifecycle BEFORE INSERT OR UPDATE ON global.deployments
  FOR EACH ROW EXECUTE FUNCTION global.check_deployment_change();

-- ---------------------------------------------------------------- monitoring
-- Health reports from each deployment. Operational signals only: the CHECK
-- limits the metrics to numbers under known names, so no customer data can
-- be carried in a report.
CREATE OR REPLACE FUNCTION global.valid_metrics(m jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_typeof(m) = 'object'
     AND NOT EXISTS (
       SELECT 1 FROM jsonb_each(m) kv
        WHERE kv.key NOT IN ('availability_pct', 'p95_latency_ms', 'error_rate_pct', 'queue_depth',
                             'publishing_backlog', 'outbox_lag_seconds', 'cpu_pct', 'memory_pct', 'disk_pct',
                             'active_tenants', 'open_incidents')
           OR jsonb_typeof(kv.value) <> 'number')
$$;

CREATE TABLE global.deployment_heartbeats (
    id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    deployment_id   uuid NOT NULL REFERENCES global.deployments(id),
    reported_at     timestamptz NOT NULL DEFAULT now(),
    reported_by     uuid NOT NULL REFERENCES global.platform_operators(id),
    product_version text NOT NULL CHECK (product_version ~ '^[0-9]+\.[0-9]+\.[0-9]+$'),
    status          text NOT NULL CHECK (status IN ('healthy', 'degraded', 'down')),
    metrics         jsonb NOT NULL DEFAULT '{}' CHECK (global.valid_metrics(metrics))
);
CREATE INDEX deployment_heartbeats_latest ON global.deployment_heartbeats (deployment_id, reported_at DESC);
CREATE TRIGGER deployment_heartbeats_append_only BEFORE UPDATE OR DELETE ON global.deployment_heartbeats
  FOR EACH ROW EXECUTE FUNCTION security.forbid_change();

-- The heartbeat names a deployment that is not retired, and the reporter is
-- active staff or a service account.
CREATE OR REPLACE FUNCTION global.check_heartbeat() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM global.deployments d WHERE d.id = NEW.deployment_id AND d.status IN ('planned', 'active', 'maintenance')) THEN
    RAISE EXCEPTION 'a retired deployment does not report health' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER deployment_heartbeats_check BEFORE INSERT ON global.deployment_heartbeats
  FOR EACH ROW EXECUTE FUNCTION global.check_heartbeat();

-- Global operational monitoring: the latest report per deployment. A
-- deployment that has not reported for five minutes reads as 'stale'.
CREATE VIEW global.deployment_health AS
SELECT d.id AS deployment_id, d.code, d.deployment_mode, d.region, d.status AS deployment_status,
       pv.version AS registered_version,
       h.product_version AS reported_version,
       h.reported_at,
       CASE WHEN d.status IN ('planned', 'retired') THEN 'not_monitored'
            WHEN h.reported_at IS NULL OR h.reported_at < now() - interval '5 minutes' THEN 'stale'
            ELSE h.status END AS health,
       (h.product_version IS NOT NULL AND pv.version IS NOT NULL AND h.product_version <> pv.version) AS version_drift,
       COALESCE(h.metrics, '{}') AS metrics,
       (SELECT count(*) FROM national.environments e WHERE e.deployment_id = d.id AND e.status = 'active') AS active_environments
  FROM global.deployments d
  LEFT JOIN global.product_versions pv ON pv.id = d.product_version_id
  LEFT JOIN LATERAL (
    SELECT hb.status, hb.product_version, hb.reported_at, hb.metrics
      FROM global.deployment_heartbeats hb WHERE hb.deployment_id = d.id
     ORDER BY hb.reported_at DESC, hb.id DESC LIMIT 1) h ON true;

-- ---------------------------------------------------------------- add-on switch (D-14)
-- The admin switch can only be ticked for a module that needs platform
-- approval and a customer of an eligible category; political organisations
-- must have passed enhanced vetting. After that only revocation may change it.
-- Runs with the caller's rights: platform administration reads every tenant
-- row, and a caller that cannot see the customer is refused (fail closed).
CREATE OR REPLACE FUNCTION commercial.check_addon_approval() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE m record; t record;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.module_code IS DISTINCT FROM OLD.module_code
       OR NEW.approved_by IS DISTINCT FROM OLD.approved_by OR NEW.reason IS DISTINCT FROM OLD.reason
       OR NEW.approved_at IS DISTINCT FROM OLD.approved_at THEN
      RAISE EXCEPTION 'an add-on approval cannot be edited; revoke it and approve again' USING ERRCODE = 'check_violation';
    END IF;
    IF OLD.revoked_at IS NOT NULL THEN
      RAISE EXCEPTION 'a revoked add-on approval is final' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  SELECT requires_platform_approval, restricted_to_tenant_types INTO m FROM global.service_modules WHERE code = NEW.module_code;
  IF m IS NULL OR NOT COALESCE(m.requires_platform_approval, false) THEN
    RAISE EXCEPTION 'module % is not switched on by platform administration', NEW.module_code USING ERRCODE = 'check_violation';
  END IF;
  SELECT tenant_type, vetting_level, status INTO t FROM organisation.tenants WHERE id = NEW.tenant_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'customer not found' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF m.restricted_to_tenant_types IS NOT NULL AND NOT COALESCE(t.tenant_type = ANY (m.restricted_to_tenant_types), false) THEN
    RAISE EXCEPTION 'this customer category is not eligible for module %', NEW.module_code USING ERRCODE = 'check_violation';
  END IF;
  IF t.tenant_type = 'political_organisation' AND t.vetting_level IS DISTINCT FROM 'enhanced' THEN
    RAISE EXCEPTION 'a political organisation must pass enhanced vetting first' USING ERRCODE = 'check_violation';
  END IF;
  IF t.status IN ('suspended', 'terminated') THEN
    RAISE EXCEPTION 'the customer is not active' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER platform_addon_approvals_rules BEFORE INSERT OR UPDATE ON commercial.platform_addon_approvals
  FOR EACH ROW EXECUTE FUNCTION commercial.check_addon_approval();

-- ---------------------------------------------------------------- staff privileges
-- Read the catalogue and the tenant list; change only the catalogue columns
-- staff own. Module rules decided by the owner (category bars, restrictions,
-- platform approval, billing class, legal authorisation) are not writable:
-- they change only by migration.
GRANT SELECT ON ALL TABLES IN SCHEMA global TO thyron_platform_admin;
REVOKE SELECT ON global.platform_operators FROM thyron_platform_admin;
GRANT USAGE ON SCHEMA national TO thyron_platform_admin;
GRANT SELECT (id, country_id, name, status, deployment_id, data_region) ON national.environments TO thyron_platform_admin;
GRANT INSERT (iso_code, name, status), UPDATE (name, status) ON global.countries TO thyron_platform_admin;
GRANT INSERT (version, channel, released_at, end_of_support, notes), UPDATE (end_of_support, notes, released_at) ON global.product_versions TO thyron_platform_admin;
GRANT UPDATE (name, version, status) ON global.service_modules TO thyron_platform_admin;
GRANT INSERT (code, name, capabilities, condition, status), UPDATE (name, capabilities, condition, status) ON global.platforms TO thyron_platform_admin;
GRANT INSERT (code, deployment_mode, region, product_version_id, status), UPDATE (region, product_version_id, status) ON global.deployments TO thyron_platform_admin;
GRANT INSERT (deployment_id, reported_by, product_version, status, metrics) ON global.deployment_heartbeats TO thyron_platform_admin;
GRANT SELECT ON global.deployment_health TO thyron_platform_admin;   -- staff only: customers do not see platform-wide operations
REVOKE SELECT ON global.deployment_heartbeats, global.deployment_health FROM thyron_app, thyron_worker;

-- Platform-level audit (the chain with no tenant) and platform events.
GRANT USAGE ON SCHEMA compliance, events TO thyron_platform_admin;
GRANT INSERT ON compliance.audit_events, events.outbox TO thyron_platform_admin;
CREATE POLICY audit_platform_admin_insert ON compliance.audit_events FOR INSERT TO thyron_platform_admin
  WITH CHECK (tenant_id IS NULL);
CREATE POLICY outbox_platform_admin_insert ON events.outbox FOR INSERT TO thyron_platform_admin
  WITH CHECK (tenant_id IS NULL);

RESET ROLE;
