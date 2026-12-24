-- THYRON database migration 0069: customer success (milestone M22,
-- workstream E, D-45; premium upgrade review items 231, 232, 236, 237, 239).
--
--   * global.success_metrics: the catalogue of what THYRON can measure from
--     a customer's own records (alerts triaged, time to approve, publications,
--     incidents handled, people active and others), each with its unit, the
--     direction that counts as better and how it is counted. Data, not code.
--   * commercial.measure_success(tenant, metric, from, to): one measurement,
--     counted from the records themselves (aggregates only, never content),
--     leaving out sandbox workspaces (migration 0070). A customer measures
--     only itself; THYRON commercial administration any customer.
--   * The guided pilot (231) extends the pilots of migration 0036: each
--     success criterion names its metric (or stays a manual criterion), its
--     numeric target, who owns it (customer or THYRON, by name) and its due
--     date; commercial.measure_pilot fills in what the data shows. The
--     customer reads its own pilot and criteria (no internal decision notes).
--   * organisation.onboarding_skips (232): the onboarding wizard's steps a
--     customer chose to skip. Whether a step is done is read from the real
--     records (organisation, invitations, accounts, sources, an alerting
--     saved search), so the wizard resumes where the customer is.
--   * commercial.customer_health (236): a score per customer for THYRON
--     staff who may see commercial data (commercial administration), built
--     from four explained components (adoption, usage, issues, renewal
--     proximity), each returned with its inputs, its rule and its weight.
--   * commercial.renewal_insights (237): every customer's nearest licence
--     end, open renewal alerts and use against its limits, with its health.
--   * commercial.business_review (239): the figures of a quarterly business
--     review from the customer's data, month by month. No benchmarks: it
--     compares the customer only with itself.
--
-- Nothing here defaults to a country, currency, language or time zone. The
-- functions that read a customer's records are SECURITY DEFINER, owned by
-- thyron_owner, set the tenant context for the read and restore it (the
-- pattern of global.tenant_support_summary, migration 0038).

SET ROLE thyron_owner;

-- ======================================================================
-- 1. The success metric catalogue
-- ======================================================================
CREATE TABLE global.success_metrics (
    code        text PRIMARY KEY CHECK (code ~ '^[a-z][a-z0-9_]{2,60}$'),
    unit        text NOT NULL CHECK (unit IN ('count', 'hours', 'people', 'percent')),
    better      text NOT NULL CHECK (better IN ('higher', 'lower')),
    description text NOT NULL CHECK (length(description) BETWEEN 10 AND 500),
    counted     text NOT NULL CHECK (length(counted) BETWEEN 10 AND 1000)
);
INSERT INTO global.success_metrics (code, unit, better, description, counted) VALUES
  ('alerts_triaged', 'count', 'higher', 'Alerts triaged by people in the period',
   'intelligence.alerts with triaged_at in the period'),
  ('alert_triage_hours_median', 'hours', 'lower', 'Median time from an alert being raised to its triage',
   'median of triaged_at - created_at for alerts triaged in the period, in hours'),
  ('approval_hours_median', 'hours', 'lower', 'Median time from a review request to its approval decision',
   'median of decided_at - created_at for editorial review requests decided in the period, in hours'),
  ('publications', 'count', 'higher', 'Posts published through THYRON in the period',
   'publishing.receipts with published_at in the period (a receipt is recorded once per post)'),
  ('incidents_handled', 'count', 'higher', 'Incidents resolved in the period',
   'intelligence.incidents with resolved_at in the period'),
  ('incident_resolution_hours_median', 'hours', 'lower', 'Median time from declaring an incident to resolving it',
   'median of resolved_at - declared_at for incidents resolved in the period, in hours'),
  ('active_people', 'people', 'higher', 'People who used THYRON in the period',
   'distinct people (actor type user) with an action in the customer''s audit chain in the period'),
  ('sources_registered', 'count', 'higher', 'Monitoring sources registered and active at the end of the period',
   'intelligence.sources created before the end of the period and not retired'),
  ('connected_accounts', 'count', 'higher', 'Platform accounts whose connection is active',
   'accounts.social_accounts with connection_status active (now)');
ALTER TABLE global.success_metrics ENABLE ROW LEVEL SECURITY;
ALTER TABLE global.success_metrics FORCE ROW LEVEL SECURITY;
REVOKE ALL ON global.success_metrics FROM PUBLIC;
CREATE POLICY catalogue_read ON global.success_metrics FOR SELECT TO thyron_app, thyron_worker, thyron_commercial_admin, thyron_platform_admin, thyron_owner USING (true);
GRANT SELECT ON global.success_metrics TO thyron_app, thyron_worker, thyron_commercial_admin, thyron_platform_admin;

-- ======================================================================
-- 2. One measurement from the records
-- ======================================================================
-- Real workspaces only: sandbox workspaces (migration 0070) are left out of
-- every measurement, health score and business review. The sandbox table
-- does not exist yet; this function is replaced by 0070 to consult it.
CREATE FUNCTION organisation.is_sandbox_workspace(p_workspace uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$ SELECT false $$;
REVOKE ALL ON FUNCTION organisation.is_sandbox_workspace(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION organisation.is_sandbox_workspace(uuid) TO thyron_app, thyron_worker, thyron_owner;

CREATE FUNCTION commercial.measure_success_unchecked(p_tenant uuid, p_metric text, p_from timestamptz, p_to timestamptz) RETURNS numeric
LANGUAGE plpgsql STABLE AS $$
DECLARE v numeric;
BEGIN
  CASE p_metric
  WHEN 'alerts_triaged' THEN
    SELECT count(*) INTO v FROM intelligence.alerts a
     WHERE a.tenant_id = p_tenant AND a.triaged_at >= p_from AND a.triaged_at < p_to AND NOT organisation.is_sandbox_workspace(a.workspace_id);
  WHEN 'alert_triage_hours_median' THEN
    SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM a.triaged_at - a.created_at) / 3600) INTO v FROM intelligence.alerts a
     WHERE a.tenant_id = p_tenant AND a.triaged_at >= p_from AND a.triaged_at < p_to AND NOT organisation.is_sandbox_workspace(a.workspace_id);
  WHEN 'approval_hours_median' THEN
    SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM r.decided_at - r.created_at) / 3600) INTO v FROM editorial.review_requests r
     WHERE r.tenant_id = p_tenant AND r.status = 'decided' AND r.decided_at >= p_from AND r.decided_at < p_to AND NOT organisation.is_sandbox_workspace(r.workspace_id);
  WHEN 'publications' THEN
    SELECT count(*) INTO v FROM publishing.receipts r
     WHERE r.tenant_id = p_tenant AND r.published_at >= p_from AND r.published_at < p_to AND NOT organisation.is_sandbox_workspace(r.workspace_id);
  WHEN 'incidents_handled' THEN
    SELECT count(*) INTO v FROM intelligence.incidents i
     WHERE i.tenant_id = p_tenant AND i.resolved_at >= p_from AND i.resolved_at < p_to AND NOT organisation.is_sandbox_workspace(i.workspace_id);
  WHEN 'incident_resolution_hours_median' THEN
    SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM i.resolved_at - i.declared_at) / 3600) INTO v FROM intelligence.incidents i
     WHERE i.tenant_id = p_tenant AND i.resolved_at >= p_from AND i.resolved_at < p_to AND NOT organisation.is_sandbox_workspace(i.workspace_id);
  WHEN 'active_people' THEN
    SELECT count(DISTINCT e.actor_id) INTO v FROM compliance.audit_events e
     WHERE e.tenant_id = p_tenant AND e.actor_type = 'user' AND e.actor_id IS NOT NULL AND e.occurred_at >= p_from AND e.occurred_at < p_to
       AND (e.workspace_id IS NULL OR NOT organisation.is_sandbox_workspace(e.workspace_id));
  WHEN 'sources_registered' THEN
    SELECT count(*) INTO v FROM intelligence.sources s
     WHERE s.tenant_id = p_tenant AND s.created_at < p_to AND s.status <> 'retired' AND NOT organisation.is_sandbox_workspace(s.workspace_id);
  WHEN 'connected_accounts' THEN
    SELECT count(*) INTO v FROM accounts.social_accounts s WHERE s.tenant_id = p_tenant AND s.connection_status = 'active';
  ELSE
    RAISE EXCEPTION 'no success metric %', p_metric USING ERRCODE = 'check_violation', HINT = 'success.metric_unknown';
  END CASE;
  RETURN round(v, 2);
END
$$;
REVOKE ALL ON FUNCTION commercial.measure_success_unchecked(uuid, text, timestamptz, timestamptz) FROM PUBLIC;

CREATE FUNCTION commercial.with_tenant_begin(p_tenant uuid) RETURNS text[]
LANGUAGE plpgsql VOLATILE AS $$
DECLARE was text[] := ARRAY[current_setting('app.tenant_id', true), current_setting('app.scope', true), current_setting('app.workspace_id', true)];
BEGIN
  PERFORM set_config('app.tenant_id', p_tenant::text, true), set_config('app.scope', 'tenant', true), set_config('app.workspace_id', '', true);
  RETURN was;
END
$$;
CREATE FUNCTION commercial.with_tenant_end(p_was text[]) RETURNS void
LANGUAGE sql VOLATILE AS $$
  SELECT set_config('app.tenant_id', COALESCE(p_was[1], ''), true), set_config('app.scope', COALESCE(p_was[2], ''), true),
         set_config('app.workspace_id', COALESCE(p_was[3], ''), true)
$$;
REVOKE ALL ON FUNCTION commercial.with_tenant_begin(uuid), commercial.with_tenant_end(text[]) FROM PUBLIC;

CREATE FUNCTION commercial.measure_success(p_tenant uuid, p_metric text, p_from timestamptz, p_to timestamptz) RETURNS numeric
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE was text[]; v numeric;
BEGIN
  IF p_to <= p_from THEN
    RAISE EXCEPTION 'the period ends after it starts' USING ERRCODE = 'check_violation', HINT = 'success.period_invalid';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM global.success_metrics m WHERE m.code = p_metric) THEN
    RAISE EXCEPTION 'no success metric %', p_metric USING ERRCODE = 'check_violation', HINT = 'success.metric_unknown';
  END IF;
  was := commercial.with_tenant_begin(p_tenant);
  v := commercial.measure_success_unchecked(p_tenant, p_metric, p_from, p_to);
  PERFORM commercial.with_tenant_end(was);
  RETURN v;
END
$$;
REVOKE ALL ON FUNCTION commercial.measure_success(uuid, text, timestamptz, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION commercial.measure_success(uuid, text, timestamptz, timestamptz) TO thyron_commercial_admin;
-- Two entry points, one per caller: THYRON commercial administration
-- measures any customer (measure_success); a customer's session measures
-- its own tenant only (measure_own takes no tenant argument).
CREATE FUNCTION commercial.measure_own(p_metric text, p_from timestamptz, p_to timestamptz) RETURNS numeric
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE t uuid := security.current_tenant_id();
BEGIN
  IF t IS NULL THEN
    RAISE EXCEPTION 'a measurement needs the customer''s session' USING ERRCODE = 'insufficient_privilege', HINT = 'success.not_permitted';
  END IF;
  RETURN commercial.measure_success(t, p_metric, p_from, p_to);
END
$$;
REVOKE ALL ON FUNCTION commercial.measure_own(text, timestamptz, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION commercial.measure_own(text, timestamptz, timestamptz) TO thyron_app;

-- ======================================================================
-- 3. The guided pilot: measurable success criteria
-- ======================================================================
ALTER TABLE commercial.pilot_criteria
  ADD COLUMN metric         text REFERENCES global.success_metrics(code),
  ADD COLUMN target_value   numeric CHECK (target_value >= 0),
  ADD COLUMN owner_party    text CHECK (owner_party IN ('customer', 'thyron')),
  ADD COLUMN owner_name     text CHECK (length(btrim(owner_name)) BETWEEN 2 AND 200),
  ADD COLUMN due_on         date,
  ADD COLUMN measured_value numeric,
  ADD COLUMN measured_from  text CHECK (measured_from IN ('product_data', 'manual')),
  ADD COLUMN created_at     timestamptz NOT NULL DEFAULT now(),
  ADD CONSTRAINT pilot_criteria_metric_target CHECK (metric IS NULL OR target_value IS NOT NULL),
  ADD CONSTRAINT pilot_criteria_owner CHECK ((owner_party IS NULL) = (owner_name IS NULL)),
  ADD CONSTRAINT pilot_criteria_measured CHECK ((met IS NULL) = (measured_from IS NULL)),
  ADD CONSTRAINT pilot_criteria_value CHECK (measured_value IS NULL OR measured_from = 'product_data');
-- A manual criterion stays measured by people (measured_result), as before.

-- Measures every metric criterion of a pilot from the customer's records,
-- over the pilot's period up to the criterion's due date (or today, if
-- earlier). A criterion with no data yet (a median of nothing) stays
-- unmeasured. Returns the number of criteria measured.
CREATE FUNCTION commercial.measure_pilot(p_pilot uuid) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE p commercial.pilots; c record; v numeric; m global.success_metrics; n integer := 0; upto date;
BEGIN
  SELECT * INTO p FROM commercial.pilots WHERE id = p_pilot FOR UPDATE;
  IF p.id IS NULL THEN RAISE EXCEPTION 'no such pilot' USING ERRCODE = 'no_data_found', HINT = 'commercial.not_found'; END IF;
  IF p.status = 'concluded' THEN
    RAISE EXCEPTION 'a concluded pilot does not change' USING ERRCODE = 'check_violation', HINT = 'commercial.pilot_concluded';
  END IF;
  FOR c IN SELECT * FROM commercial.pilot_criteria WHERE pilot_id = p_pilot AND metric IS NOT NULL ORDER BY id LOOP
    SELECT * INTO m FROM global.success_metrics WHERE code = c.metric;
    upto := LEAST(COALESCE(c.due_on, p.period_end), p.period_end, current_date) + 1;
    IF upto <= p.period_start THEN CONTINUE; END IF;
    v := commercial.measure_success(p.tenant_id, c.metric, p.period_start::timestamptz, upto::timestamptz);
    IF v IS NULL THEN CONTINUE; END IF;
    UPDATE commercial.pilot_criteria
       SET measured_value = v, measured_from = 'product_data', measured_at = now(),
           measured_result = v::text || ' ' || m.unit || ' (target ' || CASE m.better WHEN 'higher' THEN 'at least ' ELSE 'at most ' END || c.target_value::text || ')',
           met = CASE m.better WHEN 'higher' THEN v >= c.target_value ELSE v <= c.target_value END
     WHERE id = c.id;
    n := n + 1;
  END LOOP;
  RETURN n;
END
$$;
REVOKE ALL ON FUNCTION commercial.measure_pilot(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION commercial.measure_pilot(uuid) TO thyron_commercial_admin;

-- A product-data measurement is written only by commercial.measure_pilot:
-- people record manual criteria only.
CREATE FUNCTION commercial.check_pilot_measurement() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  -- A measurement recorded by a person (the flow of 0036) is a manual one.
  IF NEW.met IS NOT NULL AND NEW.measured_from IS NULL THEN NEW.measured_from := 'manual'; END IF;
  IF NEW.met IS NULL THEN NEW.measured_from := NULL; NEW.measured_value := NULL; END IF;
  IF current_user <> 'thyron_owner' THEN
    IF NEW.measured_from = 'product_data' AND (TG_OP = 'INSERT' OR OLD.measured_from IS DISTINCT FROM 'product_data'
         OR NEW.measured_value IS DISTINCT FROM OLD.measured_value OR NEW.met IS DISTINCT FROM OLD.met) THEN
      RAISE EXCEPTION 'a measurement from product data is taken by THYRON, not typed' USING ERRCODE = 'check_violation', HINT = 'commercial.pilot_measurement_from_data';
    END IF;
    IF NEW.metric IS NOT NULL AND NEW.met IS NOT NULL AND NEW.measured_from = 'manual' THEN
      RAISE EXCEPTION 'a criterion with a metric is measured from product data' USING ERRCODE = 'check_violation', HINT = 'commercial.pilot_measurement_from_data';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER pilot_criteria_measurement BEFORE INSERT OR UPDATE ON commercial.pilot_criteria
  FOR EACH ROW EXECUTE FUNCTION commercial.check_pilot_measurement();

-- The customer reads its own pilot and criteria: the plan and the measured
-- results, not THYRON's internal evaluation and decision notes.
GRANT SELECT (id, tenant_id, contract_id, use_cases, modules, period_start, period_end, evaluator, independent_evaluation, status, result, created_at)
  ON commercial.pilots TO thyron_app;
GRANT SELECT ON commercial.pilot_criteria TO thyron_app;
CREATE POLICY tenant_read ON commercial.pilots FOR SELECT TO thyron_app USING (tenant_id = security.current_tenant_id());
CREATE POLICY tenant_read ON commercial.pilot_criteria FOR SELECT TO thyron_app USING (tenant_id = security.current_tenant_id());
CREATE POLICY owner_tenant ON commercial.pilots FOR SELECT TO thyron_owner USING (true);

-- ======================================================================
-- 4. The onboarding wizard's skipped steps
-- ======================================================================
CREATE TABLE organisation.onboarding_skips (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id  uuid NOT NULL REFERENCES organisation.tenants(id),
    step       text NOT NULL CHECK (step IN ('organisation', 'people', 'accounts', 'sources', 'alert_rule')),
    skipped_by uuid NOT NULL REFERENCES identity.users(id),
    skipped_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, step)
);
ALTER TABLE organisation.onboarding_skips ENABLE ROW LEVEL SECURITY;
ALTER TABLE organisation.onboarding_skips FORCE ROW LEVEL SECURITY;
REVOKE ALL ON organisation.onboarding_skips FROM PUBLIC;
CREATE POLICY tenant_isolation ON organisation.onboarding_skips FOR ALL TO thyron_app, thyron_worker, thyron_owner
  USING (tenant_id = security.current_tenant_id()) WITH CHECK (tenant_id = security.current_tenant_id());
GRANT SELECT, INSERT, DELETE ON organisation.onboarding_skips TO thyron_app;
GRANT SELECT ON organisation.onboarding_skips TO thyron_worker;
CREATE FUNCTION organisation.check_onboarding_skip() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF current_user = 'thyron_app' THEN
    IF NOT identity.actor_holds_role(COALESCE(NEW.tenant_id, OLD.tenant_id), security.current_workspace_id(), ARRAY['tenant_owner', 'client_admin']) THEN
      RAISE EXCEPTION 'the tenant owner or a client administrator guides onboarding' USING ERRCODE = 'insufficient_privilege', HINT = 'onboarding.not_permitted';
    END IF;
    IF TG_OP = 'INSERT' THEN NEW.skipped_by := security.current_actor_id(); NEW.skipped_at := now(); END IF;
  END IF;
  RETURN COALESCE(NEW, OLD);
END
$$;
CREATE TRIGGER onboarding_skips_rules BEFORE INSERT OR DELETE ON organisation.onboarding_skips
  FOR EACH ROW EXECUTE FUNCTION organisation.check_onboarding_skip();

-- What the customer has done of each onboarding step, from its own records
-- (sandbox workspaces left out): an organisation, a second person (a member
-- or an open invitation), a connected official account, a registered
-- source, and an alerting saved search or an active detection rule.
-- Counts only, whoever in the tenant asks: the wizard shows the same
-- progress to everyone and lets each person act only where their roles do.
CREATE FUNCTION organisation.onboarding_progress() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE t uuid := security.current_tenant_id(); was text[]; r jsonb;
BEGIN
  IF t IS NULL THEN RETURN NULL; END IF;
  was := commercial.with_tenant_begin(t);
  SELECT jsonb_build_object(
    'organisation', EXISTS (SELECT 1 FROM organisation.organisations o WHERE o.tenant_id = t),
    'people', (SELECT count(DISTINCT m.user_id) FROM identity.memberships m WHERE m.tenant_id = t AND m.status = 'active') > 1
              OR EXISTS (SELECT 1 FROM identity.invitations i WHERE i.tenant_id = t AND i.status = 'pending'),
    'accounts', EXISTS (SELECT 1 FROM accounts.social_accounts a WHERE a.tenant_id = t AND a.connection_status = 'connected'
                          AND NOT organisation.is_sandbox_workspace(a.workspace_id)),
    'sources', EXISTS (SELECT 1 FROM intelligence.sources s WHERE s.tenant_id = t AND NOT organisation.is_sandbox_workspace(s.workspace_id)),
    'alert_rule', EXISTS (SELECT 1 FROM intelligence.saved_searches x WHERE x.tenant_id = t AND x.status = 'active' AND x.alert_severity IS NOT NULL
                            AND NOT organisation.is_sandbox_workspace(x.workspace_id))
                  OR EXISTS (SELECT 1 FROM intelligence.threat_rules x WHERE x.tenant_id = t AND x.status = 'active'
                            AND NOT organisation.is_sandbox_workspace(x.workspace_id))) INTO r;
  PERFORM commercial.with_tenant_end(was);
  RETURN r;
END
$$;
REVOKE ALL ON FUNCTION organisation.onboarding_progress() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION organisation.onboarding_progress() TO thyron_app;

-- ======================================================================
-- 5. Customer health (THYRON staff with commercial access)
-- ======================================================================
-- Four components, each a score from 0 to 100 with its inputs and the rule
-- that turned them into the score; the overall score is their weighted mean
-- over the components that have data. The weights and thresholds are fixed
-- here and returned with the score; changing them is a migration.
--   adoption (35): share of people with an active membership who acted in
--     the last 30 days (audit chain), scored linearly (60 % or more = 100).
--   usage (25): how many of five core activities happened in the last 30
--     days (publications, approvals, alerts triaged, incidents handled,
--     sources registered): 20 points each.
--   issues (25): 100 less 10 per failed or ambiguous publishing job in the
--     last 30 days (at most 40), 20 per overdue invoice (at most 40) and 10
--     per dead-lettered event (at most 20).
--   renewal (15): days to the nearest end of a licence in force: more than
--     180 = 100, 91-180 = 70, 31-90 = 40, 0-30 = 10, in grace = 0; no licence
--     in force: no data.
CREATE FUNCTION commercial.customer_health(p_tenant uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  was text[];
  members integer; active integer; ratio numeric;
  acts jsonb; used integer;
  failed integer; overdue integer; dead integer;
  ends date; standing text; days integer; open_alerts integer;
  comps jsonb := '[]'; s numeric; total numeric := 0; wsum numeric := 0; c jsonb; overall numeric; band text;
  since timestamptz := now() - interval '30 days';
BEGIN
  was := commercial.with_tenant_begin(p_tenant);
  IF NOT EXISTS (SELECT 1 FROM organisation.tenants t WHERE t.id = p_tenant) THEN
    PERFORM commercial.with_tenant_end(was);
    RAISE EXCEPTION 'no such customer' USING ERRCODE = 'no_data_found', HINT = 'commercial.not_found';
  END IF;
  -- adoption
  SELECT count(DISTINCT m.user_id) INTO members FROM identity.memberships m
   WHERE m.tenant_id = p_tenant AND m.status = 'active' AND (m.expires_at IS NULL OR m.expires_at > now());
  active := commercial.measure_success_unchecked(p_tenant, 'active_people', since, now());
  ratio := CASE WHEN members > 0 THEN round(least(active, members)::numeric / members, 4) END;
  comps := comps || jsonb_build_object('code', 'adoption', 'weight', 35,
    'score', CASE WHEN ratio IS NULL THEN NULL ELSE round(least(1, ratio / 0.6) * 100) END,
    'rule', 'active_share_60', 'inputs', jsonb_build_object('people_with_membership', members, 'active_people_30d', active, 'active_share', ratio));
  -- usage
  acts := jsonb_build_object(
    'publications', commercial.measure_success_unchecked(p_tenant, 'publications', since, now()),
    'approvals', (SELECT count(*) FROM editorial.review_requests r WHERE r.tenant_id = p_tenant AND r.status = 'decided' AND r.decided_at >= since
                    AND NOT organisation.is_sandbox_workspace(r.workspace_id)),
    'alerts_triaged', commercial.measure_success_unchecked(p_tenant, 'alerts_triaged', since, now()),
    'incidents_handled', commercial.measure_success_unchecked(p_tenant, 'incidents_handled', since, now()),
    'sources_registered', commercial.measure_success_unchecked(p_tenant, 'sources_registered', '-infinity', now()));
  SELECT count(*) INTO used FROM jsonb_each_text(acts) x WHERE x.value::numeric > 0;
  comps := comps || jsonb_build_object('code', 'usage', 'weight', 25, 'score', used * 20, 'rule', 'core_activities_20_each',
    'inputs', acts || jsonb_build_object('activities_used', used, 'activities_total', 5));
  -- issues
  SELECT count(*) INTO failed FROM publishing.jobs j WHERE j.tenant_id = p_tenant AND j.status IN ('failed', 'ambiguous') AND j.created_at >= since
     AND NOT organisation.is_sandbox_workspace(j.workspace_id);
  SELECT count(*) INTO overdue FROM billing.invoices i WHERE i.tenant_id = p_tenant AND i.status IN ('issued', 'overdue') AND i.due_at < current_date
     AND billing.invoice_balance(i.id) > 0;
  SELECT count(*) INTO dead FROM events.outbox o WHERE o.tenant_id = p_tenant AND o.dead_lettered_at IS NOT NULL AND o.published_at IS NULL;
  comps := comps || jsonb_build_object('code', 'issues', 'weight', 25,
    'score', greatest(0, 100 - least(40, failed * 10) - least(40, overdue * 20) - least(20, dead * 10)), 'rule', 'deductions',
    'inputs', jsonb_build_object('failed_publishing_jobs_30d', failed, 'overdue_invoices', overdue, 'dead_lettered_events', dead));
  -- renewal proximity
  SELECT l.term_end, commercial.licence_standing(l.term_start, l.term_end) INTO ends, standing FROM commercial.licences l
   WHERE l.tenant_id = p_tenant AND l.status = 'active' AND commercial.licence_standing(l.term_start, l.term_end) IN ('in_term', 'in_grace')
   ORDER BY l.term_end LIMIT 1;
  SELECT count(*) INTO open_alerts FROM commercial.renewal_alerts a WHERE a.tenant_id = p_tenant AND a.status = 'open';
  days := CASE WHEN ends IS NULL THEN NULL ELSE ends - current_date END;
  comps := comps || jsonb_build_object('code', 'renewal', 'weight', 15,
    'score', CASE WHEN ends IS NULL THEN NULL WHEN standing = 'in_grace' THEN 0 WHEN days > 180 THEN 100 WHEN days > 90 THEN 70 WHEN days > 30 THEN 40 ELSE 10 END,
    'rule', 'days_to_term_end', 'inputs', jsonb_build_object('nearest_term_end', ends, 'days_to_end', days, 'standing', standing, 'open_renewal_alerts', open_alerts));
  PERFORM commercial.with_tenant_end(was);
  FOR c IN SELECT * FROM jsonb_array_elements(comps) LOOP
    IF c ->> 'score' IS NOT NULL THEN
      total := total + (c ->> 'score')::numeric * (c ->> 'weight')::numeric;
      wsum := wsum + (c ->> 'weight')::numeric;
    END IF;
  END LOOP;
  overall := CASE WHEN wsum > 0 THEN round(total / wsum) END;
  band := CASE WHEN overall IS NULL THEN 'no_data' WHEN overall >= 70 THEN 'healthy' WHEN overall >= 40 THEN 'watch' ELSE 'at_risk' END;
  RETURN jsonb_build_object('tenant_id', p_tenant, 'computed_at', now(), 'score', overall, 'band', band, 'components', comps,
    'weights_used', wsum, 'method', 'Weighted mean of the components that have data; the weights and rules are fixed in migration 0069.');
END
$$;
REVOKE ALL ON FUNCTION commercial.customer_health(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION commercial.customer_health(uuid) TO thyron_commercial_admin;

-- ======================================================================
-- 6. Renewal and expansion insights
-- ======================================================================
-- One row per customer that is not offboarded: the nearest end of a licence
-- in force, open renewal alerts, use against the people and account limits
-- and how many limits passed their alert threshold (expansion signals, from
-- commercial.capacity_status), and the health score.
CREATE FUNCTION commercial.renewal_insights() RETURNS TABLE (
    tenant_id uuid, legal_name text, edition text, nearest_term_end date, days_to_end integer, standing text, open_renewal_alerts integer,
    users_used numeric, users_limit numeric, accounts_used numeric, accounts_limit numeric, limits_at_alert integer, limits_reached integer,
    modules integer, health_score numeric, health_band text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE t record; h jsonb; cap record; was text[];
BEGIN
  PERFORM set_config('thyron.insights', 'on', true);
  FOR t IN SELECT x.id, x.legal_name, x.edition FROM organisation.tenants x WHERE x.status NOT IN ('offboarded') ORDER BY x.legal_name LOOP
    was := commercial.with_tenant_begin(t.id);
    tenant_id := t.id; legal_name := t.legal_name; edition := t.edition;
    SELECT l.term_end, commercial.licence_standing(l.term_start, l.term_end) INTO nearest_term_end, standing FROM commercial.licences l
     WHERE l.tenant_id = t.id AND l.status = 'active' AND commercial.licence_standing(l.term_start, l.term_end) IN ('in_term', 'in_grace')
     ORDER BY l.term_end LIMIT 1;
    IF NOT FOUND THEN nearest_term_end := NULL; standing := NULL; END IF;
    days_to_end := nearest_term_end - current_date;
    SELECT count(*) INTO open_renewal_alerts FROM commercial.renewal_alerts a WHERE a.tenant_id = t.id AND a.status = 'open';
    SELECT max(s.used) FILTER (WHERE s.metric = 'institutional_users') AS uu, max(s.contracted_limit) FILTER (WHERE s.metric = 'institutional_users') AS ul,
           max(s.used) FILTER (WHERE s.metric = 'connected_accounts') AS au, max(s.contracted_limit) FILTER (WHERE s.metric = 'connected_accounts') AS al,
           count(*) FILTER (WHERE s.alert) AS na, count(*) FILTER (WHERE s.limit_reached) AS nr
      INTO cap FROM commercial.capacity_status(t.id) s;
    users_used := cap.uu; users_limit := cap.ul; accounts_used := cap.au; accounts_limit := cap.al;
    limits_at_alert := cap.na; limits_reached := cap.nr;
    SELECT count(DISTINCT e.module_code) INTO modules FROM commercial.module_entitlements e WHERE e.tenant_id = t.id AND e.enabled;
    PERFORM commercial.with_tenant_end(was);
    h := commercial.customer_health(t.id);
    health_score := (h ->> 'score')::numeric; health_band := h ->> 'band';
    RETURN NEXT;
  END LOOP;
  PERFORM set_config('thyron.insights', '', true);
END
$$;
REVOKE ALL ON FUNCTION commercial.renewal_insights() FROM PUBLIC;
-- The list of customers, while the insights are read.
CREATE POLICY renewal_insights ON organisation.tenants FOR SELECT TO thyron_owner USING (current_setting('thyron.insights', true) = 'on');
GRANT EXECUTE ON FUNCTION commercial.renewal_insights() TO thyron_commercial_admin;

-- ======================================================================
-- 7. Quarterly business review figures
-- ======================================================================
-- Month by month over [from, to): the customer's publications, approvals
-- and their median time, alerts triaged and their median time, incidents
-- handled and their median time, people active; totals over the whole
-- period; and the same for the period before, of equal length, so the
-- review compares the customer only with itself. Aggregates only.
CREATE FUNCTION commercial.business_review_unchecked(p_tenant uuid, p_from date, p_to date) RETURNS jsonb
LANGUAGE plpgsql VOLATILE AS $$
DECLARE months jsonb := '[]'; m date; m_end date; metrics text[] := ARRAY['publications', 'approval_hours_median', 'alerts_triaged',
  'alert_triage_hours_median', 'incidents_handled', 'incident_resolution_hours_median', 'active_people'];
  k text; row jsonb; totals jsonb := '{}'; before jsonb := '{}'; len integer := p_to - p_from;
BEGIN
  m := date_trunc('month', p_from)::date;
  WHILE m < p_to LOOP
    m_end := LEAST((m + interval '1 month')::date, p_to);
    row := jsonb_build_object('month', to_char(m, 'YYYY-MM'), 'from', greatest(m, p_from), 'to', m_end);
    FOREACH k IN ARRAY metrics LOOP
      row := row || jsonb_build_object(k, commercial.measure_success_unchecked(p_tenant, k, greatest(m, p_from)::timestamptz, m_end::timestamptz));
    END LOOP;
    months := months || row;
    m := (m + interval '1 month')::date;
  END LOOP;
  FOREACH k IN ARRAY metrics LOOP
    totals := totals || jsonb_build_object(k, commercial.measure_success_unchecked(p_tenant, k, p_from::timestamptz, p_to::timestamptz));
    before := before || jsonb_build_object(k, commercial.measure_success_unchecked(p_tenant, k, (p_from - len)::timestamptz, p_from::timestamptz));
  END LOOP;
  RETURN jsonb_build_object('tenant_id', p_tenant, 'from', p_from, 'to', p_to, 'months', months, 'totals', totals,
    'previous_period', jsonb_build_object('from', p_from - len, 'to', p_from, 'totals', before),
    'sources_registered', commercial.measure_success_unchecked(p_tenant, 'sources_registered', '-infinity', p_to::timestamptz),
    'connected_accounts', commercial.measure_success_unchecked(p_tenant, 'connected_accounts', '-infinity', 'infinity'),
    'benchmarks', NULL);
END
$$;
REVOKE ALL ON FUNCTION commercial.business_review_unchecked(uuid, date, date) FROM PUBLIC;

CREATE FUNCTION commercial.business_review(p_tenant uuid, p_from date, p_to date) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE was text[]; out jsonb;
BEGIN
  IF p_to <= p_from OR p_to - p_from > 400 THEN
    RAISE EXCEPTION 'a business review covers up to 400 days, ending after it starts' USING ERRCODE = 'check_violation', HINT = 'success.period_invalid';
  END IF;
  was := commercial.with_tenant_begin(p_tenant);
  out := commercial.business_review_unchecked(p_tenant, p_from, p_to);
  PERFORM commercial.with_tenant_end(was);
  RETURN out;
END
$$;
CREATE FUNCTION commercial.business_review_own(p_from date, p_to date) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE t uuid := security.current_tenant_id();
BEGIN
  IF t IS NULL THEN
    RAISE EXCEPTION 'a business review needs the customer''s session' USING ERRCODE = 'insufficient_privilege', HINT = 'success.not_permitted';
  END IF;
  RETURN commercial.business_review(t, p_from, p_to);
END
$$;
REVOKE ALL ON FUNCTION commercial.business_review(uuid, date, date), commercial.business_review_own(date, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION commercial.business_review(uuid, date, date) TO thyron_commercial_admin;
GRANT EXECUTE ON FUNCTION commercial.business_review_own(date, date) TO thyron_app;

RESET ROLE;
-- The definers read the customer's records in its context (thyron_owner's
-- tenant_isolation policies of 0008) and the capacity status of 0036.
GRANT EXECUTE ON FUNCTION commercial.capacity_status(uuid) TO thyron_owner;

