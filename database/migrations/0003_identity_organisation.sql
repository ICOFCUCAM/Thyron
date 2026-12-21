-- THYRON database migration 0003: tenants, configurable organisation hierarchy,
-- workspaces, identity and agency client engagements.
-- Resolves R-09 (ADR-0003): the hierarchy describes the customer organisation
-- itself; agencies are one tenant type and serve client organisations through
-- engagements.
SET ROLE thyron_owner;

-- ------------------------------------------------------------- tenants
-- A tenant is the licensed customer: the isolation boundary for data,
-- permissions and billing.
CREATE TABLE organisation.tenants (
    id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    national_environment_id uuid NOT NULL REFERENCES national.environments(id),
    tenant_type             text NOT NULL CHECK (tenant_type IN (
                              'government', 'public_institution', 'regulator', 'enterprise',
                              'agency', 'ngo', 'international_organisation', 'political_organisation')),
    edition                 text NOT NULL CHECK (edition IN ('institutional', 'enterprise', 'agency', 'national', 'sovereign')),
    legal_name              text NOT NULL,
    registration_country    char(2) CHECK (registration_country ~ '^[A-Z]{2}$'),
    status                  text NOT NULL DEFAULT 'onboarding' CHECK (status IN ('onboarding', 'active', 'suspended', 'terminated')),
    publishing_suspended    boolean NOT NULL DEFAULT false,  -- emergency kill switch (specification 23)
    created_at              timestamptz NOT NULL DEFAULT now(),
    updated_at              timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER tenants_touch BEFORE UPDATE ON organisation.tenants
  FOR EACH ROW EXECUTE FUNCTION security.touch_updated_at();

-- Organisations inside a tenant: the tenant's own bodies (ministries,
-- subsidiaries, offices) and, for an agency tenant, its client organisations.
CREATE TABLE organisation.organisations (
    id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id              uuid NOT NULL REFERENCES organisation.tenants(id),
    parent_organisation_id uuid,
    organisation_type      text NOT NULL CHECK (organisation_type IN (
                             'government', 'ministry', 'agency_body', 'regulator', 'public_institution',
                             'enterprise', 'subsidiary', 'agency', 'client', 'ngo',
                             'international_organisation', 'political_organisation', 'other')),
    legal_name             text NOT NULL,
    is_agency_client       boolean NOT NULL DEFAULT false,
    verified_identity      boolean NOT NULL DEFAULT false,
    funding_disclosure     text,
    status                 text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'suspended', 'closed')),
    created_at             timestamptz NOT NULL DEFAULT now(),
    UNIQUE (id, tenant_id),
    FOREIGN KEY (parent_organisation_id, tenant_id) REFERENCES organisation.organisations(id, tenant_id)
);

-- Configurable level names per organisation, e.g.
-- Organisation > Division > Department > Region > Office > Team (F section 2.3).
CREATE TABLE organisation.unit_levels (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL,
    organisation_id uuid NOT NULL,
    level_order     smallint NOT NULL CHECK (level_order BETWEEN 1 AND 20),
    label           text NOT NULL,
    UNIQUE (organisation_id, level_order),
    UNIQUE (id, tenant_id),
    FOREIGN KEY (organisation_id, tenant_id) REFERENCES organisation.organisations(id, tenant_id)
);

CREATE TABLE organisation.units (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL,
    organisation_id uuid NOT NULL,
    parent_id       uuid,
    level_id        uuid NOT NULL,
    name            text NOT NULL,
    created_at      timestamptz NOT NULL DEFAULT now(),
    UNIQUE (id, tenant_id),
    FOREIGN KEY (organisation_id, tenant_id) REFERENCES organisation.organisations(id, tenant_id),
    FOREIGN KEY (parent_id, tenant_id)       REFERENCES organisation.units(id, tenant_id),
    FOREIGN KEY (level_id, tenant_id)        REFERENCES organisation.unit_levels(id, tenant_id)
);

-- A unit's level must sit below its parent's level, within one organisation.
CREATE OR REPLACE FUNCTION organisation.check_unit_hierarchy() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  parent_org   uuid;
  parent_order smallint;
  own_org      uuid;
  own_order    smallint;
BEGIN
  SELECT organisation_id, level_order INTO own_org, own_order
    FROM organisation.unit_levels WHERE id = NEW.level_id;
  IF own_org <> NEW.organisation_id THEN
    RAISE EXCEPTION 'unit level belongs to another organisation' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.parent_id IS NOT NULL THEN
    SELECT u.organisation_id, l.level_order INTO parent_org, parent_order
      FROM organisation.units u JOIN organisation.unit_levels l ON l.id = u.level_id
     WHERE u.id = NEW.parent_id;
    IF parent_org <> NEW.organisation_id THEN
      RAISE EXCEPTION 'parent unit belongs to another organisation' USING ERRCODE = 'check_violation';
    END IF;
    IF parent_order >= own_order THEN
      RAISE EXCEPTION 'unit level (%) must be below its parent level (%)', own_order, parent_order
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER units_hierarchy BEFORE INSERT OR UPDATE ON organisation.units
  FOR EACH ROW EXECUTE FUNCTION organisation.check_unit_hierarchy();

CREATE TABLE organisation.workspaces (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL,
    organisation_id uuid NOT NULL,
    unit_id         uuid,
    name            text NOT NULL,
    purpose         text,
    status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'archived')),
    created_at      timestamptz NOT NULL DEFAULT now(),
    UNIQUE (id, tenant_id),
    UNIQUE (tenant_id, organisation_id, name),
    FOREIGN KEY (organisation_id, tenant_id) REFERENCES organisation.organisations(id, tenant_id),
    FOREIGN KEY (unit_id, tenant_id)         REFERENCES organisation.units(id, tenant_id)
);

-- ------------------------------------------------------------- agency
-- An agency tenant serves client organisations under engagements that state
-- the services, scope and dates (E section 5.3; C section 10.3).
CREATE TABLE agency.client_engagements (
    id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id              uuid NOT NULL,
    client_organisation_id uuid NOT NULL,
    services               text[] NOT NULL DEFAULT '{}',
    scope                  text NOT NULL,
    content_responsibility text NOT NULL DEFAULT 'client' CHECK (content_responsibility IN ('client', 'agency', 'shared')),
    starts_on              date NOT NULL,
    ends_on                date,
    status                 text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'ended', 'terminated')),
    created_at             timestamptz NOT NULL DEFAULT now(),
    CHECK (ends_on IS NULL OR ends_on >= starts_on),
    FOREIGN KEY (client_organisation_id, tenant_id) REFERENCES organisation.organisations(id, tenant_id)
);

-- ------------------------------------------------------------- identity
-- Users are people known to the identity provider; one person may belong to
-- several tenants (for example agency staff). Visibility is limited by policy
-- to users who share a membership with the current tenant.
CREATE TABLE identity.users (
    id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    external_identity_id text NOT NULL UNIQUE,
    email                text NOT NULL,
    display_name         text,
    mfa_enrolled         boolean NOT NULL DEFAULT false,
    status               text NOT NULL DEFAULT 'active' CHECK (status IN ('invited', 'active', 'suspended', 'deactivated')),
    created_at           timestamptz NOT NULL DEFAULT now()
);

-- Role catalogue (specification 08, section 4), with scope.
CREATE TABLE identity.roles (
    code        text PRIMARY KEY CHECK (code ~ '^[a-z][a-z_]*$'),
    name        text NOT NULL,
    scope       text NOT NULL CHECK (scope IN ('platform', 'national', 'tenant', 'workspace')),
    permissions text[] NOT NULL DEFAULT '{}'
);

INSERT INTO identity.roles (code, name, scope, permissions) VALUES
  ('platform_super_admin', 'Platform Super Administrator', 'platform',  '{global.*}'),
  ('national_admin',       'National Administrator',       'national',  '{national.*}'),
  ('tenant_owner',         'Agency or Tenant Owner',       'tenant',    '{tenant.*,organisation.*,membership.*,commercial.read}'),
  ('tenant_operator',      'Agency or Tenant Operator',    'tenant',    '{organisation.read,workspace.read,engagement.read}'),
  ('client_admin',         'Client Administrator',         'workspace', '{workspace.*,membership.workspace}'),
  ('editorial_manager',    'Editorial Manager',            'workspace', '{content.read,approval.decide}'),
  ('content_creator',      'Content Creator',              'workspace', '{content.create,content.read}'),
  ('publishing_operator',  'Publishing Operator',          'workspace', '{publishing.create,publishing.read}'),
  ('analyst',              'Analyst',                      'workspace', '{analytics.read}'),
  ('compliance_officer',   'Compliance Officer',           'tenant',    '{compliance.*,audit.read}'),
  ('auditor',              'Auditor',                      'tenant',    '{audit.read}'),
  ('case_investigator',    'Case Investigator',            'workspace', '{case.read,case.write,finding.write}'),
  ('evidence_custodian',   'Evidence Custodian',           'workspace', '{evidence.*,custody.write}'),
  ('incident_coordinator', 'Incident Coordinator',         'workspace', '{incident.*}'),
  ('authorisation_officer','Legal Authorisation Officer',  'tenant',    '{legal_authorisation.*}'),
  ('contract_manager',     'Contract Manager',             'tenant',    '{commercial.*}'),
  ('licence_admin',        'Licence Administrator',        'tenant',    '{licence.*,entitlement.*}');

CREATE TABLE identity.memberships (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id    uuid NOT NULL REFERENCES organisation.tenants(id),
    user_id      uuid NOT NULL REFERENCES identity.users(id),
    workspace_id uuid,
    role_code    text NOT NULL REFERENCES identity.roles(code),
    status       text NOT NULL DEFAULT 'active' CHECK (status IN ('invited', 'active', 'suspended', 'revoked')),
    granted_by   uuid REFERENCES identity.users(id),
    granted_at   timestamptz NOT NULL DEFAULT now(),
    expires_at   timestamptz,
    UNIQUE NULLS NOT DISTINCT (tenant_id, user_id, workspace_id, role_code),
    FOREIGN KEY (workspace_id, tenant_id) REFERENCES organisation.workspaces(id, tenant_id)
);

-- Workspace-scoped roles need a workspace; tenant-scoped roles must not have one.
CREATE OR REPLACE FUNCTION identity.check_membership_scope() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE r_scope text;
BEGIN
  SELECT scope INTO r_scope FROM identity.roles WHERE code = NEW.role_code;
  IF r_scope = 'workspace' AND NEW.workspace_id IS NULL THEN
    RAISE EXCEPTION 'role % is workspace-scoped and needs a workspace', NEW.role_code USING ERRCODE = 'check_violation';
  ELSIF r_scope IN ('tenant') AND NEW.workspace_id IS NOT NULL THEN
    RAISE EXCEPTION 'role % is tenant-scoped and must not name a workspace', NEW.role_code USING ERRCODE = 'check_violation';
  ELSIF r_scope IN ('platform', 'national') THEN
    RAISE EXCEPTION 'role % cannot be granted through a tenant membership', NEW.role_code USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER memberships_scope BEFORE INSERT OR UPDATE ON identity.memberships
  FOR EACH ROW EXECUTE FUNCTION identity.check_membership_scope();

CREATE TABLE identity.invitations (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id    uuid NOT NULL REFERENCES organisation.tenants(id),
    workspace_id uuid,
    email        text NOT NULL,
    role_code    text NOT NULL REFERENCES identity.roles(code),
    invited_by   uuid NOT NULL REFERENCES identity.users(id),
    status       text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'expired', 'revoked')),
    expires_at   timestamptz NOT NULL DEFAULT now() + interval '7 days',
    created_at   timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (workspace_id, tenant_id) REFERENCES organisation.workspaces(id, tenant_id)
);

GRANT SELECT ON identity.roles TO thyron_app, thyron_worker;

RESET ROLE;
