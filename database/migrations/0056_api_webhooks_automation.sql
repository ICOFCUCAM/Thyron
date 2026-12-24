-- THYRON database migration 0056: the public API's workspace keys, signed
-- outbound webhooks, governed automation and the partner portal's sign-in
-- (milestone M21, workstream E, D-43; premium upgrade review items 193-195, 200).
--
--   * organisation.api_keys: keys of one workspace for the public API
--     (v1 preview), with scopes from a closed, read-only list, stored as
--     their SHA-256 only and shown once, rotatable with a grace period,
--     revocable, with an optional rate limit at or below the licence's API
--     rate (the rate-limit registry of M18). Only where the country's
--     configuration switched `public_api` on (owner decision D-43).
--   * events.webhook_endpoints, webhook_deliveries, webhook_attempts: the
--     customer's own systems subscribed to event types of their tenant,
--     signed with Standard Webhooks (the scheme FlyttMail uses inbound,
--     M19), the secret kept in the credential vault (a reference here; two
--     during a rotation), every delivery queued from the outbox relay and
--     retried with back-off, every attempt logged. The address is checked
--     against private and link-local ranges when it is set and again at
--     each delivery (SSRF), in the API.
--   * organisation.automation_rules and automation_runs: "when X then Y"
--     inside the governance rules. Triggers and actions are closed lists;
--     no action publishes, approves, deletes or changes a record's status.
--     A rule is drafted by a workspace administrator and activated by
--     another person; every run is recorded and written to the audit chain.
--   * global.partner_engineers.portal_subject_sha256: a certified partner's
--     named engineer may sign in to the partner portal; what it shows is
--     read through two functions run as the narrow role thyron_partner_portal.
-- The partner portal's narrow database role (section 4).
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'thyron_partner_portal') THEN
    CREATE ROLE thyron_partner_portal NOLOGIN;
  END IF;
END $$;

SET ROLE thyron_owner;

-- ======================================================================
-- 1. Workspace API keys
-- ======================================================================
CREATE TABLE organisation.api_keys (
    id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id             uuid NOT NULL REFERENCES organisation.tenants(id),
    workspace_id          uuid NOT NULL,
    name                  text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 100),
    -- "thyk_" and the first characters of the key, to tell keys apart; the key itself is shown once.
    key_prefix            text NOT NULL CHECK (key_prefix ~ '^thyk_[A-Za-z0-9_-]{6,10}$'),
    secret_sha256         text NOT NULL UNIQUE CHECK (secret_sha256 ~ '^[0-9a-f]{64}$'),
    scopes                text[] NOT NULL CHECK (cardinality(scopes) BETWEEN 1 AND 4
                            AND scopes <@ ARRAY['alerts:read', 'incidents:read', 'cases:read', 'publications:read']),
    -- At most the licence's API rate; NULL: the licence's rate.
    rate_limit_per_minute integer CHECK (rate_limit_per_minute BETWEEN 1 AND 100000),
    created_by            uuid NOT NULL REFERENCES identity.users(id),
    created_at            timestamptz NOT NULL DEFAULT now(),
    expires_at            timestamptz,
    last_used_at          timestamptz,
    rotated_from          uuid REFERENCES organisation.api_keys(id),
    revoked_at            timestamptz,
    revoked_by            uuid REFERENCES identity.users(id),
    revoke_reason         text CHECK (length(btrim(revoke_reason)) BETWEEN 5 AND 500),
    UNIQUE (id, tenant_id),
    FOREIGN KEY (workspace_id, tenant_id) REFERENCES organisation.workspaces(id, tenant_id)
);
CREATE INDEX api_keys_workspace ON organisation.api_keys (tenant_id, workspace_id) WHERE revoked_at IS NULL;
ALTER TABLE organisation.api_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE organisation.api_keys FORCE ROW LEVEL SECURITY;
REVOKE ALL ON organisation.api_keys FROM PUBLIC;
CREATE POLICY tenant_isolation ON organisation.api_keys FOR ALL TO thyron_app, thyron_worker, thyron_owner
  USING (tenant_id = security.current_tenant_id() AND (security.tenant_scope() OR workspace_id = security.current_workspace_id()))
  WITH CHECK (tenant_id = security.current_tenant_id() AND (security.tenant_scope() OR workspace_id = security.current_workspace_id()));
CREATE POLICY key_lookup ON organisation.api_keys FOR ALL TO thyron_owner
  USING (current_setting('thyron.key_lookup', true) = 'on') WITH CHECK (current_setting('thyron.key_lookup', true) = 'on');
GRANT SELECT (id, tenant_id, workspace_id, name, key_prefix, scopes, rate_limit_per_minute, created_by, created_at, expires_at, last_used_at,
              rotated_from, revoked_at, revoked_by, revoke_reason),
      INSERT (tenant_id, workspace_id, name, key_prefix, secret_sha256, scopes, rate_limit_per_minute, expires_at, rotated_from),
      UPDATE (expires_at, revoked_at, revoke_reason)
  ON organisation.api_keys TO thyron_app;
GRANT SELECT ON organisation.api_keys TO thyron_worker;

-- Keys: by the tenant owner or the workspace's administrator, where the
-- country switched the public API on, at most 20 live per workspace,
-- expiring within a year (or never). Changes: shortening the expiry
-- (rotation's grace period) and revoking, once.
CREATE OR REPLACE FUNCTION organisation.check_api_key() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid;
BEGIN
  IF current_user = 'thyron_app' AND (actor IS NULL OR NOT identity.actor_manages_workspace(NEW.tenant_id, NEW.workspace_id)) THEN
    RAISE EXCEPTION 'the tenant owner or the workspace''s administrator manages API keys' USING ERRCODE = 'insufficient_privilege', HINT = 'api.not_permitted';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NOT national.feature_switch(NEW.tenant_id, 'public_api') THEN
      RAISE EXCEPTION 'the public API is not switched on for this country' USING ERRCODE = 'insufficient_privilege', HINT = 'api.public_api_off';
    END IF;
    IF NEW.expires_at IS NOT NULL AND (NEW.expires_at <= now() OR NEW.expires_at > now() + interval '366 days') THEN
      RAISE EXCEPTION 'a key expires within a year' USING ERRCODE = 'check_violation', HINT = 'api.expiry_invalid';
    END IF;
    IF (SELECT count(*) FROM organisation.api_keys k WHERE k.tenant_id = NEW.tenant_id AND k.workspace_id = NEW.workspace_id AND k.revoked_at IS NULL
          AND (k.expires_at IS NULL OR k.expires_at > now())) >= 20 THEN
      RAISE EXCEPTION 'at most 20 live keys per workspace' USING ERRCODE = 'check_violation', HINT = 'api.keys_limit';
    END IF;
    NEW.created_by := COALESCE(actor, NEW.created_by); NEW.created_at := now(); NEW.last_used_at := NULL;
    NEW.revoked_at := NULL; NEW.revoked_by := NULL; NEW.revoke_reason := NULL;
    RETURN NEW;
  END IF;
  IF (NEW.tenant_id, NEW.workspace_id, NEW.name, NEW.key_prefix, NEW.secret_sha256, NEW.scopes, NEW.rate_limit_per_minute, NEW.created_by,
      NEW.created_at, NEW.rotated_from) IS DISTINCT FROM (OLD.tenant_id, OLD.workspace_id, OLD.name, OLD.key_prefix, OLD.secret_sha256, OLD.scopes,
      OLD.rate_limit_per_minute, OLD.created_by, OLD.created_at, OLD.rotated_from) THEN
    RAISE EXCEPTION 'a key never changes: create another and revoke this one' USING ERRCODE = 'check_violation', HINT = 'api.immutable';
  END IF;
  IF OLD.revoked_at IS NOT NULL AND (NEW.revoked_at IS DISTINCT FROM OLD.revoked_at OR NEW.expires_at IS DISTINCT FROM OLD.expires_at) THEN
    RAISE EXCEPTION 'a revoked key stays revoked' USING ERRCODE = 'check_violation', HINT = 'api.key_revoked';
  END IF;
  IF NEW.expires_at IS DISTINCT FROM OLD.expires_at AND (NEW.expires_at IS NULL OR (OLD.expires_at IS NOT NULL AND NEW.expires_at > OLD.expires_at)) THEN
    RAISE EXCEPTION 'a key''s life is only shortened' USING ERRCODE = 'check_violation', HINT = 'api.expiry_invalid';
  END IF;
  IF NEW.revoked_at IS NOT NULL AND OLD.revoked_at IS NULL THEN
    IF NEW.revoke_reason IS NULL THEN
      RAISE EXCEPTION 'a revocation gives its reason' USING ERRCODE = 'check_violation', HINT = 'api.reason_required';
    END IF;
    NEW.revoked_at := now(); NEW.revoked_by := actor;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER api_keys_rules BEFORE INSERT OR UPDATE ON organisation.api_keys
  FOR EACH ROW EXECUTE FUNCTION organisation.check_api_key();

-- The key a request presents: live (not revoked, not expired), its tenant
-- active and the switch still on. Marks it used (at most once a minute).
CREATE OR REPLACE FUNCTION organisation.resolve_api_key(p_secret_sha256 text)
RETURNS TABLE (key_id uuid, tenant_id uuid, workspace_id uuid, tenant_type text, scopes text[], rate_limit_per_minute integer)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
DECLARE k record;
BEGIN
  PERFORM set_config('thyron.key_lookup', 'on', true);
  PERFORM set_config('thyron.switch_lookup', 'on', true);
  SELECT x.id, x.tenant_id, x.workspace_id, x.scopes, x.rate_limit_per_minute, x.last_used_at, t.tenant_type INTO k
    FROM organisation.api_keys x JOIN organisation.tenants t ON t.id = x.tenant_id
    JOIN organisation.workspaces w ON w.id = x.workspace_id
   WHERE x.secret_sha256 = p_secret_sha256 AND x.revoked_at IS NULL AND (x.expires_at IS NULL OR x.expires_at > now())
     AND t.status = 'active' AND w.status = 'active';
  PERFORM set_config('thyron.switch_lookup', '', true);
  IF k.id IS NOT NULL AND national.feature_switch(k.tenant_id, 'public_api') THEN
    IF k.last_used_at IS NULL OR k.last_used_at < now() - interval '1 minute' THEN
      UPDATE organisation.api_keys SET last_used_at = now() WHERE id = k.id;
    END IF;
    key_id := k.id; tenant_id := k.tenant_id; workspace_id := k.workspace_id; tenant_type := k.tenant_type; scopes := k.scopes;
    rate_limit_per_minute := k.rate_limit_per_minute;
    RETURN NEXT;
  END IF;
  PERFORM set_config('thyron.key_lookup', '', true);
END
$$;
CREATE POLICY key_lookup ON organisation.workspaces FOR SELECT TO thyron_owner USING (current_setting('thyron.key_lookup', true) = 'on');
REVOKE ALL ON FUNCTION organisation.resolve_api_key(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION organisation.resolve_api_key(text) TO thyron_app;

-- The API key of this request (app.api_key_id, set by the API after
-- resolving it), if it is live here and holds the scope.
CREATE OR REPLACE FUNCTION organisation.api_key_holds(p_scope text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM organisation.api_keys k
                  WHERE k.id = NULLIF(current_setting('app.api_key_id', true), '')::uuid
                    AND k.tenant_id = security.current_tenant_id() AND k.workspace_id = security.current_workspace_id()
                    AND k.revoked_at IS NULL AND (k.expires_at IS NULL OR k.expires_at > now()) AND p_scope = ANY (k.scopes))
$$;
REVOKE ALL ON FUNCTION organisation.api_key_holds(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION organisation.api_key_holds(text) TO thyron_app;

-- Cases' metadata for the public API (scope cases:read): number, type,
-- status and dates of internal and restricted cases only; never the title,
-- the people or anything of confidential or secret cases.
CREATE OR REPLACE FUNCTION intelligence.api_case_metadata(p_after uuid, p_limit integer)
RETURNS TABLE (id uuid, case_number text, case_type text, classification text, status text, opened_at timestamptz, closed_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
BEGIN
  IF NOT organisation.api_key_holds('cases:read') THEN
    RAISE EXCEPTION 'this key does not hold cases:read' USING ERRCODE = 'insufficient_privilege', HINT = 'api.scope_required';
  END IF;
  PERFORM set_config('thyron.api_cases', 'on', true);
  RETURN QUERY SELECT c.id, c.case_number, c.case_type, c.classification, c.status, c.opened_at, c.closed_at
                 FROM intelligence.cases c
                WHERE c.tenant_id = security.current_tenant_id() AND c.workspace_id = security.current_workspace_id()
                  AND c.classification IN ('internal', 'restricted') AND (p_after IS NULL OR c.id > p_after)
                ORDER BY c.id LIMIT LEAST(GREATEST(COALESCE(p_limit, 50), 1), 201);
  PERFORM set_config('thyron.api_cases', '', true);
END
$$;
CREATE POLICY api_case_metadata ON intelligence.cases FOR SELECT TO thyron_owner USING (current_setting('thyron.api_cases', true) = 'on'
  AND tenant_id = security.current_tenant_id() AND workspace_id = security.current_workspace_id());
REVOKE ALL ON FUNCTION intelligence.api_case_metadata(uuid, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION intelligence.api_case_metadata(uuid, integer) TO thyron_app;

-- ======================================================================
-- 2. Signed outbound webhooks
-- ======================================================================
-- Event types are names from the event catalogue; a customer subscribes to
-- its own tenant's events only (never THYRON's global or national events).
CREATE OR REPLACE FUNCTION events.valid_event_types(t text[]) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$
  SELECT NOT EXISTS (SELECT 1 FROM unnest(t) x WHERE x IS NULL OR x !~ '^[a-z]+(\.[a-z_]+)+$' OR length(x) > 100
                       OR x ~ '^(global|national|partner)\.')
$$;

CREATE TABLE events.webhook_endpoints (
    id                        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id                 uuid NOT NULL REFERENCES organisation.tenants(id),
    -- NULL: events of every workspace.
    workspace_id              uuid,
    url                       text NOT NULL CHECK (url ~ '^https://[^\s/@:?#]+(:[0-9]{2,5})?(/[^\s#]*)?$' AND length(url) <= 2000),
    description               text CHECK (length(btrim(description)) BETWEEN 1 AND 200),
    event_types               text[] NOT NULL CHECK (cardinality(event_types) BETWEEN 1 AND 50),
    -- The signing secret lives in the credential vault; during a rotation the previous one signs too, until it expires.
    secret_ref                text NOT NULL CHECK (secret_ref ~ '^vault://[A-Za-z0-9/_.-]{1,250}$'),
    secret_version            integer NOT NULL DEFAULT 1,
    previous_secret_ref       text CHECK (previous_secret_ref ~ '^vault://[A-Za-z0-9/_.-]{1,250}$'),
    previous_secret_expires_at timestamptz,
    status                    text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'disabled')),
    status_reason             text CHECK (length(btrim(status_reason)) BETWEEN 3 AND 500),
    failure_streak            integer NOT NULL DEFAULT 0,
    created_by                uuid NOT NULL REFERENCES identity.users(id),
    created_at                timestamptz NOT NULL DEFAULT now(),
    updated_at                timestamptz NOT NULL DEFAULT now(),
    UNIQUE (id, tenant_id),
    CONSTRAINT webhook_event_types CHECK (events.valid_event_types(event_types)),
    CONSTRAINT webhook_previous CHECK ((previous_secret_ref IS NULL) = (previous_secret_expires_at IS NULL)),
    FOREIGN KEY (workspace_id, tenant_id) REFERENCES organisation.workspaces(id, tenant_id)
);

CREATE TABLE events.webhook_deliveries (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id        uuid NOT NULL REFERENCES organisation.tenants(id),
    endpoint_id      uuid NOT NULL,
    event_id         uuid NOT NULL,
    event_type       text NOT NULL,
    -- automation: queued by a governed automation rule, not by the subscription.
    origin           text NOT NULL DEFAULT 'subscription' CHECK (origin IN ('subscription', 'automation', 'test')),
    status           text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'delivered', 'failed', 'cancelled')),
    attempts         integer NOT NULL DEFAULT 0,
    next_attempt_at  timestamptz NOT NULL DEFAULT now(),
    last_status_code integer,
    last_error       text CHECK (length(last_error) <= 500),
    created_at       timestamptz NOT NULL DEFAULT now(),
    delivered_at     timestamptz,
    UNIQUE (endpoint_id, event_id),
    UNIQUE (id, tenant_id),
    FOREIGN KEY (endpoint_id, tenant_id) REFERENCES events.webhook_endpoints(id, tenant_id) ON DELETE CASCADE
);
CREATE INDEX webhook_deliveries_due ON events.webhook_deliveries (next_attempt_at) WHERE status = 'pending';
CREATE INDEX webhook_deliveries_endpoint ON events.webhook_deliveries (endpoint_id, created_at DESC);

CREATE TABLE events.webhook_attempts (
    id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    tenant_id    uuid NOT NULL REFERENCES organisation.tenants(id),
    delivery_id  uuid NOT NULL,
    attempt_no   integer NOT NULL,
    attempted_at timestamptz NOT NULL DEFAULT now(),
    status_code  integer,
    duration_ms  integer,
    outcome      text NOT NULL CHECK (outcome IN ('delivered', 'retry', 'failed', 'refused')),
    error        text CHECK (length(error) <= 500),
    FOREIGN KEY (delivery_id, tenant_id) REFERENCES events.webhook_deliveries(id, tenant_id) ON DELETE CASCADE
);
CREATE INDEX webhook_attempts_delivery ON events.webhook_attempts (delivery_id, id);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['webhook_endpoints', 'webhook_deliveries', 'webhook_attempts'] LOOP
    EXECUTE format('ALTER TABLE events.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE events.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON events.%I FROM PUBLIC', t);
    EXECUTE format('CREATE POLICY webhook_queue ON events.%I FOR ALL TO thyron_owner
                      USING (security.worker_session() AND current_setting(''thyron.webhooks'', true) = ''on'')
                      WITH CHECK (security.worker_session() AND current_setting(''thyron.webhooks'', true) = ''on'')', t);
  END LOOP;
END $$;
CREATE POLICY tenant_isolation ON events.webhook_endpoints FOR ALL TO thyron_app, thyron_worker, thyron_owner
  USING (tenant_id = security.current_tenant_id() AND (security.tenant_scope() OR workspace_id IS NULL OR workspace_id = security.current_workspace_id()))
  WITH CHECK (tenant_id = security.current_tenant_id() AND (security.tenant_scope() OR workspace_id IS NULL OR workspace_id = security.current_workspace_id()));
CREATE POLICY tenant_isolation ON events.webhook_deliveries FOR ALL TO thyron_app, thyron_worker, thyron_owner
  USING (tenant_id = security.current_tenant_id() AND EXISTS (SELECT 1 FROM events.webhook_endpoints e WHERE e.id = endpoint_id))
  WITH CHECK (tenant_id = security.current_tenant_id());
CREATE POLICY tenant_isolation ON events.webhook_attempts FOR ALL TO thyron_app, thyron_worker, thyron_owner
  USING (tenant_id = security.current_tenant_id() AND EXISTS (SELECT 1 FROM events.webhook_deliveries d WHERE d.id = delivery_id))
  WITH CHECK (tenant_id = security.current_tenant_id());
GRANT USAGE ON SCHEMA events TO thyron_app;
GRANT SELECT, INSERT (tenant_id, workspace_id, url, description, event_types, secret_ref),
      UPDATE (url, description, event_types, status, status_reason, secret_ref, previous_secret_ref, previous_secret_expires_at)
  ON events.webhook_endpoints TO thyron_app;
GRANT SELECT ON events.webhook_deliveries, events.webhook_attempts TO thyron_app;
GRANT INSERT (tenant_id, endpoint_id, event_id, event_type, origin) ON events.webhook_deliveries TO thyron_app;
GRANT SELECT ON events.webhook_endpoints, events.webhook_deliveries, events.webhook_attempts TO thyron_worker;

CREATE OR REPLACE FUNCTION events.check_webhook_endpoint() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid;
BEGIN
  IF current_user = 'thyron_app' THEN
    IF actor IS NULL OR NOT (identity.actor_is_tenant_owner(NEW.tenant_id)
         OR (NEW.workspace_id IS NOT NULL AND identity.actor_manages_workspace(NEW.tenant_id, NEW.workspace_id))) THEN
      RAISE EXCEPTION 'the tenant owner, or the workspace''s administrator for its workspace, manages webhooks'
        USING ERRCODE = 'insufficient_privilege', HINT = 'webhooks.not_permitted';
    END IF;
  END IF;
  IF TG_OP = 'INSERT' THEN
    NEW.created_by := COALESCE(actor, NEW.created_by); NEW.created_at := now(); NEW.secret_version := 1; NEW.failure_streak := 0;
    NEW.status := 'active'; NEW.previous_secret_ref := NULL; NEW.previous_secret_expires_at := NULL;
    IF (SELECT count(*) FROM events.webhook_endpoints e WHERE e.tenant_id = NEW.tenant_id AND e.status <> 'disabled') >= 25 THEN
      RAISE EXCEPTION 'at most 25 webhook endpoints per customer' USING ERRCODE = 'check_violation', HINT = 'webhooks.endpoints_limit';
    END IF;
  ELSE
    IF NEW.tenant_id <> OLD.tenant_id OR NEW.workspace_id IS DISTINCT FROM OLD.workspace_id OR NEW.created_by <> OLD.created_by THEN
      RAISE EXCEPTION 'an endpoint stays where it was made' USING ERRCODE = 'check_violation', HINT = 'webhooks.immutable';
    END IF;
    IF NEW.secret_ref <> OLD.secret_ref THEN NEW.secret_version := OLD.secret_version + 1; END IF;
    IF NEW.status = 'active' AND OLD.status <> 'active' THEN NEW.failure_streak := 0; END IF;
    IF NEW.status <> 'active' AND NEW.status_reason IS NULL THEN
      RAISE EXCEPTION 'pausing or disabling gives a reason' USING ERRCODE = 'check_violation', HINT = 'webhooks.reason_required';
    END IF;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER webhook_endpoints_rules BEFORE INSERT OR UPDATE ON events.webhook_endpoints
  FOR EACH ROW EXECUTE FUNCTION events.check_webhook_endpoint();

-- Delivery queue rows from the application: a test delivery only.
CREATE OR REPLACE FUNCTION events.check_webhook_delivery() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF current_user = 'thyron_app' AND NEW.origin <> 'test' THEN
    RAISE EXCEPTION 'deliveries are queued by the relay' USING ERRCODE = 'insufficient_privilege', HINT = 'webhooks.not_permitted';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER webhook_deliveries_rules BEFORE INSERT ON events.webhook_deliveries
  FOR EACH ROW EXECUTE FUNCTION events.check_webhook_delivery();

-- One relayed event to the deliveries of every active endpoint subscribed to it.
CREATE POLICY webhook_enqueue ON events.outbox FOR SELECT TO thyron_owner
  USING (security.worker_session() AND current_setting('thyron.webhooks', true) = 'on');
CREATE OR REPLACE FUNCTION events.enqueue_webhooks(p_event uuid) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE e record; n integer;
BEGIN
  IF NOT security.worker_session() THEN
    RAISE EXCEPTION 'webhooks are queued by the worker' USING ERRCODE = 'insufficient_privilege', HINT = 'webhooks.not_permitted';
  END IF;
  PERFORM set_config('thyron.webhooks', 'on', true);
  SELECT o.id, o.tenant_id, o.workspace_id, o.event_type INTO e FROM events.outbox o WHERE o.id = p_event;
  IF e.id IS NULL OR e.tenant_id IS NULL THEN PERFORM set_config('thyron.webhooks', '', true); RETURN 0; END IF;
  INSERT INTO events.webhook_deliveries (tenant_id, endpoint_id, event_id, event_type)
  SELECT e.tenant_id, w.id, e.id, e.event_type FROM events.webhook_endpoints w
   WHERE w.tenant_id = e.tenant_id AND w.status = 'active' AND e.event_type = ANY (w.event_types)
     AND (w.workspace_id IS NULL OR w.workspace_id = e.workspace_id)
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT;
  PERFORM set_config('thyron.webhooks', '', true);
  RETURN n;
END
$$;

-- Due deliveries with what the sender needs: the address, the vault
-- references of the secrets that sign, and the event as it is sent.
CREATE OR REPLACE FUNCTION events.claim_webhook_deliveries(p_limit integer)
RETURNS TABLE (delivery_id uuid, tenant_id uuid, endpoint_id uuid, url text, secret_ref text, previous_secret_ref text, attempt integer,
               event_id uuid, event_type text, occurred_at timestamptz, workspace_id uuid, aggregate_type text, aggregate_id uuid, payload jsonb)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
DECLARE d record;
BEGIN
  IF NOT security.worker_session() THEN
    RAISE EXCEPTION 'webhooks are sent by the worker' USING ERRCODE = 'insufficient_privilege', HINT = 'webhooks.not_permitted';
  END IF;
  PERFORM set_config('thyron.webhooks', 'on', true);
  FOR d IN SELECT x.id, x.tenant_id, x.endpoint_id, x.attempts, x.event_id, w.url, w.secret_ref, w.status AS endpoint_status,
                  CASE WHEN w.previous_secret_expires_at > now() THEN w.previous_secret_ref END AS previous_ref
             FROM events.webhook_deliveries x JOIN events.webhook_endpoints w ON w.id = x.endpoint_id
            WHERE x.status = 'pending' AND x.next_attempt_at <= now()
            ORDER BY x.next_attempt_at LIMIT GREATEST(p_limit, 1) FOR UPDATE OF x SKIP LOCKED LOOP
    IF d.endpoint_status <> 'active' THEN
      UPDATE events.webhook_deliveries SET status = 'cancelled', last_error = 'the endpoint is ' || d.endpoint_status WHERE id = d.id;
      CONTINUE;
    END IF;
    -- Held while this attempt runs: another worker does not take it (a stopped sender is retried after 5 minutes).
    UPDATE events.webhook_deliveries SET attempts = attempts + 1, next_attempt_at = now() + interval '5 minutes' WHERE id = d.id;
    RETURN QUERY SELECT d.id, d.tenant_id, d.endpoint_id, d.url, d.secret_ref, d.previous_ref, d.attempts + 1,
                        o.id, o.event_type, o.occurred_at, o.workspace_id, o.aggregate_type, o.aggregate_id, o.payload
                   FROM events.outbox o WHERE o.id = d.event_id;
  END LOOP;
  PERFORM set_config('thyron.webhooks', '', true);
END
$$;

-- The outcome of one attempt, logged. delivered (2xx); retry (network, 408,
-- 429, 5xx: back-off 30 s doubling, at most 10 attempts, honouring
-- Retry-After up to an hour); failed (any other 4xx, or the last attempt);
-- refused (the address resolved to a private or link-local range: never
-- retried, and the endpoint is paused). 50 failed deliveries in a row
-- disable the endpoint.
CREATE OR REPLACE FUNCTION events.record_webhook_attempt(p_delivery uuid, p_outcome text, p_status_code integer, p_duration_ms integer,
                                                         p_error text, p_retry_after integer) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE d record; s text; wait_s integer;
BEGIN
  IF NOT security.worker_session() THEN
    RAISE EXCEPTION 'webhooks are sent by the worker' USING ERRCODE = 'insufficient_privilege', HINT = 'webhooks.not_permitted';
  END IF;
  IF p_outcome IS NULL OR p_outcome NOT IN ('delivered', 'retry', 'failed', 'refused') THEN
    RAISE EXCEPTION 'unknown outcome' USING ERRCODE = 'check_violation', HINT = 'webhooks.outcome_unknown';
  END IF;
  PERFORM set_config('thyron.webhooks', 'on', true);
  SELECT x.id, x.tenant_id, x.attempts, x.endpoint_id INTO d FROM events.webhook_deliveries x WHERE x.id = p_delivery FOR UPDATE;
  IF d.id IS NULL THEN PERFORM set_config('thyron.webhooks', '', true); RETURN NULL; END IF;
  INSERT INTO events.webhook_attempts (tenant_id, delivery_id, attempt_no, status_code, duration_ms, outcome, error)
  VALUES (d.tenant_id, d.id, d.attempts, p_status_code, p_duration_ms,
          CASE WHEN p_outcome = 'retry' AND d.attempts >= 10 THEN 'failed' ELSE p_outcome END, left(p_error, 500));
  IF p_outcome = 'delivered' THEN
    UPDATE events.webhook_deliveries SET status = 'delivered', delivered_at = now(), last_status_code = p_status_code, last_error = NULL WHERE id = d.id;
    UPDATE events.webhook_endpoints SET failure_streak = 0 WHERE id = d.endpoint_id AND failure_streak <> 0;
    s := 'delivered';
  ELSIF p_outcome = 'retry' AND d.attempts < 10 THEN
    wait_s := GREATEST(LEAST(30 * power(2, d.attempts - 1), 21600)::integer, LEAST(GREATEST(COALESCE(p_retry_after, 0), 0), 3600));
    UPDATE events.webhook_deliveries SET last_status_code = p_status_code, last_error = left(p_error, 500),
           next_attempt_at = now() + make_interval(secs => wait_s) WHERE id = d.id;
    s := 'pending';
  ELSE
    UPDATE events.webhook_deliveries SET status = 'failed', last_status_code = p_status_code, last_error = left(p_error, 500) WHERE id = d.id;
    UPDATE events.webhook_endpoints SET failure_streak = failure_streak + 1 WHERE id = d.endpoint_id;
    IF p_outcome = 'refused' THEN
      UPDATE events.webhook_endpoints SET status = 'paused', status_reason = 'The address resolves to a private, loopback or link-local network'
       WHERE id = d.endpoint_id AND status = 'active';
    END IF;
    UPDATE events.webhook_endpoints SET status = 'disabled', status_reason = '50 deliveries in a row failed'
     WHERE id = d.endpoint_id AND status = 'active' AND failure_streak >= 50;
    s := 'failed';
  END IF;
  PERFORM set_config('thyron.webhooks', '', true);
  RETURN s;
END
$$;

-- Queue health for THY-MON-58: due deliveries, the oldest one's age, and failures in 24 hours.
CREATE OR REPLACE FUNCTION events.webhook_health() RETURNS TABLE (pending_due bigint, oldest_due_seconds bigint, failed_24h bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
BEGIN
  IF NOT security.worker_session() THEN RAISE EXCEPTION 'worker only' USING ERRCODE = 'insufficient_privilege'; END IF;
  PERFORM set_config('thyron.webhooks', 'on', true);
  RETURN QUERY SELECT count(*) FILTER (WHERE d.status = 'pending' AND d.next_attempt_at <= now()),
                      COALESCE(extract(epoch FROM now() - min(d.next_attempt_at) FILTER (WHERE d.status = 'pending' AND d.next_attempt_at <= now()))::bigint, 0),
                      count(*) FILTER (WHERE d.status = 'failed' AND d.created_at > now() - interval '24 hours')
    FROM events.webhook_deliveries d;
END
$$;
REVOKE ALL ON FUNCTION events.enqueue_webhooks(uuid), events.claim_webhook_deliveries(integer),
  events.record_webhook_attempt(uuid, text, integer, integer, text, integer), events.webhook_health() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION events.enqueue_webhooks(uuid), events.claim_webhook_deliveries(integer),
  events.record_webhook_attempt(uuid, text, integer, integer, text, integer), events.webhook_health() TO thyron_worker;

-- ======================================================================
-- 3. Governed automation
-- ======================================================================
-- The closed lists. Triggers are events of the tenant; actions only inform
-- or hand over (a notice, a channel message, a webhook delivery). Nothing
-- here can publish, approve, delete or change any record's status.
CREATE OR REPLACE FUNCTION organisation.valid_automation(p_trigger text, p_conditions jsonb, p_action text, p_params jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$
  SELECT p_trigger IN ('intelligence.alert.raised', 'incident.declared', 'incident.severity.changed', 'intelligence.threat_indicator.detected',
                       'publishing.job.failed', 'content.approved', 'intelligence.authorisation.expiring')
     AND jsonb_typeof(p_conditions) = 'object' AND pg_column_size(p_conditions) <= 2048
     AND NOT EXISTS (SELECT 1 FROM jsonb_each(p_conditions) c(k, v)
                      WHERE k NOT IN ('severity', 'category', 'outcome', 'indicator_type', 'module_code', 'days_remaining', 'error_code')
                         OR jsonb_typeof(v) NOT IN ('string', 'number', 'boolean'))
     AND jsonb_typeof(p_params) = 'object' AND pg_column_size(p_params) <= 2048
     AND CASE p_action
           WHEN 'notify_role' THEN p_params ?& ARRAY['role'] AND (p_params ->> 'role') ~ '^[a-z][a-z_]{1,40}$'
                                   AND (p_params ->> 'role') NOT IN ('external_counsel')
                                   AND NOT EXISTS (SELECT 1 FROM jsonb_object_keys(p_params) k WHERE k NOT IN ('role', 'severity'))
                                   AND COALESCE(p_params ->> 'severity', 'info') IN ('info', 'warning', 'critical')
           WHEN 'post_to_channel' THEN p_trigger IN ('incident.declared', 'incident.severity.changed') AND p_params ?& ARRAY['message']
                                   AND length(btrim(p_params ->> 'message')) BETWEEN 3 AND 500
                                   AND NOT EXISTS (SELECT 1 FROM jsonb_object_keys(p_params) k WHERE k NOT IN ('message'))
           WHEN 'deliver_webhook' THEN p_params ?& ARRAY['endpoint_id'] AND (p_params ->> 'endpoint_id') ~ '^[0-9a-f-]{36}$'
                                   AND NOT EXISTS (SELECT 1 FROM jsonb_object_keys(p_params) k WHERE k NOT IN ('endpoint_id'))
           ELSE false END
$$;

CREATE TABLE organisation.automation_rules (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id     uuid NOT NULL REFERENCES organisation.tenants(id),
    workspace_id  uuid NOT NULL,
    name          text NOT NULL CHECK (length(btrim(name)) BETWEEN 3 AND 120),
    trigger_event text NOT NULL,
    conditions    jsonb NOT NULL DEFAULT '{}',
    action        text NOT NULL CHECK (action IN ('notify_role', 'post_to_channel', 'deliver_webhook')),
    action_params jsonb NOT NULL DEFAULT '{}',
    status        text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'retired')),
    created_by    uuid NOT NULL REFERENCES identity.users(id),
    created_at    timestamptz NOT NULL DEFAULT now(),
    activated_by  uuid REFERENCES identity.users(id),
    activated_at  timestamptz,
    retired_by    uuid REFERENCES identity.users(id),
    retired_at    timestamptz,
    retire_reason text CHECK (length(btrim(retire_reason)) BETWEEN 5 AND 500),
    run_count     integer NOT NULL DEFAULT 0,
    last_run_at   timestamptz,
    UNIQUE (id, tenant_id),
    CONSTRAINT automation_valid CHECK (organisation.valid_automation(trigger_event, conditions, action, action_params)),
    CONSTRAINT automation_two_people CHECK (activated_by IS NULL OR activated_by <> created_by),
    CONSTRAINT automation_active CHECK (status = 'draft' OR activated_at IS NOT NULL OR status = 'retired'),
    FOREIGN KEY (workspace_id, tenant_id) REFERENCES organisation.workspaces(id, tenant_id)
);

CREATE TABLE organisation.automation_runs (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id    uuid NOT NULL REFERENCES organisation.tenants(id),
    workspace_id uuid NOT NULL,
    rule_id      uuid NOT NULL,
    event_id     uuid NOT NULL,
    outcome      text NOT NULL CHECK (outcome IN ('done', 'skipped', 'refused')),
    detail       jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(detail) = 'object' AND pg_column_size(detail) <= 4096),
    ran_at       timestamptz NOT NULL DEFAULT now(),
    UNIQUE (rule_id, event_id),
    FOREIGN KEY (workspace_id, tenant_id) REFERENCES organisation.workspaces(id, tenant_id),
    FOREIGN KEY (rule_id, tenant_id) REFERENCES organisation.automation_rules(id, tenant_id)
);
CREATE INDEX automation_runs_rule ON organisation.automation_runs (rule_id, ran_at DESC);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['automation_rules', 'automation_runs'] LOOP
    EXECUTE format('ALTER TABLE organisation.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE organisation.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON organisation.%I FROM PUBLIC', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON organisation.%I FOR ALL TO thyron_app, thyron_worker, thyron_owner
       USING (tenant_id = security.current_tenant_id() AND (security.tenant_scope() OR workspace_id = security.current_workspace_id()))
       WITH CHECK (tenant_id = security.current_tenant_id() AND (security.tenant_scope() OR workspace_id = security.current_workspace_id()))', t);
    EXECUTE format('CREATE POLICY automation_runner ON organisation.%I FOR ALL TO thyron_owner
       USING (security.worker_session() AND current_setting(''thyron.automation'', true) = ''on'')
       WITH CHECK (security.worker_session() AND current_setting(''thyron.automation'', true) = ''on'')', t);
  END LOOP;
END $$;
GRANT SELECT, INSERT (tenant_id, workspace_id, name, trigger_event, conditions, action, action_params),
      UPDATE (status, retire_reason) ON organisation.automation_rules TO thyron_app;
GRANT SELECT ON organisation.automation_runs TO thyron_app;
GRANT SELECT ON organisation.automation_rules, organisation.automation_runs TO thyron_worker;
CREATE TRIGGER automation_runs_append_only BEFORE UPDATE OR DELETE ON organisation.automation_runs
  FOR EACH ROW EXECUTE FUNCTION security.forbid_change();

-- Drafted by the workspace's administrator (or the tenant owner), activated
-- by another such person, retired with a reason; never edited.
CREATE OR REPLACE FUNCTION organisation.check_automation_rule() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid;
BEGIN
  IF current_user = 'thyron_app' AND (actor IS NULL OR NOT identity.actor_manages_workspace(NEW.tenant_id, NEW.workspace_id)) THEN
    RAISE EXCEPTION 'the workspace''s administrator governs its automation' USING ERRCODE = 'insufficient_privilege', HINT = 'automation.not_permitted';
  END IF;
  IF TG_OP = 'INSERT' THEN
    NEW.created_by := COALESCE(actor, NEW.created_by); NEW.created_at := now(); NEW.status := 'draft';
    NEW.activated_by := NULL; NEW.activated_at := NULL; NEW.retired_by := NULL; NEW.retired_at := NULL; NEW.retire_reason := NULL;
    NEW.run_count := 0; NEW.last_run_at := NULL;
    IF NEW.action = 'deliver_webhook' AND NOT EXISTS (SELECT 1 FROM events.webhook_endpoints w WHERE w.id = (NEW.action_params ->> 'endpoint_id')::uuid
                                                         AND w.tenant_id = NEW.tenant_id AND (w.workspace_id IS NULL OR w.workspace_id = NEW.workspace_id)) THEN
      RAISE EXCEPTION 'the webhook endpoint is not one of this workspace''s' USING ERRCODE = 'check_violation', HINT = 'automation.invalid';
    END IF;
    IF NEW.action = 'notify_role' AND NOT EXISTS (SELECT 1 FROM identity.roles r WHERE r.code = NEW.action_params ->> 'role' AND r.scope IN ('tenant', 'workspace')) THEN
      RAISE EXCEPTION 'not a role of this customer' USING ERRCODE = 'check_violation', HINT = 'automation.invalid';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.tenant_id, NEW.workspace_id, NEW.name, NEW.trigger_event, NEW.conditions, NEW.action, NEW.action_params, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM (OLD.tenant_id, OLD.workspace_id, OLD.name, OLD.trigger_event, OLD.conditions, OLD.action, OLD.action_params, OLD.created_by, OLD.created_at)
     AND current_user = 'thyron_app' THEN
    RAISE EXCEPTION 'a rule is never edited: retire it and draft another' USING ERRCODE = 'check_violation', HINT = 'automation.immutable';
  END IF;
  IF NEW.status <> OLD.status THEN
    IF OLD.status = 'draft' AND NEW.status = 'active' THEN
      IF actor = OLD.created_by THEN
        RAISE EXCEPTION 'another person activates a rule' USING ERRCODE = 'insufficient_privilege', HINT = 'automation.two_person_rule';
      END IF;
      NEW.activated_by := actor; NEW.activated_at := now();
    ELSIF OLD.status IN ('draft', 'active') AND NEW.status = 'retired' THEN
      IF NEW.retire_reason IS NULL THEN
        RAISE EXCEPTION 'retiring gives a reason' USING ERRCODE = 'check_violation', HINT = 'automation.reason_required';
      END IF;
      NEW.retired_by := actor; NEW.retired_at := now();
    ELSE
      RAISE EXCEPTION 'a rule goes from draft to active to retired' USING ERRCODE = 'check_violation', HINT = 'automation.transition_invalid';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER automation_rules_rules BEFORE INSERT OR UPDATE ON organisation.automation_rules
  FOR EACH ROW EXECUTE FUNCTION organisation.check_automation_rule();

-- Runs the active rules a relayed event matches, once per rule and event.
-- Each run is recorded and written to the tenant's audit chain.
CREATE POLICY automation_runner ON events.outbox FOR ALL TO thyron_owner
  USING (security.worker_session() AND current_setting('thyron.automation', true) = 'on')
  WITH CHECK (security.worker_session() AND current_setting('thyron.automation', true) = 'on');
CREATE OR REPLACE FUNCTION organisation.run_automations(p_event uuid) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE e record; r record; n integer := 0; outcome text; detail jsonb; cnt integer; ep record; run_id uuid;
BEGIN
  IF NOT security.worker_session() THEN
    RAISE EXCEPTION 'automation runs in the worker' USING ERRCODE = 'insufficient_privilege', HINT = 'automation.not_permitted';
  END IF;
  PERFORM set_config('thyron.automation', 'on', true);
  SELECT o.* INTO e FROM events.outbox o WHERE o.id = p_event;
  IF e.id IS NULL OR e.tenant_id IS NULL OR e.workspace_id IS NULL OR e.actor_type = 'system' AND e.actor_id = 'automation' THEN
    PERFORM set_config('thyron.automation', '', true);
    RETURN 0;
  END IF;
  FOR r IN SELECT x.* FROM organisation.automation_rules x
            WHERE x.tenant_id = e.tenant_id AND x.workspace_id = e.workspace_id AND x.status = 'active' AND x.trigger_event = e.event_type
              AND e.payload @> x.conditions
              AND NOT EXISTS (SELECT 1 FROM organisation.automation_runs u WHERE u.rule_id = x.id AND u.event_id = e.id)
            ORDER BY x.created_at, x.id LOOP
    outcome := 'done'; detail := '{}'; cnt := 0;
    IF r.action = 'notify_role' THEN
      PERFORM set_config('thyron.notify', 'on', true);
      PERFORM set_config('app.tenant_id', e.tenant_id::text, true), set_config('app.scope', 'tenant', true);
      INSERT INTO notifications.notifications (tenant_id, workspace_id, user_id, kind, severity, subject_type, subject_id, params, event_id)
      SELECT DISTINCT e.tenant_id, e.workspace_id, m.user_id, 'automation.notice', COALESCE(r.action_params ->> 'severity', 'info'),
             e.aggregate_type, e.aggregate_id, jsonb_build_object('rule_id', r.id, 'event_type', e.event_type), e.id
        FROM identity.memberships m
       WHERE m.tenant_id = e.tenant_id AND m.status = 'active' AND (m.expires_at IS NULL OR m.expires_at > now())
         AND m.role_code = r.action_params ->> 'role' AND (m.workspace_id IS NULL OR m.workspace_id = e.workspace_id)
      ON CONFLICT DO NOTHING;
      GET DIAGNOSTICS cnt = ROW_COUNT;
      PERFORM set_config('app.tenant_id', '', true), set_config('app.scope', '', true), set_config('thyron.notify', '', true);
      detail := jsonb_build_object('notified', cnt, 'role', r.action_params ->> 'role');
    ELSIF r.action = 'post_to_channel' THEN
      IF e.aggregate_type <> 'incident' THEN
        outcome := 'skipped'; detail := jsonb_build_object('reason', 'not an incident event');
      ELSE
        PERFORM set_config('app.tenant_id', e.tenant_id::text, true), set_config('app.scope', 'tenant', true);
        INSERT INTO intelligence.channel_messages (tenant_id, workspace_id, incident_id, author_kind, body)
        SELECT e.tenant_id, i.workspace_id, i.id, 'automation', btrim(r.action_params ->> 'message')
          FROM intelligence.incidents i WHERE i.id = e.aggregate_id;
        GET DIAGNOSTICS cnt = ROW_COUNT;
        PERFORM set_config('app.tenant_id', '', true), set_config('app.scope', '', true);
        IF cnt = 0 THEN outcome := 'skipped'; detail := jsonb_build_object('reason', 'incident not found'); END IF;
      END IF;
    ELSIF r.action = 'deliver_webhook' THEN
      PERFORM set_config('thyron.webhooks', 'on', true);
      SELECT w.id, w.status INTO ep FROM events.webhook_endpoints w WHERE w.id = (r.action_params ->> 'endpoint_id')::uuid AND w.tenant_id = e.tenant_id;
      IF ep.id IS NULL OR ep.status <> 'active' THEN
        outcome := 'refused'; detail := jsonb_build_object('reason', 'endpoint not active');
      ELSE
        INSERT INTO events.webhook_deliveries (tenant_id, endpoint_id, event_id, event_type, origin)
        VALUES (e.tenant_id, ep.id, e.id, e.event_type, 'automation') ON CONFLICT DO NOTHING;
        detail := jsonb_build_object('endpoint_id', ep.id);
      END IF;
      PERFORM set_config('thyron.webhooks', '', true);
    END IF;
    INSERT INTO organisation.automation_runs (tenant_id, workspace_id, rule_id, event_id, outcome, detail)
    VALUES (e.tenant_id, e.workspace_id, r.id, e.id, outcome, detail) RETURNING id INTO run_id;
    UPDATE organisation.automation_rules SET run_count = run_count + 1, last_run_at = now() WHERE id = r.id;
    PERFORM set_config('app.tenant_id', e.tenant_id::text, true);
    INSERT INTO compliance.audit_events (tenant_id, workspace_id, actor_type, actor_id, action, object_type, object_id, outcome, details,
                                         chain_id, seq, prev_hash, row_hash)
    VALUES (e.tenant_id, e.workspace_id, 'system', NULL, 'organisation.automation.ran', 'automation_rule', r.id,
            CASE outcome WHEN 'refused' THEN 'denied' ELSE 'success' END,
            jsonb_build_object('run_id', run_id, 'event_id', e.id, 'event_type', e.event_type, 'action', r.action, 'outcome', outcome, 'detail', detail),
            '00000000-0000-0000-0000-000000000000', 0, '', '');
    PERFORM set_config('app.tenant_id', '', true);
    n := n + 1;
  END LOOP;
  PERFORM set_config('thyron.automation', '', true);
  RETURN n;
END
$$;
CREATE POLICY automation_runner ON notifications.notifications FOR INSERT TO thyron_owner
  WITH CHECK (security.worker_session() AND current_setting('thyron.automation', true) = 'on');
CREATE POLICY automation_runner ON identity.memberships FOR SELECT TO thyron_owner USING (current_setting('thyron.automation', true) = 'on');
CREATE POLICY automation_audit ON compliance.audit_events FOR INSERT TO thyron_owner
  -- (inside organisation.run_automations, which only a worker session runs, with the event's tenant set)
  WITH CHECK (current_setting('thyron.automation', true) = 'on'
              AND tenant_id = security.current_tenant_id() AND action = 'organisation.automation.ran');
REVOKE ALL ON FUNCTION organisation.run_automations(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION organisation.run_automations(uuid) TO thyron_worker;

-- ======================================================================
-- 4. The partner portal (M15 partner programme)
-- ======================================================================
ALTER TABLE global.partner_engineers
  ADD COLUMN portal_subject_sha256 text UNIQUE CHECK (portal_subject_sha256 ~ '^[0-9a-f]{64}$'),
  ADD COLUMN portal_enabled_by uuid REFERENCES global.platform_operators(id),
  ADD COLUMN portal_enabled_at timestamptz;

-- A super administrator links a named engineer's portal sign-in (the
-- SHA-256 of the subject at the partners' identity provider), or removes it.
CREATE OR REPLACE FUNCTION global.set_partner_portal_access(p_engineer uuid, p_subject_sha256 text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE op uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM global.platform_operators o WHERE o.id = op AND o.status = 'active' AND o.role_code = 'platform_super_admin') THEN
    RAISE EXCEPTION 'a THYRON super administrator grants partner portal access' USING ERRCODE = 'insufficient_privilege', HINT = 'global.not_permitted';
  END IF;
  IF p_subject_sha256 IS NOT NULL AND p_subject_sha256 !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'the subject''s SHA-256 in hex' USING ERRCODE = 'check_violation', HINT = 'partner.invalid';
  END IF;
  UPDATE global.partner_engineers SET portal_subject_sha256 = p_subject_sha256, portal_enabled_by = CASE WHEN p_subject_sha256 IS NULL THEN NULL ELSE op END,
         portal_enabled_at = CASE WHEN p_subject_sha256 IS NULL THEN NULL ELSE now() END
   WHERE id = p_engineer;
  IF NOT FOUND THEN RAISE EXCEPTION 'no such engineer' USING ERRCODE = 'no_data_found', HINT = 'request.not_found'; END IF;
END
$$;

-- Who is signing in to the partner portal: an active engineer of an active
-- or onboarding partner, linked by a super administrator.
CREATE OR REPLACE FUNCTION global.resolve_partner_engineer(p_subject_sha256 text)
RETURNS TABLE (engineer_id uuid, partner_id uuid, display_name text, partner_code text, partner_status text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT e.id, p.id, e.display_name, p.code, p.status FROM global.partner_engineers e JOIN global.partners p ON p.id = e.partner_id
   WHERE e.portal_subject_sha256 = p_subject_sha256 AND e.status = 'active' AND p.status IN ('onboarding', 'active')
$$;

-- What the portal shows the engineer: their partner, its countries,
-- certifications (the organisation's and its engineers'), and support
-- arrangements with the deployment each covers. Never commercial terms,
-- never customer data beyond the supported customer's name.
CREATE OR REPLACE FUNCTION global.partner_portal_overview(p_engineer uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  WITH me AS (SELECT e.id, e.partner_id, e.display_name FROM global.partner_engineers e JOIN global.partners p ON p.id = e.partner_id
               WHERE e.id = p_engineer AND e.status = 'active' AND p.status IN ('onboarding', 'active'))
  SELECT jsonb_build_object(
    'engineer', (SELECT jsonb_build_object('id', me.id, 'display_name', me.display_name) FROM me),
    'partner', (SELECT jsonb_build_object('id', p.id, 'code', p.code, 'legal_name', p.legal_name, 'status', p.status,
                       'headquarters_country', c.iso_code, 'contact_reference', p.contact_reference)
                  FROM global.partners p JOIN me ON me.partner_id = p.id JOIN global.countries c ON c.id = p.headquarters_country_id),
    'countries', COALESCE((SELECT jsonb_agg(jsonb_build_object('iso_code', c.iso_code, 'name', c.name, 'status', pc.status) ORDER BY c.iso_code)
                  FROM global.partner_countries pc JOIN me ON me.partner_id = pc.partner_id JOIN global.countries c ON c.id = pc.country_id), '[]'),
    'certifications', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', x.id, 'engineer', en.display_name, 'own', x.engineer_id = me.id,
                       'scope', x.scope, 'level', x.level, 'support_tiers', x.support_tiers, 'valid_from', x.valid_from, 'expires_on', x.expires_on,
                       'status', x.status, 'issuer', x.issuer) ORDER BY x.expires_on, x.id)
                  FROM global.partner_certifications x JOIN me ON me.partner_id = x.partner_id
                  LEFT JOIN global.partner_engineers en ON en.id = x.engineer_id
                 WHERE x.status IN ('pending', 'active', 'suspended', 'expired')), '[]'),
    'support', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', s.id, 'environment', ne.name, 'country', c.iso_code, 'customer', t.legal_name,
                       'deployment', CASE WHEN d.id IS NULL THEN NULL ELSE jsonb_build_object('id', d.id, 'status', d.status) END,
                       'scopes', s.scopes, 'support_tier', s.support_tier, 'starts_on', s.starts_on, 'ends_on', s.ends_on, 'status', s.status)
                       ORDER BY s.starts_on DESC, s.id)
                  FROM commercial.partner_support_arrangements s JOIN me ON me.partner_id = s.partner_id
                  JOIN national.environments ne ON ne.id = s.environment_id JOIN global.countries c ON c.id = ne.country_id
                  LEFT JOIN organisation.tenants t ON t.id = s.tenant_id
                  LEFT JOIN commercial.deployment_registrations d ON d.id = s.deployment_registration_id
                 WHERE s.status IN ('planned', 'active', 'suspended')), '[]'))
$$;
CREATE POLICY partner_portal ON organisation.tenants FOR SELECT TO thyron_owner
  USING (current_user = 'thyron_owner' AND pg_has_role(session_user, 'thyron_partner_portal', 'MEMBER')
         AND EXISTS (SELECT 1 FROM commercial.partner_support_arrangements s WHERE s.tenant_id = id AND s.status IN ('planned', 'active', 'suspended')));
REVOKE ALL ON FUNCTION global.set_partner_portal_access(uuid, text), global.resolve_partner_engineer(text), global.partner_portal_overview(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION global.set_partner_portal_access(uuid, text) TO thyron_platform_admin;
GRANT USAGE ON SCHEMA global TO thyron_partner_portal;
GRANT EXECUTE ON FUNCTION global.resolve_partner_engineer(text), global.partner_portal_overview(uuid) TO thyron_partner_portal;

RESET ROLE;

-- New kind: a governed automation's notice.
INSERT INTO notifications.rules (event_type, kind, severity, recipients, match, exclude, mandatory, email_default) VALUES
  ('organisation.automation.notice', 'automation.notice', 'info', 'automation_targets', '{}', NULL, false, false);

ALTER TABLE compliance.export_exclusions DISABLE TRIGGER USER;
INSERT INTO compliance.export_exclusions (table_name, column_name, reason) VALUES
  ('organisation.api_keys', 'secret_sha256', 'The hash of an API key; a credential, never exported'),
  ('events.webhook_endpoints', 'secret_ref', 'A reference into THYRON''s credential vault; the signing secret itself is never in the database'),
  ('events.webhook_endpoints', 'previous_secret_ref', 'A reference into THYRON''s credential vault, kept during a secret rotation');
ALTER TABLE compliance.export_exclusions ENABLE TRIGGER USER;
