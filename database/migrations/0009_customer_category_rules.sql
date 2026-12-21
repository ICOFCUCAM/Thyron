-- THYRON database migration 0009: per-category rules for customers.
-- Owner decision D-13 (2026-12-21), ADR-0023:
--   * political organisations may not license the intelligence modules
--     (psi, threat_detection, crime_intel, media_monitoring) or evidence
--     management;
--   * a political organisation cannot become active without enhanced vetting.
-- The barred list is data on the module catalogue, so further per-category
-- rules (O-15) need no code change.
SET ROLE thyron_owner;

ALTER TABLE global.service_modules
  ADD COLUMN barred_tenant_types text[] NOT NULL DEFAULT '{}';

UPDATE global.service_modules
   SET barred_tenant_types = ARRAY['political_organisation']
 WHERE code IN ('psi', 'threat_detection', 'crime_intel', 'media_monitoring', 'evidence');

-- Enhanced vetting before a political organisation goes live.
ALTER TABLE organisation.tenants
  ADD COLUMN vetting_level text NOT NULL DEFAULT 'standard' CHECK (vetting_level IN ('standard', 'enhanced')),
  ADD COLUMN vetted_by     text,
  ADD COLUMN vetted_at     timestamptz,
  ADD CONSTRAINT political_organisation_vetting CHECK (
    tenant_type <> 'political_organisation'
    OR status IN ('onboarding', 'terminated')
    OR (vetting_level = 'enhanced' AND vetted_by IS NOT NULL AND vetted_at IS NOT NULL)
  );

-- A barred module can never be entitled to that tenant type.
CREATE OR REPLACE FUNCTION commercial.check_module_category() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE t_type text;
BEGIN
  SELECT tenant_type INTO t_type FROM organisation.tenants WHERE id = NEW.tenant_id;
  IF EXISTS (SELECT 1 FROM global.service_modules m
              WHERE m.code = NEW.module_code AND t_type = ANY (m.barred_tenant_types)) THEN
    RAISE EXCEPTION 'module % is not available to % customers (owner decision D-13)', NEW.module_code, t_type
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER module_entitlements_category BEFORE INSERT OR UPDATE ON commercial.module_entitlements
  FOR EACH ROW EXECUTE FUNCTION commercial.check_module_category();

-- A tenant cannot be re-typed into a category that its entitlements violate.
CREATE OR REPLACE FUNCTION organisation.check_tenant_type_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.tenant_type IS DISTINCT FROM OLD.tenant_type AND EXISTS (
       SELECT 1 FROM commercial.module_entitlements e
         JOIN global.service_modules m ON m.code = e.module_code
        WHERE e.tenant_id = NEW.id AND e.enabled AND NEW.tenant_type = ANY (m.barred_tenant_types)) THEN
    RAISE EXCEPTION 'tenant holds modules that are not available to % customers', NEW.tenant_type
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER tenants_type_change BEFORE UPDATE OF tenant_type ON organisation.tenants
  FOR EACH ROW EXECUTE FUNCTION organisation.check_tenant_type_change();

-- Defence in depth: module_enabled() also refuses a barred module.
CREATE OR REPLACE FUNCTION security.module_enabled(p_module text) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT EXISTS (
    SELECT 1
      FROM commercial.module_entitlements e
      JOIN commercial.licences l      ON l.id = e.licence_id
      JOIN organisation.tenants t     ON t.id = e.tenant_id
      JOIN global.service_modules m   ON m.code = e.module_code
     WHERE e.tenant_id = security.current_tenant_id()
       AND e.module_code = p_module
       AND e.enabled
       AND (e.workspace_id IS NULL OR e.workspace_id = security.current_workspace_id())
       AND l.status = 'active'
       AND l.term_start <= current_date
       AND (l.term_end IS NULL OR l.term_end > current_date)
       AND NOT (t.tenant_type = ANY (m.barred_tenant_types))
  )
$$;

RESET ROLE;
