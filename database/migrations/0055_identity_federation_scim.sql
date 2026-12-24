-- THYRON database migration 0055: single sign-on with the customer's
-- identity provider and SCIM 2.0 provisioning (milestone M21, workstream E,
-- D-43; premium upgrade review item 191).
--
--   * identity.identity_providers: the customer's own identity provider
--     (OIDC or SAML), brokered by THYRON's customer identity provider
--     (Keycloak, docs/identity/guide-keycloak.md) under an alias of the
--     tenant. Requested by the tenant owner, or by THYRON staff on the
--     customer's behalf, and approved by a THYRON super administrator who
--     did not request it; only then applied to the broker. Settings hold
--     public values only (issuer, client id, entity id, addresses,
--     certificate fingerprints); an OIDC client secret is a vault
--     reference, never a value.
--   * identity.scim_tokens: the customer's SCIM bearer tokens, stored as
--     their SHA-256 only and shown once; at most two live (rotation), bound
--     to an active identity provider of the tenant.
--   * identity.scim_users, scim_groups, scim_group_members: the SCIM
--     resources the customer's provider writes. A group grants nothing
--     until the tenant owner maps it to a role (and a workspace for
--     workspace roles); never the tenant owner or the guest role. The
--     memberships SCIM grants are marked (identity.memberships.provisioned_by)
--     and reconciled on every change: a person leaves a group or is
--     deactivated and those memberships are revoked at once; memberships
--     from invitations are never touched by SCIM.
--   * Every SCIM call is written by functions that take the token's hash,
--     never a tenant id, so a caller can only reach the tenant its token
--     belongs to.
SET ROLE thyron_owner;

-- ======================================================================
-- 1. The customer's identity providers
-- ======================================================================
CREATE OR REPLACE FUNCTION identity.valid_idp_settings(p_protocol text, s jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_typeof(s) = 'object' AND pg_column_size(s) <= 8192 AND CASE p_protocol
    WHEN 'oidc' THEN s ?& ARRAY['issuer', 'client_id']
      AND NOT EXISTS (SELECT 1 FROM jsonb_object_keys(s) k WHERE k NOT IN ('issuer', 'client_id', 'scopes', 'discovery_url', 'pkce'))
      AND (s ->> 'issuer') ~ '^https://[^\s/@]+(/[^\s]*)?$' AND length(s ->> 'client_id') BETWEEN 1 AND 255
      AND (NOT s ? 'discovery_url' OR (s ->> 'discovery_url') ~ '^https://[^\s/@]+(/[^\s]*)?$')
    WHEN 'saml' THEN s ?& ARRAY['entity_id', 'sso_url', 'signing_certificate_sha256']
      AND NOT EXISTS (SELECT 1 FROM jsonb_object_keys(s) k WHERE k NOT IN ('entity_id', 'sso_url', 'metadata_url', 'signing_certificate_sha256', 'name_id_format'))
      AND length(s ->> 'entity_id') BETWEEN 3 AND 500 AND (s ->> 'sso_url') ~ '^https://[^\s/@]+(/[^\s]*)?$'
      AND (s ->> 'signing_certificate_sha256') ~ '^[0-9a-f]{64}$'
      AND (NOT s ? 'metadata_url' OR (s ->> 'metadata_url') ~ '^https://[^\s/@]+(/[^\s]*)?$')
    ELSE false END
$$;

CREATE OR REPLACE FUNCTION identity.valid_email_domains(d text[]) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$
  SELECT NOT EXISTS (SELECT 1 FROM unnest(d) x WHERE x IS NULL OR x !~ '^[a-z0-9-]+(\.[a-z0-9-]+)+$' OR length(x) > 253)
$$;

CREATE TABLE identity.identity_providers (
    id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id             uuid NOT NULL REFERENCES organisation.tenants(id),
    -- The broker's alias: unique across the deployment, chosen by the database from the tenant.
    alias                 text NOT NULL UNIQUE CHECK (alias ~ '^t[0-9a-f]{8}-[a-z0-9-]{2,40}$'),
    protocol              text NOT NULL CHECK (protocol IN ('oidc', 'saml')),
    display_name          text NOT NULL CHECK (length(btrim(display_name)) BETWEEN 2 AND 100),
    settings              jsonb NOT NULL,
    client_secret_ref     text CHECK (client_secret_ref ~ '^vault://[A-Za-z0-9/_.-]{1,250}$'),
    -- E-mail domains whose people are sent to this provider (home-realm discovery).
    email_domains         text[] NOT NULL DEFAULT '{}' CHECK (cardinality(email_domains) <= 20),
    status                text NOT NULL DEFAULT 'requested' CHECK (status IN ('requested', 'refused', 'approved', 'active', 'failed', 'disabled')),
    requested_by          uuid REFERENCES identity.users(id),
    requested_by_operator uuid REFERENCES global.platform_operators(id),
    requested_at          timestamptz NOT NULL DEFAULT now(),
    decided_by_operator   uuid REFERENCES global.platform_operators(id),
    decided_at            timestamptz,
    decision_note         text CHECK (length(btrim(decision_note)) BETWEEN 5 AND 1000),
    applied_at            timestamptz,
    last_error            text CHECK (length(last_error) <= 500),
    last_error_at         timestamptz,
    disabled_reason       text CHECK (length(btrim(disabled_reason)) BETWEEN 5 AND 500),
    updated_at            timestamptz NOT NULL DEFAULT now(),
    UNIQUE (id, tenant_id),
    CONSTRAINT idp_settings CHECK (identity.valid_idp_settings(protocol, settings)),
    CONSTRAINT idp_requested_by_one CHECK (num_nonnulls(requested_by, requested_by_operator) = 1),
    CONSTRAINT idp_two_people CHECK (decided_by_operator IS NULL OR decided_by_operator IS DISTINCT FROM requested_by_operator),
    CONSTRAINT idp_decided CHECK (status NOT IN ('refused', 'approved', 'active', 'failed') OR decided_by_operator IS NOT NULL),
    CONSTRAINT idp_secret_oidc CHECK (protocol = 'oidc' OR client_secret_ref IS NULL),
    CONSTRAINT idp_domains CHECK (identity.valid_email_domains(email_domains))
);
CREATE UNIQUE INDEX identity_providers_one_live ON identity.identity_providers (tenant_id, protocol, (settings ->> 'issuer'), (settings ->> 'entity_id'))
  WHERE status IN ('requested', 'approved', 'active');
ALTER TABLE identity.identity_providers ENABLE ROW LEVEL SECURITY;
ALTER TABLE identity.identity_providers FORCE ROW LEVEL SECURITY;
REVOKE ALL ON identity.identity_providers FROM PUBLIC;
CREATE POLICY tenant_isolation ON identity.identity_providers FOR ALL TO thyron_app, thyron_worker, thyron_owner
  USING (tenant_id = security.current_tenant_id()) WITH CHECK (tenant_id = security.current_tenant_id());
CREATE POLICY staff_review ON identity.identity_providers FOR ALL TO thyron_owner
  USING (current_setting('thyron.idp_review', true) = 'on') WITH CHECK (current_setting('thyron.idp_review', true) = 'on');
GRANT SELECT ON identity.identity_providers TO thyron_app, thyron_worker;

-- The broker alias: the tenant's first eight hex digits and a slug of the name.
CREATE OR REPLACE FUNCTION identity.idp_alias(p_tenant uuid, p_name text) RETURNS text
LANGUAGE sql IMMUTABLE AS $$
  SELECT 't' || substr(replace(p_tenant::text, '-', ''), 1, 8) || '-'
         || COALESCE(NULLIF(left(btrim(regexp_replace(lower(p_name), '[^a-z0-9]+', '-', 'g'), '-'), 32), ''), 'idp')
         || '-' || substr(md5(random()::text), 1, 6)
$$;

-- A tenant owner asks for their provider to be brokered.
CREATE OR REPLACE FUNCTION identity.request_identity_provider(p_protocol text, p_name text, p_settings jsonb, p_secret_ref text, p_domains text[]) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE t uuid := security.current_tenant_id(); actor uuid := security.current_actor_id(); id uuid;
BEGIN
  IF t IS NULL OR actor IS NULL OR NOT identity.actor_is_tenant_owner(t) THEN
    RAISE EXCEPTION 'the tenant owner asks for single sign-on' USING ERRCODE = 'insufficient_privilege', HINT = 'identity.sso_not_permitted';
  END IF;
  INSERT INTO identity.identity_providers (tenant_id, alias, protocol, display_name, settings, client_secret_ref, email_domains, requested_by)
  VALUES (t, identity.idp_alias(t, p_name), p_protocol, btrim(p_name), p_settings, p_secret_ref,
          COALESCE(ARRAY(SELECT DISTINCT lower(btrim(d)) FROM unnest(p_domains) d), '{}'), actor)
  RETURNING identity_providers.id INTO id;
  INSERT INTO events.outbox (tenant_id, event_type, aggregate_type, aggregate_id, actor_type, actor_id, payload)
  VALUES (t, 'identity.provider.requested', 'identity_provider', id, 'user', actor::text, jsonb_build_object('identity_provider_id', id, 'protocol', p_protocol));
  RETURN id;
END
$$;

-- The tenant owner disables a provider (the broker is updated by the API).
CREATE OR REPLACE FUNCTION identity.disable_identity_provider(p_id uuid, p_reason text) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE t uuid := security.current_tenant_id(); r record;
BEGIN
  IF t IS NULL OR NOT identity.actor_is_tenant_owner(t) THEN
    RAISE EXCEPTION 'the tenant owner disables single sign-on' USING ERRCODE = 'insufficient_privilege', HINT = 'identity.sso_not_permitted';
  END IF;
  IF p_reason IS NULL OR length(btrim(p_reason)) < 5 THEN
    RAISE EXCEPTION 'give a reason' USING ERRCODE = 'check_violation', HINT = 'identity.reason_required';
  END IF;
  SELECT x.* INTO r FROM identity.identity_providers x WHERE x.id = p_id AND x.tenant_id = t FOR UPDATE;
  IF r.id IS NULL THEN RAISE EXCEPTION 'no such provider' USING ERRCODE = 'no_data_found', HINT = 'request.not_found'; END IF;
  IF r.status IN ('refused', 'disabled') THEN
    RAISE EXCEPTION 'this provider is not in use' USING ERRCODE = 'check_violation', HINT = 'identity.sso_not_open';
  END IF;
  UPDATE identity.identity_providers SET status = 'disabled', disabled_reason = btrim(p_reason), updated_at = now() WHERE id = p_id;
  UPDATE identity.scim_tokens SET revoked_at = now(), revoke_reason = 'identity provider disabled' WHERE identity_provider_id = p_id AND revoked_at IS NULL;
  RETURN r.alias;
END
$$;

-- THYRON staff: the requests to review, and their decision. A super
-- administrator decides; never the one who requested it on the customer's
-- behalf. Staff see the request's public settings only.
CREATE OR REPLACE FUNCTION global.list_identity_provider_requests(p_status text)
RETURNS TABLE (id uuid, tenant_id uuid, tenant_name text, alias text, protocol text, display_name text, settings jsonb, has_client_secret boolean,
               email_domains text[], status text, requested_at timestamptz, requested_by_operator uuid, decided_by_operator uuid, decided_at timestamptz,
               decision_note text, applied_at timestamptz, last_error text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
BEGIN
  IF NOT EXISTS (SELECT 1 FROM global.platform_operators o WHERE o.id = NULLIF(current_setting('app.actor_id', true), '')::uuid
                    AND o.status = 'active' AND o.role_code IN ('platform_super_admin', 'platform_operator')) THEN
    RAISE EXCEPTION 'THYRON platform staff only' USING ERRCODE = 'insufficient_privilege', HINT = 'global.not_permitted';
  END IF;
  PERFORM set_config('thyron.idp_review', 'on', true);
  PERFORM set_config('thyron.switch_lookup', 'on', true);
  RETURN QUERY SELECT p.id, p.tenant_id, t.legal_name, p.alias, p.protocol, p.display_name, p.settings, p.client_secret_ref IS NOT NULL, p.email_domains,
                      p.status, p.requested_at, p.requested_by_operator, p.decided_by_operator, p.decided_at, p.decision_note, p.applied_at, p.last_error
                 FROM identity.identity_providers p JOIN organisation.tenants t ON t.id = p.tenant_id
                WHERE p_status IS NULL OR p.status = p_status ORDER BY p.requested_at DESC LIMIT 500;
END
$$;

CREATE OR REPLACE FUNCTION global.request_identity_provider(p_tenant uuid, p_protocol text, p_name text, p_settings jsonb, p_secret_ref text, p_domains text[]) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE op uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid; id uuid;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM global.platform_operators o WHERE o.id = op AND o.status = 'active' AND o.role_code = 'platform_super_admin') THEN
    RAISE EXCEPTION 'a THYRON super administrator configures single sign-on for a customer' USING ERRCODE = 'insufficient_privilege', HINT = 'global.not_permitted';
  END IF;
  PERFORM set_config('thyron.idp_review', 'on', true);
  INSERT INTO identity.identity_providers (tenant_id, alias, protocol, display_name, settings, client_secret_ref, email_domains, requested_by_operator)
  VALUES (p_tenant, identity.idp_alias(p_tenant, p_name), p_protocol, btrim(p_name), p_settings, p_secret_ref,
          COALESCE(ARRAY(SELECT DISTINCT lower(btrim(d)) FROM unnest(p_domains) d), '{}'), op)
  RETURNING identity_providers.id INTO id;
  PERFORM set_config('thyron.idp_review', '', true);
  RETURN id;
END
$$;

CREATE OR REPLACE FUNCTION global.decide_identity_provider(p_id uuid, p_approve boolean, p_note text)
RETURNS TABLE (id uuid, tenant_id uuid, alias text, protocol text, display_name text, settings jsonb, client_secret_ref text, email_domains text[], status text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
DECLARE op uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid; r record;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM global.platform_operators o WHERE o.id = op AND o.status = 'active' AND o.role_code = 'platform_super_admin') THEN
    RAISE EXCEPTION 'a THYRON super administrator decides' USING ERRCODE = 'insufficient_privilege', HINT = 'global.not_permitted';
  END IF;
  IF p_note IS NULL OR length(btrim(p_note)) < 5 THEN
    RAISE EXCEPTION 'a decision gives its reason' USING ERRCODE = 'check_violation', HINT = 'identity.reason_required';
  END IF;
  PERFORM set_config('thyron.idp_review', 'on', true);
  SELECT x.* INTO r FROM identity.identity_providers x WHERE x.id = p_id FOR UPDATE;
  IF r.id IS NULL THEN RAISE EXCEPTION 'no such request' USING ERRCODE = 'no_data_found', HINT = 'request.not_found'; END IF;
  IF r.requested_by_operator = op THEN
    RAISE EXCEPTION 'the requester cannot approve their own request' USING ERRCODE = 'insufficient_privilege', HINT = 'global.two_person_rule';
  END IF;
  IF r.status <> 'requested' THEN
    RAISE EXCEPTION 'the request was already decided' USING ERRCODE = 'check_violation', HINT = 'identity.sso_not_open';
  END IF;
  UPDATE identity.identity_providers x SET status = CASE WHEN p_approve THEN 'approved' ELSE 'refused' END, decided_by_operator = op, decided_at = now(),
         decision_note = btrim(p_note), updated_at = now() WHERE x.id = p_id;
  RETURN QUERY SELECT x.id, x.tenant_id, x.alias, x.protocol, x.display_name, x.settings, x.client_secret_ref, x.email_domains, x.status
                 FROM identity.identity_providers x WHERE x.id = p_id;
  PERFORM set_config('thyron.idp_review', '', true);
END
$$;

-- What applying an approved provider to the broker did: active, or failed (retried by approving again is not needed: the API retries).
CREATE OR REPLACE FUNCTION global.record_identity_provider_applied(p_id uuid, p_ok boolean, p_error text) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE s text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM global.platform_operators o WHERE o.id = NULLIF(current_setting('app.actor_id', true), '')::uuid
                    AND o.status = 'active' AND o.role_code IN ('platform_super_admin', 'platform_operator')) THEN
    RAISE EXCEPTION 'THYRON platform staff only' USING ERRCODE = 'insufficient_privilege', HINT = 'global.not_permitted';
  END IF;
  PERFORM set_config('thyron.idp_review', 'on', true);
  UPDATE identity.identity_providers x SET status = CASE WHEN p_ok THEN 'active' ELSE 'failed' END,
         applied_at = CASE WHEN p_ok THEN now() ELSE applied_at END,
         last_error = CASE WHEN p_ok THEN NULL ELSE left(p_error, 500) END, last_error_at = CASE WHEN p_ok THEN last_error_at ELSE now() END,
         updated_at = now()
   WHERE x.id = p_id AND x.status IN ('approved', 'failed', 'active') RETURNING x.status INTO s;
  PERFORM set_config('thyron.idp_review', '', true);
  RETURN s;
END
$$;
CREATE POLICY idp_review ON organisation.tenants FOR SELECT TO thyron_owner USING (current_setting('thyron.idp_review', true) = 'on');
REVOKE ALL ON FUNCTION identity.request_identity_provider(text, text, jsonb, text, text[]), identity.disable_identity_provider(uuid, text),
  global.list_identity_provider_requests(text), global.request_identity_provider(uuid, text, text, jsonb, text, text[]),
  global.decide_identity_provider(uuid, boolean, text), global.record_identity_provider_applied(uuid, boolean, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION identity.request_identity_provider(text, text, jsonb, text, text[]), identity.disable_identity_provider(uuid, text) TO thyron_app;
GRANT EXECUTE ON FUNCTION global.list_identity_provider_requests(text), global.request_identity_provider(uuid, text, text, jsonb, text, text[]),
  global.decide_identity_provider(uuid, boolean, text), global.record_identity_provider_applied(uuid, boolean, text) TO thyron_platform_admin;

-- ======================================================================
-- 2. SCIM tokens and resources
-- ======================================================================
CREATE TABLE identity.scim_tokens (
    id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id            uuid NOT NULL REFERENCES organisation.tenants(id),
    identity_provider_id uuid NOT NULL,
    -- Only the SHA-256 of the token; it is shown once. The prefix lets people tell tokens apart.
    token_sha256         text NOT NULL UNIQUE CHECK (token_sha256 ~ '^[0-9a-f]{64}$'),
    token_prefix         text NOT NULL CHECK (token_prefix ~ '^thyscim_[A-Za-z0-9_-]{4,8}$'),
    created_by           uuid NOT NULL REFERENCES identity.users(id),
    created_at           timestamptz NOT NULL DEFAULT now(),
    last_used_at         timestamptz,
    revoked_at           timestamptz,
    revoked_by           uuid REFERENCES identity.users(id),
    revoke_reason        text CHECK (length(btrim(revoke_reason)) BETWEEN 5 AND 500),
    FOREIGN KEY (identity_provider_id, tenant_id) REFERENCES identity.identity_providers(id, tenant_id)
);

CREATE TABLE identity.scim_users (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id     uuid NOT NULL REFERENCES organisation.tenants(id),
    user_id       uuid NOT NULL REFERENCES identity.users(id),
    external_id   text CHECK (length(external_id) BETWEEN 1 AND 255),
    user_name     text NOT NULL CHECK (length(btrim(user_name)) BETWEEN 1 AND 255),
    display_name  text CHECK (length(display_name) <= 200),
    email         text NOT NULL CHECK (email = lower(email) AND email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
    active        boolean NOT NULL DEFAULT true,
    created_at    timestamptz NOT NULL DEFAULT now(),
    updated_at    timestamptz NOT NULL DEFAULT now(),
    version       integer NOT NULL DEFAULT 1,
    UNIQUE (id, tenant_id),
    UNIQUE (tenant_id, user_name),
    UNIQUE (tenant_id, user_id)
);
CREATE UNIQUE INDEX scim_users_external ON identity.scim_users (tenant_id, external_id) WHERE external_id IS NOT NULL;

CREATE TABLE identity.scim_groups (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id     uuid NOT NULL REFERENCES organisation.tenants(id),
    display_name  text NOT NULL CHECK (length(btrim(display_name)) BETWEEN 1 AND 255),
    external_id   text CHECK (length(external_id) BETWEEN 1 AND 255),
    -- The THYRON role the group grants, set by the tenant owner; NULL: none yet.
    role_code     text REFERENCES identity.roles(code) CHECK (role_code IS NULL OR role_code NOT IN ('tenant_owner', 'external_counsel')),
    workspace_id  uuid,
    mapped_by     uuid REFERENCES identity.users(id),
    mapped_at     timestamptz,
    created_at    timestamptz NOT NULL DEFAULT now(),
    updated_at    timestamptz NOT NULL DEFAULT now(),
    version       integer NOT NULL DEFAULT 1,
    UNIQUE (id, tenant_id),
    UNIQUE (tenant_id, display_name),
    FOREIGN KEY (workspace_id, tenant_id) REFERENCES organisation.workspaces(id, tenant_id)
);

CREATE TABLE identity.scim_group_members (
    tenant_id    uuid NOT NULL REFERENCES organisation.tenants(id),
    group_id     uuid NOT NULL,
    scim_user_id uuid NOT NULL,
    added_at     timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (group_id, scim_user_id),
    FOREIGN KEY (group_id, tenant_id) REFERENCES identity.scim_groups(id, tenant_id) ON DELETE CASCADE,
    FOREIGN KEY (scim_user_id, tenant_id) REFERENCES identity.scim_users(id, tenant_id) ON DELETE CASCADE
);

ALTER TABLE identity.memberships
  ADD COLUMN provisioned_by text CHECK (provisioned_by IN ('scim')),
  ADD COLUMN scim_group_id  uuid,
  ADD CONSTRAINT memberships_scim_group CHECK ((provisioned_by IS NULL) = (scim_group_id IS NULL));

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['scim_tokens', 'scim_users', 'scim_groups', 'scim_group_members'] LOOP
    EXECUTE format('ALTER TABLE identity.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE identity.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON identity.%I FROM PUBLIC', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON identity.%I FOR ALL TO thyron_app, thyron_worker, thyron_owner
                      USING (tenant_id = security.current_tenant_id()) WITH CHECK (tenant_id = security.current_tenant_id())', t);
    EXECUTE format('CREATE POLICY scim_service ON identity.%I FOR ALL TO thyron_owner
                      USING (current_setting(''thyron.scim'', true) = tenant_id::text) WITH CHECK (current_setting(''thyron.scim'', true) = tenant_id::text)', t);
  END LOOP;
END $$;
-- A group mapped to a workspace role is seen from that workspace or the tenant.
ALTER POLICY tenant_isolation ON identity.scim_groups
  USING (tenant_id = security.current_tenant_id() AND (security.tenant_scope() OR workspace_id IS NULL OR workspace_id = security.current_workspace_id()))
  WITH CHECK (tenant_id = security.current_tenant_id() AND (security.tenant_scope() OR workspace_id IS NULL OR workspace_id = security.current_workspace_id()));
GRANT SELECT (id, tenant_id, identity_provider_id, token_prefix, created_by, created_at, last_used_at, revoked_at, revoked_by, revoke_reason),
      INSERT (tenant_id, identity_provider_id, token_sha256, token_prefix), UPDATE (revoked_at, revoke_reason)
  ON identity.scim_tokens TO thyron_app;
GRANT SELECT ON identity.scim_users, identity.scim_groups, identity.scim_group_members TO thyron_app, thyron_worker;
GRANT UPDATE (role_code, workspace_id) ON identity.scim_groups TO thyron_app;

-- Tokens: by the tenant owner, for an active provider of the tenant, at most two live.
CREATE OR REPLACE FUNCTION identity.check_scim_token() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid;
BEGIN
  IF current_user = 'thyron_app' AND (actor IS NULL OR NOT identity.actor_is_tenant_owner(NEW.tenant_id)) THEN
    RAISE EXCEPTION 'the tenant owner manages SCIM tokens' USING ERRCODE = 'insufficient_privilege', HINT = 'identity.scim_not_permitted';
  END IF;
  IF TG_OP = 'INSERT' THEN
    NEW.created_by := COALESCE(actor, NEW.created_by); NEW.created_at := now(); NEW.revoked_at := NULL; NEW.revoked_by := NULL; NEW.last_used_at := NULL;
    IF NOT EXISTS (SELECT 1 FROM identity.identity_providers p WHERE p.id = NEW.identity_provider_id AND p.tenant_id = NEW.tenant_id AND p.status = 'active') THEN
      RAISE EXCEPTION 'SCIM needs an active single sign-on provider' USING ERRCODE = 'check_violation', HINT = 'identity.sso_not_active';
    END IF;
    IF (SELECT count(*) FROM identity.scim_tokens s WHERE s.tenant_id = NEW.tenant_id AND s.revoked_at IS NULL) >= 2 THEN
      RAISE EXCEPTION 'at most two live SCIM tokens: revoke the older one' USING ERRCODE = 'check_violation', HINT = 'identity.scim_tokens_limit';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL
     OR (NEW.tenant_id, NEW.identity_provider_id, NEW.token_sha256, NEW.token_prefix, NEW.created_by, NEW.created_at)
        IS DISTINCT FROM (OLD.tenant_id, OLD.identity_provider_id, OLD.token_sha256, OLD.token_prefix, OLD.created_by, OLD.created_at) THEN
    IF NEW.last_used_at IS DISTINCT FROM OLD.last_used_at AND NEW.revoked_at IS NOT DISTINCT FROM OLD.revoked_at AND current_user <> 'thyron_app' THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'a SCIM token is only revoked, once' USING ERRCODE = 'check_violation', HINT = 'identity.immutable';
  END IF;
  NEW.revoked_at := now(); NEW.revoked_by := actor;
  RETURN NEW;
END
$$;
CREATE TRIGGER scim_tokens_rules BEFORE INSERT OR UPDATE ON identity.scim_tokens
  FOR EACH ROW EXECUTE FUNCTION identity.check_scim_token();

-- Mapping a group to a role: the tenant owner; never the owner or guest role; a workspace exactly for workspace roles.
CREATE OR REPLACE FUNCTION identity.check_scim_group() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid; sc text;
BEGIN
  IF current_user = 'thyron_app' THEN
    IF actor IS NULL OR NOT identity.actor_is_tenant_owner(NEW.tenant_id) THEN
      RAISE EXCEPTION 'the tenant owner maps groups to roles' USING ERRCODE = 'insufficient_privilege', HINT = 'identity.scim_not_permitted';
    END IF;
    NEW.mapped_by := actor; NEW.mapped_at := now();
  END IF;
  IF NEW.role_code IS NOT NULL THEN
    SELECT r.scope INTO sc FROM identity.roles r WHERE r.code = NEW.role_code;
    IF sc NOT IN ('tenant', 'workspace') OR (sc = 'workspace') <> (NEW.workspace_id IS NOT NULL) THEN
      RAISE EXCEPTION 'a workspace role names its workspace; a tenant role names none' USING ERRCODE = 'check_violation', HINT = 'identity.scim_mapping_invalid';
    END IF;
  ELSIF NEW.workspace_id IS NOT NULL THEN
    RAISE EXCEPTION 'a workspace without a role grants nothing' USING ERRCODE = 'check_violation', HINT = 'identity.scim_mapping_invalid';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER scim_groups_rules BEFORE INSERT OR UPDATE ON identity.scim_groups
  FOR EACH ROW EXECUTE FUNCTION identity.check_scim_group();

-- The token a SCIM request carries: its tenant and provider, if it is live
-- and the provider active and the tenant active. Marks it used.
CREATE OR REPLACE FUNCTION identity.resolve_scim_token(p_token_sha256 text)
RETURNS TABLE (token_id uuid, tenant_id uuid, identity_provider_id uuid, alias text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
DECLARE k record;
BEGIN
  PERFORM set_config('thyron.idp_review', 'on', true);
  SELECT s.id, s.tenant_id, s.identity_provider_id, p.alias, s.last_used_at INTO k
    FROM identity.scim_tokens s JOIN identity.identity_providers p ON p.id = s.identity_provider_id
    JOIN organisation.tenants t ON t.id = s.tenant_id
   WHERE s.token_sha256 = p_token_sha256 AND s.revoked_at IS NULL AND p.status = 'active' AND t.status = 'active';
  PERFORM set_config('thyron.idp_review', '', true);
  IF k.id IS NULL THEN RETURN; END IF;
  PERFORM set_config('thyron.scim', k.tenant_id::text, true);
  IF k.last_used_at IS NULL OR k.last_used_at < now() - interval '1 minute' THEN
    UPDATE identity.scim_tokens SET last_used_at = now() WHERE id = k.id;
  END IF;
  PERFORM set_config('thyron.scim', '', true);
  token_id := k.id; tenant_id := k.tenant_id; identity_provider_id := k.identity_provider_id; alias := k.alias;
  RETURN NEXT;
END
$$;
CREATE POLICY scim_token_lookup ON identity.scim_tokens FOR SELECT TO thyron_owner USING (current_setting('thyron.idp_review', true) = 'on');

-- Internal: the tenant of a live token, and the SCIM service context for the rest of the call.
CREATE OR REPLACE FUNCTION identity.scim_begin(p_token_sha256 text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE t uuid;
BEGIN
  SELECT r.tenant_id INTO t FROM identity.resolve_scim_token(p_token_sha256) r;
  IF t IS NULL THEN
    RAISE EXCEPTION 'not a live SCIM token' USING ERRCODE = 'insufficient_privilege', HINT = 'scim.unauthorized';
  END IF;
  PERFORM set_config('thyron.scim', t::text, true);
  RETURN t;
END
$$;
REVOKE ALL ON FUNCTION identity.scim_begin(text) FROM PUBLIC;

-- Brings a person's SCIM memberships in line with their groups' mappings:
-- adds the missing ones, revokes those no longer granted. Inactive: none.
CREATE OR REPLACE FUNCTION identity.scim_reconcile(p_tenant uuid, p_scim_user uuid) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE su record; d record; n integer := 0; previous text := current_setting('app.tenant_id', true);
        previous_scope text := current_setting('app.scope', true);
BEGIN
  IF current_setting('thyron.scim', true) IS DISTINCT FROM p_tenant::text THEN
    RAISE EXCEPTION 'SCIM service only' USING ERRCODE = 'insufficient_privilege', HINT = 'scim.unauthorized';
  END IF;
  SELECT x.* INTO su FROM identity.scim_users x WHERE x.id = p_scim_user AND x.tenant_id = p_tenant;
  IF su.id IS NULL THEN RETURN 0; END IF;
  PERFORM set_config('app.tenant_id', p_tenant::text, true);
  PERFORM set_config('app.scope', 'tenant', true);
  -- Revoke what is no longer granted.
  FOR d IN SELECT m.id FROM identity.memberships m
            WHERE m.tenant_id = p_tenant AND m.user_id = su.user_id AND m.provisioned_by = 'scim' AND m.status <> 'revoked'
              AND (NOT su.active OR NOT EXISTS (
                SELECT 1 FROM identity.scim_group_members gm JOIN identity.scim_groups g ON g.id = gm.group_id
                 WHERE gm.scim_user_id = su.id AND g.id = m.scim_group_id AND g.role_code = m.role_code
                   AND g.workspace_id IS NOT DISTINCT FROM m.workspace_id)) LOOP
    UPDATE identity.memberships SET status = 'revoked' WHERE id = d.id;
    n := n + 1;
  END LOOP;
  IF su.active THEN
    FOR d IN SELECT g.id AS group_id, g.role_code, g.workspace_id FROM identity.scim_group_members gm JOIN identity.scim_groups g ON g.id = gm.group_id
              WHERE gm.scim_user_id = su.id AND g.role_code IS NOT NULL
                AND NOT EXISTS (SELECT 1 FROM identity.memberships m WHERE m.tenant_id = p_tenant AND m.user_id = su.user_id
                                   AND m.role_code = g.role_code AND m.workspace_id IS NOT DISTINCT FROM g.workspace_id AND m.status <> 'revoked') LOOP
      INSERT INTO identity.memberships (tenant_id, user_id, workspace_id, role_code, status, provisioned_by, scim_group_id)
      VALUES (p_tenant, su.user_id, d.workspace_id, d.role_code, 'active', 'scim', d.group_id);
      n := n + 1;
    END LOOP;
  END IF;
  -- The caller's own context again (the owner's mapping request goes on in it).
  PERFORM set_config('app.tenant_id', COALESCE(previous, ''), true);
  PERFORM set_config('app.scope', COALESCE(previous_scope, ''), true);
  RETURN n;
END
$$;
REVOKE ALL ON FUNCTION identity.scim_reconcile(uuid, uuid) FROM PUBLIC;

CREATE POLICY scim_provision ON identity.users FOR ALL TO thyron_owner
  USING (COALESCE(current_setting('thyron.scim', true), '') <> '') WITH CHECK (COALESCE(current_setting('thyron.scim', true), '') <> '');

-- SCIM Users: create or replace (PUT/POST), with the subject the broker
-- gave the person. Returns the resource. Conflict on a taken userName.
CREATE OR REPLACE FUNCTION identity.scim_put_user(p_token_sha256 text, p_id uuid, p_subject text, p_user_name text, p_external_id text,
                                                  p_display_name text, p_email text, p_active boolean)
RETURNS TABLE (id uuid, user_id uuid, user_name text, external_id text, display_name text, email text, active boolean, created_at timestamptz,
               updated_at timestamptz, version integer, created boolean)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
DECLARE t uuid := identity.scim_begin(p_token_sha256); su record; uid uuid; made boolean := false;
BEGIN
  IF p_user_name IS NULL OR length(btrim(p_user_name)) = 0 OR p_email IS NULL OR p_subject IS NULL THEN
    RAISE EXCEPTION 'userName, an e-mail address and the broker''s subject are required' USING ERRCODE = 'check_violation', HINT = 'scim.invalid_value';
  END IF;
  SELECT x.* INTO su FROM identity.scim_users x WHERE x.id = p_id AND x.tenant_id = t FOR UPDATE;
  IF p_id IS NOT NULL AND su.id IS NULL THEN RAISE EXCEPTION 'no such user' USING ERRCODE = 'no_data_found', HINT = 'scim.not_found'; END IF;
  IF EXISTS (SELECT 1 FROM identity.scim_users x WHERE x.tenant_id = t AND x.user_name = btrim(p_user_name) AND x.id IS DISTINCT FROM p_id) THEN
    RAISE EXCEPTION 'userName is taken' USING ERRCODE = 'unique_violation', HINT = 'scim.uniqueness';
  END IF;
  SELECT u.id INTO uid FROM identity.users u WHERE u.external_identity_id = p_subject;
  IF uid IS NULL THEN
    INSERT INTO identity.users (external_identity_id, email, display_name, status, mfa_enrolled)
    VALUES (p_subject, lower(btrim(p_email)), NULLIF(btrim(p_display_name), ''), 'active', false) RETURNING identity.users.id INTO uid;
  END IF;
  IF su.id IS NULL THEN
    INSERT INTO identity.scim_users (tenant_id, user_id, external_id, user_name, display_name, email, active)
    VALUES (t, uid, p_external_id, btrim(p_user_name), NULLIF(btrim(p_display_name), ''), lower(btrim(p_email)), COALESCE(p_active, true))
    RETURNING * INTO su;
    made := true;
  ELSE
    UPDATE identity.scim_users x SET user_name = btrim(p_user_name), external_id = p_external_id, display_name = NULLIF(btrim(p_display_name), ''),
           email = lower(btrim(p_email)), active = COALESCE(p_active, true), updated_at = now(), version = x.version + 1
     WHERE x.id = su.id RETURNING * INTO su;
  END IF;
  PERFORM identity.scim_reconcile(t, su.id);
  INSERT INTO events.outbox (tenant_id, event_type, aggregate_type, aggregate_id, actor_type, actor_id, payload)
  VALUES (t, CASE WHEN made THEN 'identity.scim.user_created' WHEN su.active THEN 'identity.scim.user_updated' ELSE 'identity.scim.user_deactivated' END,
          'scim_user', su.id, 'service', 'scim', jsonb_build_object('scim_user_id', su.id, 'user_id', su.user_id, 'active', su.active));
  RETURN QUERY SELECT su.id, su.user_id, su.user_name, su.external_id, su.display_name, su.email, su.active, su.created_at, su.updated_at, su.version, made;
END
$$;
CREATE POLICY scim_outbox ON events.outbox FOR INSERT TO thyron_owner WITH CHECK (COALESCE(current_setting('thyron.scim', true), '') = tenant_id::text);

-- active=false (PATCH) or DELETE: the person's SCIM memberships are revoked; the record stays inactive.
CREATE OR REPLACE FUNCTION identity.scim_set_active(p_token_sha256 text, p_id uuid, p_active boolean) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE t uuid := identity.scim_begin(p_token_sha256); su record; n integer;
BEGIN
  UPDATE identity.scim_users x SET active = p_active, updated_at = now(), version = x.version + 1 WHERE x.id = p_id AND x.tenant_id = t RETURNING * INTO su;
  IF su.id IS NULL THEN RAISE EXCEPTION 'no such user' USING ERRCODE = 'no_data_found', HINT = 'scim.not_found'; END IF;
  n := identity.scim_reconcile(t, su.id);
  INSERT INTO events.outbox (tenant_id, event_type, aggregate_type, aggregate_id, actor_type, actor_id, payload)
  VALUES (t, CASE WHEN p_active THEN 'identity.scim.user_updated' ELSE 'identity.scim.user_deactivated' END, 'scim_user', su.id, 'service', 'scim',
          jsonb_build_object('scim_user_id', su.id, 'user_id', su.user_id, 'active', su.active));
  RETURN n;
END
$$;

-- SCIM Groups: create or replace with its members; members' memberships are reconciled.
CREATE OR REPLACE FUNCTION identity.scim_put_group(p_token_sha256 text, p_id uuid, p_display_name text, p_external_id text, p_members uuid[])
RETURNS TABLE (id uuid, display_name text, external_id text, role_code text, workspace_id uuid, members uuid[], created_at timestamptz,
               updated_at timestamptz, version integer, created boolean)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
DECLARE t uuid := identity.scim_begin(p_token_sha256); g record; made boolean := false; before uuid[]; m uuid;
BEGIN
  IF p_display_name IS NULL OR length(btrim(p_display_name)) = 0 THEN
    RAISE EXCEPTION 'displayName is required' USING ERRCODE = 'check_violation', HINT = 'scim.invalid_value';
  END IF;
  IF EXISTS (SELECT 1 FROM unnest(COALESCE(p_members, '{}')) x WHERE NOT EXISTS (SELECT 1 FROM identity.scim_users u WHERE u.id = x AND u.tenant_id = t)) THEN
    RAISE EXCEPTION 'a member is not a user of this tenant' USING ERRCODE = 'check_violation', HINT = 'scim.invalid_value';
  END IF;
  SELECT x.* INTO g FROM identity.scim_groups x WHERE x.id = p_id AND x.tenant_id = t FOR UPDATE;
  IF p_id IS NOT NULL AND g.id IS NULL THEN RAISE EXCEPTION 'no such group' USING ERRCODE = 'no_data_found', HINT = 'scim.not_found'; END IF;
  IF EXISTS (SELECT 1 FROM identity.scim_groups x WHERE x.tenant_id = t AND x.display_name = btrim(p_display_name) AND x.id IS DISTINCT FROM p_id) THEN
    RAISE EXCEPTION 'displayName is taken' USING ERRCODE = 'unique_violation', HINT = 'scim.uniqueness';
  END IF;
  IF g.id IS NULL THEN
    INSERT INTO identity.scim_groups (tenant_id, display_name, external_id) VALUES (t, btrim(p_display_name), p_external_id) RETURNING * INTO g;
    made := true; before := '{}';
  ELSE
    before := ARRAY(SELECT gm.scim_user_id FROM identity.scim_group_members gm WHERE gm.group_id = g.id);
    UPDATE identity.scim_groups x SET display_name = btrim(p_display_name), external_id = p_external_id, updated_at = now(), version = x.version + 1
     WHERE x.id = g.id RETURNING * INTO g;
  END IF;
  DELETE FROM identity.scim_group_members gm WHERE gm.group_id = g.id AND gm.scim_user_id <> ALL (COALESCE(p_members, '{}'));
  INSERT INTO identity.scim_group_members (tenant_id, group_id, scim_user_id) SELECT t, g.id, x FROM unnest(COALESCE(p_members, '{}')) x ON CONFLICT DO NOTHING;
  FOREACH m IN ARRAY ARRAY(SELECT DISTINCT y FROM unnest(before || COALESCE(p_members, '{}')) y) LOOP
    PERFORM identity.scim_reconcile(t, m);
  END LOOP;
  RETURN QUERY SELECT g.id, g.display_name, g.external_id, g.role_code, g.workspace_id,
                      ARRAY(SELECT gm.scim_user_id FROM identity.scim_group_members gm WHERE gm.group_id = g.id ORDER BY gm.scim_user_id),
                      g.created_at, g.updated_at, g.version, made;
END
$$;

CREATE OR REPLACE FUNCTION identity.scim_delete_group(p_token_sha256 text, p_id uuid) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE t uuid := identity.scim_begin(p_token_sha256); members uuid[]; m uuid; n integer := 0;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM identity.scim_groups x WHERE x.id = p_id AND x.tenant_id = t) THEN
    RAISE EXCEPTION 'no such group' USING ERRCODE = 'no_data_found', HINT = 'scim.not_found';
  END IF;
  members := ARRAY(SELECT gm.scim_user_id FROM identity.scim_group_members gm WHERE gm.group_id = p_id);
  DELETE FROM identity.scim_group_members gm WHERE gm.group_id = p_id;
  -- SCIM memberships keep the group id as history: point them nowhere new, then revoke.
  FOREACH m IN ARRAY members LOOP n := n + identity.scim_reconcile(t, m); END LOOP;
  UPDATE identity.scim_groups x SET role_code = NULL, workspace_id = NULL, display_name = '(deleted) ' || left(x.display_name, 200) || ' ' || x.id::text,
         updated_at = now(), version = x.version + 1 WHERE x.id = p_id;
  RETURN n;
END
$$;

-- When the tenant owner changes a group's mapping, its members are reconciled.
CREATE OR REPLACE FUNCTION identity.scim_group_remapped() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE m uuid; previous text := current_setting('thyron.scim', true);
BEGIN
  IF (NEW.role_code, NEW.workspace_id) IS NOT DISTINCT FROM (OLD.role_code, OLD.workspace_id) THEN RETURN NULL; END IF;
  PERFORM set_config('thyron.scim', NEW.tenant_id::text, true);
  FOR m IN SELECT gm.scim_user_id FROM identity.scim_group_members gm WHERE gm.group_id = NEW.id LOOP
    PERFORM identity.scim_reconcile(NEW.tenant_id, m);
  END LOOP;
  PERFORM set_config('thyron.scim', COALESCE(previous, ''), true);
  RETURN NULL;
END
$$;
CREATE TRIGGER scim_groups_remapped AFTER UPDATE OF role_code, workspace_id ON identity.scim_groups
  FOR EACH ROW EXECUTE FUNCTION identity.scim_group_remapped();

-- Reads for the SCIM service (list and get), limited to the token's tenant.
CREATE OR REPLACE FUNCTION identity.scim_list_users(p_token_sha256 text, p_user_name text, p_start integer, p_count integer)
RETURNS TABLE (id uuid, user_id uuid, user_name text, external_id text, display_name text, email text, active boolean, created_at timestamptz,
               updated_at timestamptz, version integer, groups uuid[], total bigint)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
DECLARE t uuid := identity.scim_begin(p_token_sha256);
BEGIN
  RETURN QUERY SELECT u.id, u.user_id, u.user_name, u.external_id, u.display_name, u.email, u.active, u.created_at, u.updated_at, u.version,
                      ARRAY(SELECT gm.group_id FROM identity.scim_group_members gm WHERE gm.scim_user_id = u.id ORDER BY gm.group_id),
                      count(*) OVER ()
                 FROM identity.scim_users u WHERE u.tenant_id = t AND (p_user_name IS NULL OR lower(u.user_name) = lower(p_user_name))
                ORDER BY u.created_at, u.id OFFSET GREATEST(COALESCE(p_start, 1), 1) - 1 LIMIT LEAST(GREATEST(COALESCE(p_count, 100), 0), 200);
END
$$;
CREATE OR REPLACE FUNCTION identity.scim_list_groups(p_token_sha256 text, p_display_name text, p_start integer, p_count integer)
RETURNS TABLE (id uuid, display_name text, external_id text, role_code text, workspace_id uuid, members uuid[], created_at timestamptz,
               updated_at timestamptz, version integer, total bigint)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
DECLARE t uuid := identity.scim_begin(p_token_sha256);
BEGIN
  RETURN QUERY SELECT g.id, g.display_name, g.external_id, g.role_code, g.workspace_id,
                      ARRAY(SELECT gm.scim_user_id FROM identity.scim_group_members gm WHERE gm.group_id = g.id ORDER BY gm.scim_user_id),
                      g.created_at, g.updated_at, g.version, count(*) OVER ()
                 FROM identity.scim_groups g WHERE g.tenant_id = t AND g.display_name NOT LIKE '(deleted) %'
                  AND (p_display_name IS NULL OR lower(g.display_name) = lower(p_display_name))
                ORDER BY g.created_at, g.id OFFSET GREATEST(COALESCE(p_start, 1), 1) - 1 LIMIT LEAST(GREATEST(COALESCE(p_count, 100), 0), 200);
END
$$;

-- One resource by id (GET, PUT and PATCH read it first), whatever its place in the list.
CREATE OR REPLACE FUNCTION identity.scim_get_user(p_token_sha256 text, p_id uuid)
RETURNS TABLE (id uuid, user_id uuid, user_name text, external_id text, display_name text, email text, active boolean, created_at timestamptz,
               updated_at timestamptz, version integer, groups uuid[])
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
DECLARE t uuid := identity.scim_begin(p_token_sha256);
BEGIN
  RETURN QUERY SELECT u.id, u.user_id, u.user_name, u.external_id, u.display_name, u.email, u.active, u.created_at, u.updated_at, u.version,
                      ARRAY(SELECT gm.group_id FROM identity.scim_group_members gm WHERE gm.scim_user_id = u.id ORDER BY gm.group_id)
                 FROM identity.scim_users u WHERE u.tenant_id = t AND u.id = p_id;
END
$$;
CREATE OR REPLACE FUNCTION identity.scim_get_group(p_token_sha256 text, p_id uuid)
RETURNS TABLE (id uuid, display_name text, external_id text, role_code text, workspace_id uuid, members uuid[], created_at timestamptz,
               updated_at timestamptz, version integer)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
DECLARE t uuid := identity.scim_begin(p_token_sha256);
BEGIN
  RETURN QUERY SELECT g.id, g.display_name, g.external_id, g.role_code, g.workspace_id,
                      ARRAY(SELECT gm.scim_user_id FROM identity.scim_group_members gm WHERE gm.group_id = g.id ORDER BY gm.scim_user_id),
                      g.created_at, g.updated_at, g.version
                 FROM identity.scim_groups g WHERE g.tenant_id = t AND g.id = p_id AND g.display_name NOT LIKE '(deleted) %';
END
$$;

CREATE POLICY scim_lookup ON identity.memberships FOR ALL TO thyron_owner
  USING (COALESCE(current_setting('thyron.scim', true), '') = tenant_id::text) WITH CHECK (COALESCE(current_setting('thyron.scim', true), '') = tenant_id::text);
CREATE POLICY scim_lookup ON organisation.tenants FOR SELECT TO thyron_owner USING (COALESCE(current_setting('thyron.scim', true), '') = id::text);
CREATE POLICY scim_lookup ON identity.identity_providers FOR SELECT TO thyron_owner USING (COALESCE(current_setting('thyron.scim', true), '') = tenant_id::text);

REVOKE ALL ON FUNCTION identity.resolve_scim_token(text), identity.scim_put_user(text, uuid, text, text, text, text, text, boolean),
  identity.scim_set_active(text, uuid, boolean), identity.scim_put_group(text, uuid, text, text, uuid[]), identity.scim_delete_group(text, uuid),
  identity.scim_list_users(text, text, integer, integer), identity.scim_list_groups(text, text, integer, integer), identity.scim_get_user(text, uuid),
  identity.scim_get_group(text, uuid), identity.scim_group_remapped() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION identity.resolve_scim_token(text), identity.scim_put_user(text, uuid, text, text, text, text, text, boolean),
  identity.scim_set_active(text, uuid, boolean), identity.scim_put_group(text, uuid, text, text, uuid[]), identity.scim_delete_group(text, uuid),
  identity.scim_list_users(text, text, integer, integer), identity.scim_list_groups(text, text, integer, integer), identity.scim_get_user(text, uuid),
  identity.scim_get_group(text, uuid) TO thyron_app;

RESET ROLE;

ALTER TABLE compliance.export_exclusions DISABLE TRIGGER USER;
INSERT INTO compliance.export_exclusions (table_name, column_name, reason) VALUES
  ('identity.scim_tokens', 'token_sha256', 'The hash of a SCIM bearer token; a credential, never exported'),
  ('identity.identity_providers', 'client_secret_ref', 'A reference into THYRON''s credential vault; the secret itself is never in the database');
ALTER TABLE compliance.export_exclusions ENABLE TRIGGER USER;
