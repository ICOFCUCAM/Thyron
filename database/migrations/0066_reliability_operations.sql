-- THYRON database migration 0066: reliability results and service levels
-- per edition (milestone M22, workstream D "Reliability and operations",
-- D-45; review items 222-225 and 227; specifications 20 §2 and §14, 23 §2,
-- §7 and §3).
--
--   * operations.reliability_runs: the outcome of every automatic proof of
--     reliability, append-only: the scheduled restore test (a backup restored
--     into a scratch database and verified, S-009), the chaos tests of
--     failover (pod, node and zone loss; a database primary failover, in
--     staging only), the synthetic journeys (sign-in, dashboard, alert,
--     incident, case, publish approval, website) and the canary analysis of
--     a release. Runners record through operations.record_reliability_run
--     with the narrow login role thyron_reliability (nothing else: no table,
--     no customer data); the worker reads operations.reliability_summary()
--     for the metrics (THY-MON-11, THY-MON-66, THY-MON-67) and the staff
--     console reads the history. A failed run notifies the platform staff.
--     A database failover is never recorded for production: it runs in
--     staging only (defence in depth behind the runner's own guard).
--   * operations.edition_service_levels: the service levels per edition
--     (availability objective, response and update times per severity,
--     support coverage), versioned. They are commercial commitments the
--     owner approves (D-45 "Status page and service levels"): the seeded
--     rows are PLACEHOLDERS taken from specification 20 §2.2 and §14, marked
--     'placeholder', used for THYRON's internal timers only and never shown
--     to a customer. A super administrator proposes values; a second super
--     administrator approves them (two people), which publishes that version
--     and supersedes the previous one.
--   * commercial.service_level_reports: one measured report per customer and
--     month: availability measured by the synthetic journeys of this
--     deployment (and the API's measured availability when the monitoring
--     supplies it), support tickets and their response times, status-page
--     incidents. The objective is published to the customer only from an
--     approved service level (published_objective); a placeholder never is.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'thyron_reliability') THEN
    CREATE ROLE thyron_reliability NOLOGIN;   -- restore tests, chaos tests, synthetic journeys and canaries record their results
  END IF;
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO thyron_reliability', current_database());
END
$$;
SET ROLE thyron_owner;

CREATE SCHEMA IF NOT EXISTS operations;
GRANT USAGE ON SCHEMA operations TO thyron_worker, thyron_platform_admin, thyron_reliability;

-- ======================================================================
-- 1. Reliability runs
-- ======================================================================
-- The checks each kind of run may record (a closed vocabulary, so a metric
-- label can never be invented by a runner).
CREATE OR REPLACE FUNCTION operations.reliability_checks(p_kind text) RETURNS text[]
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE p_kind
    WHEN 'restore_test' THEN ARRAY['scheduled_restore']
    WHEN 'chaos' THEN ARRAY['pod_loss', 'node_loss', 'zone_loss', 'database_failover']
    WHEN 'synthetic' THEN ARRAY['sign_in', 'dashboard', 'alert', 'incident', 'case', 'publish_approval', 'website']
    WHEN 'canary' THEN ARRAY['canary_analysis', 'post_promotion']
    ELSE ARRAY[]::text[] END
$$;

CREATE TABLE operations.reliability_runs (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    kind            text NOT NULL CHECK (kind IN ('restore_test', 'chaos', 'synthetic', 'canary')),
    check_name      text NOT NULL,
    environment     text NOT NULL CHECK (environment IN ('development', 'staging', 'production')),
    deployment_code text CHECK (deployment_code ~ '^[a-z0-9][a-z0-9-]{1,62}$'),
    result          text NOT NULL CHECK (result IN ('passed', 'failed', 'aborted')),
    started_at      timestamptz NOT NULL,
    finished_at     timestamptz NOT NULL,
    duration_ms     integer GENERATED ALWAYS AS (LEAST(2147483647, GREATEST(0, (extract(epoch FROM finished_at - started_at) * 1000)::bigint))::integer) STORED,
    -- Numbers only (seconds, counts, ratios), under fixed short names: never a person, a token or content.
    measurements    jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(measurements) = 'object' AND pg_column_size(measurements) <= 4096),
    detail          text CHECK (length(detail) <= 1000),
    source          text NOT NULL CHECK (source ~ '^[a-z][a-z0-9_.-]{1,60}$'),
    release         text CHECK (release ~ '^[0-9A-Za-z][0-9A-Za-z.+_-]{0,63}$'),
    recorded_at     timestamptz NOT NULL DEFAULT now(),
    CHECK (check_name = ANY (operations.reliability_checks(kind))),
    CHECK (finished_at >= started_at AND finished_at <= recorded_at + interval '5 minutes'),
    -- A database primary failover is a staging test only (review 224, D-45).
    CHECK (NOT (kind = 'chaos' AND check_name = 'database_failover' AND environment = 'production'))
);
CREATE INDEX reliability_runs_latest ON operations.reliability_runs (kind, check_name, environment, finished_at DESC);
CREATE INDEX reliability_runs_recent ON operations.reliability_runs (finished_at DESC);
CREATE TRIGGER reliability_runs_append_only BEFORE UPDATE OR DELETE ON operations.reliability_runs
  FOR EACH ROW EXECUTE FUNCTION security.forbid_change();
ALTER TABLE operations.reliability_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE operations.reliability_runs FORCE ROW LEVEL SECURITY;
CREATE POLICY staff_read ON operations.reliability_runs FOR SELECT TO thyron_platform_admin USING (true);
CREATE POLICY record ON operations.reliability_runs FOR INSERT TO thyron_owner
  WITH CHECK (current_setting('thyron.reliability', true) = 'on');
CREATE POLICY summary ON operations.reliability_runs FOR SELECT TO thyron_owner
  USING (current_setting('thyron.reliability', true) = 'on');
REVOKE ALL ON operations.reliability_runs FROM PUBLIC, thyron_app, thyron_worker;
GRANT SELECT ON operations.reliability_runs TO thyron_platform_admin;

-- Records one run. Measurements keep numeric values under short names only.
CREATE OR REPLACE FUNCTION operations.record_reliability_run(p_kind text, p_check text, p_environment text, p_deployment text, p_result text,
                                                            p_started timestamptz, p_finished timestamptz, p_measurements jsonb, p_detail text,
                                                            p_source text, p_release text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE id uuid; m jsonb := '{}'; k text; v jsonb;
BEGIN
  IF NOT (pg_has_role(session_user, 'thyron_reliability', 'MEMBER') OR security.worker_session()) THEN
    RAISE EXCEPTION 'reliability results are recorded by their runners' USING ERRCODE = 'insufficient_privilege', HINT = 'operations.not_permitted';
  END IF;
  IF p_check IS NULL OR NOT (p_check = ANY (operations.reliability_checks(p_kind))) THEN
    RAISE EXCEPTION 'unknown % check %', p_kind, p_check USING ERRCODE = 'check_violation', HINT = 'operations.check_unknown';
  END IF;
  IF p_kind = 'chaos' AND p_check = 'database_failover' AND p_environment = 'production' THEN
    RAISE EXCEPTION 'a database primary failover is tested in staging only' USING ERRCODE = 'check_violation', HINT = 'operations.staging_only';
  END IF;
  FOR k, v IN SELECT * FROM jsonb_each(COALESCE(p_measurements, '{}')) LOOP
    IF k !~ '^[a-z][a-z0-9_]{0,40}$' OR jsonb_typeof(v) <> 'number' THEN
      RAISE EXCEPTION 'measurement % must be a number under a short name', k USING ERRCODE = 'check_violation', HINT = 'operations.measurement_invalid';
    END IF;
    m := m || jsonb_build_object(k, v);
  END LOOP;
  PERFORM set_config('thyron.reliability', 'on', true);
  INSERT INTO operations.reliability_runs (kind, check_name, environment, deployment_code, result, started_at, finished_at, measurements, detail, source, release)
  VALUES (p_kind, p_check, p_environment, NULLIF(p_deployment, ''), p_result, p_started, p_finished, m, NULLIF(left(p_detail, 1000), ''), p_source, NULLIF(p_release, ''))
  RETURNING reliability_runs.id INTO id;
  PERFORM set_config('thyron.reliability', '', true);
  IF p_result = 'failed' THEN
    PERFORM global.notify_operators('reliability.run_failed', CASE WHEN p_environment = 'production' THEN 'critical' ELSE 'warning' END,
      'reliability_run', id, jsonb_build_object('kind', p_kind, 'check', p_check, 'environment', p_environment), ARRAY['platform_super_admin', 'platform_operator'], NULL);
  END IF;
  RETURN id;
END
$$;
REVOKE ALL ON FUNCTION operations.record_reliability_run(text, text, text, text, text, timestamptz, timestamptz, jsonb, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION operations.record_reliability_run(text, text, text, text, text, timestamptz, timestamptz, jsonb, text, text, text)
  TO thyron_reliability, thyron_worker;

-- The latest outcome of each check and its 30-day record, for the metrics
-- (worker) and the staff console's summary.
CREATE OR REPLACE FUNCTION operations.reliability_summary()
RETURNS TABLE (kind text, check_name text, environment text, last_result text, last_finished_at timestamptz, last_success_at timestamptz,
               last_measurements jsonb, runs_30d bigint, passed_30d bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NOT (security.worker_session() OR global.actor_is_operator('platform_super_admin') OR global.actor_is_operator('platform_operator')) THEN
    RAISE EXCEPTION 'worker or platform staff only' USING ERRCODE = 'insufficient_privilege', HINT = 'operations.not_permitted';
  END IF;
  PERFORM set_config('thyron.reliability', 'on', true);
  RETURN QUERY
  SELECT r.kind, r.check_name, r.environment,
         (array_agg(r.result ORDER BY r.finished_at DESC))[1],
         max(r.finished_at),
         max(r.finished_at) FILTER (WHERE r.result = 'passed'),
         (array_agg(r.measurements ORDER BY r.finished_at DESC))[1],
         count(*) FILTER (WHERE r.finished_at > now() - interval '30 days' AND r.result <> 'aborted'),
         count(*) FILTER (WHERE r.finished_at > now() - interval '30 days' AND r.result = 'passed')
    FROM operations.reliability_runs r
   GROUP BY r.kind, r.check_name, r.environment
   ORDER BY 1, 2, 3;
  PERFORM set_config('thyron.reliability', '', true);
END
$$;
REVOKE ALL ON FUNCTION operations.reliability_summary() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION operations.reliability_summary() TO thyron_worker, thyron_platform_admin;

-- ======================================================================
-- 2. Service levels per edition (configuration; placeholders until approved)
-- ======================================================================
-- Minutes per severity: sev1-sev4 only, whole numbers from 1 to 100000; all four when required.
CREATE OR REPLACE FUNCTION operations.valid_minutes(p jsonb, p_all boolean) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_typeof(p) = 'object'
     AND (NOT p_all OR p ?& ARRAY['sev1', 'sev2', 'sev3', 'sev4'])
     AND NOT EXISTS (SELECT 1 FROM jsonb_each(p) e
                      WHERE e.key NOT IN ('sev1', 'sev2', 'sev3', 'sev4') OR jsonb_typeof(e.value) <> 'number'
                         OR (e.value)::numeric <> trunc((e.value)::numeric) OR (e.value)::numeric NOT BETWEEN 1 AND 100000)
$$;

CREATE TABLE operations.edition_service_levels (
    id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    edition                text NOT NULL CHECK (edition IN ('institutional', 'enterprise', 'agency', 'national', 'sovereign')),
    version                integer NOT NULL CHECK (version >= 1),
    availability_objective numeric(7,6) NOT NULL CHECK (availability_objective > 0.9 AND availability_objective < 1),
    -- Minutes to the first response and between updates, per severity (sev1-sev4).
    response_minutes       jsonb NOT NULL,
    update_minutes         jsonb NOT NULL DEFAULT '{}',
    support_coverage       text NOT NULL CHECK (support_coverage IN ('business_hours', 'extended_hours', '24x7')),
    status                 text NOT NULL CHECK (status IN ('placeholder', 'proposed', 'approved', 'superseded', 'withdrawn')),
    note                   text CHECK (length(note) <= 1000),
    proposed_by            uuid REFERENCES global.platform_operators(id),
    proposed_at            timestamptz NOT NULL DEFAULT now(),
    reason                 text CHECK (length(reason) BETWEEN 5 AND 500),
    approved_by            uuid REFERENCES global.platform_operators(id),
    approved_at            timestamptz,
    UNIQUE (edition, version),
    CHECK (operations.valid_minutes(response_minutes, true)),
    CHECK (operations.valid_minutes(update_minutes, false)),
    -- Two people: who approves never proposed it; only proposals made by a person are approved.
    CHECK (approved_by IS NULL OR (proposed_by IS NOT NULL AND approved_by <> proposed_by)),
    CHECK ((status IN ('approved', 'superseded')) = (approved_at IS NOT NULL) OR (status = 'withdrawn' AND approved_at IS NULL)),
    CHECK (status <> 'placeholder' OR proposed_by IS NULL)
);
CREATE UNIQUE INDEX edition_service_levels_one_open ON operations.edition_service_levels (edition) WHERE status = 'proposed';
CREATE UNIQUE INDEX edition_service_levels_one_published ON operations.edition_service_levels (edition) WHERE status = 'approved';
ALTER TABLE operations.edition_service_levels ENABLE ROW LEVEL SECURITY;
ALTER TABLE operations.edition_service_levels FORCE ROW LEVEL SECURITY;
CREATE POLICY staff_read ON operations.edition_service_levels FOR SELECT TO thyron_platform_admin USING (true);
CREATE POLICY definer_read ON operations.edition_service_levels FOR SELECT TO thyron_owner USING (true);
CREATE POLICY change ON operations.edition_service_levels FOR ALL TO thyron_owner
  USING (current_setting('thyron.service_levels', true) = 'on') WITH CHECK (current_setting('thyron.service_levels', true) = 'on');
REVOKE ALL ON operations.edition_service_levels FROM PUBLIC, thyron_app, thyron_worker;
GRANT SELECT ON operations.edition_service_levels TO thyron_platform_admin;

-- PLACEHOLDERS: specification 20 §2.2 (availability) and §14 (response and
-- update times by support tier). They are not commitments: the owner
-- approves the real values (D-45). Placeholders run THYRON's internal timers
-- and are never shown to a customer.
DO $$ BEGIN PERFORM set_config('thyron.service_levels', 'on', false); END $$;
INSERT INTO operations.edition_service_levels (edition, version, availability_objective, response_minutes, update_minutes, support_coverage, status, note) VALUES
  ('agency',        1, 0.999,  '{"sev1": 60, "sev2": 240, "sev3": 480, "sev4": 1440}', '{"sev1": 60}', 'business_hours', 'placeholder',
   'PLACEHOLDER from specification 20 §2.2 and NFR-SU-01; not a commitment until the owner approves'),
  ('enterprise',    1, 0.999,  '{"sev1": 30, "sev2": 120, "sev3": 480, "sev4": 2880}', '{"sev1": 30}', 'extended_hours', 'placeholder',
   'PLACEHOLDER from specification 20 §2.2 and NFR-SU-02; not a commitment until the owner approves'),
  ('institutional', 1, 0.9995, '{"sev1": 30, "sev2": 120, "sev3": 480, "sev4": 2880}', '{"sev1": 30}', 'extended_hours', 'placeholder',
   'PLACEHOLDER from specification 20 §2.2 and NFR-SU-02; not a commitment until the owner approves'),
  ('national',      1, 0.9995, '{"sev1": 15, "sev2": 30, "sev3": 120, "sev4": 1440}',  '{"sev1": 15}', '24x7', 'placeholder',
   'PLACEHOLDER from specification 20 §2.2 and NFR-SU-04; not a commitment until the owner approves'),
  ('sovereign',     1, 0.9995, '{"sev1": 15, "sev2": 30, "sev3": 120, "sev4": 1440}',  '{"sev1": 15}', '24x7', 'placeholder',
   'PLACEHOLDER from specification 20 §2.2 and NFR-SU-04; not a commitment until the owner approves');
DO $$ BEGIN PERFORM set_config('thyron.service_levels', '', false); END $$;

-- The level in force for an edition: the approved version, else the newest
-- placeholder (internal timers only). Its status says which.
CREATE OR REPLACE FUNCTION operations.current_service_level(p_edition text) RETURNS operations.edition_service_levels
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT l.* FROM operations.edition_service_levels l
   WHERE l.edition = p_edition AND l.status IN ('approved', 'placeholder')
   ORDER BY (l.status = 'approved') DESC, l.version DESC LIMIT 1
$$;
REVOKE ALL ON FUNCTION operations.current_service_level(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION operations.current_service_level(text) TO thyron_platform_admin, thyron_worker, thyron_app;

-- A super administrator proposes a version (at most one open per edition).
CREATE OR REPLACE FUNCTION operations.propose_service_level(p_edition text, p_availability numeric, p_response jsonb, p_update jsonb, p_coverage text,
                                                           p_note text, p_reason text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid; id uuid; v integer;
BEGIN
  IF NOT global.actor_is_operator('platform_super_admin') THEN
    RAISE EXCEPTION 'only a THYRON super administrator proposes service levels' USING ERRCODE = 'insufficient_privilege', HINT = 'global.not_permitted';
  END IF;
  IF p_reason IS NULL OR length(btrim(p_reason)) < 5 THEN
    RAISE EXCEPTION 'a proposal gives its reason' USING ERRCODE = 'check_violation', HINT = 'operations.reason_required';
  END IF;
  IF EXISTS (SELECT 1 FROM operations.edition_service_levels l WHERE l.edition = p_edition AND l.status = 'proposed') THEN
    RAISE EXCEPTION 'a proposal for this edition is already waiting' USING ERRCODE = 'check_violation', HINT = 'operations.proposal_open';
  END IF;
  SELECT COALESCE(max(l.version), 0) + 1 INTO v FROM operations.edition_service_levels l WHERE l.edition = p_edition;
  PERFORM set_config('thyron.service_levels', 'on', true);
  INSERT INTO operations.edition_service_levels (edition, version, availability_objective, response_minutes, update_minutes, support_coverage, status, note,
                                                 proposed_by, reason)
  VALUES (p_edition, v, p_availability, p_response, COALESCE(p_update, '{}'), p_coverage, 'proposed', NULLIF(btrim(p_note), ''), actor, btrim(p_reason))
  RETURNING edition_service_levels.id INTO id;
  PERFORM set_config('thyron.service_levels', '', true);
  PERFORM global.notify_operators('service_level.proposed', 'info', 'edition_service_level', id, jsonb_build_object('edition', p_edition, 'version', v),
    ARRAY['platform_super_admin'], actor);
  RETURN id;
END
$$;

-- A second super administrator approves (publishes) or withdraws a proposal.
CREATE OR REPLACE FUNCTION operations.decide_service_level(p_id uuid, p_approve boolean, p_reason text) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid; l operations.edition_service_levels;
BEGIN
  IF NOT global.actor_is_operator('platform_super_admin') THEN
    RAISE EXCEPTION 'only a THYRON super administrator approves service levels' USING ERRCODE = 'insufficient_privilege', HINT = 'global.not_permitted';
  END IF;
  SELECT * INTO l FROM operations.edition_service_levels x WHERE x.id = p_id;
  IF l.id IS NULL THEN RAISE EXCEPTION 'no such service level' USING ERRCODE = 'no_data_found', HINT = 'global.not_found'; END IF;
  IF l.status <> 'proposed' THEN
    RAISE EXCEPTION 'only a waiting proposal is decided' USING ERRCODE = 'check_violation', HINT = 'operations.proposal_not_open';
  END IF;
  IF p_approve AND l.proposed_by = actor THEN
    RAISE EXCEPTION 'a second super administrator approves a proposal' USING ERRCODE = 'insufficient_privilege', HINT = 'global.two_person_rule';
  END IF;
  PERFORM set_config('thyron.service_levels', 'on', true);
  IF p_approve THEN
    UPDATE operations.edition_service_levels SET status = 'superseded' WHERE edition = l.edition AND status = 'approved';
    UPDATE operations.edition_service_levels SET status = 'approved', approved_by = actor, approved_at = now(),
           note = concat_ws(' | ', note, 'approved: ' || btrim(p_reason)) WHERE id = p_id;
  ELSE
    UPDATE operations.edition_service_levels SET status = 'withdrawn', note = concat_ws(' | ', note, 'withdrawn: ' || btrim(p_reason)) WHERE id = p_id;
  END IF;
  PERFORM set_config('thyron.service_levels', '', true);
  RETURN CASE WHEN p_approve THEN 'approved' ELSE 'withdrawn' END;
END
$$;
REVOKE ALL ON FUNCTION operations.propose_service_level(text, numeric, jsonb, jsonb, text, text, text), operations.decide_service_level(uuid, boolean, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION operations.propose_service_level(text, numeric, jsonb, jsonb, text, text, text), operations.decide_service_level(uuid, boolean, text)
  TO thyron_platform_admin;

-- ======================================================================
-- 3. Monthly measured reports per customer
-- ======================================================================
CREATE TABLE commercial.service_level_reports (
    id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id              uuid NOT NULL REFERENCES organisation.tenants(id),
    period_start           date NOT NULL CHECK (extract(day FROM period_start) = 1),
    edition                text NOT NULL CHECK (edition IN ('institutional', 'enterprise', 'agency', 'national', 'sovereign')),
    service_level_id       uuid REFERENCES operations.edition_service_levels(id),
    objective_status       text NOT NULL CHECK (objective_status IN ('placeholder', 'approved')),
    availability_objective numeric(7,6),
    -- The objective as the customer may see it: only from an approved service level.
    published_objective    numeric(7,6) GENERATED ALWAYS AS (CASE WHEN objective_status = 'approved' THEN availability_objective END) STORED,
    measured_availability  numeric(7,6) CHECK (measured_availability BETWEEN 0 AND 1),
    measurement_basis      text NOT NULL CHECK (measurement_basis IN ('synthetic_journeys', 'synthetic_and_api', 'none')),
    synthetic_runs         integer NOT NULL DEFAULT 0,
    api_availability       numeric(7,6) CHECK (api_availability BETWEEN 0 AND 1),
    tickets_opened         integer NOT NULL DEFAULT 0,
    tickets_responded      integer NOT NULL DEFAULT 0,
    tickets_response_met   integer NOT NULL DEFAULT 0,
    status_incidents       integer NOT NULL DEFAULT 0,
    generated_at           timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, period_start)
);
CREATE INDEX service_level_reports_period ON commercial.service_level_reports (period_start DESC);
ALTER TABLE commercial.service_level_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE commercial.service_level_reports FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_read ON commercial.service_level_reports FOR SELECT TO thyron_app, thyron_worker
  USING (tenant_id = security.current_tenant_id());
CREATE POLICY tenant_isolation ON commercial.service_level_reports FOR ALL TO thyron_owner
  USING (tenant_id = security.current_tenant_id()) WITH CHECK (tenant_id = security.current_tenant_id());
CREATE POLICY generate ON commercial.service_level_reports FOR ALL TO thyron_owner
  USING (current_setting('thyron.service_levels', true) = 'report') WITH CHECK (current_setting('thyron.service_levels', true) = 'report');
CREATE POLICY staff_read ON commercial.service_level_reports FOR SELECT TO thyron_platform_admin USING (true);
REVOKE ALL ON commercial.service_level_reports FROM PUBLIC, thyron_app, thyron_worker;
-- The customer never reads the placeholder objective (only published_objective).
GRANT SELECT (id, tenant_id, period_start, edition, objective_status, published_objective, measured_availability, measurement_basis, synthetic_runs,
              api_availability, tickets_opened, tickets_responded, tickets_response_met, status_incidents, generated_at)
  ON commercial.service_level_reports TO thyron_app;
GRANT SELECT ON commercial.service_level_reports TO thyron_worker, thyron_platform_admin;

-- The synthetic-journey SLO of infra/monitoring/slos/slos.yaml (NFR-AV-05), which a contract commitment may link to.
INSERT INTO global.service_level_objectives (code, objective, window_days) VALUES ('synthetic-journeys', 0.999, 30);
