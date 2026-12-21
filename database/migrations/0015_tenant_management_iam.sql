-- THYRON database migration 0015: agency and multi-tenant management, the
-- module entitlement engine and the membership authority rules (M4,
-- ADR-0027; F-002 to F-005, F-013, S-001, S-007, C-001 to C-005).
--
--   * Tenants: THYRON super administrators onboard a customer through one
--     function that creates the tenant, its root organisation and the first
--     owner's invitation. The tenant's country never changes; its status
--     follows a lifecycle, and it goes live only in an active national
--     environment.
--   * Invitations carry only the SHA-256 of a one-time token. Accepting one
--     needs that token and the invited, verified e-mail address; it creates
--     the user if new and the membership.
--   * Memberships are never written directly by the application: they come
--     from accepted invitations, and the application may only suspend,
--     restore or revoke them. Every grant and change needs authority, checked
--     here from the caller's own active memberships: a tenant owner may grant
--     any customer role in its tenant; a client administrator may grant
--     workspace roles, other than client administrator, in its own workspace.
--     Nobody changes their own memberships, and the last owner stays.
--   * Organisation structure (organisations, hierarchy levels, units,
--     workspaces, agency client engagements) is changed by tenant owners only.
--   * Contracts, licences and module entitlements are THYRON's commercial
--     records. The application can read them but no longer write them; THYRON
--     commercial administrators do, through thyron_commercial_admin, which
--     reads no customer content. A module can be entitled only under an
--     active licence of a signed contract and only where the customer's
--     country makes it available; module_enabled() checks the same at use.
SET ROLE thyron_owner;

RESET ROLE;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'thyron_commercial_admin') THEN
    CREATE ROLE thyron_commercial_admin NOLOGIN;
  END IF;
  -- Owns only identity.accept_invitation: creates users and memberships from invitations.
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'thyron_enrol') THEN
    CREATE ROLE thyron_enrol NOLOGIN;
  END IF;
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO thyron_commercial_admin', current_database());
END
$$;
SET ROLE thyron_owner;

-- ---------------------------------------------------------------- staff role
ALTER TABLE global.platform_operators
  DROP CONSTRAINT platform_operators_role_code_check,
  ADD CONSTRAINT platform_operators_role_code_check CHECK (role_code IN (
    'platform_super_admin', 'platform_operator', 'deployment_reporter', 'national_admin', 'commercial_admin')),
  ADD CONSTRAINT commercial_admin_is_a_person CHECK (role_code <> 'commercial_admin' OR kind = 'human');

-- True when app.actor_id is an active staff account with this role.
CREATE OR REPLACE FUNCTION global.actor_is_operator(p_role text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM global.platform_operators o
                  WHERE o.id = NULLIF(current_setting('app.actor_id', true), '')::uuid
                    AND o.role_code = p_role AND o.status = 'active')
$$;
REVOKE ALL ON FUNCTION global.actor_is_operator(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION global.actor_is_operator(text) TO thyron_platform_admin, thyron_commercial_admin;

-- ---------------------------------------------------------------- tenant lifecycle
CREATE OR REPLACE FUNCTION organisation.check_tenant_lifecycle() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE env_status text;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.national_environment_id <> OLD.national_environment_id THEN
      RAISE EXCEPTION 'a customer''s country and national environment never change'
        USING ERRCODE = 'check_violation', HINT = 'organisation.environment_fixed';
    END IF;
    IF NEW.status <> OLD.status AND NOT (
         (OLD.status = 'onboarding' AND NEW.status IN ('active', 'terminated'))
      OR (OLD.status = 'active'     AND NEW.status IN ('suspended', 'terminated'))
      OR (OLD.status = 'suspended'  AND NEW.status IN ('active', 'terminated'))) THEN
      RAISE EXCEPTION 'customer status cannot change from % to %', OLD.status, NEW.status USING ERRCODE = 'check_violation', HINT = 'organisation.tenant_transition';
    END IF;
    IF OLD.status = 'terminated' AND NEW IS DISTINCT FROM OLD THEN
      RAISE EXCEPTION 'a terminated customer cannot change' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF NEW.status = 'active' AND (TG_OP = 'INSERT' OR OLD.status <> 'active') THEN
    SELECT status INTO env_status FROM national.environments WHERE id = NEW.national_environment_id;
    IF env_status IS DISTINCT FROM 'active' THEN
      RAISE EXCEPTION 'a customer goes live only in an active national environment (the environment is %)', COALESCE(env_status, 'unknown')
        USING ERRCODE = 'check_violation', HINT = 'organisation.environment_not_active';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER tenants_lifecycle BEFORE INSERT OR UPDATE ON organisation.tenants
  FOR EACH ROW EXECUTE FUNCTION organisation.check_tenant_lifecycle();

-- Super administrators change a customer's name, status and vetting; nothing else.
GRANT UPDATE (legal_name, status, vetting_level, vetted_by, vetted_at) ON organisation.tenants TO thyron_platform_admin;
CREATE POLICY platform_admin_update ON organisation.tenants FOR UPDATE TO thyron_platform_admin USING (true) WITH CHECK (true);

-- ---------------------------------------------------------------- invitations
ALTER TABLE identity.invitations
  ALTER COLUMN invited_by DROP NOT NULL,
  ADD COLUMN invited_by_operator uuid REFERENCES global.platform_operators(id),
  ADD COLUMN token_sha256 text NOT NULL UNIQUE CHECK (token_sha256 ~ '^[0-9a-f]{64}$'),
  ADD COLUMN accepted_by uuid REFERENCES identity.users(id),
  ADD COLUMN accepted_at timestamptz,
  ADD COLUMN revoked_by  uuid REFERENCES identity.users(id),
  ADD COLUMN revoked_at  timestamptz,
  ADD CONSTRAINT invited_by_one CHECK (num_nonnulls(invited_by, invited_by_operator) = 1),
  ADD CONSTRAINT email_normalised CHECK (email = lower(email) AND email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  ADD CONSTRAINT accepted_has_who CHECK (status <> 'accepted' OR (accepted_by IS NOT NULL AND accepted_at IS NOT NULL));
CREATE UNIQUE INDEX invitations_one_pending ON identity.invitations
  (tenant_id, COALESCE(workspace_id, '00000000-0000-0000-0000-000000000000'::uuid), email, role_code) WHERE status = 'pending';

-- Memberships: a revoked membership is history, so a person can be invited
-- again; at most one live membership per person, workspace and role.
ALTER TABLE identity.memberships
  DROP CONSTRAINT memberships_tenant_id_user_id_workspace_id_role_code_key,
  ADD COLUMN revoked_by uuid REFERENCES identity.users(id),
  ADD COLUMN revoked_at timestamptz,
  ADD CONSTRAINT revoked_has_when CHECK (status <> 'revoked' OR revoked_at IS NOT NULL);
CREATE UNIQUE INDEX memberships_one_live ON identity.memberships
  (tenant_id, user_id, COALESCE(workspace_id, '00000000-0000-0000-0000-000000000000'::uuid), role_code) WHERE status <> 'revoked';

-- May the signed-in user (app.actor_id) grant this role here? Read from the
-- caller's own active memberships only (thyron_authn sees active ones).
RESET ROLE;
GRANT CREATE ON SCHEMA identity TO thyron_authn;
SET ROLE thyron_authn;
CREATE FUNCTION identity.actor_may_grant(p_tenant uuid, p_workspace uuid, p_role text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  WITH me AS (
    SELECT m.role_code, m.workspace_id FROM identity.memberships m
     WHERE m.tenant_id = p_tenant AND m.user_id = NULLIF(current_setting('app.actor_id', true), '')::uuid
       AND m.status = 'active' AND (m.expires_at IS NULL OR m.expires_at > now())
  ), r AS (SELECT scope FROM identity.roles WHERE code = p_role)
  SELECT EXISTS (SELECT 1 FROM me WHERE role_code = 'tenant_owner' AND workspace_id IS NULL)
      OR (p_workspace IS NOT NULL AND p_role <> 'client_admin' AND (SELECT scope FROM r) = 'workspace'
          AND EXISTS (SELECT 1 FROM me WHERE role_code = 'client_admin' AND workspace_id = p_workspace))
$$;
CREATE FUNCTION identity.actor_is_tenant_owner(p_tenant uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM identity.memberships m
                  WHERE m.tenant_id = p_tenant AND m.user_id = NULLIF(current_setting('app.actor_id', true), '')::uuid
                    AND m.role_code = 'tenant_owner' AND m.workspace_id IS NULL
                    AND m.status = 'active' AND (m.expires_at IS NULL OR m.expires_at > now()))
$$;
RESET ROLE;
REVOKE CREATE ON SCHEMA identity FROM thyron_authn;
SET ROLE thyron_owner;
REVOKE ALL ON FUNCTION identity.actor_may_grant(uuid, uuid, text), identity.actor_is_tenant_owner(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION identity.actor_may_grant(uuid, uuid, text), identity.actor_is_tenant_owner(uuid) TO thyron_app;

CREATE OR REPLACE FUNCTION identity.check_invitation() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  r_scope text;
  actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid;
BEGIN
  SELECT scope INTO r_scope FROM identity.roles WHERE code = NEW.role_code;
  IF r_scope IN ('platform', 'national') THEN
    RAISE EXCEPTION 'role % cannot be granted to a customer user', NEW.role_code USING ERRCODE = 'insufficient_privilege';
  ELSIF r_scope = 'workspace' AND NEW.workspace_id IS NULL THEN
    RAISE EXCEPTION 'role % is workspace-scoped and needs a workspace', NEW.role_code USING ERRCODE = 'check_violation';
  ELSIF r_scope = 'tenant' AND NEW.workspace_id IS NOT NULL THEN
    RAISE EXCEPTION 'role % is tenant-scoped and must not name a workspace', NEW.role_code USING ERRCODE = 'check_violation';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'pending' THEN
      RAISE EXCEPTION 'an invitation starts pending' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.expires_at <= now() OR NEW.expires_at > now() + interval '30 days' THEN
      RAISE EXCEPTION 'an invitation expires within 30 days' USING ERRCODE = 'check_violation';
    END IF;
  ELSE
    IF NEW.tenant_id <> OLD.tenant_id OR NEW.workspace_id IS DISTINCT FROM OLD.workspace_id OR NEW.email <> OLD.email
       OR NEW.role_code <> OLD.role_code OR NEW.token_sha256 <> OLD.token_sha256 OR NEW.invited_by IS DISTINCT FROM OLD.invited_by
       OR NEW.invited_by_operator IS DISTINCT FROM OLD.invited_by_operator OR NEW.expires_at <> OLD.expires_at THEN
      RAISE EXCEPTION 'an invitation cannot be changed, only accepted, revoked or expired' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.status <> OLD.status AND NOT (OLD.status = 'pending' AND NEW.status IN ('accepted', 'expired', 'revoked')) THEN
      RAISE EXCEPTION 'invitation status cannot change from % to %', OLD.status, NEW.status USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  -- The application acts for a signed-in customer user, who needs authority.
  IF current_user = 'thyron_app' THEN
    IF actor IS NULL THEN
      RAISE EXCEPTION 'no signed-in user' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF TG_OP = 'INSERT' THEN
      NEW.invited_by := actor;
      NEW.invited_by_operator := NULL;
      IF EXISTS (SELECT 1 FROM identity.users u WHERE u.id = actor AND lower(u.email) = NEW.email) THEN
        RAISE EXCEPTION 'nobody can invite themselves' USING ERRCODE = 'insufficient_privilege', HINT = 'identity.self_grant';
      END IF;
    ELSIF NEW.status <> 'revoked' OR OLD.status <> 'pending' THEN
      RAISE EXCEPTION 'the application may only revoke a pending invitation' USING ERRCODE = 'insufficient_privilege';
    ELSE
      NEW.revoked_by := actor;
      NEW.revoked_at := now();
    END IF;
    IF NOT identity.actor_may_grant(NEW.tenant_id, NEW.workspace_id, NEW.role_code) THEN
      RAISE EXCEPTION 'your roles do not allow granting % here', NEW.role_code
        USING ERRCODE = 'insufficient_privilege', HINT = 'identity.grant_not_permitted';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER invitations_rules BEFORE INSERT OR UPDATE ON identity.invitations
  FOR EACH ROW EXECUTE FUNCTION identity.check_invitation();

CREATE OR REPLACE FUNCTION identity.check_membership_change() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid;
BEGIN
  IF NEW.tenant_id <> OLD.tenant_id OR NEW.user_id <> OLD.user_id OR NEW.workspace_id IS DISTINCT FROM OLD.workspace_id
     OR NEW.role_code <> OLD.role_code OR NEW.granted_by IS DISTINCT FROM OLD.granted_by OR NEW.granted_at <> OLD.granted_at THEN
    RAISE EXCEPTION 'a membership''s person, place and role never change: revoke it and invite again' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status <> OLD.status AND NOT (
       (OLD.status = 'invited'   AND NEW.status IN ('active', 'revoked'))
    OR (OLD.status = 'active'    AND NEW.status IN ('suspended', 'revoked'))
    OR (OLD.status = 'suspended' AND NEW.status IN ('active', 'revoked'))) THEN
    RAISE EXCEPTION 'membership status cannot change from % to %', OLD.status, NEW.status USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = 'revoked' AND OLD.status <> 'revoked' THEN
    NEW.revoked_at := now();
    NEW.revoked_by := actor;
  END IF;
  IF current_user = 'thyron_app' AND NEW.status <> OLD.status THEN
    IF actor IS NULL THEN
      RAISE EXCEPTION 'no signed-in user' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF OLD.user_id = actor THEN
      RAISE EXCEPTION 'nobody can change their own memberships' USING ERRCODE = 'insufficient_privilege', HINT = 'identity.self_grant';
    END IF;
    IF NOT identity.actor_may_grant(OLD.tenant_id, OLD.workspace_id, OLD.role_code) THEN
      RAISE EXCEPTION 'your roles do not allow changing a % membership here', OLD.role_code
        USING ERRCODE = 'insufficient_privilege', HINT = 'identity.grant_not_permitted';
    END IF;
  END IF;
  -- The customer is never left without an owner.
  IF OLD.role_code = 'tenant_owner' AND OLD.status = 'active' AND NEW.status <> 'active' AND NOT EXISTS (
       SELECT 1 FROM identity.memberships m WHERE m.tenant_id = OLD.tenant_id AND m.role_code = 'tenant_owner'
          AND m.status = 'active' AND m.id <> OLD.id) THEN
    RAISE EXCEPTION 'the last active owner of a customer cannot be suspended or revoked'
      USING ERRCODE = 'check_violation', HINT = 'identity.last_owner';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER memberships_change BEFORE UPDATE ON identity.memberships
  FOR EACH ROW EXECUTE FUNCTION identity.check_membership_change();

-- The application no longer writes memberships directly, and may only change their status.
REVOKE INSERT, UPDATE ON identity.memberships, identity.invitations FROM thyron_app;
GRANT UPDATE (status) ON identity.memberships TO thyron_app;
GRANT INSERT (tenant_id, workspace_id, email, role_code, token_sha256, expires_at), UPDATE (status) ON identity.invitations TO thyron_app;

-- Accepting an invitation: the token's hash, the subject and the e-mail
-- address the identity provider verified. Runs as thyron_enrol, which may
-- read invitations and create the user and the membership for this one purpose.
RESET ROLE;
GRANT thyron_enrol TO thyron_owner;
SET ROLE thyron_owner;
GRANT USAGE ON SCHEMA identity, organisation TO thyron_enrol;
GRANT SELECT, INSERT (external_identity_id, email, display_name, status) ON identity.users TO thyron_enrol;
GRANT SELECT, INSERT (tenant_id, user_id, workspace_id, role_code, status, granted_by) ON identity.memberships TO thyron_enrol;
GRANT SELECT, UPDATE (status, accepted_by, accepted_at) ON identity.invitations TO thyron_enrol;
GRANT SELECT (id, status) ON organisation.tenants TO thyron_enrol;
GRANT SELECT ON identity.roles TO thyron_enrol;
CREATE POLICY enrol ON identity.users FOR ALL TO thyron_enrol USING (true) WITH CHECK (true);
CREATE POLICY enrol ON identity.memberships FOR ALL TO thyron_enrol USING (true) WITH CHECK (true);
CREATE POLICY enrol ON identity.invitations FOR ALL TO thyron_enrol USING (true) WITH CHECK (true);
CREATE POLICY enrol ON organisation.tenants FOR SELECT TO thyron_enrol USING (true);

RESET ROLE;
GRANT CREATE ON SCHEMA identity TO thyron_enrol;
SET ROLE thyron_enrol;
CREATE FUNCTION identity.accept_invitation(p_token_sha256 text, p_subject text, p_email text, p_display_name text)
RETURNS TABLE (membership_id uuid, tenant_id uuid, workspace_id uuid, role_code text, user_id uuid, invitation_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  inv identity.invitations%ROWTYPE;
  u   identity.users%ROWTYPE;
  t_status text;
  mid uuid;
  m_status text;
BEGIN
  SELECT * INTO inv FROM identity.invitations i WHERE i.token_sha256 = p_token_sha256 FOR UPDATE;
  IF NOT FOUND OR inv.status <> 'pending' THEN
    RAISE EXCEPTION 'this invitation is not valid' USING ERRCODE = 'insufficient_privilege', HINT = 'identity.invitation_invalid';
  END IF;
  IF inv.expires_at <= now() THEN
    UPDATE identity.invitations SET status = 'expired' WHERE id = inv.id;
    RETURN;   -- committed as expired; the caller reports it
  END IF;
  IF lower(p_email) <> inv.email THEN
    RAISE EXCEPTION 'the invitation was sent to another e-mail address' USING ERRCODE = 'insufficient_privilege', HINT = 'identity.invitation_email_mismatch';
  END IF;
  SELECT status INTO t_status FROM organisation.tenants t WHERE t.id = inv.tenant_id;
  IF t_status NOT IN ('onboarding', 'active') THEN
    RAISE EXCEPTION 'this customer is %', t_status USING ERRCODE = 'insufficient_privilege', HINT = 'identity.invitation_invalid';
  END IF;
  SELECT * INTO u FROM identity.users x WHERE x.external_identity_id = p_subject;
  IF NOT FOUND THEN
    INSERT INTO identity.users (external_identity_id, email, display_name, status)
    VALUES (p_subject, lower(p_email), NULLIF(trim(p_display_name), ''), 'active') RETURNING * INTO u;
  ELSIF u.status <> 'active' THEN
    RAISE EXCEPTION 'this account is %', u.status USING ERRCODE = 'insufficient_privilege', HINT = 'identity.invitation_invalid';
  END IF;
  SELECT m.id, m.status INTO mid, m_status FROM identity.memberships m
   WHERE m.tenant_id = inv.tenant_id AND m.user_id = u.id AND m.workspace_id IS NOT DISTINCT FROM inv.workspace_id
     AND m.role_code = inv.role_code AND m.status <> 'revoked';
  IF m_status IS NOT NULL AND m_status <> 'active' THEN
    RAISE EXCEPTION 'you already hold this role, %', m_status USING ERRCODE = 'insufficient_privilege', HINT = 'identity.membership_suspended';
  END IF;
  IF mid IS NULL THEN
    INSERT INTO identity.memberships (tenant_id, user_id, workspace_id, role_code, status, granted_by)
    VALUES (inv.tenant_id, u.id, inv.workspace_id, inv.role_code, 'active', inv.invited_by) RETURNING id INTO mid;
  END IF;
  UPDATE identity.invitations SET status = 'accepted', accepted_by = u.id, accepted_at = now() WHERE id = inv.id;
  RETURN QUERY SELECT mid, inv.tenant_id, inv.workspace_id, inv.role_code, u.id, inv.id;
END
$$;
RESET ROLE;
REVOKE CREATE ON SCHEMA identity FROM thyron_enrol;
SET ROLE thyron_owner;
REVOKE ALL ON FUNCTION identity.accept_invitation(text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION identity.accept_invitation(text, text, text, text) TO thyron_app;

-- ---------------------------------------------------------------- onboarding
-- One call creates the customer (onboarding), its root organisation and the
-- first owner's invitation. Only an active THYRON super administrator.
CREATE OR REPLACE FUNCTION global.onboard_tenant(
  p_environment uuid, p_type text, p_edition text, p_legal_name text, p_registration_country text,
  p_owner_email text, p_token_sha256 text, p_expires_at timestamptz)
RETURNS TABLE (tenant_id uuid, organisation_id uuid, invitation_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid;
  previous text := current_setting('app.tenant_id', true);
  tid uuid := gen_random_uuid();
  oid uuid;
  iid uuid;
BEGIN
  IF NOT global.actor_is_operator('platform_super_admin') THEN
    RAISE EXCEPTION 'only an active THYRON super administrator onboards customers' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM national.environments e WHERE e.id = p_environment AND e.status IN ('pending', 'pending_validation', 'active')) THEN
    RAISE EXCEPTION 'customers are onboarded only into a live or prepared national environment'
      USING ERRCODE = 'check_violation', HINT = 'organisation.environment_not_active';
  END IF;
  PERFORM set_config('app.tenant_id', tid::text, true);
  INSERT INTO organisation.tenants (id, national_environment_id, tenant_type, edition, legal_name, registration_country, status)
  VALUES (tid, p_environment, p_type, p_edition, p_legal_name, p_registration_country, 'onboarding');
  INSERT INTO organisation.organisations (tenant_id, organisation_type, legal_name, status)
  VALUES (tid, CASE p_type WHEN 'agency' THEN 'agency' ELSE p_type END, p_legal_name, 'active') RETURNING id INTO oid;
  INSERT INTO identity.invitations (tenant_id, email, role_code, invited_by_operator, token_sha256, expires_at)
  VALUES (tid, lower(p_owner_email), 'tenant_owner', actor, p_token_sha256, p_expires_at) RETURNING id INTO iid;
  PERFORM set_config('app.tenant_id', COALESCE(previous, ''), true);
  RETURN QUERY SELECT tid, oid, iid;
END
$$;
REVOKE ALL ON FUNCTION global.onboard_tenant(uuid, text, text, text, text, text, text, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION global.onboard_tenant(uuid, text, text, text, text, text, text, timestamptz) TO thyron_platform_admin;

-- ---------------------------------------------------------------- organisation structure
-- Structure is the tenant owner's to change (S-007 in the database, not only the API).
CREATE OR REPLACE FUNCTION organisation.check_structure_authority() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF current_user = 'thyron_app' AND NOT identity.actor_is_tenant_owner(NEW.tenant_id) THEN
    RAISE EXCEPTION 'only the customer''s owner changes its organisation structure'
      USING ERRCODE = 'insufficient_privilege', HINT = 'organisation.owner_required';
  END IF;
  RETURN NEW;
END
$$;
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['organisation.organisations', 'organisation.unit_levels', 'organisation.units', 'organisation.workspaces', 'agency.client_engagements'] LOOP
    EXECUTE format('CREATE TRIGGER structure_authority BEFORE INSERT OR UPDATE ON %s FOR EACH ROW EXECUTE FUNCTION organisation.check_structure_authority()', t);
  END LOOP;
END
$$;

-- Client organisations belong to agencies; engagements are with client organisations.
CREATE OR REPLACE FUNCTION organisation.check_organisation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.is_agency_client AND NOT EXISTS (SELECT 1 FROM organisation.tenants t WHERE t.id = NEW.tenant_id AND t.tenant_type = 'agency') THEN
    RAISE EXCEPTION 'only an agency has client organisations' USING ERRCODE = 'check_violation', HINT = 'agency.not_an_agency';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.is_agency_client <> OLD.is_agency_client THEN
    RAISE EXCEPTION 'whether an organisation is an agency client never changes' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.parent_organisation_id = NEW.id THEN
    RAISE EXCEPTION 'an organisation cannot be its own parent' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER organisations_rules BEFORE INSERT OR UPDATE ON organisation.organisations
  FOR EACH ROW EXECUTE FUNCTION organisation.check_organisation();

CREATE OR REPLACE FUNCTION agency.check_engagement() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM organisation.organisations o WHERE o.id = NEW.client_organisation_id AND o.is_agency_client) THEN
    RAISE EXCEPTION 'an engagement is with a client organisation of the agency' USING ERRCODE = 'check_violation', HINT = 'agency.not_a_client';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.client_organisation_id <> OLD.client_organisation_id THEN
    RAISE EXCEPTION 'an engagement''s client never changes' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.status <> OLD.status AND NOT (
       (OLD.status = 'draft'  AND NEW.status IN ('active', 'terminated'))
    OR (OLD.status = 'active' AND NEW.status IN ('ended', 'terminated'))) THEN
    RAISE EXCEPTION 'engagement status cannot change from % to %', OLD.status, NEW.status USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER engagements_rules BEFORE INSERT OR UPDATE ON agency.client_engagements
  FOR EACH ROW EXECUTE FUNCTION agency.check_engagement();

-- A workspace's unit is a unit of the same organisation; an archived workspace is final.
CREATE OR REPLACE FUNCTION organisation.check_workspace() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.unit_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM organisation.units u WHERE u.id = NEW.unit_id AND u.organisation_id = NEW.organisation_id) THEN
    RAISE EXCEPTION 'the workspace''s unit belongs to another organisation' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF NEW.organisation_id <> OLD.organisation_id THEN
      RAISE EXCEPTION 'a workspace never moves to another organisation' USING ERRCODE = 'check_violation';
    END IF;
    IF OLD.status = 'archived' AND NEW IS DISTINCT FROM OLD THEN
      RAISE EXCEPTION 'an archived workspace cannot change' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER workspaces_rules BEFORE INSERT OR UPDATE ON organisation.workspaces
  FOR EACH ROW EXECUTE FUNCTION organisation.check_workspace();

-- A level label is not empty and level numbers do not repeat (UNIQUE already); units never change organisation.
ALTER TABLE organisation.unit_levels ADD CONSTRAINT label_not_empty CHECK (length(trim(label)) BETWEEN 1 AND 80);
ALTER TABLE organisation.units ADD CONSTRAINT name_not_empty CHECK (length(trim(name)) BETWEEN 1 AND 160);

-- ---------------------------------------------------------------- commercial records
-- Contracts: a lifecycle, and fixed terms once signed (changes go through amendments).
CREATE OR REPLACE FUNCTION commercial.check_contract() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status NOT IN ('draft', 'negotiation') AND current_user = 'thyron_commercial_admin' THEN
      RAISE EXCEPTION 'a contract is recorded as a draft and then signed' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.tenant_id <> OLD.tenant_id THEN
    RAISE EXCEPTION 'a contract never moves to another customer' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status <> OLD.status AND NOT (
       (OLD.status = 'draft'       AND NEW.status IN ('negotiation', 'signed', 'terminated'))
    OR (OLD.status = 'negotiation' AND NEW.status IN ('draft', 'signed', 'terminated'))
    OR (OLD.status = 'signed'      AND NEW.status IN ('active', 'terminated'))
    OR (OLD.status = 'active'      AND NEW.status IN ('expired', 'terminated'))) THEN
    RAISE EXCEPTION 'contract status cannot change from % to %', OLD.status, NEW.status USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status IN ('signed', 'active', 'expired', 'terminated') AND (
       NEW.reference <> OLD.reference OR NEW.contract_type <> OLD.contract_type OR NEW.approval_authority <> OLD.approval_authority
    OR NEW.approved_by IS DISTINCT FROM OLD.approved_by OR NEW.signed_at IS DISTINCT FROM OLD.signed_at
    OR NEW.term_start IS DISTINCT FROM OLD.term_start OR NEW.term_end IS DISTINCT FROM OLD.term_end
    OR NEW.currency <> OLD.currency OR NEW.total_contract_value_minor IS DISTINCT FROM OLD.total_contract_value_minor) THEN
    RAISE EXCEPTION 'a signed contract''s terms are changed only by amendment' USING ERRCODE = 'check_violation', HINT = 'commercial.contract_signed';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER contracts_rules BEFORE INSERT OR UPDATE ON commercial.contracts
  FOR EACH ROW EXECUTE FUNCTION commercial.check_contract();

-- Licences: only under a signed contract; terms fixed once issued; a lifecycle.
CREATE OR REPLACE FUNCTION commercial.check_licence() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' OR NEW.contract_id <> OLD.contract_id THEN
    IF NOT EXISTS (SELECT 1 FROM commercial.contracts c WHERE c.id = NEW.contract_id AND c.status IN ('signed', 'active')) THEN
      RAISE EXCEPTION 'a licence is issued only under a signed contract' USING ERRCODE = 'check_violation', HINT = 'commercial.contract_not_signed';
    END IF;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF NEW.tenant_id <> OLD.tenant_id OR NEW.contract_id <> OLD.contract_id OR NEW.licence_model <> OLD.licence_model OR NEW.edition <> OLD.edition
       OR NEW.licensed_entity <> OLD.licensed_entity OR NEW.licensed_version_scope IS DISTINCT FROM OLD.licensed_version_scope
       OR NEW.term_months IS DISTINCT FROM OLD.term_months OR NEW.term_start <> OLD.term_start OR NEW.term_end IS DISTINCT FROM OLD.term_end
       OR NEW.exclusive <> OLD.exclusive OR NEW.transferable <> OLD.transferable THEN
      RAISE EXCEPTION 'a licence''s terms never change: issue a new licence' USING ERRCODE = 'check_violation', HINT = 'commercial.licence_terms_fixed';
    END IF;
    IF NEW.status <> OLD.status AND NOT (
         (OLD.status = 'pending'   AND NEW.status IN ('active', 'terminated'))
      OR (OLD.status = 'active'    AND NEW.status IN ('suspended', 'terminated'))
      OR (OLD.status = 'suspended' AND NEW.status IN ('active', 'terminated'))) THEN
      RAISE EXCEPTION 'licence status cannot change from % to %', OLD.status, NEW.status USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER licences_rules BEFORE INSERT OR UPDATE ON commercial.licences
  FOR EACH ROW EXECUTE FUNCTION commercial.check_licence();

-- Module entitlements: an active licence, a module that is not withdrawn, and
-- availability in the customer's country. Activation and deactivation are
-- recorded; what an entitlement is for never changes.
CREATE OR REPLACE FUNCTION commercial.check_entitlement() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  avail text;
  m_status text;
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW.tenant_id <> OLD.tenant_id OR NEW.licence_id <> OLD.licence_id
       OR NEW.module_code <> OLD.module_code OR NEW.workspace_id IS DISTINCT FROM OLD.workspace_id) THEN
    RAISE EXCEPTION 'an entitlement''s customer, licence, module and workspace never change' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.enabled AND (TG_OP = 'INSERT' OR NOT OLD.enabled) THEN
    IF NOT EXISTS (SELECT 1 FROM commercial.licences l WHERE l.id = NEW.licence_id AND l.status = 'active'
                      AND (l.term_end IS NULL OR l.term_end > current_date)) THEN
      RAISE EXCEPTION 'a module is activated only under an active licence' USING ERRCODE = 'check_violation', HINT = 'commercial.licence_not_active';
    END IF;
    SELECT status INTO m_status FROM global.service_modules WHERE code = NEW.module_code;
    IF m_status = 'withdrawn' THEN
      RAISE EXCEPTION 'module % is withdrawn', NEW.module_code USING ERRCODE = 'check_violation', HINT = 'commercial.module_withdrawn';
    END IF;
    SELECT s.status INTO avail
      FROM organisation.tenants t JOIN national.service_availability s ON s.environment_id = t.national_environment_id
     WHERE t.id = NEW.tenant_id AND s.module_code = NEW.module_code;
    IF avail IS NULL OR avail = 'unavailable' THEN
      RAISE EXCEPTION 'module % is not available in the customer''s country', NEW.module_code
        USING ERRCODE = 'check_violation', HINT = 'commercial.module_not_available_nationally';
    END IF;
    IF TG_OP = 'UPDATE' THEN
      NEW.activated_at := now();
      NEW.deactivated_at := NULL;
    END IF;
  ELSIF TG_OP = 'UPDATE' AND OLD.enabled AND NOT NEW.enabled THEN
    NEW.deactivated_at := now();
  END IF;
  RETURN NEW;
END
$$;
-- Named to run after module_entitlements_category (triggers fire in name order).
CREATE TRIGGER module_entitlements_rules BEFORE INSERT OR UPDATE ON commercial.module_entitlements
  FOR EACH ROW EXECUTE FUNCTION commercial.check_entitlement();

-- module_enabled() also needs a live customer and national availability, so a
-- country withdrawing a module, or a suspended customer, stops it at once.
CREATE OR REPLACE FUNCTION security.module_enabled(p_module text) RETURNS boolean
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
       AND (e.workspace_id IS NULL OR e.workspace_id = security.current_workspace_id())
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

-- The application reads commercial records but no longer writes them. It may
-- still record a customer's acceptance of a milestone and request exports.
REVOKE INSERT, UPDATE ON commercial.contracts, commercial.contract_amendments, commercial.contract_documents,
  commercial.licences, commercial.licence_entitlements, commercial.module_entitlements, commercial.maintenance_periods,
  commercial.deployment_registrations, commercial.usage_limits, commercial.sla_commitments, commercial.contract_milestones,
  billing.invoices, billing.payments
  FROM thyron_app;
GRANT UPDATE (accepted_at, accepted_by) ON commercial.contract_milestones TO thyron_app;

-- THYRON commercial administration: the customer list and commercial records, no customer content.
GRANT USAGE ON SCHEMA commercial, billing, organisation, global, national, security, compliance, events TO thyron_commercial_admin;
GRANT SELECT ON organisation.tenants, global.service_modules, global.countries, national.service_availability TO thyron_commercial_admin;
GRANT SELECT (id, tenant_id, organisation_id, name, status) ON organisation.workspaces TO thyron_commercial_admin;
GRANT SELECT (id, country_id, name, status) ON national.environments TO thyron_commercial_admin;
GRANT SELECT ON commercial.platform_addon_approvals TO thyron_commercial_admin;
GRANT SELECT, INSERT, UPDATE ON commercial.contracts, commercial.contract_amendments, commercial.licences, commercial.licence_entitlements,
  commercial.module_entitlements, commercial.maintenance_periods, commercial.deployment_registrations, commercial.usage_limits,
  commercial.sla_commitments, commercial.contract_milestones, billing.invoices, billing.payments TO thyron_commercial_admin;
GRANT INSERT ON compliance.audit_events, events.outbox TO thyron_commercial_admin;
GRANT EXECUTE ON FUNCTION security.module_enabled(text) TO thyron_commercial_admin;
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['commercial.contracts', 'commercial.contract_amendments', 'commercial.licences', 'commercial.licence_entitlements',
      'commercial.module_entitlements', 'commercial.maintenance_periods', 'commercial.deployment_registrations', 'commercial.usage_limits',
      'commercial.sla_commitments', 'commercial.contract_milestones', 'billing.invoices', 'billing.payments'] LOOP
    EXECUTE format('CREATE POLICY commercial_admin_all ON %s FOR ALL TO thyron_commercial_admin USING (true) WITH CHECK (true)', t);
  END LOOP;
END
$$;
CREATE POLICY commercial_admin_read ON organisation.tenants FOR SELECT TO thyron_commercial_admin USING (true);
CREATE POLICY commercial_admin_read ON organisation.workspaces FOR SELECT TO thyron_commercial_admin USING (true);
CREATE POLICY commercial_admin_read ON national.service_availability FOR SELECT TO thyron_commercial_admin USING (true);
CREATE POLICY commercial_admin_read ON national.environments FOR SELECT TO thyron_commercial_admin USING (true);
CREATE POLICY commercial_admin_read ON commercial.platform_addon_approvals FOR SELECT TO thyron_commercial_admin USING (true);
CREATE POLICY audit_commercial_admin_insert ON compliance.audit_events FOR INSERT TO thyron_commercial_admin WITH CHECK (tenant_id IS NULL);
CREATE POLICY outbox_commercial_admin_insert ON events.outbox FOR INSERT TO thyron_commercial_admin WITH CHECK (tenant_id IS NULL);

RESET ROLE;
