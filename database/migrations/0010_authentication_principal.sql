-- THYRON database migration 0010: resolving a signed-in principal.
-- Milestone M1. When a request arrives, the API knows only the identity
-- provider's subject (the OIDC "sub" claim). It must find the user and their
-- active memberships *before* any tenant context exists, but row-level
-- security (correctly) shows nothing without a tenant context.
--
-- A narrow role, thyron_authn, may read users and active memberships for
-- this one purpose. It owns the single SECURITY DEFINER function below and
-- nothing else; applications can call the function but cannot read the
-- tables through that role. The function returns only the caller's own
-- principal, never a list of users.
SET ROLE thyron_owner;

RESET ROLE;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'thyron_authn') THEN
    CREATE ROLE thyron_authn NOLOGIN;
  END IF;
END
$$;
GRANT thyron_authn TO thyron_owner;   -- so migrations can create objects owned by it
SET ROLE thyron_owner;

GRANT USAGE ON SCHEMA identity, organisation, security TO thyron_authn;
GRANT SELECT ON identity.users, identity.memberships, identity.roles, organisation.tenants, organisation.workspaces TO thyron_authn;

CREATE POLICY authn_lookup ON identity.users       FOR SELECT TO thyron_authn USING (true);
CREATE POLICY authn_lookup ON identity.memberships FOR SELECT TO thyron_authn
  USING (status = 'active' AND (expires_at IS NULL OR expires_at > now()));
CREATE POLICY authn_lookup ON organisation.tenants    FOR SELECT TO thyron_authn USING (status = 'active');
CREATE POLICY authn_lookup ON organisation.workspaces FOR SELECT TO thyron_authn USING (status = 'active');

-- One row per active membership of the user with this subject. A user who
-- exists but is not active, or has no active membership in an active tenant,
-- gets no rows; the API then refuses the request.
CREATE OR REPLACE FUNCTION identity.resolve_principal(p_subject text)
RETURNS TABLE (
  user_id       uuid,
  display_name  text,
  mfa_enrolled  boolean,
  membership_id uuid,
  tenant_id     uuid,
  tenant_type   text,
  workspace_id  uuid,
  role_code     text,
  role_scope    text,
  permissions   text[]
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT u.id, u.display_name, u.mfa_enrolled, m.id, m.tenant_id, t.tenant_type,
         m.workspace_id, m.role_code, r.scope, r.permissions
    FROM identity.users u
    JOIN identity.memberships m   ON m.user_id = u.id
    JOIN organisation.tenants t   ON t.id = m.tenant_id
    JOIN identity.roles r         ON r.code = m.role_code
    LEFT JOIN organisation.workspaces w ON w.id = m.workspace_id
   WHERE u.external_identity_id = p_subject
     AND u.status = 'active'
     AND (m.workspace_id IS NULL OR w.id IS NOT NULL)
   ORDER BY m.tenant_id, m.workspace_id NULLS FIRST, m.role_code
$$;
-- Changing the owner needs CREATE on the schema for a moment; it is revoked again at once.
GRANT CREATE ON SCHEMA identity TO thyron_authn;
ALTER FUNCTION identity.resolve_principal(text) OWNER TO thyron_authn;
REVOKE CREATE ON SCHEMA identity FROM thyron_authn;
REVOKE ALL ON FUNCTION identity.resolve_principal(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION identity.resolve_principal(text) TO thyron_app;

RESET ROLE;
