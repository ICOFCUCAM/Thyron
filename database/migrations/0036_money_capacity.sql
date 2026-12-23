-- THYRON database migration 0036: money and capacity (M18 workstream E2;
-- specification 11 §5–§8, §11–§14; gap audit 2026-12-23, commercial.md).
--
--   * The price catalogue as data (§5–§8): versioned, with effective dates,
--     price bands per currency, and the note that its figures are proposed
--     opening prices. Only THYRON commercial administration can read it:
--     no customer role has any grant on it.
--   * Contract value lines (§9.3 categories) in the contract's currency, with
--     the §4.2 guidance (perpetual fee about 3–5 times the equivalent annual
--     subscription; maintenance 18–22% of the perpetual fee) and the
--     catalogue bands as warnings: a line outside them is kept only with a
--     recorded justification. Implementation projects, managed services and
--     their recorded costs (§7, §8, §13).
--   * Invoices against value lines and milestones (the acceptance gate of
--     migration 0004 stays), payments, credit notes; contracted, recognised,
--     invoiced and collected are kept apart (§13) with a revenue recognition
--     schedule per line from configurable rules (to be reviewed by an
--     accountant). A reporting currency chosen per deployment (none by
--     default) and exchange rates entered as data.
--   * The §12 scenario model as data, labelled illustrative.
--   * Pilot records (§14.4).
--   * Capacity: a metric catalogue; usage metering that writes
--     commercial.usage_records; the licence's limits (users, connected
--     accounts, storage, AI tokens, data limits, usage limits) enforced at the
--     point of use; the per-tenant API request rate from the licence, with a
--     shared counter that works across API replicas.
--
-- THYRON is global: nothing here defaults to a country or a currency. The
-- seeded price catalogue and scenarios are in USD because specification 11
-- states them in USD; that is data, not a default.

-- ================================================================ the metering role
-- Capacity checks count a customer's users, accounts and stored objects
-- wherever the change happens, including in SECURITY DEFINER functions that
-- run before a tenant context exists (identity.accept_invitation). The
-- functions that do so are owned by thyron_meter, a role nobody can log in
-- as or become, with read access to exactly those counts (the pattern of
-- thyron_enrol, migration 0015).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'thyron_meter') THEN
    CREATE ROLE thyron_meter NOLOGIN;
  END IF;
END
$$;

SET ROLE thyron_owner;

-- ================================================================ metric catalogue
-- snapshot: the current amount (users, accounts, storage); each change writes
-- the new total. increment: an amount used (tokens, requests), summed over the
-- limit's period.
CREATE TABLE commercial.usage_metrics (
    code        text PRIMARY KEY CHECK (code ~ '^[a-z][a-z0-9_]{1,40}$'),
    measure     text NOT NULL CHECK (measure IN ('snapshot', 'increment')),
    unit        text NOT NULL CHECK (length(unit) BETWEEN 1 AND 40),
    description text NOT NULL CHECK (length(description) BETWEEN 5 AND 300)
);
INSERT INTO commercial.usage_metrics (code, measure, unit, description) VALUES
  ('institutional_users',  'snapshot',  'users',    'People with an active membership, plus pending invitations to people who are not yet members'),
  ('connected_accounts',   'snapshot',  'accounts', 'Platform accounts whose connection is active'),
  ('storage_gb',           'snapshot',  'GB',       'Stored objects (evidence, collected material, exports), in gigabytes (10^9 bytes)'),
  ('ai_tokens',            'increment', 'tokens',   'AI input and output tokens recorded by the AI gateway'),
  ('api_requests',         'increment', 'requests', 'Authenticated API requests'),
  ('images_generated',     'increment', 'images',   'Images generated'),
  ('video_minutes',        'increment', 'minutes',  'Video minutes produced'),
  ('monitoring_items',     'increment', 'items',    'Items collected by monitoring'),
  ('publishing_operations','increment', 'operations','Publishing operations'),
  ('private_infrastructure_hours', 'increment', 'hours', 'Hours of private infrastructure');
REVOKE ALL ON commercial.usage_metrics FROM PUBLIC;
GRANT SELECT ON commercial.usage_metrics TO thyron_app, thyron_worker, thyron_commercial_admin, thyron_meter;
ALTER TABLE commercial.usage_metrics ENABLE ROW LEVEL SECURITY;
ALTER TABLE commercial.usage_metrics FORCE ROW LEVEL SECURITY;
CREATE POLICY catalogue_read ON commercial.usage_metrics FOR SELECT TO thyron_app, thyron_worker, thyron_commercial_admin, thyron_meter, thyron_owner USING (true);

ALTER TABLE commercial.usage_limits DROP CONSTRAINT usage_limits_metric_check;
ALTER TABLE commercial.usage_limits ADD CONSTRAINT usage_limits_metric_fk FOREIGN KEY (metric) REFERENCES commercial.usage_metrics(code);

ALTER TABLE commercial.usage_records
  ADD COLUMN source text NOT NULL DEFAULT 'unspecified' CHECK (source ~ '^[a-z][a-z0-9_]{1,40}$'),
  ADD CONSTRAINT usage_records_metric_fk FOREIGN KEY (metric) REFERENCES commercial.usage_metrics(code);
CREATE TRIGGER usage_records_append_only BEFORE UPDATE OR DELETE ON commercial.usage_records
  FOR EACH ROW EXECUTE FUNCTION security.forbid_change();

-- ================================================================ the meter's reads
RESET ROLE;
GRANT USAGE ON SCHEMA commercial, identity, accounts, compliance, security, organisation TO thyron_meter;
GRANT SELECT ON commercial.licences, commercial.licence_entitlements, commercial.usage_limits, commercial.usage_records TO thyron_meter;
GRANT INSERT ON commercial.usage_records TO thyron_meter;
GRANT SELECT (id, tenant_id, user_id, status) ON identity.memberships TO thyron_meter;
GRANT SELECT (id, tenant_id, email, status, expires_at) ON identity.invitations TO thyron_meter;
GRANT SELECT (id, email) ON identity.users TO thyron_meter;
GRANT SELECT (tenant_id, connection_status) ON accounts.social_accounts TO thyron_meter;
GRANT SELECT (tenant_id, size_bytes) ON compliance.stored_objects TO thyron_meter;
GRANT EXECUTE ON FUNCTION commercial.licence_standing(date, date, date) TO thyron_meter;
SET ROLE thyron_owner;
CREATE POLICY meter_read ON commercial.licences FOR SELECT TO thyron_meter USING (true);
CREATE POLICY meter_read ON commercial.licence_entitlements FOR SELECT TO thyron_meter USING (true);
CREATE POLICY meter_read ON commercial.usage_limits FOR SELECT TO thyron_meter USING (true);
CREATE POLICY meter_read ON commercial.usage_records FOR SELECT TO thyron_meter USING (true);
CREATE POLICY meter_write ON commercial.usage_records FOR INSERT TO thyron_meter WITH CHECK (true);
CREATE POLICY meter_read ON identity.memberships FOR SELECT TO thyron_meter USING (true);
CREATE POLICY meter_read ON identity.invitations FOR SELECT TO thyron_meter USING (true);
CREATE POLICY meter_read ON identity.users FOR SELECT TO thyron_meter USING (true);
CREATE POLICY meter_read ON accounts.social_accounts FOR SELECT TO thyron_meter USING (true);
CREATE POLICY meter_read ON compliance.stored_objects FOR SELECT TO thyron_meter USING (true);

RESET ROLE;
GRANT CREATE ON SCHEMA commercial TO thyron_meter;
SET ROLE thyron_meter;

-- The limits in force for a customer, one row per metric and period: the
-- licence terms (institutional users; connected accounts when the licence
-- names a number above zero), the data limits of the terms (key `<metric>`
-- for an amount in use, `<metric>_per_day|month|year` for a period), and the
-- licence's usage limits, which take precedence for the same licence, metric
-- and period. Several licences in force add up. In force: active and in its
-- term or its 30-day grace (migration 0024).
CREATE FUNCTION commercial.licence_limits(p_tenant uuid)
RETURNS TABLE (metric text, period text, contracted_limit numeric, alert_threshold_pct smallint, hard_limit boolean, licence_ids uuid[])
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  WITH live AS (
    SELECT l.id FROM commercial.licences l
     WHERE l.tenant_id = p_tenant AND l.status = 'active'
       AND commercial.licence_standing(l.term_start, l.term_end) IN ('in_term', 'in_grace')
  ), per_licence AS (
    SELECT u.licence_id, u.metric, u.period, u.contracted_limit, u.alert_threshold_pct, u.hard_limit, 1 AS rank
      FROM commercial.usage_limits u JOIN live ON live.id = u.licence_id
    UNION ALL
    SELECT e.licence_id, 'institutional_users', 'instant', e.institutional_users, 80::smallint, true, 2
      FROM commercial.licence_entitlements e JOIN live ON live.id = e.licence_id
    UNION ALL
    SELECT e.licence_id, 'connected_accounts', 'instant', e.connected_accounts, 80::smallint, true, 2
      FROM commercial.licence_entitlements e JOIN live ON live.id = e.licence_id WHERE e.connected_accounts > 0
    UNION ALL
    SELECT e.licence_id, m.code, COALESCE(substring(d.key FROM '_per_(day|month|year)$'), 'instant'), d.value::numeric, 80::smallint, true, 3
      FROM commercial.licence_entitlements e JOIN live ON live.id = e.licence_id
      CROSS JOIN LATERAL jsonb_each_text(e.data_limits) d
      JOIN commercial.usage_metrics m ON m.code = regexp_replace(d.key, '_per_(day|month|year)$', '')
     WHERE d.value ~ '^[0-9]+(\.[0-9]+)?$'
  ), chosen AS (
    SELECT DISTINCT ON (licence_id, metric, period) * FROM per_licence ORDER BY licence_id, metric, period, rank
  )
  SELECT metric, period, sum(contracted_limit), min(alert_threshold_pct)::smallint, bool_or(hard_limit), array_agg(licence_id ORDER BY licence_id)
    FROM chosen GROUP BY metric, period ORDER BY metric, period
$$;

-- What is in use now for a metric and period.
CREATE FUNCTION commercial.usage_used(p_tenant uuid, p_metric text, p_period text)
RETURNS numeric LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  since timestamptz := CASE p_period WHEN 'day' THEN date_trunc('day', now()) WHEN 'month' THEN date_trunc('month', now())
                                     WHEN 'year' THEN date_trunc('year', now()) ELSE '-infinity'::timestamptz END;
  n numeric;
BEGIN
  IF p_metric = 'institutional_users' THEN
    SELECT count(*) INTO n FROM (
      SELECT m.user_id::text FROM identity.memberships m WHERE m.tenant_id = p_tenant AND m.status = 'active'
      UNION
      SELECT 'invited:' || i.email FROM identity.invitations i
       WHERE i.tenant_id = p_tenant AND i.status = 'pending' AND i.expires_at > now()
         AND NOT EXISTS (SELECT 1 FROM identity.memberships m JOIN identity.users u ON u.id = m.user_id
                          WHERE m.tenant_id = p_tenant AND m.status = 'active' AND lower(u.email) = lower(i.email))) x;
  ELSIF p_metric = 'connected_accounts' THEN
    SELECT count(*) INTO n FROM accounts.social_accounts a WHERE a.tenant_id = p_tenant AND a.connection_status = 'connected';
  ELSIF p_metric = 'storage_gb' THEN
    SELECT COALESCE(sum(o.size_bytes), 0) / 1e9 INTO n FROM compliance.stored_objects o WHERE o.tenant_id = p_tenant;
  ELSE
    SELECT COALESCE(sum(r.quantity), 0) INTO n FROM commercial.usage_records r
     WHERE r.tenant_id = p_tenant AND r.metric = p_metric AND r.recorded_at >= since;
  END IF;
  RETURN n;
END
$$;

-- Each limit in force with its use: the customer's licence and usage view.
-- A caller in a tenant context asks only about its own tenant (the
-- functions below are definer's rights; without a context, as for staff and
-- invitation acceptance, the caller's own grants decided who calls them).
CREATE FUNCTION commercial.meter_tenant_allowed(p_tenant uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT COALESCE(NULLIF(current_setting('app.tenant_id', true), ''), p_tenant::text) = p_tenant::text
$$;

CREATE FUNCTION commercial.capacity_status(p_tenant uuid)
RETURNS TABLE (metric text, period text, contracted_limit numeric, alert_threshold_pct smallint, hard_limit boolean, used numeric,
               limit_reached boolean, alert boolean, licence_ids uuid[])
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT l.metric, l.period, l.contracted_limit, l.alert_threshold_pct, l.hard_limit, u.used,
         u.used >= l.contracted_limit, u.used >= l.contracted_limit * l.alert_threshold_pct / 100.0, l.licence_ids
    FROM commercial.licence_limits(p_tenant) l
    CROSS JOIN LATERAL (SELECT commercial.usage_used(p_tenant, l.metric, l.period) AS used) u
   WHERE commercial.meter_tenant_allowed(p_tenant)
$$;

-- The point-of-use check. Adding p_add of a metric is refused when it would
-- pass a hard limit (p_add = 0 asks whether anything is left: refused when the
-- limit is reached). Returns 'warning' when the result reaches a limit's alert
-- threshold, 'ok' otherwise, and 'unlimited' when no limit applies.
CREATE FUNCTION commercial.assert_capacity(p_tenant uuid, p_metric text, p_add numeric)
RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  l record;
  used numeric;
  state text := 'unlimited';
BEGIN
  IF NOT commercial.meter_tenant_allowed(p_tenant) THEN
    RAISE EXCEPTION 'another tenant''s capacity is not yours to check' USING ERRCODE = 'insufficient_privilege';
  END IF;
  FOR l IN SELECT * FROM commercial.licence_limits(p_tenant) x WHERE x.metric = p_metric LOOP
    used := commercial.usage_used(p_tenant, l.metric, l.period);
    IF l.hard_limit AND ((p_add > 0 AND used + p_add > l.contracted_limit) OR (p_add <= 0 AND used >= l.contracted_limit)) THEN
      RAISE EXCEPTION 'the licence allows % % (%); % in use', l.contracted_limit, p_metric, l.period, round(used, 3)
        USING ERRCODE = 'check_violation', HINT = 'commercial.licence_limit_reached';
    END IF;
    IF used + GREATEST(p_add, 0) >= l.contracted_limit * l.alert_threshold_pct / 100.0 THEN
      state := 'warning';
    ELSIF state = 'unlimited' THEN
      state := 'ok';
    END IF;
  END LOOP;
  RETURN state;
END
$$;

-- Writes the new total of a snapshot metric (users, accounts, storage).
CREATE FUNCTION commercial.meter_snapshot(p_tenant uuid, p_metric text, p_source text) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  INSERT INTO commercial.usage_records (tenant_id, metric, quantity, source)
  VALUES (p_tenant, p_metric, commercial.usage_used(p_tenant, p_metric, 'instant'), p_source)
$$;

-- The licence's API request rate per minute (several licences add up); null
-- when no licence in force records one, and the API's configured rate applies.
CREATE FUNCTION commercial.api_rate_limit(p_tenant uuid) RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT sum(e.api_requests_per_minute)::integer
    FROM commercial.licence_entitlements e JOIN commercial.licences l ON l.id = e.licence_id
   WHERE e.tenant_id = p_tenant AND l.status = 'active' AND commercial.meter_tenant_allowed(p_tenant)
     AND commercial.licence_standing(l.term_start, l.term_end) IN ('in_term', 'in_grace')
$$;

-- ---------------------------------------------------------------- point-of-use triggers
-- Users: an invitation to a person who is not yet a member takes a seat; a
-- membership becoming active again takes one if the person holds no other.
-- Accepting an invitation takes the seat its invitation already held.
CREATE FUNCTION commercial.meter_check_invitation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NEW.status = 'pending' AND (TG_OP = 'INSERT' OR OLD.status <> 'pending')
     AND NOT EXISTS (SELECT 1 FROM identity.memberships m JOIN identity.users u ON u.id = m.user_id
                      WHERE m.tenant_id = NEW.tenant_id AND m.status = 'active' AND lower(u.email) = lower(NEW.email))
     AND NOT EXISTS (SELECT 1 FROM identity.invitations i WHERE i.tenant_id = NEW.tenant_id AND i.status = 'pending'
                        AND i.expires_at > now() AND lower(i.email) = lower(NEW.email) AND i.id <> NEW.id) THEN
    PERFORM commercial.assert_capacity(NEW.tenant_id, 'institutional_users', 1);
  END IF;
  RETURN NEW;
END
$$;

CREATE FUNCTION commercial.meter_check_membership() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NEW.status = 'active' AND (TG_OP = 'INSERT' OR OLD.status <> 'active')
     AND NOT EXISTS (SELECT 1 FROM identity.memberships m WHERE m.tenant_id = NEW.tenant_id AND m.user_id = NEW.user_id
                        AND m.status = 'active' AND m.id <> NEW.id)
     -- A membership made from a pending invitation takes the seat the invitation already holds.
     AND NOT (TG_OP = 'INSERT' AND EXISTS (SELECT 1 FROM identity.invitations i JOIN identity.users u ON lower(u.email) = lower(i.email)
                                            WHERE u.id = NEW.user_id AND i.tenant_id = NEW.tenant_id AND i.status = 'pending' AND i.expires_at > now())) THEN
    PERFORM commercial.assert_capacity(NEW.tenant_id, 'institutional_users', 1);
  END IF;
  RETURN NEW;
END
$$;

CREATE FUNCTION commercial.meter_check_account() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NEW.connection_status = 'connected' AND (TG_OP = 'INSERT' OR OLD.connection_status <> 'connected') THEN
    PERFORM commercial.assert_capacity(NEW.tenant_id, 'connected_accounts', 1);
  END IF;
  RETURN NEW;
END
$$;

CREATE FUNCTION commercial.meter_check_storage() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  PERFORM commercial.assert_capacity(NEW.tenant_id, 'storage_gb', NEW.size_bytes / 1e9);
  RETURN NEW;
END
$$;

-- After a change: the new total, as a usage record.
CREATE FUNCTION commercial.meter_after_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  PERFORM commercial.meter_snapshot(NEW.tenant_id, TG_ARGV[0], TG_ARGV[1]);
  RETURN NULL;
END
$$;

-- AI tokens: each recorded step's tokens, as a usage record.
CREATE FUNCTION commercial.meter_ai_tokens() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE n bigint := COALESCE(NEW.input_tokens, 0) + COALESCE(NEW.output_tokens, 0);
BEGIN
  IF n > 0 THEN
    INSERT INTO commercial.usage_records (tenant_id, metric, quantity, workspace_id, source)
    VALUES (NEW.tenant_id, 'ai_tokens', n, NEW.workspace_id, 'ai_gateway');
  END IF;
  RETURN NULL;
END
$$;

REVOKE ALL ON FUNCTION commercial.licence_limits(uuid), commercial.usage_used(uuid, text, text), commercial.capacity_status(uuid),
  commercial.assert_capacity(uuid, text, numeric), commercial.meter_snapshot(uuid, text, text), commercial.api_rate_limit(uuid),
  commercial.meter_check_invitation(), commercial.meter_check_membership(), commercial.meter_check_account(), commercial.meter_check_storage(),
  commercial.meter_after_change(), commercial.meter_ai_tokens() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION commercial.meter_check_invitation(), commercial.meter_check_membership(), commercial.meter_check_account(),
  commercial.meter_check_storage(), commercial.meter_after_change(), commercial.meter_ai_tokens() TO thyron_owner;
-- The API reads the customer's own limits and checks capacity before work it
-- would otherwise start (an upload, an AI task); the functions take the
-- tenant, so the API passes the request's tenant, never one from a body.
GRANT EXECUTE ON FUNCTION commercial.capacity_status(uuid), commercial.assert_capacity(uuid, text, numeric), commercial.api_rate_limit(uuid)
  TO thyron_app, thyron_worker, thyron_commercial_admin;
GRANT EXECUTE ON FUNCTION commercial.meter_snapshot(uuid, text, text) TO thyron_worker;

RESET ROLE;
REVOKE CREATE ON SCHEMA commercial FROM thyron_meter;
SET ROLE thyron_owner;



-- Triggers fire in name order; the capacity checks run last of the BEFORE triggers ("zz_").
CREATE TRIGGER zz_meter_capacity BEFORE INSERT OR UPDATE OF status ON identity.invitations
  FOR EACH ROW EXECUTE FUNCTION commercial.meter_check_invitation();
CREATE TRIGGER zz_meter_capacity BEFORE INSERT OR UPDATE OF status ON identity.memberships
  FOR EACH ROW EXECUTE FUNCTION commercial.meter_check_membership();
CREATE TRIGGER zz_meter_capacity BEFORE INSERT OR UPDATE OF connection_status ON accounts.social_accounts
  FOR EACH ROW EXECUTE FUNCTION commercial.meter_check_account();
CREATE TRIGGER zz_meter_capacity BEFORE INSERT ON compliance.stored_objects
  FOR EACH ROW EXECUTE FUNCTION commercial.meter_check_storage();
CREATE TRIGGER zz_meter_usage AFTER INSERT OR UPDATE OF status ON identity.invitations
  FOR EACH ROW EXECUTE FUNCTION commercial.meter_after_change('institutional_users', 'invitation');
CREATE TRIGGER zz_meter_usage AFTER INSERT OR UPDATE OF status ON identity.memberships
  FOR EACH ROW EXECUTE FUNCTION commercial.meter_after_change('institutional_users', 'membership');
CREATE TRIGGER zz_meter_usage AFTER INSERT OR UPDATE OF connection_status ON accounts.social_accounts
  FOR EACH ROW EXECUTE FUNCTION commercial.meter_after_change('connected_accounts', 'account');
CREATE TRIGGER zz_meter_usage AFTER INSERT ON compliance.stored_objects
  FOR EACH ROW EXECUTE FUNCTION commercial.meter_after_change('storage_gb', 'stored_object');
CREATE TRIGGER zz_meter_usage AFTER INSERT ON ai.execution_logs
  FOR EACH ROW EXECUTE FUNCTION commercial.meter_ai_tokens();

-- usage_status (migration 0004) now covers every limit in force, with what is
-- in use computed by the meter: the same columns as before.
CREATE OR REPLACE VIEW commercial.usage_status WITH (security_invoker = true) AS
SELECT t.id AS tenant_id, c.licence_ids[1] AS licence_id, c.metric, c.period, c.contracted_limit, c.alert_threshold_pct, c.hard_limit,
       c.used, c.limit_reached, c.alert
  FROM organisation.tenants t CROSS JOIN LATERAL commercial.capacity_status(t.id) c;

-- ---------------------------------------------------------------- API request rate
-- A per-tenant counter for fixed one-minute windows, shared by every API
-- replica. Unlogged: a crash loses at most the current minute's counts.
-- Keyed by the tenant's id (rate_key): a counter, not tenant data.
CREATE UNLOGGED TABLE security.api_rate_windows (
    rate_key     uuid NOT NULL,
    window_start timestamptz NOT NULL,
    requests     integer NOT NULL CHECK (requests >= 0),
    PRIMARY KEY (rate_key, window_start)
);
ALTER TABLE security.api_rate_windows ENABLE ROW LEVEL SECURITY;
ALTER TABLE security.api_rate_windows FORCE ROW LEVEL SECURITY;
CREATE POLICY owner_all ON security.api_rate_windows FOR ALL TO thyron_owner USING (true) WITH CHECK (true);
REVOKE ALL ON security.api_rate_windows FROM PUBLIC;

-- Counts p_n requests for the tenant in the current window and says whether
-- they fit p_limit. Requests beyond the limit are counted too, so a client
-- that keeps retrying stays refused until the window ends.
CREATE FUNCTION security.api_rate_take(p_tenant uuid, p_limit integer, p_window_seconds integer DEFAULT 60, p_n integer DEFAULT 1)
RETURNS TABLE (allowed boolean, used integer, reset_seconds integer)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  w timestamptz := to_timestamp(floor(extract(epoch FROM clock_timestamp()) / p_window_seconds) * p_window_seconds);
  n integer;
BEGIN
  IF p_limit IS NULL OR p_limit < 1 OR p_window_seconds NOT BETWEEN 1 AND 3600 OR p_n < 1 THEN
    RAISE EXCEPTION 'invalid rate limit request' USING ERRCODE = 'check_violation';
  END IF;
  INSERT INTO security.api_rate_windows AS x (rate_key, window_start, requests) VALUES (p_tenant, w, p_n)
  ON CONFLICT (rate_key, window_start) DO UPDATE SET requests = x.requests + p_n
  RETURNING x.requests INTO n;
  -- Old windows go now and then (about one call in a hundred).
  IF random() < 0.01 THEN
    DELETE FROM security.api_rate_windows WHERE window_start < w - make_interval(secs => p_window_seconds * 2);
  END IF;
  RETURN QUERY SELECT n <= p_limit, n, GREATEST(1, ceil(extract(epoch FROM (w + make_interval(secs => p_window_seconds) - clock_timestamp())))::integer);
END
$$;
REVOKE ALL ON FUNCTION security.api_rate_take(uuid, integer, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION security.api_rate_take(uuid, integer, integer, integer) TO thyron_app;

-- The API's flushes of request counts: increments of api_requests (and other
-- increment metrics the API meters) for the request's own tenant.
GRANT INSERT ON commercial.usage_records TO thyron_app, thyron_worker;

-- ================================================================ price catalogue (§5–§8)
CREATE TABLE commercial.price_catalogue_versions (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    version_no     integer NOT NULL UNIQUE CHECK (version_no >= 1),
    status         text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'retired')),
    effective_from date NOT NULL,
    effective_to   date,
    basis_note     text NOT NULL CHECK (length(basis_note) BETWEEN 10 AND 1000),
    created_by     uuid REFERENCES global.platform_operators(id),
    created_at     timestamptz NOT NULL DEFAULT now(),
    published_by   uuid REFERENCES global.platform_operators(id),
    published_at   timestamptz,
    CHECK (effective_to IS NULL OR effective_to > effective_from),
    CHECK ((status = 'draft') = (published_at IS NULL)),
    -- Two published versions never apply on the same day.
    EXCLUDE USING gist (daterange(effective_from, effective_to) WITH &&) WHERE (status = 'published')
);

CREATE TABLE commercial.price_catalogue_items (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    version_id     uuid NOT NULL REFERENCES commercial.price_catalogue_versions(id),
    section        text NOT NULL CHECK (section IN ('licence', 'module', 'implementation', 'managed_service', 'sovereign')),
    code           text NOT NULL CHECK (code ~ '^[a-z][a-z0-9_]{1,60}$'),
    name           text NOT NULL CHECK (length(name) BETWEEN 2 AND 200),
    edition        text CHECK (edition IN ('institutional', 'enterprise', 'agency', 'national', 'sovereign')),
    module_code    text REFERENCES global.service_modules(code),
    pricing_basis  text NOT NULL CHECK (pricing_basis IN ('annual', 'project')),
    pricing_method text NOT NULL CHECK (pricing_method IN ('band', 'negotiated', 'custom')),
    notes          text CHECK (length(notes) <= 1000),
    sort_order     smallint NOT NULL DEFAULT 0,
    UNIQUE (version_id, code),
    UNIQUE (id, version_id),
    CHECK (section <> 'licence' OR edition IS NOT NULL),
    CHECK (section <> 'module' OR module_code IS NOT NULL)
);

-- A band per currency. An open-ended band ("$5,000,000+") states its upper
-- figure as indicative: amounts above it are within the band.
CREATE TABLE commercial.price_bands (
    item_id     uuid NOT NULL REFERENCES commercial.price_catalogue_items(id),
    currency    char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
    min_minor   bigint NOT NULL CHECK (min_minor >= 0),
    max_minor   bigint NOT NULL,
    open_ended  boolean NOT NULL DEFAULT false,
    PRIMARY KEY (item_id, currency),
    CHECK (max_minor >= min_minor)
);

-- Published and retired versions never change; a band belongs to an item priced by band.
CREATE OR REPLACE FUNCTION commercial.check_price_catalogue() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE v_status text; m text;
BEGIN
  IF TG_TABLE_NAME = 'price_catalogue_versions' THEN
    IF TG_OP = 'DELETE' THEN
      IF OLD.status <> 'draft' THEN RAISE EXCEPTION 'a published price catalogue is kept' USING ERRCODE = 'check_violation', HINT = 'commercial.catalogue_fixed'; END IF;
      RETURN OLD;
    END IF;
    IF TG_OP = 'UPDATE' THEN
      IF NEW.status <> OLD.status AND NOT ((OLD.status = 'draft' AND NEW.status = 'published') OR (OLD.status = 'published' AND NEW.status = 'retired')) THEN
        RAISE EXCEPTION 'a price catalogue goes from draft to published to retired' USING ERRCODE = 'check_violation', HINT = 'commercial.catalogue_fixed';
      END IF;
      IF OLD.status <> 'draft' AND (NEW.version_no <> OLD.version_no OR NEW.effective_from <> OLD.effective_from OR NEW.basis_note <> OLD.basis_note
           OR (OLD.status = 'retired' AND NEW.effective_to IS DISTINCT FROM OLD.effective_to)) THEN
        RAISE EXCEPTION 'a published price catalogue changes only by a new version (its end date may be set)' USING ERRCODE = 'check_violation', HINT = 'commercial.catalogue_fixed';
      END IF;
      IF NEW.status = 'published' AND OLD.status = 'draft' AND NOT EXISTS (SELECT 1 FROM commercial.price_catalogue_items i WHERE i.version_id = NEW.id) THEN
        RAISE EXCEPTION 'an empty price catalogue cannot be published' USING ERRCODE = 'check_violation', HINT = 'commercial.catalogue_empty';
      END IF;
    END IF;
    RETURN NEW;
  END IF;
  IF TG_TABLE_NAME = 'price_catalogue_items' THEN
    SELECT status INTO v_status FROM commercial.price_catalogue_versions WHERE id = COALESCE(NEW.version_id, OLD.version_id);
    IF v_status <> 'draft' OR (TG_OP = 'UPDATE' AND NEW.version_id <> OLD.version_id) THEN
      RAISE EXCEPTION 'only a draft price catalogue can change' USING ERRCODE = 'check_violation', HINT = 'commercial.catalogue_fixed';
    END IF;
    IF TG_OP <> 'DELETE' AND NEW.pricing_method <> 'band' AND EXISTS (SELECT 1 FROM commercial.price_bands b WHERE b.item_id = NEW.id) THEN
      RAISE EXCEPTION 'a negotiated or custom item has no price band' USING ERRCODE = 'check_violation', HINT = 'commercial.band_invalid';
    END IF;
    RETURN COALESCE(NEW, OLD);
  END IF;
  -- price_bands
  SELECT v.status, i.pricing_method INTO v_status, m FROM commercial.price_catalogue_items i JOIN commercial.price_catalogue_versions v ON v.id = i.version_id
   WHERE i.id = COALESCE(NEW.item_id, OLD.item_id);
  IF v_status <> 'draft' THEN
    RAISE EXCEPTION 'only a draft price catalogue can change' USING ERRCODE = 'check_violation', HINT = 'commercial.catalogue_fixed';
  END IF;
  IF TG_OP <> 'DELETE' AND m <> 'band' THEN
    RAISE EXCEPTION 'a negotiated or custom item has no price band' USING ERRCODE = 'check_violation', HINT = 'commercial.band_invalid';
  END IF;
  RETURN COALESCE(NEW, OLD);
END
$$;
CREATE TRIGGER price_catalogue_versions_rules BEFORE UPDATE OR DELETE ON commercial.price_catalogue_versions
  FOR EACH ROW EXECUTE FUNCTION commercial.check_price_catalogue();
CREATE TRIGGER price_catalogue_items_rules BEFORE INSERT OR UPDATE OR DELETE ON commercial.price_catalogue_items
  FOR EACH ROW EXECUTE FUNCTION commercial.check_price_catalogue();
CREATE TRIGGER price_bands_rules BEFORE INSERT OR UPDATE OR DELETE ON commercial.price_bands
  FOR EACH ROW EXECUTE FUNCTION commercial.check_price_catalogue();

-- A new draft version copied from another, to change prices without touching the published one.
CREATE OR REPLACE FUNCTION commercial.copy_price_catalogue(p_from uuid, p_effective_from date, p_by uuid) RETURNS uuid
LANGUAGE plpgsql AS $$
DECLARE v uuid; src commercial.price_catalogue_versions; it record; new_item uuid;
BEGIN
  SELECT * INTO src FROM commercial.price_catalogue_versions WHERE id = p_from;
  IF src.id IS NULL THEN RAISE EXCEPTION 'no such price catalogue' USING ERRCODE = 'check_violation', HINT = 'commercial.catalogue_not_found'; END IF;
  INSERT INTO commercial.price_catalogue_versions (version_no, status, effective_from, basis_note, created_by)
  VALUES ((SELECT max(version_no) + 1 FROM commercial.price_catalogue_versions), 'draft', p_effective_from, src.basis_note, p_by) RETURNING id INTO v;
  FOR it IN SELECT * FROM commercial.price_catalogue_items WHERE version_id = p_from ORDER BY sort_order, code LOOP
    INSERT INTO commercial.price_catalogue_items (version_id, section, code, name, edition, module_code, pricing_basis, pricing_method, notes, sort_order)
    VALUES (v, it.section, it.code, it.name, it.edition, it.module_code, it.pricing_basis, it.pricing_method, it.notes, it.sort_order) RETURNING id INTO new_item;
    INSERT INTO commercial.price_bands (item_id, currency, min_minor, max_minor, open_ended)
    SELECT new_item, b.currency, b.min_minor, b.max_minor, b.open_ended FROM commercial.price_bands b WHERE b.item_id = it.id;
  END LOOP;
  RETURN v;
END
$$;

-- Publishes a draft: the version in force before it ends on the day the new one starts.
CREATE OR REPLACE FUNCTION commercial.publish_price_catalogue(p_version uuid, p_by uuid) RETURNS commercial.price_catalogue_versions
LANGUAGE plpgsql AS $$
DECLARE v commercial.price_catalogue_versions;
BEGIN
  SELECT * INTO v FROM commercial.price_catalogue_versions WHERE id = p_version FOR UPDATE;
  IF v.id IS NULL OR v.status <> 'draft' THEN
    RAISE EXCEPTION 'only a draft price catalogue is published' USING ERRCODE = 'check_violation', HINT = 'commercial.catalogue_fixed';
  END IF;
  IF EXISTS (SELECT 1 FROM commercial.price_catalogue_versions o WHERE o.status = 'published' AND o.effective_from >= v.effective_from) THEN
    RAISE EXCEPTION 'a published price catalogue starts on or after %: choose a later start', v.effective_from
      USING ERRCODE = 'check_violation', HINT = 'commercial.catalogue_overlap';
  END IF;
  UPDATE commercial.price_catalogue_versions o SET effective_to = v.effective_from
   WHERE o.status = 'published' AND (o.effective_to IS NULL OR o.effective_to > v.effective_from);
  UPDATE commercial.price_catalogue_versions SET status = 'published', published_at = now(), published_by = p_by WHERE id = p_version RETURNING * INTO v;
  RETURN v;
END
$$;

-- Version 1: specification 11 §5–§8 as written (USD, as the specification states).
INSERT INTO commercial.price_catalogue_versions (id, version_no, status, effective_from, basis_note, published_at) VALUES
  ('0e5e0000-0000-4000-8000-000000000001', 1, 'draft', '2026-12-21',
   'Proposed opening commercial prices (specification 11 §5–§8). Planning bands to validate through customer discovery, procurement research, cost modelling and negotiation; not official procurement benchmarks. Never shown to customers or the public.', NULL);
INSERT INTO commercial.price_catalogue_items (version_id, section, code, name, edition, module_code, pricing_basis, pricing_method, notes, sort_order)
SELECT '0e5e0000-0000-4000-8000-000000000001', s, c, n, e, m, b, pm, nt, o FROM (VALUES
  ('licence', 'institutional_small',       'Small institutional deployment',          'institutional', NULL, 'annual', 'band', NULL, 11),
  ('licence', 'institutional_standard',    'Standard institutional deployment',       'institutional', NULL, 'annual', 'band', NULL, 12),
  ('licence', 'institutional_large',       'Large institutional deployment',          'institutional', NULL, 'annual', 'band', NULL, 13),
  ('licence', 'institutional_multi',       'Multi-institution deployment',            'institutional', NULL, 'annual', 'band', NULL, 14),
  ('licence', 'enterprise_mid',            'Mid-sized enterprise',                    'enterprise',    NULL, 'annual', 'band', NULL, 21),
  ('licence', 'enterprise_large',          'Large enterprise',                        'enterprise',    NULL, 'annual', 'band', NULL, 22),
  ('licence', 'enterprise_multinational',  'Multinational enterprise',                'enterprise',    NULL, 'annual', 'band', NULL, 23),
  ('licence', 'enterprise_critical_infrastructure', 'Critical infrastructure enterprise', 'enterprise', NULL, 'annual', 'band', NULL, 24),
  ('licence', 'agency_professional',       'Professional agency',                     'agency',        NULL, 'annual', 'band', 'Agency contracts define client workspace entitlements, permitted client numbers, user permissions, data separation, reporting rights and sublicensing restrictions (§5.3).', 31),
  ('licence', 'agency_advanced',           'Advanced agency',                         'agency',        NULL, 'annual', 'band', NULL, 32),
  ('licence', 'agency_large_multi_client', 'Large multi-client agency',               'agency',        NULL, 'annual', 'band', NULL, 33),
  ('licence', 'agency_strategic_partner',  'Strategic agency partner',                'agency',        NULL, 'annual', 'negotiated', NULL, 34),
  ('licence', 'national_institutional',    'National institutional deployment',       'national',      NULL, 'annual', 'band', 'Commercial planning bands, not official government procurement benchmarks (§5.4).', 41),
  ('licence', 'national_advanced',         'Advanced national deployment',            'national',      NULL, 'annual', 'band', NULL, 42),
  ('licence', 'national_multi_agency',     'Multi-agency national infrastructure',    'national',      NULL, 'annual', 'band', NULL, 43),
  ('licence', 'national_extensive',        'Extensive national infrastructure',       'national',      NULL, 'annual', 'band', NULL, 44),
  ('sovereign', 'sovereign_design',        'Sovereign deployment design',             NULL, NULL, 'project', 'band', 'Quoted separately: infrastructure requirements vary (§5.5).', 51),
  ('sovereign', 'sovereign_initial_implementation', 'Initial sovereign implementation', NULL, NULL, 'project', 'band', 'Must not duplicate work in the general implementation agreement (§5.5).', 52),
  ('sovereign', 'sovereign_extensive_implementation', 'Extensive national implementation', NULL, NULL, 'project', 'band', NULL, 53),
  ('sovereign', 'sovereign_infrastructure_operations', 'Annual infrastructure operations', NULL, NULL, 'annual', 'band', 'Based on actual capacity, resilience, security, storage, networking, disaster recovery and operations (§5.5).', 54),
  ('module', 'module_psi',                 'Public Source Intelligence',              NULL, 'psi',              'annual', 'band', NULL, 61),
  ('module', 'module_threat_detection',    'Digital Threat Detection',                NULL, 'threat_detection', 'annual', 'band', NULL, 62),
  ('module', 'module_crime_intel',         'Digital Crime Intelligence Support',      NULL, 'crime_intel',      'annual', 'band', NULL, 63),
  ('module', 'module_media_monitoring',    'Media and Information Monitoring',        NULL, 'media_monitoring', 'annual', 'band', NULL, 64),
  ('module', 'module_evidence',            'Digital Evidence Management',             NULL, 'evidence',         'annual', 'band', NULL, 65),
  ('module', 'module_incident',            'Incident Management and Coordination',    NULL, 'incident',         'annual', 'band', NULL, 66),
  ('module', 'module_comms_ops',           'Institutional Communications Operations', NULL, 'comms_ops',        'annual', 'band', NULL, 67),
  ('module', 'module_analytics',           'Advanced Analytics and Reporting',        NULL, 'analytics',        'annual', 'band', NULL, 68),
  ('module', 'module_governance',          'Enterprise Governance and Audit',         NULL, 'governance',       'annual', 'band', NULL, 69),
  ('module', 'module_integration',         'API and Integration Services',            NULL, 'integration',      'annual', 'custom', NULL, 70),
  ('implementation', 'impl_institutional_onboarding', 'Institutional onboarding',   NULL, NULL, 'project', 'band', NULL, 81),
  ('implementation', 'impl_enterprise',      'Enterprise implementation',            NULL, NULL, 'project', 'band', NULL, 82),
  ('implementation', 'impl_multi_system',    'Multi-system integration',             NULL, NULL, 'project', 'band', NULL, 83),
  ('implementation', 'impl_national',        'National deployment',                  NULL, NULL, 'project', 'band', NULL, 84),
  ('implementation', 'impl_extensive_national', 'Extensive national implementation', NULL, NULL, 'project', 'band', NULL, 85),
  ('implementation', 'impl_training_certification', 'Training and certification',    NULL, NULL, 'project', 'custom', NULL, 86),
  ('implementation', 'impl_security_assessment', 'Security assessment and acceptance', NULL, NULL, 'project', 'custom', NULL, 87),
  ('managed_service', 'ms_technical_operations', 'Technical platform operations',   NULL, NULL, 'annual', 'band', 'Priced on staffing, coverage hours, service levels, incident volumes and infrastructure; never unlimited (§8).', 91),
  ('managed_service', 'ms_extended_hours',   'Extended-hours support',               NULL, NULL, 'annual', 'band', NULL, 92),
  ('managed_service', 'ms_24x7_operations',  '24/7 platform operations',             NULL, NULL, 'annual', 'band', NULL, 93),
  ('managed_service', 'ms_psi_operations',   'Public-source intelligence operations', NULL, NULL, 'annual', 'band', NULL, 94),
  ('managed_service', 'ms_incident_support', 'Digital incident management support',  NULL, NULL, 'annual', 'band', NULL, 95),
  ('managed_service', 'ms_national_operations', 'National managed operations',       NULL, NULL, 'annual', 'band', NULL, 96)
) AS x(s, c, n, e, m, b, pm, nt, o);
INSERT INTO commercial.price_bands (item_id, currency, min_minor, max_minor, open_ended)
SELECT i.id, 'USD', lo::bigint * 100, hi::bigint * 100, open FROM (VALUES
  ('institutional_small', 250000, 400000, false), ('institutional_standard', 400000, 750000, false),
  ('institutional_large', 750000, 1500000, false), ('institutional_multi', 1500000, 3000000, false),
  ('enterprise_mid', 100000, 300000, false), ('enterprise_large', 300000, 750000, false),
  ('enterprise_multinational', 750000, 2000000, false), ('enterprise_critical_infrastructure', 1000000, 5000000, true),
  ('agency_professional', 50000, 150000, false), ('agency_advanced', 150000, 350000, false), ('agency_large_multi_client', 350000, 750000, false),
  ('national_institutional', 1000000, 3000000, false), ('national_advanced', 3000000, 7000000, false),
  ('national_multi_agency', 7000000, 15000000, false), ('national_extensive', 15000000, 25000000, true),
  ('sovereign_design', 250000, 750000, false), ('sovereign_initial_implementation', 1000000, 5000000, false),
  ('sovereign_extensive_implementation', 5000000, 15000000, true), ('sovereign_infrastructure_operations', 500000, 5000000, true),
  ('module_psi', 150000, 500000, false), ('module_threat_detection', 200000, 750000, false), ('module_crime_intel', 200000, 750000, false),
  ('module_media_monitoring', 100000, 350000, false), ('module_evidence', 100000, 400000, false), ('module_incident', 150000, 500000, false),
  ('module_comms_ops', 100000, 350000, false), ('module_analytics', 100000, 400000, false), ('module_governance', 75000, 250000, false),
  ('impl_institutional_onboarding', 100000, 250000, false), ('impl_enterprise', 250000, 750000, false), ('impl_multi_system', 250000, 1500000, false),
  ('impl_national', 1000000, 5000000, false), ('impl_extensive_national', 5000000, 15000000, true),
  ('ms_technical_operations', 150000, 500000, false), ('ms_extended_hours', 150000, 400000, false), ('ms_24x7_operations', 300000, 1000000, false),
  ('ms_psi_operations', 250000, 1000000, false), ('ms_incident_support', 250000, 1000000, false), ('ms_national_operations', 1000000, 10000000, true)
) AS b(code, lo, hi, open)
JOIN commercial.price_catalogue_items i ON i.code = b.code AND i.version_id = '0e5e0000-0000-4000-8000-000000000001';
UPDATE commercial.price_catalogue_versions SET status = 'published', published_at = now() WHERE id = '0e5e0000-0000-4000-8000-000000000001';

-- ================================================================ guidance and revenue streams (§4.2, §11)
-- The §4.2 guidance as data: a value outside it needs a recorded justification.
CREATE TABLE commercial.pricing_guidance (
    code        text PRIMARY KEY CHECK (code IN ('perpetual_multiple', 'maintenance_pct')),
    low         numeric NOT NULL CHECK (low > 0),
    high        numeric NOT NULL,
    note        text NOT NULL CHECK (length(note) BETWEEN 10 AND 500),
    updated_by  uuid REFERENCES global.platform_operators(id),
    updated_at  timestamptz NOT NULL DEFAULT now(),
    CHECK (high >= low)
);
INSERT INTO commercial.pricing_guidance (code, low, high, note) VALUES
  ('perpetual_multiple', 3, 5, 'Perpetual licence price ≈ 3–5 times the equivalent annual platform subscription (§4.2); a starting formula, not a valuation rule'),
  ('maintenance_pct', 18, 22, 'Annual maintenance 18–22% of the perpetual licence fee (§4.2)');

-- The §11 revenue streams by value-line category, with each one's
-- recognition rule. The rules are configurable and must be reviewed by the
-- deployment's accountant before they are relied on (revenue recognition
-- depends on the applicable accounting standard and the contract).
CREATE TABLE commercial.revenue_streams (
    category        text PRIMARY KEY CHECK (category IN ('subscription_licence', 'perpetual_licence', 'maintenance', 'module', 'implementation',
                                                         'managed_service', 'infrastructure', 'training')),
    stream          text NOT NULL CHECK (length(stream) BETWEEN 3 AND 120),
    classification  text NOT NULL CHECK (classification IN ('recurring', 'licence', 'project', 'service')),
    recurring       boolean NOT NULL,
    recognition     text NOT NULL CHECK (recognition IN ('ratable', 'on_acceptance', 'on_milestone_acceptance', 'as_delivered')),
    invoice_type    text NOT NULL,
    review_note     text NOT NULL CHECK (length(review_note) BETWEEN 10 AND 500),
    updated_by      uuid REFERENCES global.platform_operators(id),
    updated_at      timestamptz NOT NULL DEFAULT now()
);
INSERT INTO commercial.revenue_streams (category, stream, classification, recurring, recognition, invoice_type, review_note) VALUES
  ('subscription_licence', 'Subscription licensing', 'recurring', true, 'ratable', 'licence', 'Proposed rule: recognised evenly over the subscription period. Needs accountant review.'),
  ('perpetual_licence', 'Perpetual software licences', 'licence', false, 'on_acceptance', 'licence', 'Proposed rule: recognised on delivery or acceptance of the licensed software. Needs accountant review.'),
  ('maintenance', 'Annual maintenance', 'recurring', true, 'ratable', 'maintenance', 'Proposed rule: recognised evenly over the maintenance period. Needs accountant review.'),
  ('module', 'Specialist modules', 'recurring', true, 'ratable', 'module', 'Proposed rule: recognised evenly over the module''s licence period. Needs accountant review.'),
  ('implementation', 'Implementation and integration', 'project', false, 'on_milestone_acceptance', 'implementation', 'Proposed rule: recognised as milestones are accepted. Needs accountant review.'),
  ('managed_service', 'Managed services', 'service', true, 'as_delivered', 'managed_service', 'Proposed rule: recognised as the service is delivered, month by month. Needs accountant review.'),
  ('infrastructure', 'Infrastructure (managed services)', 'service', true, 'as_delivered', 'infrastructure', 'Proposed rule: recognised as the infrastructure is operated. Needs accountant review.'),
  ('training', 'Training and capability transfer (implementation)', 'project', false, 'on_acceptance', 'training', 'Proposed rule: recognised when the training is delivered and accepted. Needs accountant review.');

ALTER TABLE billing.invoices DROP CONSTRAINT invoices_invoice_type_check;
ALTER TABLE billing.invoices ADD CONSTRAINT invoices_invoice_type_check
  CHECK (invoice_type IN ('licence', 'maintenance', 'module', 'implementation', 'managed_service', 'usage', 'infrastructure', 'training'));

-- ================================================================ deployment finance settings
-- One row per deployment. No reporting currency until someone chooses one.
CREATE TABLE commercial.finance_settings (
    singleton          boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    reporting_currency char(3) CHECK (reporting_currency ~ '^[A-Z]{3}$'),
    invoice_prefix     text NOT NULL DEFAULT 'INV' CHECK (invoice_prefix ~ '^[A-Z0-9][A-Z0-9-]{0,15}$'),
    credit_note_prefix text NOT NULL DEFAULT 'CN' CHECK (credit_note_prefix ~ '^[A-Z0-9][A-Z0-9-]{0,15}$'),
    updated_by         uuid REFERENCES global.platform_operators(id),
    updated_at         timestamptz NOT NULL DEFAULT now()
);
INSERT INTO commercial.finance_settings (singleton) VALUES (true);

CREATE TABLE commercial.exchange_rates (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    base_currency  char(3) NOT NULL CHECK (base_currency ~ '^[A-Z]{3}$'),
    quote_currency char(3) NOT NULL CHECK (quote_currency ~ '^[A-Z]{3}$'),
    rate           numeric(20, 10) NOT NULL CHECK (rate > 0),
    effective_on   date NOT NULL,
    source         text NOT NULL CHECK (length(source) BETWEEN 2 AND 200),
    recorded_by    uuid REFERENCES global.platform_operators(id),
    recorded_at    timestamptz NOT NULL DEFAULT now(),
    UNIQUE (base_currency, quote_currency, effective_on),
    CHECK (base_currency <> quote_currency)
);

-- ================================================================ projects, managed services, costs (§7, §8, §13)
CREATE TABLE commercial.implementation_projects (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id        uuid NOT NULL,
    contract_id      uuid NOT NULL,
    name             text NOT NULL CHECK (length(name) BETWEEN 2 AND 200),
    scope            text NOT NULL CHECK (length(scope) BETWEEN 5 AND 4000),
    deliverables     text[] NOT NULL CHECK (cardinality(deliverables) BETWEEN 1 AND 100),
    dependencies     text CHECK (length(dependencies) <= 4000),
    responsibilities jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(responsibilities) = 'array'),
    change_control   text NOT NULL CHECK (length(change_control) BETWEEN 5 AND 2000),
    warranty_months  smallint NOT NULL CHECK (warranty_months BETWEEN 0 AND 60),
    budget_minor     bigint CHECK (budget_minor >= 0),
    currency         char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
    starts_on        date,
    ends_on          date,
    accepted_on      date,
    status           text NOT NULL DEFAULT 'planned' CHECK (status IN ('planned', 'in_progress', 'accepted', 'closed', 'cancelled')),
    created_by       uuid REFERENCES global.platform_operators(id),
    created_at       timestamptz NOT NULL DEFAULT now(),
    UNIQUE (id, tenant_id),
    FOREIGN KEY (contract_id, tenant_id) REFERENCES commercial.contracts(id, tenant_id),
    CHECK (ends_on IS NULL OR starts_on IS NULL OR ends_on >= starts_on),
    CHECK ((status IN ('accepted', 'closed')) <= (accepted_on IS NOT NULL))
);

-- §8: six service lines; never unlimited: coverage, staffing and an incident volume are always stated.
CREATE TABLE commercial.managed_services (
    id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id           uuid NOT NULL,
    contract_id         uuid NOT NULL,
    service_line        text NOT NULL CHECK (service_line IN ('technical_platform_operations', 'extended_hours_support', 'platform_operations_24x7',
                                                             'public_source_intelligence_operations', 'digital_incident_management_support',
                                                             'national_managed_operations')),
    coverage_hours      text NOT NULL CHECK (coverage_hours IN ('business_hours', 'extended_hours', 'continuous')),
    staffing_fte        numeric(6, 2) NOT NULL CHECK (staffing_fte > 0),
    incident_volume_cap integer NOT NULL CHECK (incident_volume_cap > 0),
    service_levels      text NOT NULL CHECK (length(service_levels) BETWEEN 5 AND 2000),
    staffing_budget_minor bigint CHECK (staffing_budget_minor >= 0),
    currency            char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
    service_start       date NOT NULL,
    service_end         date NOT NULL,
    status              text NOT NULL DEFAULT 'planned' CHECK (status IN ('planned', 'active', 'ended', 'cancelled')),
    created_by          uuid REFERENCES global.platform_operators(id),
    created_at          timestamptz NOT NULL DEFAULT now(),
    UNIQUE (id, tenant_id),
    FOREIGN KEY (contract_id, tenant_id) REFERENCES commercial.contracts(id, tenant_id),
    CHECK (service_end > service_start)
);

CREATE TABLE commercial.cost_entries (
    id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id          uuid NOT NULL,
    contract_id        uuid NOT NULL,
    project_id         uuid,
    managed_service_id uuid,
    category           text NOT NULL CHECK (category IN ('staff', 'subcontractor', 'infrastructure', 'third_party', 'ai_and_data_providers', 'travel', 'other')),
    description        text NOT NULL CHECK (length(description) BETWEEN 2 AND 500),
    amount_minor       bigint NOT NULL CHECK (amount_minor > 0),
    currency           char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
    incurred_on        date NOT NULL,
    recorded_by        uuid REFERENCES global.platform_operators(id),
    recorded_at        timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (contract_id, tenant_id) REFERENCES commercial.contracts(id, tenant_id),
    FOREIGN KEY (project_id, tenant_id) REFERENCES commercial.implementation_projects(id, tenant_id),
    FOREIGN KEY (managed_service_id, tenant_id) REFERENCES commercial.managed_services(id, tenant_id),
    CHECK (num_nonnulls(project_id, managed_service_id) <= 1)
);
CREATE TRIGGER cost_entries_append_only BEFORE UPDATE OR DELETE ON commercial.cost_entries
  FOR EACH ROW EXECUTE FUNCTION security.forbid_change();

-- ================================================================ contract value lines (§9.3)
CREATE TABLE commercial.contract_value_lines (
    id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id            uuid NOT NULL,
    contract_id          uuid NOT NULL,
    line_no              smallint NOT NULL CHECK (line_no >= 1),
    category             text NOT NULL REFERENCES commercial.revenue_streams(category),
    description          text NOT NULL CHECK (length(description) BETWEEN 2 AND 300),
    currency             char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
    amount_minor         bigint NOT NULL CHECK (amount_minor >= 0),
    service_start        date,
    service_end          date,
    licence_id           uuid,
    module_code          text REFERENCES global.service_modules(code),
    maintenance_period_id uuid REFERENCES commercial.maintenance_periods(id),
    base_line_id         uuid,
    project_id           uuid,
    managed_service_id   uuid,
    catalogue_item_id    uuid REFERENCES commercial.price_catalogue_items(id),
    equivalent_annual_subscription_minor bigint CHECK (equivalent_annual_subscription_minor > 0),
    recognition          text NOT NULL CHECK (recognition IN ('ratable', 'on_acceptance', 'on_milestone_acceptance', 'as_delivered')),
    guidance_warnings    text[] NOT NULL DEFAULT '{}',
    guidance_justification text CHECK (length(guidance_justification) BETWEEN 10 AND 2000),
    amendment_id         uuid REFERENCES commercial.contract_amendments(id),
    delivered_on         date,
    status               text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'cancelled')),
    created_by           uuid REFERENCES global.platform_operators(id),
    created_at           timestamptz NOT NULL DEFAULT now(),
    UNIQUE (contract_id, line_no),
    UNIQUE (id, tenant_id),
    FOREIGN KEY (contract_id, tenant_id) REFERENCES commercial.contracts(id, tenant_id),
    FOREIGN KEY (licence_id, tenant_id) REFERENCES commercial.licences(id, tenant_id),
    FOREIGN KEY (project_id, tenant_id) REFERENCES commercial.implementation_projects(id, tenant_id),
    FOREIGN KEY (managed_service_id, tenant_id) REFERENCES commercial.managed_services(id, tenant_id),
    CHECK (service_end IS NULL OR service_start IS NULL OR service_end > service_start),
    FOREIGN KEY (base_line_id, tenant_id) REFERENCES commercial.contract_value_lines(id, tenant_id),
    CHECK (category <> 'perpetual_licence' OR equivalent_annual_subscription_minor IS NOT NULL),
    -- Maintenance is priced on a perpetual licence fee line of the same contract.
    CHECK ((category = 'maintenance') = (base_line_id IS NOT NULL)),
    CHECK (category <> 'module' OR module_code IS NOT NULL),
    CHECK (category <> 'managed_service' OR managed_service_id IS NOT NULL)
);

-- Guidance warnings for a line (§4.2 and the catalogue bands), worked out from
-- the data. Codes: perpetual_multiple_outside_guidance, maintenance_outside_guidance,
-- maintenance_without_perpetual_fee, catalogue_item_not_in_force,
-- catalogue_section_mismatch, below_catalogue_band, above_catalogue_band,
-- no_catalogue_band_in_currency.
CREATE OR REPLACE FUNCTION commercial.value_line_warnings(l commercial.contract_value_lines) RETURNS text[]
LANGUAGE plpgsql STABLE AS $$
DECLARE
  w text[] := '{}';
  g commercial.pricing_guidance;
  months numeric;
  annual numeric;
  perpetual bigint;
  item record;
  band commercial.price_bands;
  compare numeric;
BEGIN
  months := CASE WHEN l.service_start IS NOT NULL AND l.service_end IS NOT NULL THEN (l.service_end - l.service_start) / (365.25 / 12) END;
  annual := CASE WHEN months IS NOT NULL AND months > 0 THEN l.amount_minor * 12 / months END;
  IF l.category = 'perpetual_licence' THEN
    SELECT * INTO g FROM commercial.pricing_guidance WHERE code = 'perpetual_multiple';
    IF l.amount_minor < g.low * l.equivalent_annual_subscription_minor OR l.amount_minor > g.high * l.equivalent_annual_subscription_minor THEN
      w := array_append(w, 'perpetual_multiple_outside_guidance');
    END IF;
  ELSIF l.category = 'maintenance' THEN
    SELECT p.amount_minor INTO perpetual FROM commercial.contract_value_lines p
     WHERE p.id = l.base_line_id AND p.category = 'perpetual_licence' AND p.status = 'active';
    IF perpetual IS NULL OR perpetual = 0 THEN
      w := array_append(w, 'maintenance_without_perpetual_fee');
    ELSE
      SELECT * INTO g FROM commercial.pricing_guidance WHERE code = 'maintenance_pct';
      -- Maintenance is annual: a period of other length is compared per year.
      IF COALESCE(annual, l.amount_minor) * 100.0 / perpetual NOT BETWEEN g.low AND g.high THEN
        w := array_append(w, 'maintenance_outside_guidance');
      END IF;
    END IF;
  END IF;
  IF l.catalogue_item_id IS NOT NULL THEN
    SELECT i.*, v.status AS v_status, v.effective_from, v.effective_to INTO item
      FROM commercial.price_catalogue_items i JOIN commercial.price_catalogue_versions v ON v.id = i.version_id WHERE i.id = l.catalogue_item_id;
    IF item.v_status <> 'published' OR COALESCE(l.service_start, current_date) < item.effective_from
       OR (item.effective_to IS NOT NULL AND COALESCE(l.service_start, current_date) >= item.effective_to) THEN
      w := array_append(w, 'catalogue_item_not_in_force');
    END IF;
    IF NOT ((item.section = 'licence' AND l.category IN ('subscription_licence', 'perpetual_licence'))
         OR (item.section = 'module' AND l.category = 'module')
         OR (item.section = 'implementation' AND l.category IN ('implementation', 'training'))
         OR (item.section = 'managed_service' AND l.category = 'managed_service')
         OR (item.section = 'sovereign' AND l.category IN ('implementation', 'infrastructure'))) THEN
      w := array_append(w, 'catalogue_section_mismatch');
    END IF;
    IF item.pricing_method = 'band' THEN
      SELECT * INTO band FROM commercial.price_bands b WHERE b.item_id = l.catalogue_item_id AND b.currency = l.currency;
      IF band.item_id IS NULL THEN
        w := array_append(w, 'no_catalogue_band_in_currency');
      ELSE
        -- Annual items are compared per year (a perpetual fee with its
        -- equivalent annual subscription); project items by the whole amount.
        compare := CASE WHEN item.pricing_basis = 'project' THEN l.amount_minor
                        WHEN l.category = 'perpetual_licence' THEN l.equivalent_annual_subscription_minor
                        ELSE COALESCE(annual, l.amount_minor) END;
        IF compare < band.min_minor THEN w := array_append(w, 'below_catalogue_band');
        ELSIF compare > band.max_minor AND NOT band.open_ended THEN w := array_append(w, 'above_catalogue_band');
        END IF;
      END IF;
    END IF;
  END IF;
  RETURN w;
END
$$;

CREATE OR REPLACE FUNCTION commercial.check_value_line() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  k commercial.contracts;
  rs commercial.revenue_streams;
  lic commercial.licences;
BEGIN
  SELECT * INTO k FROM commercial.contracts WHERE id = NEW.contract_id;
  IF TG_OP = 'UPDATE' AND (NEW.tenant_id <> OLD.tenant_id OR NEW.contract_id <> OLD.contract_id OR NEW.line_no <> OLD.line_no OR NEW.category <> OLD.category) THEN
    RAISE EXCEPTION 'a value line never moves to another contract or category' USING ERRCODE = 'check_violation';
  END IF;
  -- After signature, value changes only by amendment (E1's amendments, 0004).
  IF k.status NOT IN ('draft', 'negotiation') THEN
    IF TG_OP = 'INSERT' AND NEW.amendment_id IS NULL THEN
      RAISE EXCEPTION 'the contract is %: a value line is added by amendment', k.status USING ERRCODE = 'check_violation', HINT = 'commercial.amendment_required';
    END IF;
    IF TG_OP = 'UPDATE' AND (NEW.amount_minor <> OLD.amount_minor OR NEW.currency <> OLD.currency OR NEW.service_start IS DISTINCT FROM OLD.service_start
         OR NEW.service_end IS DISTINCT FROM OLD.service_end OR NEW.equivalent_annual_subscription_minor IS DISTINCT FROM OLD.equivalent_annual_subscription_minor
         OR (NEW.status <> OLD.status AND NEW.amendment_id IS NOT DISTINCT FROM OLD.amendment_id)) THEN
      RAISE EXCEPTION 'the contract is %: a value line changes only by amendment', k.status USING ERRCODE = 'check_violation', HINT = 'commercial.amendment_required';
    END IF;
  END IF;
  IF NEW.amendment_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM commercial.contract_amendments a WHERE a.id = NEW.amendment_id AND a.contract_id = NEW.contract_id) THEN
    RAISE EXCEPTION 'the amendment belongs to another contract' USING ERRCODE = 'check_violation', HINT = 'commercial.amendment_invalid';
  END IF;
  IF NEW.currency <> k.currency THEN
    RAISE EXCEPTION 'a value line is in the contract''s currency, %', k.currency USING ERRCODE = 'check_violation', HINT = 'commercial.currency_mismatch';
  END IF;
  SELECT * INTO rs FROM commercial.revenue_streams WHERE category = NEW.category;
  IF rs.recurring AND (NEW.service_start IS NULL OR NEW.service_end IS NULL) THEN
    RAISE EXCEPTION 'a recurring line states its service period' USING ERRCODE = 'check_violation', HINT = 'commercial.service_period_required';
  END IF;
  IF NEW.recognition IN ('ratable', 'as_delivered') AND (NEW.service_start IS NULL OR NEW.service_end IS NULL) THEN
    RAISE EXCEPTION 'revenue recognised over time needs the service period' USING ERRCODE = 'check_violation', HINT = 'commercial.service_period_required';
  END IF;
  IF NEW.licence_id IS NOT NULL THEN
    SELECT * INTO lic FROM commercial.licences WHERE id = NEW.licence_id;
    IF lic.contract_id <> NEW.contract_id THEN
      RAISE EXCEPTION 'the licence belongs to another contract' USING ERRCODE = 'check_violation', HINT = 'commercial.licence_invalid';
    END IF;
    IF lic.tenant_id IS NULL THEN
      RAISE EXCEPTION 'no such licence' USING ERRCODE = 'check_violation', HINT = 'commercial.licence_invalid';
    END IF;
    IF NEW.category IN ('perpetual_licence', 'maintenance') AND lic.licence_model <> 'perpetual' THEN
      RAISE EXCEPTION 'a % line is for a perpetual licence', NEW.category USING ERRCODE = 'check_violation', HINT = 'commercial.licence_invalid';
    END IF;
    IF NEW.category = 'subscription_licence' AND lic.licence_model <> 'subscription' THEN
      RAISE EXCEPTION 'a subscription line is for a subscription licence' USING ERRCODE = 'check_violation', HINT = 'commercial.licence_invalid';
    END IF;
  END IF;
  IF NEW.base_line_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM commercial.contract_value_lines b WHERE b.id = NEW.base_line_id
       AND b.contract_id = NEW.contract_id AND b.category = 'perpetual_licence') THEN
    RAISE EXCEPTION 'maintenance is priced on a perpetual licence fee line of the same contract' USING ERRCODE = 'check_violation', HINT = 'commercial.base_line_invalid';
  END IF;
  IF NEW.project_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM commercial.implementation_projects p WHERE p.id = NEW.project_id AND p.contract_id = NEW.contract_id) THEN
    RAISE EXCEPTION 'the project belongs to another contract' USING ERRCODE = 'check_violation', HINT = 'commercial.project_invalid';
  END IF;
  IF NEW.managed_service_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM commercial.managed_services m WHERE m.id = NEW.managed_service_id AND m.contract_id = NEW.contract_id) THEN
    RAISE EXCEPTION 'the managed service belongs to another contract' USING ERRCODE = 'check_violation', HINT = 'commercial.managed_service_invalid';
  END IF;
  NEW.guidance_warnings := commercial.value_line_warnings(NEW);
  IF cardinality(NEW.guidance_warnings) > 0 AND NEW.guidance_justification IS NULL THEN
    RAISE EXCEPTION 'outside the pricing guidance (%): record a justification', array_to_string(NEW.guidance_warnings, ', ')
      USING ERRCODE = 'check_violation', HINT = 'commercial.justification_required';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER contract_value_lines_rules BEFORE INSERT OR UPDATE ON commercial.contract_value_lines
  FOR EACH ROW EXECUTE FUNCTION commercial.check_value_line();

-- ================================================================ billing (§9.4, §13)
CREATE SEQUENCE billing.invoice_number_seq;
CREATE SEQUENCE billing.credit_note_number_seq;
ALTER TABLE billing.invoices
  ADD COLUMN invoice_number text UNIQUE,
  ADD COLUMN value_line_id uuid,
  ADD COLUMN tax_minor bigint NOT NULL DEFAULT 0 CHECK (tax_minor >= 0),
  ADD COLUMN description text CHECK (length(description) <= 500),
  ADD COLUMN issued_by uuid REFERENCES global.platform_operators(id),
  ADD COLUMN void_reason text CHECK (length(void_reason) BETWEEN 5 AND 500),
  ADD CONSTRAINT invoices_value_line_fk FOREIGN KEY (value_line_id, tenant_id) REFERENCES commercial.contract_value_lines(id, tenant_id),
  ADD CONSTRAINT invoices_void_reason CHECK ((status = 'void') = (void_reason IS NOT NULL));

CREATE TABLE billing.credit_notes (
    id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id          uuid NOT NULL,
    invoice_id         uuid NOT NULL,
    credit_note_number text NOT NULL UNIQUE,
    amount_minor       bigint NOT NULL CHECK (amount_minor > 0),
    currency           char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
    reason             text NOT NULL CHECK (length(reason) BETWEEN 5 AND 500),
    issued_at          timestamptz NOT NULL DEFAULT now(),
    issued_by          uuid REFERENCES global.platform_operators(id),
    FOREIGN KEY (invoice_id, tenant_id) REFERENCES billing.invoices(id, tenant_id)
);

ALTER TABLE billing.payments
  ADD COLUMN reference text CHECK (length(reference) BETWEEN 2 AND 200),
  ADD COLUMN recorded_by uuid REFERENCES global.platform_operators(id);

-- Invoices: the contract's currency; numbered when issued; within what the
-- value line holds; of the line's type. Issued invoices are fixed except
-- that they are paid or voided. (The milestone acceptance gate of 0004 runs too.)
CREATE OR REPLACE FUNCTION billing.check_invoice() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  k_currency text;
  line commercial.contract_value_lines;
  rs commercial.revenue_streams;
  billed bigint;
  prefix text;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD.status IN ('paid', 'void') AND NEW.status <> OLD.status THEN
      RAISE EXCEPTION 'a % invoice does not change', OLD.status USING ERRCODE = 'check_violation', HINT = 'billing.invoice_fixed';
    END IF;
    IF OLD.status <> 'draft' AND (NEW.amount_minor <> OLD.amount_minor OR NEW.tax_minor <> OLD.tax_minor OR NEW.currency <> OLD.currency
         OR NEW.contract_id <> OLD.contract_id OR NEW.value_line_id IS DISTINCT FROM OLD.value_line_id OR NEW.milestone_id IS DISTINCT FROM OLD.milestone_id
         OR NEW.due_at <> OLD.due_at OR NEW.invoice_type <> OLD.invoice_type OR NEW.invoice_number IS DISTINCT FROM OLD.invoice_number) THEN
      RAISE EXCEPTION 'an issued invoice is corrected by a credit note' USING ERRCODE = 'check_violation', HINT = 'billing.invoice_fixed';
    END IF;
    IF NEW.status = 'draft' AND OLD.status <> 'draft' THEN
      RAISE EXCEPTION 'an issued invoice does not go back to draft' USING ERRCODE = 'check_violation', HINT = 'billing.invoice_fixed';
    END IF;
  END IF;
  SELECT currency INTO k_currency FROM commercial.contracts WHERE id = NEW.contract_id;
  IF NEW.currency <> k_currency THEN
    RAISE EXCEPTION 'an invoice is in the contract''s currency, %', k_currency USING ERRCODE = 'check_violation', HINT = 'commercial.currency_mismatch';
  END IF;
  IF NEW.value_line_id IS NOT NULL THEN
    SELECT * INTO line FROM commercial.contract_value_lines WHERE id = NEW.value_line_id;
    SELECT * INTO rs FROM commercial.revenue_streams WHERE category = line.category;
    IF line.contract_id <> NEW.contract_id THEN
      RAISE EXCEPTION 'the value line belongs to another contract' USING ERRCODE = 'check_violation', HINT = 'billing.invoice_invalid';
    END IF;
    IF line.status <> 'active' AND NEW.status NOT IN ('void') THEN
      RAISE EXCEPTION 'the value line is cancelled' USING ERRCODE = 'check_violation', HINT = 'billing.invoice_invalid';
    END IF;
    IF NEW.invoice_type <> rs.invoice_type THEN
      RAISE EXCEPTION 'a % line is invoiced as %', line.category, rs.invoice_type USING ERRCODE = 'check_violation', HINT = 'billing.invoice_invalid';
    END IF;
    IF NEW.status <> 'void' THEN
      SELECT COALESCE(sum(i.amount_minor - COALESCE((SELECT sum(c.amount_minor) FROM billing.credit_notes c WHERE c.invoice_id = i.id), 0)), 0) INTO billed
        FROM billing.invoices i WHERE i.value_line_id = NEW.value_line_id AND i.status <> 'void' AND i.id <> NEW.id;
      IF billed + NEW.amount_minor > line.amount_minor THEN
        RAISE EXCEPTION 'the value line holds %; % is already invoiced', line.amount_minor, billed USING ERRCODE = 'check_violation', HINT = 'billing.exceeds_value_line';
      END IF;
    END IF;
  END IF;
  IF NEW.milestone_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM commercial.contract_milestones m WHERE m.id = NEW.milestone_id AND m.contract_id = NEW.contract_id) THEN
    RAISE EXCEPTION 'the milestone belongs to another contract' USING ERRCODE = 'check_violation', HINT = 'billing.invoice_invalid';
  END IF;
  IF NEW.status <> 'draft' AND NEW.invoice_number IS NULL THEN
    SELECT invoice_prefix INTO prefix FROM commercial.finance_settings;
    NEW.invoice_number := prefix || '-' || lpad(nextval('billing.invoice_number_seq')::text, 6, '0');
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER invoices_rules BEFORE INSERT OR UPDATE ON billing.invoices
  FOR EACH ROW EXECUTE FUNCTION billing.check_invoice();

-- What an invoice still needs: amount plus tax, less credit notes and payments.
CREATE OR REPLACE FUNCTION billing.invoice_balance(p_invoice uuid) RETURNS bigint
LANGUAGE sql STABLE AS $$
  SELECT i.amount_minor + i.tax_minor
         - COALESCE((SELECT sum(c.amount_minor) FROM billing.credit_notes c WHERE c.invoice_id = i.id), 0)
         - COALESCE((SELECT sum(p.amount_minor) FROM billing.payments p WHERE p.invoice_id = i.id), 0)
    FROM billing.invoices i WHERE i.id = p_invoice
$$;

-- Payments and credit notes: the invoice's currency, an issued invoice, never
-- more than its balance; an invoice with nothing left is paid.
CREATE OR REPLACE FUNCTION billing.check_settlement() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE inv billing.invoices; bal bigint; prefix text;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'payments and credit notes are corrected by new records, not changed' USING ERRCODE = 'check_violation', HINT = 'billing.settlement_fixed';
  END IF;
  SELECT * INTO inv FROM billing.invoices WHERE id = NEW.invoice_id FOR UPDATE;
  IF inv.status NOT IN ('issued', 'overdue') THEN
    RAISE EXCEPTION 'the invoice is %', inv.status USING ERRCODE = 'check_violation', HINT = 'billing.invoice_not_open';
  END IF;
  IF NEW.currency <> inv.currency THEN
    RAISE EXCEPTION 'the invoice is in %', inv.currency USING ERRCODE = 'check_violation', HINT = 'commercial.currency_mismatch';
  END IF;
  bal := billing.invoice_balance(inv.id);
  IF NEW.amount_minor > bal THEN
    RAISE EXCEPTION 'the invoice''s balance is %', bal USING ERRCODE = 'check_violation', HINT = 'billing.exceeds_balance';
  END IF;
  IF TG_TABLE_NAME = 'credit_notes' THEN
    IF NEW.credit_note_number IS NULL THEN
      SELECT credit_note_prefix INTO prefix FROM commercial.finance_settings;
      NEW.credit_note_number := prefix || '-' || lpad(nextval('billing.credit_note_number_seq')::text, 6, '0');
    END IF;
  END IF;
  RETURN NEW;
END
$$;
CREATE OR REPLACE FUNCTION billing.settle_invoice() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF billing.invoice_balance(NEW.invoice_id) = 0 THEN
    UPDATE billing.invoices SET status = 'paid' WHERE id = NEW.invoice_id AND status IN ('issued', 'overdue');
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER payments_rules BEFORE INSERT OR UPDATE ON billing.payments FOR EACH ROW EXECUTE FUNCTION billing.check_settlement();
CREATE TRIGGER credit_notes_rules BEFORE INSERT OR UPDATE ON billing.credit_notes FOR EACH ROW EXECUTE FUNCTION billing.check_settlement();
CREATE TRIGGER payments_settle AFTER INSERT ON billing.payments FOR EACH ROW EXECUTE FUNCTION billing.settle_invoice();
CREATE TRIGGER credit_notes_settle AFTER INSERT ON billing.credit_notes FOR EACH ROW EXECUTE FUNCTION billing.settle_invoice();
CREATE TRIGGER payments_no_delete BEFORE DELETE ON billing.payments FOR EACH ROW EXECUTE FUNCTION security.forbid_change();
CREATE TRIGGER credit_notes_no_delete BEFORE DELETE ON billing.credit_notes FOR EACH ROW EXECUTE FUNCTION security.forbid_change();

-- Receivables: every invoice with what is credited, collected and still due,
-- and whether it is overdue (worked out from the due date, so no job is needed).
CREATE VIEW billing.invoice_balances WITH (security_invoker = true) AS
SELECT i.id, i.tenant_id, i.contract_id, i.value_line_id, i.milestone_id, i.invoice_number, i.invoice_type, i.currency,
       i.amount_minor, i.tax_minor, i.amount_minor + i.tax_minor AS total_minor,
       COALESCE(c.credited, 0) AS credited_minor, COALESCE(p.collected, 0) AS collected_minor,
       CASE WHEN i.status IN ('draft', 'void') THEN 0 ELSE i.amount_minor + i.tax_minor - COALESCE(c.credited, 0) - COALESCE(p.collected, 0) END AS balance_minor,
       i.issued_at, i.due_at, i.status,
       CASE WHEN i.status IN ('draft', 'void', 'paid') THEN i.status
            WHEN i.due_at < current_date THEN 'overdue' ELSE 'open' END AS standing,
       CASE WHEN i.status IN ('issued', 'overdue') AND i.due_at < current_date THEN current_date - i.due_at ELSE 0 END AS days_overdue
  FROM billing.invoices i
  LEFT JOIN (SELECT invoice_id, sum(amount_minor) AS credited FROM billing.credit_notes GROUP BY invoice_id) c ON c.invoice_id = i.id
  LEFT JOIN (SELECT invoice_id, sum(amount_minor) AS collected FROM billing.payments GROUP BY invoice_id) p ON p.invoice_id = i.id;

-- ---------------------------------------------------------------- revenue recognition (§13)
CREATE TABLE billing.revenue_schedule (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id      uuid NOT NULL,
    contract_id    uuid NOT NULL,
    value_line_id  uuid NOT NULL,
    seq            smallint NOT NULL CHECK (seq >= 1),
    period_start   date,
    period_end     date,
    amount_minor   bigint NOT NULL CHECK (amount_minor >= 0),
    currency       char(3) NOT NULL,
    condition      text NOT NULL CHECK (condition IN ('period_end', 'line_delivery', 'milestone_acceptance', 'delivery_confirmed')),
    milestone_id   uuid,
    status         text NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'recognised', 'cancelled')),
    recognised_on  date,
    recognised_by  uuid REFERENCES global.platform_operators(id),
    UNIQUE (value_line_id, seq),
    FOREIGN KEY (contract_id, tenant_id) REFERENCES commercial.contracts(id, tenant_id),
    FOREIGN KEY (value_line_id, tenant_id) REFERENCES commercial.contract_value_lines(id, tenant_id),
    FOREIGN KEY (milestone_id, tenant_id) REFERENCES commercial.contract_milestones(id, tenant_id),
    CHECK ((status = 'recognised') = (recognised_on IS NOT NULL)),
    CHECK ((condition = 'milestone_acceptance') = (milestone_id IS NOT NULL))
);

-- A recognised entry is fixed: never deleted or changed.
CREATE OR REPLACE FUNCTION billing.check_revenue_schedule() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'recognised' THEN
    RAISE EXCEPTION 'recognised revenue is fixed' USING ERRCODE = 'check_violation', HINT = 'billing.schedule_fixed';
  END IF;
  RETURN COALESCE(NEW, OLD);
END
$$;
CREATE TRIGGER revenue_schedule_rules BEFORE UPDATE OR DELETE ON billing.revenue_schedule
  FOR EACH ROW EXECUTE FUNCTION billing.check_revenue_schedule();

-- (Re)builds a line's schedule from its recognition rule while nothing of it
-- is recognised: ratable and as-delivered lines month by month over the
-- service period (the remainder in the last month); on-acceptance lines in one
-- entry; milestone lines by the contract's milestone percentages, with any
-- share no milestone covers recognised on the line's delivery.
CREATE OR REPLACE FUNCTION billing.build_revenue_schedule(p_line uuid) RETURNS integer
LANGUAGE plpgsql AS $$
DECLARE
  l commercial.contract_value_lines;
  n integer; i integer; each bigint; done bigint := 0; s date; e date; seq integer := 0;
  ms record; share bigint;
BEGIN
  SELECT * INTO l FROM commercial.contract_value_lines WHERE id = p_line FOR UPDATE;
  IF EXISTS (SELECT 1 FROM billing.revenue_schedule r WHERE r.value_line_id = p_line AND r.status = 'recognised') THEN
    RAISE EXCEPTION 'revenue on this line is already recognised; its schedule stays' USING ERRCODE = 'check_violation', HINT = 'billing.schedule_fixed';
  END IF;
  DELETE FROM billing.revenue_schedule WHERE value_line_id = p_line;
  IF l.status = 'cancelled' THEN RETURN 0; END IF;
  IF l.recognition IN ('ratable', 'as_delivered') THEN
    n := GREATEST(1, ((extract(year FROM age(l.service_end, l.service_start)) * 12 + extract(month FROM age(l.service_end, l.service_start)))
                      + CASE WHEN extract(day FROM age(l.service_end, l.service_start)) > 0 THEN 1 ELSE 0 END)::integer);
    each := l.amount_minor / n;
    FOR i IN 1..n LOOP
      s := (l.service_start + make_interval(months => i - 1))::date;
      e := LEAST((l.service_start + make_interval(months => i))::date, l.service_end);
      INSERT INTO billing.revenue_schedule (tenant_id, contract_id, value_line_id, seq, period_start, period_end, amount_minor, currency, condition)
      VALUES (l.tenant_id, l.contract_id, l.id, i, s, e, CASE WHEN i = n THEN l.amount_minor - done ELSE each END, l.currency,
              CASE WHEN l.recognition = 'ratable' THEN 'period_end' ELSE 'delivery_confirmed' END);
      done := done + each;
    END LOOP;
    RETURN n;
  ELSIF l.recognition = 'on_milestone_acceptance' THEN
    FOR ms IN SELECT m.id, m.payment_percentage FROM commercial.contract_milestones m WHERE m.contract_id = l.contract_id ORDER BY m.sequence LOOP
      share := floor(l.amount_minor * ms.payment_percentage / 100);
      IF done + share > l.amount_minor THEN share := l.amount_minor - done; END IF;
      seq := seq + 1;
      INSERT INTO billing.revenue_schedule (tenant_id, contract_id, value_line_id, seq, amount_minor, currency, condition, milestone_id)
      VALUES (l.tenant_id, l.contract_id, l.id, seq, share, l.currency, 'milestone_acceptance', ms.id);
      done := done + share;
    END LOOP;
    IF done < l.amount_minor THEN
      seq := seq + 1;
      INSERT INTO billing.revenue_schedule (tenant_id, contract_id, value_line_id, seq, period_start, amount_minor, currency, condition)
      VALUES (l.tenant_id, l.contract_id, l.id, seq, l.service_start, l.amount_minor - done, l.currency, 'line_delivery');
    END IF;
    RETURN seq;
  ELSE
    INSERT INTO billing.revenue_schedule (tenant_id, contract_id, value_line_id, seq, period_start, amount_minor, currency, condition)
    VALUES (l.tenant_id, l.contract_id, l.id, 1, l.service_start, l.amount_minor, l.currency, 'line_delivery');
    RETURN 1;
  END IF;
END
$$;

CREATE OR REPLACE FUNCTION billing.schedule_new_line() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' OR NEW.amount_minor <> OLD.amount_minor OR NEW.recognition <> OLD.recognition OR NEW.status <> OLD.status
     OR NEW.service_start IS DISTINCT FROM OLD.service_start OR NEW.service_end IS DISTINCT FROM OLD.service_end THEN
    IF TG_OP = 'UPDATE' AND NEW.status = 'cancelled' THEN
      UPDATE billing.revenue_schedule SET status = 'cancelled' WHERE value_line_id = NEW.id AND status = 'scheduled';
    ELSE
      PERFORM billing.build_revenue_schedule(NEW.id);
    END IF;
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER contract_value_lines_schedule AFTER INSERT OR UPDATE ON commercial.contract_value_lines
  FOR EACH ROW EXECUTE FUNCTION billing.schedule_new_line();

-- Recognises one scheduled entry on a day, when its condition holds.
CREATE OR REPLACE FUNCTION billing.recognise_revenue(p_entry uuid, p_on date, p_by uuid) RETURNS billing.revenue_schedule
LANGUAGE plpgsql AS $$
DECLARE r billing.revenue_schedule; l commercial.contract_value_lines; ok boolean;
BEGIN
  SELECT * INTO r FROM billing.revenue_schedule WHERE id = p_entry FOR UPDATE;
  IF r.id IS NULL THEN RAISE EXCEPTION 'no such schedule entry' USING ERRCODE = 'check_violation', HINT = 'billing.schedule_entry_not_found'; END IF;
  IF r.status <> 'scheduled' THEN RAISE EXCEPTION 'the entry is %', r.status USING ERRCODE = 'check_violation', HINT = 'billing.schedule_fixed'; END IF;
  IF p_on > current_date THEN RAISE EXCEPTION 'revenue is not recognised in advance' USING ERRCODE = 'check_violation', HINT = 'billing.recognition_too_early'; END IF;
  SELECT * INTO l FROM commercial.contract_value_lines WHERE id = r.value_line_id;
  ok := CASE r.condition
    WHEN 'period_end' THEN r.period_end <= p_on
    WHEN 'delivery_confirmed' THEN r.period_start <= p_on
    WHEN 'line_delivery' THEN l.delivered_on IS NOT NULL AND l.delivered_on <= p_on
    WHEN 'milestone_acceptance' THEN EXISTS (SELECT 1 FROM commercial.contract_milestones m WHERE m.id = r.milestone_id AND m.accepted_at IS NOT NULL AND m.accepted_at::date <= p_on)
  END;
  IF NOT ok THEN
    RAISE EXCEPTION 'the entry''s condition (%) does not hold on %', r.condition, p_on USING ERRCODE = 'check_violation', HINT = 'billing.recognition_condition_unmet';
  END IF;
  UPDATE billing.revenue_schedule SET status = 'recognised', recognised_on = p_on, recognised_by = p_by WHERE id = p_entry RETURNING * INTO r;
  RETURN r;
END
$$;

-- Recognises every entry recognised by time alone (ratable lines) whose period has ended, and accepted milestones' shares.
CREATE OR REPLACE FUNCTION billing.recognise_due(p_on date, p_by uuid) RETURNS integer
LANGUAGE plpgsql AS $$
DECLARE r record; n integer := 0;
BEGIN
  FOR r IN SELECT s.id FROM billing.revenue_schedule s
            WHERE s.status = 'scheduled' AND ((s.condition = 'period_end' AND s.period_end <= p_on)
               OR (s.condition = 'milestone_acceptance' AND EXISTS (SELECT 1 FROM commercial.contract_milestones m
                     WHERE m.id = s.milestone_id AND m.accepted_at IS NOT NULL AND m.accepted_at::date <= p_on)))
            ORDER BY s.value_line_id, s.seq LOOP
    PERFORM billing.recognise_revenue(r.id, p_on, p_by);
    n := n + 1;
  END LOOP;
  RETURN n;
END
$$;

-- Contracted, recognised, invoiced and collected, kept apart, per contract (§11, §13).
CREATE VIEW commercial.contract_financials WITH (security_invoker = true) AS
SELECT k.id AS contract_id, k.tenant_id, k.reference, k.status, k.contract_type, k.currency, k.term_start, k.term_end,
       k.total_contract_value_minor AS stated_tcv_minor,
       COALESCE(v.contracted, 0) AS contracted_minor,
       COALESCE(r.recognised, 0) AS recognised_minor,
       COALESCE(i.invoiced, 0) AS invoiced_minor,
       COALESCE(i.collected, 0) AS collected_minor,
       COALESCE(i.outstanding, 0) AS outstanding_minor,
       COALESCE(v.contracted, 0) - COALESCE(r.recognised, 0) AS backlog_minor,
       COALESCE(v.outside_guidance, 0) AS lines_outside_guidance
  FROM commercial.contracts k
  LEFT JOIN (SELECT contract_id, sum(amount_minor) AS contracted, count(*) FILTER (WHERE cardinality(guidance_warnings) > 0) AS outside_guidance FROM commercial.contract_value_lines WHERE status = 'active' GROUP BY contract_id) v ON v.contract_id = k.id
  LEFT JOIN (SELECT contract_id, sum(amount_minor) AS recognised FROM billing.revenue_schedule WHERE status = 'recognised' GROUP BY contract_id) r ON r.contract_id = k.id
  LEFT JOIN (SELECT contract_id, sum(total_minor - credited_minor) FILTER (WHERE status NOT IN ('draft', 'void')) AS invoiced,
                    sum(collected_minor) AS collected, sum(balance_minor) AS outstanding
               FROM billing.invoice_balances GROUP BY contract_id) i ON i.contract_id = k.id;

-- ================================================================ the §12 scenario model
CREATE TABLE commercial.financial_scenarios (
    code        text PRIMARY KEY CHECK (code ~ '^[a-z][a-z0-9_]{1,40}$'),
    name        text NOT NULL CHECK (length(name) BETWEEN 2 AND 120),
    currency    char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
    label       text NOT NULL CHECK (length(label) BETWEEN 10 AND 500),
    notes       text CHECK (length(notes) <= 2000),
    sort_order  smallint NOT NULL DEFAULT 0,
    updated_by  uuid REFERENCES global.platform_operators(id),
    updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE commercial.scenario_years (
    scenario_code   text NOT NULL REFERENCES commercial.financial_scenarios(code),
    year            smallint NOT NULL CHECK (year BETWEEN 1 AND 10),
    recurring_licensing_minor bigint NOT NULL DEFAULT 0 CHECK (recurring_licensing_minor >= 0),
    implementation_minor      bigint NOT NULL DEFAULT 0 CHECK (implementation_minor >= 0),
    managed_operations_minor  bigint NOT NULL DEFAULT 0 CHECK (managed_operations_minor >= 0),
    unallocated_revenue_minor bigint NOT NULL DEFAULT 0 CHECK (unallocated_revenue_minor >= 0),
    gross_margin_pct          numeric(5, 2) CHECK (gross_margin_pct BETWEEN -100 AND 100),
    operating_expenses_minor  bigint CHECK (operating_expenses_minor >= 0),
    updated_by  uuid REFERENCES global.platform_operators(id),
    updated_at  timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (scenario_code, year)
);
INSERT INTO commercial.financial_scenarios (code, name, currency, label, notes, sort_order) VALUES
  ('conservative', 'Conservative', 'USD', 'Illustrative strategic scenario (specification 11 §12): not a forecast supported by signed contracts', NULL, 1),
  ('base', 'Base', 'USD', 'Illustrative strategic scenario (specification 11 §12): not a forecast supported by signed contracts',
   'Assumes institutional credibility, completed deployments, procurement approvals and gradual expansion through enterprise and agency partnerships (§12). EBITDA excludes working capital, financing, tax, depreciation, capital expenditure and deferred revenue timing.', 2),
  ('expansion', 'Expansion', 'USD', 'Illustrative strategic scenario (specification 11 §12): not a forecast supported by signed contracts',
   'Requires national and enterprise procurement, delivery capacity, financing and a partner network; not an operating budget until there is contracted demand (§12.3).', 3);
INSERT INTO commercial.scenario_years (scenario_code, year, recurring_licensing_minor, implementation_minor, managed_operations_minor, unallocated_revenue_minor,
                                       gross_margin_pct, operating_expenses_minor)
SELECT s, y, rl * 1000000 * 100, im * 1000000 * 100, mo * 1000000 * 100, un * 1000000 * 100, gm, (ox * 1000000 * 100)::bigint FROM (VALUES
  ('base', 1, 1.2, 1.8, 1.0, 0.0, 50.0, 4.0), ('base', 2, 3.2, 3.5, 2.3, 0.0, 55.0, 6.0), ('base', 3, 6.5, 6.5, 4.0, 0.0, 60.0, 8.0),
  ('base', 4, 11.0, 10.0, 6.0, 0.0, 63.0, 11.0), ('base', 5, 17.0, 14.0, 9.0, 0.0, 65.0, 14.0),
  ('conservative', 1, 0, 0, 0, 1.5, NULL, NULL), ('conservative', 2, 0, 0, 0, 3.5, NULL, NULL), ('conservative', 3, 0, 0, 0, 7.0, NULL, NULL),
  ('conservative', 4, 0, 0, 0, 12.0, NULL, NULL), ('conservative', 5, 0, 0, 0, 18.0, NULL, NULL),
  ('expansion', 1, 0, 0, 0, 6.0, NULL, NULL), ('expansion', 2, 0, 0, 0, 14.0, NULL, NULL), ('expansion', 3, 0, 0, 0, 28.0, NULL, NULL),
  ('expansion', 4, 0, 0, 0, 48.0, NULL, NULL), ('expansion', 5, 0, 0, 0, 75.0, NULL, NULL)
) AS x(s, y, rl, im, mo, un, gm, ox);

-- ================================================================ pilots (§14.4)
CREATE TABLE commercial.pilots (
    id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id              uuid NOT NULL,
    contract_id            uuid NOT NULL,
    use_cases              text[] NOT NULL CHECK (cardinality(use_cases) BETWEEN 1 AND 20),
    data_access_limits     text NOT NULL CHECK (length(data_access_limits) BETWEEN 5 AND 2000),
    modules                text[] NOT NULL DEFAULT '{}',
    period_start           date NOT NULL,
    period_end             date NOT NULL,
    evaluator              text CHECK (length(evaluator) BETWEEN 2 AND 200),
    independent_evaluation boolean NOT NULL DEFAULT false,
    procurement_route      text NOT NULL CHECK (length(procurement_route) BETWEEN 5 AND 1000),
    no_commitment_statement text NOT NULL CHECK (length(no_commitment_statement) BETWEEN 10 AND 500),
    status                 text NOT NULL DEFAULT 'planned' CHECK (status IN ('planned', 'running', 'evaluating', 'concluded')),
    evaluation_summary     text CHECK (length(evaluation_summary) BETWEEN 5 AND 4000),
    result                 text CHECK (result IN ('met', 'partially_met', 'not_met')),
    decision               text CHECK (decision IN ('convert', 'extend', 'end')),
    decision_reason        text CHECK (length(decision_reason) BETWEEN 5 AND 1000),
    decided_by             uuid REFERENCES global.platform_operators(id),
    decided_at             timestamptz,
    successor_contract_id  uuid,
    created_by             uuid REFERENCES global.platform_operators(id),
    created_at             timestamptz NOT NULL DEFAULT now(),
    UNIQUE (id, tenant_id),
    FOREIGN KEY (contract_id, tenant_id) REFERENCES commercial.contracts(id, tenant_id),
    FOREIGN KEY (successor_contract_id, tenant_id) REFERENCES commercial.contracts(id, tenant_id),
    CHECK (period_end > period_start),
    CHECK ((status = 'concluded') = (decision IS NOT NULL)),
    CHECK (decision IS NULL OR (result IS NOT NULL AND evaluation_summary IS NOT NULL AND decision_reason IS NOT NULL AND decided_at IS NOT NULL)),
    CHECK ((decision = 'convert') = (successor_contract_id IS NOT NULL))
);
CREATE TABLE commercial.pilot_criteria (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL,
    pilot_id        uuid NOT NULL,
    criterion       text NOT NULL CHECK (length(criterion) BETWEEN 3 AND 500),
    measure         text NOT NULL CHECK (length(measure) BETWEEN 3 AND 500),
    target          text NOT NULL CHECK (length(target) BETWEEN 1 AND 200),
    measured_result text CHECK (length(measured_result) BETWEEN 1 AND 500),
    met             boolean,
    measured_at     timestamptz,
    FOREIGN KEY (pilot_id, tenant_id) REFERENCES commercial.pilots(id, tenant_id),
    CHECK ((met IS NULL) = (measured_result IS NULL)),
    CHECK ((met IS NULL) = (measured_at IS NULL))
);

CREATE OR REPLACE FUNCTION commercial.check_pilot() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE t text; m text;
BEGIN
  SELECT contract_type INTO t FROM commercial.contracts WHERE id = NEW.contract_id;
  IF t <> 'pilot' THEN
    RAISE EXCEPTION 'a pilot record is kept under a pilot contract' USING ERRCODE = 'check_violation', HINT = 'commercial.pilot_contract_required';
  END IF;
  FOREACH m IN ARRAY NEW.modules LOOP
    IF NOT EXISTS (SELECT 1 FROM global.service_modules s WHERE s.code = m) THEN
      RAISE EXCEPTION 'no module %', m USING ERRCODE = 'check_violation', HINT = 'commercial.pilot_invalid';
    END IF;
  END LOOP;
  IF TG_OP = 'UPDATE' AND OLD.status = 'concluded' THEN
    RAISE EXCEPTION 'a concluded pilot does not change' USING ERRCODE = 'check_violation', HINT = 'commercial.pilot_concluded';
  END IF;
  IF NEW.decision IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM commercial.pilot_criteria c WHERE c.pilot_id = NEW.id) THEN
      RAISE EXCEPTION 'a pilot is decided against measurable acceptance criteria: record them' USING ERRCODE = 'check_violation', HINT = 'commercial.pilot_criteria_required';
    END IF;
    IF EXISTS (SELECT 1 FROM commercial.pilot_criteria c WHERE c.pilot_id = NEW.id AND c.met IS NULL) THEN
      RAISE EXCEPTION 'every acceptance criterion is measured before the decision' USING ERRCODE = 'check_violation', HINT = 'commercial.pilot_criteria_unmeasured';
    END IF;
    IF NEW.decision = 'convert' AND (SELECT contract_type FROM commercial.contracts WHERE id = NEW.successor_contract_id) = 'pilot' THEN
      RAISE EXCEPTION 'a pilot converts to a contract that is not itself a pilot' USING ERRCODE = 'check_violation', HINT = 'commercial.pilot_invalid';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER pilots_rules BEFORE INSERT OR UPDATE ON commercial.pilots FOR EACH ROW EXECUTE FUNCTION commercial.check_pilot();

CREATE OR REPLACE FUNCTION commercial.check_pilot_criterion() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF (SELECT status FROM commercial.pilots WHERE id = COALESCE(NEW.pilot_id, OLD.pilot_id)) = 'concluded' THEN
    RAISE EXCEPTION 'a concluded pilot does not change' USING ERRCODE = 'check_violation', HINT = 'commercial.pilot_concluded';
  END IF;
  RETURN COALESCE(NEW, OLD);
END
$$;
CREATE TRIGGER pilot_criteria_rules BEFORE INSERT OR UPDATE OR DELETE ON commercial.pilot_criteria FOR EACH ROW EXECUTE FUNCTION commercial.check_pilot_criterion();

-- ================================================================ security
-- Staff only: THYRON commercial administration reads and writes all of it;
-- no customer role, worker or relay has any grant on the catalogue, guidance,
-- finance settings, rates, scenarios, value lines, schedules, projects,
-- managed services, costs or pilots.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['commercial.price_catalogue_versions', 'commercial.price_catalogue_items', 'commercial.price_bands', 'commercial.pricing_guidance',
      'commercial.revenue_streams', 'commercial.finance_settings', 'commercial.exchange_rates', 'commercial.implementation_projects', 'commercial.managed_services',
      'commercial.cost_entries', 'commercial.contract_value_lines', 'billing.credit_notes', 'billing.revenue_schedule', 'commercial.financial_scenarios',
      'commercial.scenario_years', 'commercial.pilots', 'commercial.pilot_criteria'] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON %s FROM PUBLIC', t);
    EXECUTE format('CREATE POLICY commercial_admin_all ON %s FOR ALL TO thyron_commercial_admin USING (true) WITH CHECK (true)', t);
    EXECUTE format('CREATE POLICY owner_all ON %s FOR ALL TO thyron_owner USING (true) WITH CHECK (true)', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE ON %s TO thyron_commercial_admin', t);
  END LOOP;
END
$$;
-- Draft catalogues can lose items and bands while they are drafted.
GRANT DELETE ON commercial.price_catalogue_items, commercial.price_bands, commercial.pilot_criteria, billing.revenue_schedule TO thyron_commercial_admin;
-- Credit notes are the customer's billing documents, like its invoices: the
-- customer's export carries them (its worker reads them under the tenant context).
CREATE POLICY tenant_isolation ON billing.credit_notes FOR ALL TO thyron_app, thyron_worker
  USING (tenant_id = security.current_tenant_id()) WITH CHECK (tenant_id = security.current_tenant_id());
GRANT SELECT ON billing.credit_notes TO thyron_worker;
GRANT USAGE ON SEQUENCE billing.invoice_number_seq, billing.credit_note_number_seq TO thyron_commercial_admin;
GRANT SELECT ON billing.invoice_balances, commercial.contract_financials TO thyron_commercial_admin;
GRANT EXECUTE ON FUNCTION commercial.publish_price_catalogue(uuid, uuid) TO thyron_commercial_admin;
REVOKE ALL ON FUNCTION commercial.publish_price_catalogue(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION commercial.copy_price_catalogue(uuid, date, uuid), commercial.value_line_warnings(commercial.contract_value_lines),
  billing.build_revenue_schedule(uuid), billing.recognise_revenue(uuid, date, uuid), billing.recognise_due(date, uuid), billing.invoice_balance(uuid)
  TO thyron_commercial_admin;
REVOKE ALL ON FUNCTION commercial.copy_price_catalogue(uuid, date, uuid), billing.build_revenue_schedule(uuid), billing.recognise_revenue(uuid, date, uuid),
  billing.recognise_due(date, uuid) FROM PUBLIC;
-- The commercial administrator's grants of 0015 predate the document table; contract documents are E1's.
GRANT SELECT ON commercial.usage_records TO thyron_commercial_admin;
CREATE POLICY commercial_admin_read ON commercial.usage_records FOR SELECT TO thyron_commercial_admin USING (true);
GRANT SELECT ON commercial.contract_amendments TO thyron_commercial_admin;

-- ================================================================ export and retention
-- Internal finance records (value lines with their pricing justifications,
-- recognition schedules, costs, project and managed-service records, pilot
-- evaluations) are THYRON's own: not part of the customer's data export, and
-- kept after exit like the other commercial records (22 §4).
INSERT INTO compliance.export_exclusions (table_name, column_name, reason) VALUES
  ('commercial.contract_value_lines', NULL, 'THYRON''s internal pricing record of the contract (values, catalogue bands, justifications); not customer data'),
  ('billing.revenue_schedule', NULL, 'THYRON''s revenue recognition schedule: internal accounting, not customer data'),
  ('commercial.implementation_projects', NULL, 'THYRON''s delivery record (budget, responsibilities) of the implementation; internal'),
  ('commercial.managed_services', NULL, 'THYRON''s managed-service record (staffing, budget); internal'),
  ('commercial.cost_entries', NULL, 'THYRON''s delivery costs: internal accounting, not customer data'),
  ('commercial.pilots', NULL, 'THYRON''s pilot record and its evaluation and decision; internal commercial record'),
  ('commercial.pilot_criteria', NULL, 'THYRON''s pilot acceptance criteria and measured results; internal commercial record'),
  ('commercial.usage_metrics', NULL, 'The platform''s catalogue of usage metrics; not customer data'),
  ('commercial.price_catalogue_versions', NULL, 'THYRON''s internal price catalogue; never shown to customers'),
  ('commercial.price_catalogue_items', NULL, 'THYRON''s internal price catalogue; never shown to customers'),
  ('commercial.price_bands', NULL, 'THYRON''s internal price catalogue; never shown to customers'),
  ('commercial.pricing_guidance', NULL, 'THYRON''s internal pricing guidance; not customer data'),
  ('commercial.revenue_streams', NULL, 'THYRON''s revenue classification and recognition rules; not customer data'),
  ('commercial.finance_settings', NULL, 'The deployment''s finance settings; not customer data'),
  ('commercial.exchange_rates', NULL, 'Exchange rates THYRON finance entered; not customer data'),
  ('commercial.financial_scenarios', NULL, 'THYRON''s illustrative financial scenarios; not customer data'),
  ('commercial.scenario_years', NULL, 'THYRON''s illustrative financial scenarios; not customer data');
RESET ROLE;
ALTER TABLE compliance.deletion_rules DISABLE TRIGGER deletion_rules_fixed;
INSERT INTO compliance.deletion_rules (table_name, disposition, keep_where, reason) VALUES
  ('billing.credit_notes', 'retain', NULL, 'Commercial and billing records: 10 years after the contract ends, per tax law (22 §4); THYRON''s own records'),
  ('billing.revenue_schedule', 'retain', NULL, 'Revenue recognition records: 10 years after the contract ends (22 §4); THYRON''s own records'),
  ('commercial.contract_value_lines', 'retain', NULL, 'Commercial records: 10 years after the contract ends (22 §4); THYRON''s own records'),
  ('commercial.implementation_projects', 'retain', NULL, 'Commercial records: 10 years after the contract ends (22 §4); THYRON''s own records'),
  ('commercial.managed_services', 'retain', NULL, 'Commercial records: 10 years after the contract ends (22 §4); THYRON''s own records'),
  ('commercial.cost_entries', 'retain', NULL, 'Accounting records: 10 years after the contract ends (22 §4); THYRON''s own records'),
  ('commercial.pilots', 'retain', NULL, 'Commercial records: 10 years after the contract ends (22 §4); THYRON''s own records'),
  ('commercial.pilot_criteria', 'retain', NULL, 'Commercial records: 10 years after the contract ends (22 §4); THYRON''s own records');
ALTER TABLE compliance.deletion_rules ENABLE TRIGGER deletion_rules_fixed;
