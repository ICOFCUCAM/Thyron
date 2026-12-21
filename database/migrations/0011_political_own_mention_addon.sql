-- THYRON database migration 0011: own-mention monitoring add-on for political
-- organisations. Owner decision D-14 (2026-12-21):
--   * the full bar of D-13 stays the default;
--   * a limited "own-mention monitoring" service can be switched on for a
--     political organisation only by THYRON platform administration (the
--     admin "tick box"), before or during deployment, and switched off again;
--   * it is charged extra: an entitlement must carry its charge.
-- "Limited" is enforced, not described: collection may search only for the
-- organisation's own approved terms (its name, consenting candidates, its
-- official accounts, slogans and campaigns), never for other individuals.
RESET ROLE;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'thyron_platform_admin') THEN
    CREATE ROLE thyron_platform_admin NOLOGIN;   -- THYRON staff via the global admin service
  END IF;
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO thyron_platform_admin', current_database());
END
$$;
SET ROLE thyron_owner;

-- ------------------------------------------------------------- catalogue
ALTER TABLE global.service_modules
  ADD COLUMN restricted_to_tenant_types text[] NOT NULL DEFAULT '{}',   -- empty = every type
  ADD COLUMN requires_platform_approval boolean NOT NULL DEFAULT false,
  ADD COLUMN billing_class text NOT NULL DEFAULT 'licensed' CHECK (billing_class IN ('licensed', 'add_on'));

INSERT INTO global.service_modules (code, name, category, requires_legal_authorisation,
                                    restricted_to_tenant_types, requires_platform_approval, billing_class)
VALUES ('own_mention_monitoring', 'Own-Mention Monitoring (political organisations)', 'communications', false,
        ARRAY['political_organisation'], true, 'add_on');

-- ------------------------------------------------------------- the admin switch
CREATE TABLE commercial.platform_addon_approvals (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id    uuid NOT NULL REFERENCES organisation.tenants(id),
    module_code  text NOT NULL REFERENCES global.service_modules(code),
    approved_by  text NOT NULL,        -- THYRON platform administrator
    reason       text NOT NULL,
    approved_at  timestamptz NOT NULL DEFAULT now(),
    revoked_by   text,
    revoked_at   timestamptz,
    revoke_reason text,
    CHECK ((revoked_at IS NULL) = (revoked_by IS NULL)),
    CHECK (revoked_at IS NULL OR revoke_reason IS NOT NULL)
);
CREATE UNIQUE INDEX platform_addon_approvals_one_active
  ON commercial.platform_addon_approvals (tenant_id, module_code) WHERE revoked_at IS NULL;

ALTER TABLE commercial.platform_addon_approvals ENABLE ROW LEVEL SECURITY;
ALTER TABLE commercial.platform_addon_approvals FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON commercial.platform_addon_approvals FOR SELECT TO thyron_app, thyron_worker, thyron_owner
  USING (tenant_id = security.current_tenant_id());
CREATE POLICY platform_admin ON commercial.platform_addon_approvals FOR ALL TO thyron_platform_admin
  USING (true) WITH CHECK (true);
CREATE POLICY platform_admin_read ON organisation.tenants FOR SELECT TO thyron_platform_admin USING (true);

GRANT USAGE ON SCHEMA commercial, organisation, global, security TO thyron_platform_admin;
GRANT SELECT ON organisation.tenants, global.service_modules TO thyron_platform_admin;
GRANT SELECT, INSERT, UPDATE ON commercial.platform_addon_approvals TO thyron_platform_admin;
GRANT SELECT ON commercial.platform_addon_approvals TO thyron_app, thyron_worker;

-- ------------------------------------------------------------- extra charge
ALTER TABLE commercial.module_entitlements
  ADD COLUMN charge_minor    bigint CHECK (charge_minor IS NULL OR charge_minor > 0),
  ADD COLUMN charge_currency char(3) CHECK (charge_currency IS NULL OR charge_currency ~ '^[A-Z]{3}$'),
  ADD COLUMN charge_period   text CHECK (charge_period IS NULL OR charge_period IN ('monthly', 'annual', 'one_off'));

-- Entitlement rules: category bar (D-13), category restriction, platform
-- approval and the add-on charge (D-14).
CREATE OR REPLACE FUNCTION commercial.check_module_category() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE t_type text; m record;
BEGIN
  SELECT tenant_type INTO t_type FROM organisation.tenants WHERE id = NEW.tenant_id;
  SELECT * INTO m FROM global.service_modules WHERE code = NEW.module_code;
  IF t_type = ANY (m.barred_tenant_types) THEN
    RAISE EXCEPTION 'module % is not available to % customers (owner decision D-13)', NEW.module_code, t_type
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF cardinality(m.restricted_to_tenant_types) > 0 AND NOT t_type = ANY (m.restricted_to_tenant_types) THEN
    RAISE EXCEPTION 'module % is only available to % customers', NEW.module_code, array_to_string(m.restricted_to_tenant_types, ', ')
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF m.requires_platform_approval AND NEW.enabled AND NOT EXISTS (
       SELECT 1 FROM commercial.platform_addon_approvals a
        WHERE a.tenant_id = NEW.tenant_id AND a.module_code = NEW.module_code AND a.revoked_at IS NULL) THEN
    RAISE EXCEPTION 'module % must first be switched on by THYRON platform administration (owner decision D-14)', NEW.module_code
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF m.billing_class = 'add_on' AND (NEW.charge_minor IS NULL OR NEW.charge_currency IS NULL OR NEW.charge_period IS NULL) THEN
    RAISE EXCEPTION 'module % is a paid add-on: the entitlement must state its charge', NEW.module_code
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;

-- module_enabled() also applies the restriction and the live admin switch, so
-- switching the add-on off in the admin section stops it at once.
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
       AND (cardinality(m.restricted_to_tenant_types) = 0 OR t.tenant_type = ANY (m.restricted_to_tenant_types))
       AND (NOT m.requires_platform_approval OR EXISTS (
              SELECT 1 FROM commercial.platform_addon_approvals a
               WHERE a.tenant_id = e.tenant_id AND a.module_code = e.module_code AND a.revoked_at IS NULL))
  )
$$;

-- ------------------------------------------------------------- own terms
CREATE TABLE intelligence.own_mention_terms (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id    uuid NOT NULL,
    workspace_id uuid NOT NULL,
    term         text NOT NULL CHECK (length(trim(term)) BETWEEN 2 AND 200),
    term_type    text NOT NULL CHECK (term_type IN (
                   'organisation_name', 'candidate_name', 'official_account', 'slogan', 'campaign_name')),
    consent_ref  text,                 -- a candidate's written consent to monitoring of their name
    status       text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'retired')),
    created_by   uuid NOT NULL,
    approved_by  uuid,
    approved_at  timestamptz,
    created_at   timestamptz NOT NULL DEFAULT now(),
    UNIQUE (id, tenant_id),
    UNIQUE (tenant_id, workspace_id, term_type, term),
    CHECK (status <> 'approved' OR (approved_by IS NOT NULL AND approved_by <> created_by AND approved_at IS NOT NULL)),
    CHECK (term_type <> 'candidate_name' OR status <> 'approved' OR consent_ref IS NOT NULL),
    FOREIGN KEY (workspace_id, tenant_id) REFERENCES organisation.workspaces(id, tenant_id)
);
ALTER TABLE intelligence.own_mention_terms ENABLE ROW LEVEL SECURITY;
ALTER TABLE intelligence.own_mention_terms FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON intelligence.own_mention_terms FOR ALL TO thyron_app, thyron_worker, thyron_owner
  USING (tenant_id = security.current_tenant_id()
         AND (security.tenant_scope() OR workspace_id = security.current_workspace_id()))
  WITH CHECK (tenant_id = security.current_tenant_id()
         AND (security.tenant_scope() OR workspace_id = security.current_workspace_id()));
GRANT SELECT, INSERT, UPDATE ON intelligence.own_mention_terms TO thyron_app, thyron_worker;

-- A collection task in this module may only search the tenant's approved
-- own terms: query_definition must be exactly {"term_ids": [...]}.
CREATE OR REPLACE FUNCTION intelligence.check_own_mention_task() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE ids uuid[];
BEGIN
  IF NEW.module_code <> 'own_mention_monitoring' THEN
    RETURN NEW;
  END IF;
  IF NEW.targets_individuals THEN
    RAISE EXCEPTION 'own-mention monitoring cannot target individuals' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF jsonb_typeof(NEW.query_definition) <> 'object'
     OR (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(NEW.query_definition) k) <> ARRAY['term_ids']
     OR jsonb_typeof(NEW.query_definition -> 'term_ids') <> 'array'
     OR jsonb_array_length(NEW.query_definition -> 'term_ids') = 0 THEN
    RAISE EXCEPTION 'own-mention monitoring searches only approved own terms: query must be {"term_ids": [...]}'
      USING ERRCODE = 'check_violation';
  END IF;
  SELECT array_agg(v::uuid) INTO ids FROM jsonb_array_elements_text(NEW.query_definition -> 'term_ids') v;
  IF EXISTS (SELECT 1 FROM unnest(ids) i WHERE NOT EXISTS (
       SELECT 1 FROM intelligence.own_mention_terms t
        WHERE t.id = i AND t.tenant_id = NEW.tenant_id AND t.status = 'approved')) THEN
    RAISE EXCEPTION 'every term must be an approved own term of this organisation' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER collection_tasks_own_mention BEFORE INSERT OR UPDATE ON intelligence.collection_tasks
  FOR EACH ROW EXECUTE FUNCTION intelligence.check_own_mention_task();

RESET ROLE;
