-- THYRON database migration 0001: roles, schemas, extensions and security context.
-- Run as a superuser (or a role with CREATEROLE and CREATE on the database).
-- Every later migration runs as thyron_owner.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- Roles. thyron_owner owns every object and runs migrations; it is not used by
-- applications. Application roles never own tables, so row-level security
-- always applies to them. No role here has BYPASSRLS.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'thyron_owner') THEN
    CREATE ROLE thyron_owner NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'thyron_app') THEN
    CREATE ROLE thyron_app NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'thyron_worker') THEN
    CREATE ROLE thyron_worker NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'thyron_auditor') THEN
    CREATE ROLE thyron_auditor NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'thyron_relay') THEN
    CREATE ROLE thyron_relay NOLOGIN;
  END IF;
END
$$;

-- Login roles for each service are created per environment and granted one of
-- the roles above, for example: CREATE ROLE api_service LOGIN IN ROLE thyron_app;

DO $$
BEGIN
  EXECUTE format('GRANT CREATE, CONNECT ON DATABASE %I TO thyron_owner', current_database());
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO thyron_app, thyron_worker, thyron_auditor, thyron_relay', current_database());
END
$$;

SET ROLE thyron_owner;

CREATE SCHEMA IF NOT EXISTS security;
CREATE SCHEMA IF NOT EXISTS global;
CREATE SCHEMA IF NOT EXISTS national;
CREATE SCHEMA IF NOT EXISTS identity;
CREATE SCHEMA IF NOT EXISTS organisation;
CREATE SCHEMA IF NOT EXISTS agency;
CREATE SCHEMA IF NOT EXISTS commercial;
CREATE SCHEMA IF NOT EXISTS billing;
CREATE SCHEMA IF NOT EXISTS accounts;
CREATE SCHEMA IF NOT EXISTS content;
CREATE SCHEMA IF NOT EXISTS ai;
CREATE SCHEMA IF NOT EXISTS editorial;
CREATE SCHEMA IF NOT EXISTS publishing;
CREATE SCHEMA IF NOT EXISTS intelligence;
CREATE SCHEMA IF NOT EXISTS analytics;
CREATE SCHEMA IF NOT EXISTS compliance;
CREATE SCHEMA IF NOT EXISTS events;

GRANT USAGE ON SCHEMA security, global, national, identity, organisation, agency,
  commercial, billing, accounts, content, ai, editorial, publishing, intelligence,
  analytics, compliance, events
  TO thyron_app, thyron_worker;
GRANT USAGE ON SCHEMA security, compliance TO thyron_auditor;
GRANT USAGE ON SCHEMA security, events TO thyron_relay;

-- Security context. The application sets these with SET LOCAL inside each
-- transaction, from authenticated server-side membership, never from the
-- browser:
--   SET LOCAL app.tenant_id    = '<uuid>';
--   SET LOCAL app.workspace_id = '<uuid>';   -- workspace-scoped work only
--   SET LOCAL app.actor_id     = '<uuid>';   -- the authenticated user or service
-- An unset or empty value yields NULL, so every policy matches no rows:
-- access fails closed and returns nothing rather than raising an error.

CREATE OR REPLACE FUNCTION security.current_tenant_id() RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT NULLIF(current_setting('app.tenant_id', true), '')::uuid
$$;

CREATE OR REPLACE FUNCTION security.current_workspace_id() RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT NULLIF(current_setting('app.workspace_id', true), '')::uuid
$$;

CREATE OR REPLACE FUNCTION security.current_actor_id() RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT NULLIF(current_setting('app.actor_id', true), '')::uuid
$$;

GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA security TO thyron_app, thyron_worker, thyron_auditor, thyron_relay;

-- Shared trigger: keep updated_at current.
CREATE OR REPLACE FUNCTION security.touch_updated_at() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END
$$;

-- Shared trigger: refuse UPDATE and DELETE on append-only tables.
CREATE OR REPLACE FUNCTION security.forbid_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'table %.% is append-only: % is not permitted',
    TG_TABLE_SCHEMA, TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'insufficient_privilege';
END
$$;

RESET ROLE;
