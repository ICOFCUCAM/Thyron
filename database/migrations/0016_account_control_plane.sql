-- THYRON database migration 0016: the account control plane (M5, ADR-0028;
-- F-006, F-007, S-003; specification 04 sections 1-7, 08 section 5).
--
--   * Registration: an official account is registered by a tenant owner or a
--     client administrator of its workspace, only where the workspace holds
--     the comms_ops module and the platform is not suspended. It starts
--     pending and disconnected; who registered it is recorded.
--   * Ownership: decided only by recorded verifications. The account's
--     ownership status follows the latest decision; a rejection suspends a
--     connected account.
--   * Authorisation: tokens never reach the database. An authorisation holds
--     a vault reference, the granted scopes and the expiry; there is at most
--     one active authorisation per account. Connecting needs verified
--     ownership, an active authorisation, and a platform available globally
--     and in the customer's country.
--   * OAuth: each consent flow has a one-time state, stored as its SHA-256,
--     valid for at most 15 minutes and used once.
--   * Revocation and expiry of the authorisation take the account out of the
--     connected state at once, so no further publishing is possible (S-003).
--   * Health: recorded through one function, which also marks an account
--     expired when its permission was lost or its token expired.
--   * Rate limits: a registry of each platform's published limits, kept by
--     THYRON platform administration.
SET ROLE thyron_owner;

-- ---------------------------------------------------------------- module check for a named workspace
-- module_enabled() asks about the request's workspace; registration asks about
-- the account's workspace. One definition serves both.
CREATE OR REPLACE FUNCTION security.module_enabled_in(p_module text, p_workspace uuid) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT EXISTS (
    SELECT 1
      FROM commercial.module_entitlements e
      JOIN commercial.licences l      ON l.id = e.licence_id
      JOIN organisation.tenants t     ON t.id = e.tenant_id
      JOIN global.service_modules m   ON m.code = e.module_code
      JOIN national.service_availability s ON s.environment_id = t.national_environment_id AND s.module_code = e.module_code
     WHERE e.tenant_id = security.current_tenant_id()
       AND e.module_code = p_module
       AND e.enabled
       AND (e.workspace_id IS NULL OR e.workspace_id = p_workspace)
       AND t.status = 'active'
       AND s.status IN ('available', 'restricted')
       AND m.status <> 'withdrawn'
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
CREATE OR REPLACE FUNCTION security.module_enabled(p_module text) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT security.module_enabled_in(p_module, security.current_workspace_id())
$$;
GRANT EXECUTE ON FUNCTION security.module_enabled_in(text, uuid) TO thyron_app, thyron_worker, thyron_commercial_admin;

-- ---------------------------------------------------------------- who manages an account
-- A tenant owner, or a client administrator of the account's workspace,
-- read from the caller's own active memberships (thyron_authn sees those).
RESET ROLE;
GRANT CREATE ON SCHEMA identity TO thyron_authn;
SET ROLE thyron_authn;
CREATE FUNCTION identity.actor_manages_workspace(p_tenant uuid, p_workspace uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM identity.memberships m
                  WHERE m.tenant_id = p_tenant AND m.user_id = NULLIF(current_setting('app.actor_id', true), '')::uuid
                    AND m.status = 'active' AND (m.expires_at IS NULL OR m.expires_at > now())
                    AND ((m.role_code = 'tenant_owner' AND m.workspace_id IS NULL)
                      OR (m.role_code = 'client_admin' AND m.workspace_id = p_workspace)))
$$;
RESET ROLE;
REVOKE CREATE ON SCHEMA identity FROM thyron_authn;
SET ROLE thyron_owner;
REVOKE ALL ON FUNCTION identity.actor_manages_workspace(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION identity.actor_manages_workspace(uuid, uuid) TO thyron_app, thyron_owner;

-- ---------------------------------------------------------------- accounts
ALTER TABLE accounts.social_accounts
  ADD COLUMN registered_by      uuid REFERENCES identity.users(id),
  ADD COLUMN permission_scope   text[] NOT NULL DEFAULT '{}',
  ADD COLUMN status_reason      text CHECK (status_reason IS NULL OR length(status_reason) BETWEEN 5 AND 500),
  ADD COLUMN connected_at       timestamptz,
  ADD COLUMN last_health_check  timestamptz,
  ADD COLUMN last_health_status text CHECK (last_health_status IS NULL OR last_health_status IN ('healthy', 'degraded', 'token_expiring', 'permission_lost', 'unreachable')),
  ADD CONSTRAINT account_name_length CHECK (length(account_name) BETWEEN 1 AND 200),
  ADD CONSTRAINT public_identity_length CHECK (length(public_identity) BETWEEN 2 AND 300),
  ADD CONSTRAINT publishing_limits_object CHECK (jsonb_typeof(publishing_limits) = 'object' AND pg_column_size(publishing_limits) <= 8192);

CREATE OR REPLACE FUNCTION accounts.check_account() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid;
  plat record;
  avail text;
BEGIN
  SELECT p.status, p.code INTO plat FROM global.platforms p WHERE p.id = NEW.platform_id;

  IF TG_OP = 'INSERT' THEN
    IF current_user = 'thyron_app' THEN
      IF actor IS NULL OR NOT identity.actor_manages_workspace(NEW.tenant_id, NEW.workspace_id) THEN
        RAISE EXCEPTION 'only a tenant owner or a client administrator of the workspace registers accounts'
          USING ERRCODE = 'insufficient_privilege', HINT = 'accounts.not_permitted';
      END IF;
      IF NOT security.module_enabled_in('comms_ops', NEW.workspace_id) THEN
        RAISE EXCEPTION 'the workspace does not hold the comms_ops module'
          USING ERRCODE = 'insufficient_privilege', HINT = 'commercial.module_not_enabled';
      END IF;
      NEW.registered_by := actor;
    END IF;
    IF plat.status = 'suspended' THEN
      RAISE EXCEPTION 'platform % is suspended', plat.code USING ERRCODE = 'check_violation', HINT = 'accounts.platform_not_available';
    END IF;
    IF current_user = 'thyron_app' AND (NEW.ownership_status <> 'pending' OR NEW.connection_status <> 'disconnected' OR NEW.publishing_suspended) THEN
      RAISE EXCEPTION 'an account is registered pending and disconnected' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;

  -- UPDATE
  IF NEW.tenant_id <> OLD.tenant_id OR NEW.workspace_id <> OLD.workspace_id OR NEW.platform_id <> OLD.platform_id
     OR NEW.registered_by IS DISTINCT FROM OLD.registered_by OR NEW.created_at <> OLD.created_at
     OR (OLD.external_account_id IS NOT NULL AND NEW.external_account_id IS DISTINCT FROM OLD.external_account_id) THEN
    RAISE EXCEPTION 'an account''s workspace, platform and platform identity never change' USING ERRCODE = 'check_violation', HINT = 'accounts.immutable';
  END IF;
  IF current_user = 'thyron_app' AND (actor IS NULL OR NOT identity.actor_manages_workspace(OLD.tenant_id, OLD.workspace_id)) THEN
    RAISE EXCEPTION 'only a tenant owner or a client administrator of the workspace changes accounts'
      USING ERRCODE = 'insufficient_privilege', HINT = 'accounts.not_permitted';
  END IF;

  IF NEW.connection_status <> OLD.connection_status THEN
    IF NOT (
         (OLD.connection_status = 'disconnected' AND NEW.connection_status IN ('connected', 'suspended'))
      OR (OLD.connection_status = 'connected'    AND NEW.connection_status IN ('expired', 'revoked', 'suspended', 'disconnected'))
      OR (OLD.connection_status = 'expired'      AND NEW.connection_status IN ('connected', 'revoked', 'disconnected'))
      OR (OLD.connection_status = 'revoked'      AND NEW.connection_status IN ('connected', 'disconnected'))
      OR (OLD.connection_status = 'suspended'    AND NEW.connection_status IN ('connected', 'revoked', 'disconnected'))) THEN
      RAISE EXCEPTION 'connection status cannot change from % to %', OLD.connection_status, NEW.connection_status
        USING ERRCODE = 'check_violation', HINT = 'accounts.connection_transition';
    END IF;
    IF NEW.connection_status = 'connected' THEN
      IF NEW.ownership_status <> 'verified' THEN
        RAISE EXCEPTION 'an account connects only once its ownership is verified'
          USING ERRCODE = 'check_violation', HINT = 'accounts.ownership_not_verified';
      END IF;
      IF NOT EXISTS (SELECT 1 FROM accounts.authorisations a WHERE a.account_id = NEW.id AND a.tenant_id = NEW.tenant_id
                        AND a.status = 'active' AND (a.expires_at IS NULL OR a.expires_at > now())) THEN
        RAISE EXCEPTION 'an account connects only with an active authorisation'
          USING ERRCODE = 'check_violation', HINT = 'accounts.no_authorisation';
      END IF;
      SELECT pa.status INTO avail FROM national.platform_availability pa
        JOIN organisation.tenants t ON t.national_environment_id = pa.environment_id
       WHERE t.id = NEW.tenant_id AND pa.platform_id = NEW.platform_id;
      IF plat.status <> 'available' OR avail IS NULL OR avail NOT IN ('verified_available', 'restricted') THEN
        RAISE EXCEPTION 'platform % is not available for connection (globally %, nationally %)', plat.code, plat.status, COALESCE(avail, 'not configured')
          USING ERRCODE = 'check_violation', HINT = 'accounts.platform_not_available';
      END IF;
      NEW.connected_at := now();
    ELSIF NEW.connection_status = 'revoked' AND EXISTS (
            SELECT 1 FROM accounts.authorisations a WHERE a.account_id = NEW.id AND a.tenant_id = NEW.tenant_id AND a.status = 'active') THEN
      RAISE EXCEPTION 'revoke the authorisation first' USING ERRCODE = 'check_violation', HINT = 'accounts.authorisation_active';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER social_accounts_rules BEFORE INSERT OR UPDATE ON accounts.social_accounts
  FOR EACH ROW EXECUTE FUNCTION accounts.check_account();

-- ---------------------------------------------------------------- ownership verification
ALTER TABLE accounts.ownership_verifications
  ADD CONSTRAINT evidence_ref_length CHECK (length(evidence_ref) BETWEEN 3 AND 500);

CREATE OR REPLACE FUNCTION accounts.check_verification() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid;
  acc_ws uuid;
BEGIN
  SELECT workspace_id INTO acc_ws FROM accounts.social_accounts WHERE id = NEW.account_id AND tenant_id = NEW.tenant_id;
  IF acc_ws IS DISTINCT FROM NEW.workspace_id THEN
    RAISE EXCEPTION 'the verification belongs to the account''s workspace' USING ERRCODE = 'check_violation';
  END IF;
  IF current_user = 'thyron_app' THEN
    IF actor IS NULL OR NOT identity.actor_manages_workspace(NEW.tenant_id, NEW.workspace_id) THEN
      RAISE EXCEPTION 'only a tenant owner or a client administrator of the workspace verifies ownership'
        USING ERRCODE = 'insufficient_privilege', HINT = 'accounts.not_permitted';
    END IF;
    NEW.verified_by := actor;
  END IF;
  NEW.verified_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER ownership_verifications_rules BEFORE INSERT ON accounts.ownership_verifications
  FOR EACH ROW EXECUTE FUNCTION accounts.check_verification();

-- The account follows the latest decision. Runs as the owner, so the
-- application cannot set ownership any other way (no column grant).
CREATE OR REPLACE FUNCTION accounts.apply_verification() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  UPDATE accounts.social_accounts
     SET ownership_status = NEW.decision,
         connection_status = CASE WHEN NEW.decision = 'rejected' AND connection_status = 'connected' THEN 'suspended' ELSE connection_status END,
         status_reason = CASE WHEN NEW.decision = 'rejected' THEN 'Ownership verification rejected' ELSE status_reason END
   WHERE id = NEW.account_id AND tenant_id = NEW.tenant_id;
  RETURN NULL;
END
$$;
CREATE TRIGGER ownership_verifications_apply AFTER INSERT ON accounts.ownership_verifications
  FOR EACH ROW EXECUTE FUNCTION accounts.apply_verification();
CREATE TRIGGER ownership_verifications_append_only BEFORE UPDATE OR DELETE ON accounts.ownership_verifications
  FOR EACH ROW EXECUTE FUNCTION security.forbid_change();

-- ---------------------------------------------------------------- authorisations (vault references only)
ALTER TABLE accounts.authorisations
  ADD COLUMN created_by uuid REFERENCES identity.users(id),
  ADD CONSTRAINT scopes_present CHECK (cardinality(scopes) BETWEEN 1 AND 50);
CREATE UNIQUE INDEX authorisations_one_active ON accounts.authorisations (account_id) WHERE status = 'active';

CREATE OR REPLACE FUNCTION accounts.check_authorisation() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid;
  acc record;
BEGIN
  SELECT workspace_id, ownership_status INTO acc FROM accounts.social_accounts WHERE id = NEW.account_id AND tenant_id = NEW.tenant_id;
  IF TG_OP = 'INSERT' THEN
    IF acc.workspace_id IS DISTINCT FROM NEW.workspace_id THEN
      RAISE EXCEPTION 'the authorisation belongs to the account''s workspace' USING ERRCODE = 'check_violation';
    END IF;
    IF current_user = 'thyron_app' THEN
      IF actor IS NULL OR NOT identity.actor_manages_workspace(NEW.tenant_id, NEW.workspace_id) THEN
        RAISE EXCEPTION 'only a tenant owner or a client administrator of the workspace connects accounts'
          USING ERRCODE = 'insufficient_privilege', HINT = 'accounts.not_permitted';
      END IF;
      NEW.created_by := actor;
    END IF;
    IF acc.ownership_status <> 'verified' THEN
      RAISE EXCEPTION 'an account is authorised only once its ownership is verified'
        USING ERRCODE = 'check_violation', HINT = 'accounts.ownership_not_verified';
    END IF;
    IF NEW.status <> 'active' OR (NEW.expires_at IS NOT NULL AND NEW.expires_at <= now()) THEN
      RAISE EXCEPTION 'a new authorisation is active and unexpired' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.tenant_id <> OLD.tenant_id OR NEW.workspace_id <> OLD.workspace_id OR NEW.account_id <> OLD.account_id
     OR NEW.token_reference <> OLD.token_reference OR NEW.scopes <> OLD.scopes OR NEW.expires_at IS DISTINCT FROM OLD.expires_at
     OR NEW.created_at <> OLD.created_at OR NEW.created_by IS DISTINCT FROM OLD.created_by THEN
    RAISE EXCEPTION 'an authorisation never changes: revoke it and connect again' USING ERRCODE = 'check_violation', HINT = 'accounts.immutable';
  END IF;
  IF NEW.status <> OLD.status AND NOT (OLD.status = 'active' AND NEW.status IN ('expired', 'revoked')) THEN
    RAISE EXCEPTION 'authorisation status cannot change from % to %', OLD.status, NEW.status USING ERRCODE = 'check_violation';
  END IF;
  IF current_user = 'thyron_app' AND (actor IS NULL OR NOT identity.actor_manages_workspace(OLD.tenant_id, OLD.workspace_id)) THEN
    RAISE EXCEPTION 'only a tenant owner or a client administrator of the workspace revokes accounts'
      USING ERRCODE = 'insufficient_privilege', HINT = 'accounts.not_permitted';
  END IF;
  IF NEW.status = 'revoked' AND OLD.status <> 'revoked' THEN
    NEW.revoked_at := now();
    NEW.revoked_by := COALESCE(actor, NEW.revoked_by);
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER authorisations_rules BEFORE INSERT OR UPDATE ON accounts.authorisations
  FOR EACH ROW EXECUTE FUNCTION accounts.check_authorisation();

-- Losing the authorisation takes the account out of the connected state at
-- once (S-003). Runs as the owner: the account change is a consequence, not
-- a separate permission.
CREATE OR REPLACE FUNCTION accounts.follow_authorisation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NEW.status <> OLD.status AND NOT EXISTS (
       SELECT 1 FROM accounts.authorisations a WHERE a.account_id = NEW.account_id AND a.tenant_id = NEW.tenant_id AND a.status = 'active') THEN
    UPDATE accounts.social_accounts
       SET connection_status = NEW.status, permission_scope = '{}'
     WHERE id = NEW.account_id AND tenant_id = NEW.tenant_id
       AND ((NEW.status = 'expired' AND connection_status = 'connected')
         OR (NEW.status = 'revoked' AND connection_status IN ('connected', 'expired', 'suspended')));
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER authorisations_follow AFTER UPDATE ON accounts.authorisations
  FOR EACH ROW EXECUTE FUNCTION accounts.follow_authorisation();
CREATE TRIGGER authorisations_no_delete BEFORE DELETE ON accounts.authorisations
  FOR EACH ROW EXECUTE FUNCTION security.forbid_change();

-- ---------------------------------------------------------------- OAuth consent state
CREATE TABLE accounts.oauth_states (
    id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id          uuid NOT NULL,
    workspace_id       uuid NOT NULL,
    account_id         uuid NOT NULL,
    state_sha256       text NOT NULL UNIQUE CHECK (state_sha256 ~ '^[0-9a-f]{64}$'),
    redirect_uri       text NOT NULL CHECK (redirect_uri ~ '^https://' AND length(redirect_uri) <= 2000),
    scopes             text[] NOT NULL CHECK (cardinality(scopes) BETWEEN 1 AND 50),
    verifier_reference text NOT NULL CHECK (verifier_reference ~ '^vault://[a-z0-9/_-]+$'),
    created_by         uuid REFERENCES identity.users(id),
    created_at         timestamptz NOT NULL DEFAULT now(),
    expires_at         timestamptz NOT NULL,
    used_at            timestamptz,
    CHECK (expires_at > created_at AND expires_at <= created_at + interval '15 minutes'),
    FOREIGN KEY (account_id, tenant_id) REFERENCES accounts.social_accounts(id, tenant_id),
    FOREIGN KEY (workspace_id, tenant_id) REFERENCES organisation.workspaces(id, tenant_id)
);
ALTER TABLE accounts.oauth_states ENABLE ROW LEVEL SECURITY;
ALTER TABLE accounts.oauth_states FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON accounts.oauth_states AS PERMISSIVE FOR ALL TO thyron_app, thyron_worker, thyron_owner
  USING (tenant_id = security.current_tenant_id() AND (security.tenant_scope() OR workspace_id = security.current_workspace_id()))
  WITH CHECK (tenant_id = security.current_tenant_id() AND (security.tenant_scope() OR workspace_id = security.current_workspace_id()));

CREATE OR REPLACE FUNCTION accounts.check_oauth_state() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF current_user = 'thyron_app' THEN
      IF actor IS NULL OR NOT identity.actor_manages_workspace(NEW.tenant_id, NEW.workspace_id) THEN
        RAISE EXCEPTION 'only a tenant owner or a client administrator of the workspace connects accounts'
          USING ERRCODE = 'insufficient_privilege', HINT = 'accounts.not_permitted';
      END IF;
      NEW.created_by := actor;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM accounts.social_accounts s WHERE s.id = NEW.account_id AND s.tenant_id = NEW.tenant_id
                      AND s.workspace_id = NEW.workspace_id AND s.ownership_status = 'verified') THEN
      RAISE EXCEPTION 'an account is authorised only once its ownership is verified'
        USING ERRCODE = 'check_violation', HINT = 'accounts.ownership_not_verified';
    END IF;
    NEW.created_at := now();
    NEW.used_at := NULL;
    RETURN NEW;
  END IF;
  IF OLD.used_at IS NOT NULL OR NEW.used_at IS NULL OR OLD.expires_at <= now()
     OR (to_jsonb(NEW) - 'used_at') <> (to_jsonb(OLD) - 'used_at') THEN
    RAISE EXCEPTION 'a consent state is used once, before it expires' USING ERRCODE = 'check_violation', HINT = 'accounts.oauth_state_invalid';
  END IF;
  NEW.used_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER oauth_states_rules BEFORE INSERT OR UPDATE ON accounts.oauth_states
  FOR EACH ROW EXECUTE FUNCTION accounts.check_oauth_state();
CREATE TRIGGER oauth_states_no_delete BEFORE DELETE ON accounts.oauth_states
  FOR EACH ROW EXECUTE FUNCTION security.forbid_change();

-- ---------------------------------------------------------------- health
-- Recorded only through this function: it keeps the account's last health
-- and, when the permission was lost or the token has expired, expires the
-- authorisation, which takes the account out of the connected state.
CREATE OR REPLACE FUNCTION accounts.record_health(p_account uuid, p_status text, p_detail text)
RETURNS TABLE (id bigint, account_id uuid, status text, detail text, checked_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE acc record; hid bigint;
BEGIN
  SELECT s.id, s.tenant_id, s.workspace_id INTO acc FROM accounts.social_accounts s WHERE s.id = p_account;
  IF acc.id IS NULL THEN
    RETURN;   -- not visible in this context
  END IF;
  INSERT INTO accounts.health_checks (tenant_id, workspace_id, account_id, status, detail)
  VALUES (acc.tenant_id, acc.workspace_id, acc.id, p_status, left(p_detail, 1000)) RETURNING health_checks.id INTO hid;
  UPDATE accounts.social_accounts SET last_health_check = now(), last_health_status = p_status WHERE social_accounts.id = acc.id;
  IF p_status = 'permission_lost' THEN
    UPDATE accounts.authorisations a SET status = 'expired' WHERE a.account_id = acc.id AND a.status = 'active';
  END IF;
  UPDATE accounts.authorisations a SET status = 'expired'
   WHERE a.account_id = acc.id AND a.status = 'active' AND a.expires_at IS NOT NULL AND a.expires_at <= now();
  RETURN QUERY SELECT h.id, h.account_id, h.status, h.detail, h.checked_at FROM accounts.health_checks h WHERE h.id = hid;
END
$$;
REVOKE ALL ON FUNCTION accounts.record_health(uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION accounts.record_health(uuid, text, text) TO thyron_app, thyron_worker;
CREATE TRIGGER health_checks_append_only BEFORE UPDATE OR DELETE ON accounts.health_checks
  FOR EACH ROW EXECUTE FUNCTION security.forbid_change();

-- ---------------------------------------------------------------- rate-limit registry
CREATE TABLE global.platform_rate_limits (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    platform_id    uuid NOT NULL REFERENCES global.platforms(id),
    scope          text NOT NULL CHECK (scope IN ('per_account', 'per_application', 'per_user')),
    operation      text NOT NULL CHECK (operation ~ '^[a-z][a-z0-9_]{1,40}$'),
    window_seconds integer NOT NULL CHECK (window_seconds BETWEEN 1 AND 2678400),
    max_requests   integer NOT NULL CHECK (max_requests >= 1),
    source         text NOT NULL CHECK (length(source) BETWEEN 5 AND 500),
    updated_by     uuid REFERENCES global.platform_operators(id),
    updated_at     timestamptz NOT NULL DEFAULT now(),
    UNIQUE (platform_id, scope, operation)
);
CREATE TRIGGER platform_rate_limits_touch BEFORE UPDATE ON global.platform_rate_limits
  FOR EACH ROW EXECUTE FUNCTION security.touch_updated_at();

-- ---------------------------------------------------------------- privileges
-- The application writes accounts only through the columns and functions
-- above; ownership comes only from verifications.
REVOKE INSERT, UPDATE ON accounts.social_accounts, accounts.ownership_verifications, accounts.authorisations, accounts.health_checks
  FROM thyron_app;
GRANT INSERT (id, tenant_id, workspace_id, platform_id, external_account_id, account_name, account_type, public_identity, publishing_limits)
  ON accounts.social_accounts TO thyron_app;
GRANT UPDATE (account_name, public_identity, external_account_id, publishing_limits, publishing_suspended, connection_status, status_reason, permission_scope)
  ON accounts.social_accounts TO thyron_app;
GRANT INSERT (tenant_id, workspace_id, account_id, method, evidence_ref, decision) ON accounts.ownership_verifications TO thyron_app;
GRANT INSERT (id, tenant_id, workspace_id, account_id, token_reference, scopes, expires_at) ON accounts.authorisations TO thyron_app;
GRANT UPDATE (status) ON accounts.authorisations TO thyron_app;
GRANT SELECT, INSERT (tenant_id, workspace_id, account_id, state_sha256, redirect_uri, scopes, verifier_reference, expires_at),
      UPDATE (used_at) ON accounts.oauth_states TO thyron_app;
GRANT SELECT ON accounts.oauth_states TO thyron_worker;
GRANT SELECT ON global.platform_rate_limits TO thyron_app, thyron_worker, thyron_national_admin, thyron_platform_admin;
GRANT INSERT (platform_id, scope, operation, window_seconds, max_requests, source, updated_by),
      UPDATE (window_seconds, max_requests, source, updated_by) ON global.platform_rate_limits TO thyron_platform_admin;
REVOKE ALL ON global.platform_rate_limits, accounts.oauth_states FROM PUBLIC;

RESET ROLE;
