-- THYRON database migration 0044: alerting (milestone M21 workstream A, D-43;
-- review items 133-135 and 146; specification 19 §3.2).
--
--   * alert grouping and deduplication: every alert joins the group of its
--     rule and subject (its indicator, or what a watchlist or saved search
--     matched, or its collection task) for 24 hours. An alert about the same
--     subject as a group's alert still open or acknowledged is not raised
--     again: the group counts it instead. ALR-* compliance alerts are never
--     suppressed, only grouped;
--   * snooze: an open or acknowledged alert is snoozed by a monitoring role
--     until a time at most 30 days ahead, with a reason; escalation waits;
--   * on-call schedules with shifts (who is on call from when to when; the
--     schedule names its time zone, which is required, never assumed), and
--     escalation policies: one active policy per workspace, with up to five
--     steps, each paging a schedule's person on call when an alert of at
--     least the policy's severity is still open (not acknowledged, not
--     snoozed) after so many minutes. Each page is recorded
--     (intelligence.alert_escalations) and announced as
--     intelligence.alert.escalation_due, which the notifications service
--     turns into a critical notice for the person on call (recipients
--     `alert_on_call`); every step is kept even when nobody was on call;
--   * saved searches: a person's search kept by name, and, when an analyst
--     or case investigator gives it a severity, an alert (SAV-01) for each
--     new observation it matches, deduplicated per saved search;
--   * the dry run of a detection rule (migration 0037) against the last 30
--     days of the workspace's topic-level observations without personal
--     data, in the reader's own context: how many observations it scans
--     and matches and when it would have raised alerts. It runs on the
--     stored summaries (the full text of a collected item is not kept), so
--     it can find fewer matches than the live rule would.
SET ROLE thyron_owner;

-- ---------------------------------------------------------------- grouping and deduplication
CREATE TABLE intelligence.alert_groups (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id        uuid NOT NULL,
    workspace_id     uuid NOT NULL,
    group_key        text NOT NULL CHECK (length(group_key) BETWEEN 1 AND 300),
    rule_code        text,
    first_alert_id   uuid NOT NULL,
    latest_alert_id  uuid NOT NULL,
    alert_count      integer NOT NULL DEFAULT 1 CHECK (alert_count >= 1),
    suppressed_count integer NOT NULL DEFAULT 0 CHECK (suppressed_count >= 0),
    first_at         timestamptz NOT NULL DEFAULT now(),
    last_at          timestamptz NOT NULL DEFAULT now(),
    UNIQUE (id, tenant_id),
    FOREIGN KEY (workspace_id, tenant_id) REFERENCES organisation.workspaces(id, tenant_id)
);
CREATE INDEX alert_groups_key ON intelligence.alert_groups (workspace_id, group_key, last_at DESC);

ALTER TABLE intelligence.alerts
  ADD COLUMN group_id      uuid,
  ADD COLUMN dedup_key     text CHECK (dedup_key IS NULL OR length(dedup_key) BETWEEN 1 AND 200),
  ADD COLUMN snoozed_until timestamptz,
  ADD COLUMN snoozed_by    uuid REFERENCES identity.users(id),
  ADD COLUMN snooze_reason text CHECK (snooze_reason IS NULL OR length(snooze_reason) BETWEEN 5 AND 2000),
  ADD CONSTRAINT alerts_group FOREIGN KEY (group_id, tenant_id) REFERENCES intelligence.alert_groups(id, tenant_id);
CREATE INDEX alerts_group ON intelligence.alerts (group_id);

CREATE OR REPLACE FUNCTION intelligence.group_alert() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE k text; g record; subject text; was_tenant text := current_setting('app.tenant_id', true); was_scope text := current_setting('app.scope', true);
BEGIN
  subject := COALESCE(NEW.indicator_id::text, NEW.dedup_key);
  k := COALESCE(NEW.rule_code, NEW.generated_by) || '|' || COALESCE(subject, NEW.collection_task_id::text, '');
  PERFORM set_config('app.tenant_id', NEW.tenant_id::text, true), set_config('app.scope', 'tenant', true);
  SELECT x.* INTO g FROM intelligence.alert_groups x
   WHERE x.workspace_id = NEW.workspace_id AND x.group_key = k AND x.last_at > now() - interval '24 hours'
   ORDER BY x.last_at DESC LIMIT 1 FOR UPDATE;
  IF g.id IS NOT NULL THEN
    IF subject IS NOT NULL AND COALESCE(NEW.rule_code, '') !~ '^ALR-'
       AND EXISTS (SELECT 1 FROM intelligence.alerts a WHERE a.id = g.latest_alert_id AND a.status IN ('open', 'acknowledged')) THEN
      UPDATE intelligence.alert_groups SET suppressed_count = suppressed_count + 1, last_at = now() WHERE id = g.id;
      PERFORM set_config('app.tenant_id', COALESCE(was_tenant, ''), true), set_config('app.scope', COALESCE(was_scope, ''), true);
      RETURN NULL;   -- the same subject, still being dealt with: counted, not raised again
    END IF;
    UPDATE intelligence.alert_groups SET alert_count = alert_count + 1, latest_alert_id = NEW.id, last_at = now() WHERE id = g.id;
    NEW.group_id := g.id;
  ELSE
    INSERT INTO intelligence.alert_groups (tenant_id, workspace_id, group_key, rule_code, first_alert_id, latest_alert_id)
    VALUES (NEW.tenant_id, NEW.workspace_id, k, NEW.rule_code, NEW.id, NEW.id) RETURNING id INTO NEW.group_id;
  END IF;
  PERFORM set_config('app.tenant_id', COALESCE(was_tenant, ''), true), set_config('app.scope', COALESCE(was_scope, ''), true);
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION intelligence.group_alert() FROM PUBLIC;
CREATE TRIGGER alerts_group BEFORE INSERT ON intelligence.alerts FOR EACH ROW EXECUTE FUNCTION intelligence.group_alert();

-- As in migration 0037, and: the group and deduplication key never change;
-- a snooze is set on an open or acknowledged alert, at most 30 days ahead,
-- with a reason, by the person recorded as snoozing it.
CREATE OR REPLACE FUNCTION intelligence.check_alert_change() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'alerts are closed, never deleted' USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.immutable';
  END IF;
  IF COALESCE(current_setting('thyron.intel_maintenance', true), '') = 'on' AND NEW.observation_id IS NULL AND OLD.observation_id IS NOT NULL
     AND NEW.status = OLD.status THEN
    NEW.updated_at := now();
    RETURN NEW;
  END IF;
  IF NEW.tenant_id <> OLD.tenant_id OR NEW.workspace_id <> OLD.workspace_id OR NEW.module_code <> OLD.module_code OR NEW.severity <> OLD.severity
     OR NEW.title <> OLD.title OR NEW.observation_id IS DISTINCT FROM OLD.observation_id OR NEW.indicator_id IS DISTINCT FROM OLD.indicator_id
     OR NEW.generated_by <> OLD.generated_by OR NEW.rule_code IS DISTINCT FROM OLD.rule_code
     OR NEW.collection_task_id IS DISTINCT FROM OLD.collection_task_id OR NEW.created_at <> OLD.created_at
     OR NEW.group_id IS DISTINCT FROM OLD.group_id OR NEW.dedup_key IS DISTINCT FROM OLD.dedup_key THEN
    RAISE EXCEPTION 'an alert''s finding never changes; only its triage does' USING ERRCODE = 'check_violation', HINT = 'intelligence.immutable';
  END IF;
  IF current_user = 'thyron_app' AND (actor IS NULL OR NOT identity.actor_holds_role(NEW.tenant_id, NEW.workspace_id,
                                        ARRAY['analyst', 'case_investigator', 'incident_coordinator'])) THEN
    RAISE EXCEPTION 'only the monitoring roles triage alerts' USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.not_permitted';
  END IF;
  IF OLD.status IN ('dismissed', 'closed') THEN
    RAISE EXCEPTION 'a dismissed or closed alert is final' USING ERRCODE = 'check_violation', HINT = 'intelligence.alert_final';
  END IF;
  IF NEW.status <> OLD.status AND NOT (NEW.status = 'acknowledged' AND OLD.status = 'open'
                                       OR NEW.status = 'escalated' AND OLD.status IN ('open', 'acknowledged')
                                       OR NEW.status IN ('dismissed', 'closed')) THEN
    RAISE EXCEPTION 'an alert goes from open to acknowledged, escalated, dismissed or closed, and does not go back'
      USING ERRCODE = 'check_violation', HINT = 'intelligence.invalid_transition';
  END IF;
  IF NEW.status = 'dismissed' AND NEW.note IS NULL THEN
    RAISE EXCEPTION 'dismissing an alert needs a note' USING ERRCODE = 'check_violation', HINT = 'intelligence.reason_required';
  END IF;
  IF (OLD.escalated_incident_id IS NOT NULL AND NEW.escalated_incident_id IS DISTINCT FROM OLD.escalated_incident_id)
     OR (OLD.escalated_case_id IS NOT NULL AND NEW.escalated_case_id IS DISTINCT FROM OLD.escalated_case_id) THEN
    RAISE EXCEPTION 'what an alert was escalated to is recorded once' USING ERRCODE = 'check_violation', HINT = 'intelligence.immutable';
  END IF;
  IF (NEW.escalated_incident_id IS DISTINCT FROM OLD.escalated_incident_id OR NEW.escalated_case_id IS DISTINCT FROM OLD.escalated_case_id)
     AND NEW.status <> 'escalated' THEN
    RAISE EXCEPTION 'only an escalation links an alert to an incident or a case' USING ERRCODE = 'check_violation', HINT = 'intelligence.invalid_transition';
  END IF;
  IF NEW.escalated_incident_id IS DISTINCT FROM OLD.escalated_incident_id
     AND NOT EXISTS (SELECT 1 FROM intelligence.incidents i WHERE i.id = NEW.escalated_incident_id AND i.workspace_id = NEW.workspace_id) THEN
    RAISE EXCEPTION 'an alert is escalated to an incident of its workspace' USING ERRCODE = 'check_violation', HINT = 'intelligence.escalation_invalid';
  END IF;
  IF NEW.escalated_case_id IS DISTINCT FROM OLD.escalated_case_id
     AND NOT EXISTS (SELECT 1 FROM intelligence.cases c WHERE c.id = NEW.escalated_case_id AND c.workspace_id = NEW.workspace_id) THEN
    RAISE EXCEPTION 'an alert is escalated to a case of its workspace' USING ERRCODE = 'check_violation', HINT = 'intelligence.escalation_invalid';
  END IF;
  IF NEW.assigned_to IS DISTINCT FROM OLD.assigned_to AND NEW.assigned_to IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM identity.memberships m WHERE m.tenant_id = NEW.tenant_id AND m.user_id = NEW.assigned_to AND m.status = 'active'
                       AND (m.workspace_id IS NULL OR m.workspace_id = NEW.workspace_id)) THEN
    RAISE EXCEPTION 'an alert is assigned to a member of its workspace' USING ERRCODE = 'check_violation', HINT = 'intelligence.assignee_invalid';
  END IF;
  IF NEW.snoozed_until IS DISTINCT FROM OLD.snoozed_until OR NEW.snooze_reason IS DISTINCT FROM OLD.snooze_reason THEN
    IF NEW.snoozed_until IS NOT NULL THEN
      IF NEW.status NOT IN ('open', 'acknowledged') THEN
        RAISE EXCEPTION 'only an open or acknowledged alert is snoozed' USING ERRCODE = 'check_violation', HINT = 'intelligence.invalid_transition';
      END IF;
      IF NEW.snoozed_until <= now() OR NEW.snoozed_until > now() + interval '30 days' THEN
        RAISE EXCEPTION 'an alert is snoozed until a time in the next 30 days' USING ERRCODE = 'check_violation', HINT = 'intelligence.snooze_invalid';
      END IF;
      IF NEW.snooze_reason IS NULL THEN
        RAISE EXCEPTION 'snoozing an alert gives a reason' USING ERRCODE = 'check_violation', HINT = 'intelligence.reason_required';
      END IF;
    END IF;
    NEW.snoozed_by := CASE WHEN NEW.snoozed_until IS NULL THEN NULL ELSE actor END;
    IF NEW.snoozed_until IS NULL THEN NEW.snooze_reason := NULL; END IF;
  ELSIF NEW.snoozed_by IS DISTINCT FROM OLD.snoozed_by THEN
    RAISE EXCEPTION 'who snoozed an alert is recorded by the database' USING ERRCODE = 'check_violation', HINT = 'intelligence.immutable';
  END IF;
  NEW.triaged_by := actor; NEW.triaged_at := now(); NEW.updated_at := now();
  RETURN NEW;
END
$$;

-- Raises an alert of the enrichment worker (watchlists: WCH-01; saved searches: SAV-01) for a new
-- observation of an active collection task, deduplicated by its key. NULL when deduplicated or when
-- the observation has no task.
CREATE OR REPLACE FUNCTION intelligence.raise_enrichment_alert(p_observation uuid, p_rule_code text, p_severity text, p_title text, p_dedup_key text)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE o record; al uuid;
BEGIN
  IF p_rule_code NOT IN ('WCH-01', 'SAV-01') THEN
    RAISE EXCEPTION 'the enrichment worker raises watchlist and saved-search alerts' USING ERRCODE = 'check_violation';
  END IF;
  SELECT x.id, x.tenant_id, x.workspace_id, x.collection_task_id, t.module_code INTO o
    FROM intelligence.observations x JOIN intelligence.collection_tasks t ON t.id = x.collection_task_id
   WHERE x.id = p_observation AND x.tenant_id = security.current_tenant_id();
  IF o.id IS NULL THEN RETURN NULL; END IF;
  INSERT INTO intelligence.alerts (tenant_id, workspace_id, module_code, severity, title, observation_id, generated_by, rule_code, collection_task_id, dedup_key)
  VALUES (o.tenant_id, o.workspace_id, o.module_code, p_severity, left(p_title, 500), o.id, 'rule', p_rule_code, o.collection_task_id, p_dedup_key)
  RETURNING id INTO al;
  RETURN al;
END
$$;
REVOKE ALL ON FUNCTION intelligence.raise_enrichment_alert(uuid, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION intelligence.raise_enrichment_alert(uuid, text, text, text, text) TO thyron_worker;

-- ---------------------------------------------------------------- on call and escalation
CREATE TABLE intelligence.on_call_schedules (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id    uuid NOT NULL,
    workspace_id uuid NOT NULL,
    name         text NOT NULL CHECK (length(name) BETWEEN 3 AND 200),
    -- The time zone in which the schedule's shifts are shown and planned (IANA name; required, never assumed).
    time_zone    text NOT NULL CHECK (length(time_zone) BETWEEN 1 AND 64),
    status       text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'retired')),
    created_by   uuid NOT NULL REFERENCES identity.users(id),
    created_at   timestamptz NOT NULL DEFAULT now(),
    UNIQUE (id, tenant_id),
    FOREIGN KEY (workspace_id, tenant_id) REFERENCES organisation.workspaces(id, tenant_id)
);

CREATE TABLE intelligence.on_call_shifts (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id    uuid NOT NULL,
    workspace_id uuid NOT NULL,
    schedule_id  uuid NOT NULL,
    user_id      uuid NOT NULL REFERENCES identity.users(id),
    starts_at    timestamptz NOT NULL,
    ends_at      timestamptz NOT NULL,
    created_by   uuid NOT NULL REFERENCES identity.users(id),
    created_at   timestamptz NOT NULL DEFAULT now(),
    cancelled_by uuid REFERENCES identity.users(id),
    cancelled_at timestamptz,
    CHECK (ends_at > starts_at AND ends_at - starts_at <= interval '31 days'),
    FOREIGN KEY (schedule_id, tenant_id) REFERENCES intelligence.on_call_schedules(id, tenant_id),
    FOREIGN KEY (workspace_id, tenant_id) REFERENCES organisation.workspaces(id, tenant_id)
);
CREATE INDEX on_call_shifts_now ON intelligence.on_call_shifts (schedule_id, starts_at, ends_at) WHERE cancelled_at IS NULL;

CREATE TABLE intelligence.escalation_policies (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id    uuid NOT NULL,
    workspace_id uuid NOT NULL,
    name         text NOT NULL CHECK (length(name) BETWEEN 3 AND 200),
    min_severity text NOT NULL CHECK (min_severity IN ('info', 'low', 'medium', 'high', 'critical')),
    -- [{"after_minutes": 15, "schedule_id": "…"}, …]: one to five steps, later steps after more minutes.
    steps        jsonb NOT NULL CHECK (jsonb_typeof(steps) = 'array' AND jsonb_array_length(steps) BETWEEN 1 AND 5),
    status       text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'retired')),
    created_by   uuid NOT NULL REFERENCES identity.users(id),
    created_at   timestamptz NOT NULL DEFAULT now(),
    retired_by   uuid REFERENCES identity.users(id),
    retired_at   timestamptz,
    UNIQUE (id, tenant_id),
    CHECK ((status = 'retired') = (retired_at IS NOT NULL)),
    FOREIGN KEY (workspace_id, tenant_id) REFERENCES organisation.workspaces(id, tenant_id)
);
CREATE UNIQUE INDEX escalation_policies_one_active ON intelligence.escalation_policies (workspace_id) WHERE status = 'active';

CREATE TABLE intelligence.alert_escalations (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id    uuid NOT NULL,
    workspace_id uuid NOT NULL,
    alert_id     uuid NOT NULL,
    policy_id    uuid NOT NULL,
    step_no      smallint NOT NULL CHECK (step_no BETWEEN 1 AND 5),
    schedule_id  uuid NOT NULL,
    -- Who was on call; NULL when nobody was (the step is kept, and the alert is still visible to every monitoring role).
    user_id      uuid REFERENCES identity.users(id),
    notified_at  timestamptz NOT NULL DEFAULT now(),
    UNIQUE (alert_id, step_no),
    FOREIGN KEY (alert_id, tenant_id) REFERENCES intelligence.alerts(id, tenant_id),
    FOREIGN KEY (policy_id, tenant_id) REFERENCES intelligence.escalation_policies(id, tenant_id),
    FOREIGN KEY (schedule_id, tenant_id) REFERENCES intelligence.on_call_schedules(id, tenant_id),
    FOREIGN KEY (workspace_id, tenant_id) REFERENCES organisation.workspaces(id, tenant_id)
);
CREATE TRIGGER alert_escalations_append_only BEFORE UPDATE OR DELETE ON intelligence.alert_escalations
  FOR EACH ROW EXECUTE FUNCTION security.forbid_change();

CREATE OR REPLACE FUNCTION intelligence.check_on_call_change() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE actor uuid := security.current_actor_id(); s jsonb; prev integer := 0; n integer;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'on-call records are retired or cancelled, never deleted' USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.immutable';
  END IF;
  IF current_user = 'thyron_app' AND (actor IS NULL OR NOT identity.actor_holds_role(NEW.tenant_id, NEW.workspace_id,
                                        ARRAY['incident_coordinator', 'client_admin', 'tenant_owner'])) THEN
    RAISE EXCEPTION 'only incident coordinators and the workspace''s administrators plan on-call duty and escalation' USING ERRCODE = 'insufficient_privilege',
      HINT = 'intelligence.not_permitted';
  END IF;
  IF TG_TABLE_NAME = 'on_call_schedules' THEN
    IF TG_OP = 'INSERT' THEN
      IF NEW.time_zone IS NOT NULL AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_timezone_names z WHERE z.name = NEW.time_zone) THEN
        RAISE EXCEPTION 'the time zone is not a known IANA time zone' USING ERRCODE = 'check_violation', HINT = 'intelligence.time_zone_invalid';
      END IF;
      NEW.created_by := COALESCE(actor, NEW.created_by); NEW.status := 'active'; NEW.created_at := now();
    ELSIF (NEW.tenant_id, NEW.workspace_id, NEW.name, NEW.time_zone, NEW.created_by, NEW.created_at)
          IS DISTINCT FROM (OLD.tenant_id, OLD.workspace_id, OLD.name, OLD.time_zone, OLD.created_by, OLD.created_at) OR OLD.status = 'retired' THEN
      RAISE EXCEPTION 'a schedule is only retired' USING ERRCODE = 'check_violation', HINT = 'intelligence.immutable';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_TABLE_NAME = 'on_call_shifts' THEN
    IF TG_OP = 'INSERT' THEN
      IF NOT EXISTS (SELECT 1 FROM intelligence.on_call_schedules x WHERE x.id = NEW.schedule_id AND x.workspace_id = NEW.workspace_id AND x.status = 'active') THEN
        RAISE EXCEPTION 'a shift belongs to an active schedule of its workspace' USING ERRCODE = 'check_violation', HINT = 'intelligence.schedule_invalid';
      END IF;
      IF NOT EXISTS (SELECT 1 FROM identity.memberships m WHERE m.tenant_id = NEW.tenant_id AND m.user_id = NEW.user_id AND m.status = 'active'
                       AND (m.expires_at IS NULL OR m.expires_at > now()) AND (m.workspace_id IS NULL OR m.workspace_id = NEW.workspace_id)
                       AND m.role_code IN ('analyst', 'case_investigator', 'incident_coordinator')) THEN
        RAISE EXCEPTION 'the person on call holds a monitoring role in the workspace' USING ERRCODE = 'check_violation', HINT = 'intelligence.assignee_invalid';
      END IF;
      IF NEW.ends_at <= now() THEN
        RAISE EXCEPTION 'a shift is planned for the future' USING ERRCODE = 'check_violation', HINT = 'intelligence.shift_invalid';
      END IF;
      NEW.created_by := COALESCE(actor, NEW.created_by); NEW.created_at := now(); NEW.cancelled_at := NULL; NEW.cancelled_by := NULL;
    ELSIF OLD.cancelled_at IS NOT NULL OR NEW.cancelled_at IS NULL
          OR (NEW.tenant_id, NEW.workspace_id, NEW.schedule_id, NEW.user_id, NEW.starts_at, NEW.ends_at, NEW.created_by, NEW.created_at)
             IS DISTINCT FROM (OLD.tenant_id, OLD.workspace_id, OLD.schedule_id, OLD.user_id, OLD.starts_at, OLD.ends_at, OLD.created_by, OLD.created_at) THEN
      RAISE EXCEPTION 'a shift is only cancelled, once' USING ERRCODE = 'check_violation', HINT = 'intelligence.immutable';
    ELSE
      NEW.cancelled_by := actor; NEW.cancelled_at := now();
    END IF;
    RETURN NEW;
  END IF;
  -- Escalation policies.
  IF TG_OP = 'INSERT' THEN
    FOR s IN SELECT * FROM jsonb_array_elements(NEW.steps) LOOP
      IF jsonb_typeof(s) <> 'object' OR jsonb_typeof(s -> 'after_minutes') <> 'number' OR NOT (s ? 'schedule_id')
         OR (SELECT count(*) FROM jsonb_object_keys(s)) <> 2 THEN
        RAISE EXCEPTION 'a step names after_minutes and schedule_id' USING ERRCODE = 'check_violation', HINT = 'intelligence.policy_invalid';
      END IF;
      n := (s ->> 'after_minutes')::numeric::integer;
      IF n NOT BETWEEN 1 AND 10080 OR n <= prev THEN
        RAISE EXCEPTION 'steps wait 1 to 10080 minutes, each longer than the one before' USING ERRCODE = 'check_violation', HINT = 'intelligence.policy_invalid';
      END IF;
      prev := n;
      IF NOT EXISTS (SELECT 1 FROM intelligence.on_call_schedules x WHERE x.id::text = s ->> 'schedule_id' AND x.workspace_id = NEW.workspace_id
                       AND x.status = 'active') THEN
        RAISE EXCEPTION 'a step pages an active schedule of the workspace' USING ERRCODE = 'check_violation', HINT = 'intelligence.schedule_invalid';
      END IF;
    END LOOP;
    NEW.created_by := COALESCE(actor, NEW.created_by); NEW.status := 'active'; NEW.created_at := now(); NEW.retired_at := NULL; NEW.retired_by := NULL;
    RETURN NEW;
  END IF;
  IF OLD.status = 'retired' OR NEW.status <> 'retired'
     OR (NEW.tenant_id, NEW.workspace_id, NEW.name, NEW.min_severity, NEW.steps, NEW.created_by, NEW.created_at)
        IS DISTINCT FROM (OLD.tenant_id, OLD.workspace_id, OLD.name, OLD.min_severity, OLD.steps, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION 'a policy never changes: retire it and make a new one' USING ERRCODE = 'check_violation', HINT = 'intelligence.immutable';
  END IF;
  NEW.retired_by := actor; NEW.retired_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER on_call_schedules_rules BEFORE INSERT OR UPDATE OR DELETE ON intelligence.on_call_schedules
  FOR EACH ROW EXECUTE FUNCTION intelligence.check_on_call_change();
CREATE TRIGGER on_call_shifts_rules BEFORE INSERT OR UPDATE OR DELETE ON intelligence.on_call_shifts
  FOR EACH ROW EXECUTE FUNCTION intelligence.check_on_call_change();
CREATE TRIGGER escalation_policies_rules BEFORE INSERT OR UPDATE OR DELETE ON intelligence.escalation_policies
  FOR EACH ROW EXECUTE FUNCTION intelligence.check_on_call_change();

-- Who is on call for a schedule now (the latest-starting shift in force), or NULL.
CREATE OR REPLACE FUNCTION intelligence.on_call_now(p_schedule uuid) RETURNS uuid
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT s.user_id FROM intelligence.on_call_shifts s
   WHERE s.schedule_id = p_schedule AND s.cancelled_at IS NULL AND s.starts_at <= now() AND s.ends_at > now()
   ORDER BY s.starts_at DESC, s.created_at DESC LIMIT 1
$$;
GRANT EXECUTE ON FUNCTION intelligence.on_call_now(uuid) TO thyron_app, thyron_worker;

-- The tenants with an active policy: the worker then runs each tenant's round in its context.
CREATE POLICY escalation_claim ON intelligence.escalation_policies FOR SELECT TO thyron_owner
  USING (security.worker_session() AND current_setting('thyron.escalation_claim', true) = 'on');
CREATE OR REPLACE FUNCTION intelligence.escalation_tenants() RETURNS TABLE (tenant_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NOT security.worker_session() THEN
    RAISE EXCEPTION 'the escalation round is the worker''s' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM set_config('thyron.escalation_claim', 'on', true);
  RETURN QUERY SELECT DISTINCT p.tenant_id FROM intelligence.escalation_policies p WHERE p.status = 'active';
  PERFORM set_config('thyron.escalation_claim', '', true);
END
$$;
REVOKE ALL ON FUNCTION intelligence.escalation_tenants() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION intelligence.escalation_tenants() TO thyron_worker;

-- One tenant's round, in its context: each due step of each open alert of the last 7 days that is
-- neither acknowledged nor snoozed pages the schedule's person on call. Returns the pages made.
CREATE OR REPLACE FUNCTION intelligence.run_escalations()
RETURNS TABLE (alert_id uuid, step_no smallint, user_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE p record; a record; s record; who uuid; sev_rank integer;
BEGIN
  IF security.current_tenant_id() IS NULL THEN
    RAISE EXCEPTION 'the round runs in a tenant''s context' USING ERRCODE = 'insufficient_privilege';
  END IF;
  FOR p IN SELECT * FROM intelligence.escalation_policies x WHERE x.tenant_id = security.current_tenant_id() AND x.status = 'active' LOOP
    sev_rank := array_position(ARRAY['info', 'low', 'medium', 'high', 'critical'], p.min_severity);
    FOR a IN SELECT x.id, x.workspace_id, x.severity, x.created_at FROM intelligence.alerts x
              WHERE x.workspace_id = p.workspace_id AND x.status = 'open' AND x.created_at > now() - interval '7 days'
                AND (x.snoozed_until IS NULL OR x.snoozed_until <= now())
                AND array_position(ARRAY['info', 'low', 'medium', 'high', 'critical'], x.severity) >= sev_rank LOOP
      FOR s IN SELECT (e.ordinality)::smallint AS n, (e.value ->> 'after_minutes')::numeric::integer AS after_minutes, (e.value ->> 'schedule_id')::uuid AS schedule_id
                 FROM jsonb_array_elements(p.steps) WITH ORDINALITY e LOOP
        EXIT WHEN a.created_at + make_interval(mins => s.after_minutes) > now();
        CONTINUE WHEN EXISTS (SELECT 1 FROM intelligence.alert_escalations e WHERE e.alert_id = a.id AND e.step_no = s.n);
        who := intelligence.on_call_now(s.schedule_id);
        INSERT INTO intelligence.alert_escalations (tenant_id, workspace_id, alert_id, policy_id, step_no, schedule_id, user_id)
        VALUES (p.tenant_id, a.workspace_id, a.id, p.id, s.n, s.schedule_id, who);
        INSERT INTO events.outbox (tenant_id, workspace_id, event_type, aggregate_type, aggregate_id, actor_type, actor_id, payload)
        VALUES (p.tenant_id, a.workspace_id, 'intelligence.alert.escalation_due', 'intelligence_alert', a.id, 'service', 'escalation-worker',
                jsonb_build_object('alert_id', a.id, 'step_no', s.n, 'severity', a.severity, 'schedule_id', s.schedule_id, 'policy_id', p.id,
                                   'on_call', who IS NOT NULL));
        alert_id := a.id; step_no := s.n; user_id := who;
        RETURN NEXT;
      END LOOP;
    END LOOP;
  END LOOP;
END
$$;
REVOKE ALL ON FUNCTION intelligence.run_escalations() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION intelligence.run_escalations() TO thyron_worker;

-- ---------------------------------------------------------------- saved searches
CREATE TABLE intelligence.saved_searches (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id      uuid NOT NULL,
    workspace_id   uuid NOT NULL,
    owner_id       uuid NOT NULL REFERENCES identity.users(id),
    name           text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
    query          text NOT NULL CHECK (length(query) BETWEEN 1 AND 500),
    -- The language the query was written in (BCP 47), which chooses its text search configuration.
    language       text CHECK (language IS NULL OR language ~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$'),
    kinds          text[] NOT NULL CHECK (cardinality(kinds) BETWEEN 1 AND 6
                     AND kinds <@ ARRAY['alert', 'observation', 'incident', 'case', 'content', 'source']),
    -- An alert of this severity for each new observation the search matches; none when NULL.
    alert_severity text CHECK (alert_severity IN ('info', 'low', 'medium', 'high', 'critical')),
    status         text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'retired')),
    created_at     timestamptz NOT NULL DEFAULT now(),
    updated_at     timestamptz NOT NULL DEFAULT now(),
    last_alert_at  timestamptz,
    UNIQUE (id, tenant_id),
    FOREIGN KEY (workspace_id, tenant_id) REFERENCES organisation.workspaces(id, tenant_id)
);
CREATE INDEX saved_searches_alerting ON intelligence.saved_searches (workspace_id) WHERE status = 'active' AND alert_severity IS NOT NULL;

CREATE OR REPLACE FUNCTION intelligence.check_saved_search() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE actor uuid := security.current_actor_id();
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'a saved search is retired, never deleted' USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.immutable';
  END IF;
  IF current_user = 'thyron_app' THEN
    IF actor IS NULL OR (TG_OP = 'UPDATE' AND OLD.owner_id <> actor) THEN
      RAISE EXCEPTION 'a saved search is changed by the person who saved it' USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.not_permitted';
    END IF;
    IF TG_OP = 'UPDATE' AND OLD.status = 'retired' THEN
      RAISE EXCEPTION 'a retired saved search is final' USING ERRCODE = 'check_violation', HINT = 'intelligence.invalid_transition';
    END IF;
    IF NEW.alert_severity IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.alert_severity IS DISTINCT FROM OLD.alert_severity)
       AND NOT identity.actor_holds_role(NEW.tenant_id, NEW.workspace_id, ARRAY['analyst', 'case_investigator']) THEN
      RAISE EXCEPTION 'only analysts and case investigators make a saved search raise alerts' USING ERRCODE = 'insufficient_privilege',
        HINT = 'intelligence.not_permitted';
    END IF;
    IF TG_OP = 'INSERT' THEN
      NEW.owner_id := actor; NEW.status := 'active'; NEW.created_at := now(); NEW.last_alert_at := NULL;
    ELSIF (NEW.tenant_id, NEW.workspace_id, NEW.owner_id, NEW.created_at) IS DISTINCT FROM (OLD.tenant_id, OLD.workspace_id, OLD.owner_id, OLD.created_at) THEN
      RAISE EXCEPTION 'a saved search keeps its owner' USING ERRCODE = 'check_violation', HINT = 'intelligence.immutable';
    END IF;
  END IF;
  BEGIN
    PERFORM websearch_to_tsquery(intelligence.ts_config_for(NEW.language)::regconfig, NEW.query);
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'the query cannot be read as a search' USING ERRCODE = 'check_violation', HINT = 'intelligence.query_invalid';
  END;
  NEW.updated_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER saved_searches_rules BEFORE INSERT OR UPDATE OR DELETE ON intelligence.saved_searches
  FOR EACH ROW EXECUTE FUNCTION intelligence.check_saved_search();

-- The active alerting saved searches of the observation's workspace that match it (its search document).
CREATE OR REPLACE FUNCTION intelligence.matching_saved_searches(p_observation uuid)
RETURNS TABLE (saved_search_id uuid, name text, alert_severity text)
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT s.id, s.name, s.alert_severity
    FROM intelligence.search_documents d
    JOIN intelligence.saved_searches s ON s.workspace_id = d.workspace_id AND s.status = 'active' AND s.alert_severity IS NOT NULL
         AND 'observation' = ANY (s.kinds)
   WHERE d.kind = 'observation' AND d.object_id = p_observation
     AND (d.document @@ websearch_to_tsquery(intelligence.ts_config_for(s.language)::regconfig, s.query)
          OR d.document @@ websearch_to_tsquery('simple', s.query))
$$;
GRANT EXECUTE ON FUNCTION intelligence.matching_saved_searches(uuid) TO thyron_worker;

-- ---------------------------------------------------------------- the dry run of a detection rule
CREATE OR REPLACE FUNCTION intelligence.dry_run_threat_rule(p_match_kind text, p_keywords text[], p_pattern text, p_max_credibility smallint,
    p_min_sightings integer, p_window_minutes integer, p_days integer DEFAULT 30) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, pg_temp AS $$
DECLARE o record; words text; doc text; v text; k text; m text[]; kws text[]; scanned integer := 0; matched integer := 0;
        vals text[] := '{}'; times timestamptz[] := '{}'; r record; cur text := NULL; last_alert timestamptz; alerts integer := 0;
        alert_times timestamptz[] := '{}'; capped boolean := false; ws uuid := security.current_workspace_id();
BEGIN
  IF p_match_kind NOT IN ('keywords', 'pattern') OR (p_match_kind = 'keywords') <> (p_keywords IS NOT NULL) OR (p_match_kind = 'pattern') <> (p_pattern IS NOT NULL)
     OR p_min_sightings NOT BETWEEN 1 AND 100000 OR p_window_minutes NOT BETWEEN 5 AND 43200 OR p_days NOT BETWEEN 1 AND 30 THEN
    RAISE EXCEPTION 'the rule is not valid' USING ERRCODE = 'check_violation', HINT = 'intelligence.rule_invalid';
  END IF;
  IF p_match_kind = 'pattern' THEN
    BEGIN
      PERFORM '' ~* p_pattern;
    EXCEPTION WHEN invalid_regular_expression THEN
      RAISE EXCEPTION 'the pattern is not a valid regular expression' USING ERRCODE = 'check_violation', HINT = 'intelligence.rule_invalid';
    END;
  ELSE
    kws := ARRAY(SELECT DISTINCT lower(btrim(x)) FROM unnest(p_keywords) x WHERE length(btrim(x)) BETWEEN 1 AND 200 ORDER BY 1);
  END IF;
  FOR o IN SELECT x.id, x.observed_at, x.summary FROM intelligence.observations x JOIN intelligence.collection_tasks t ON t.id = x.collection_task_id
            WHERE (ws IS NULL OR x.workspace_id = ws) AND x.observed_at >= now() - make_interval(days => p_days) AND NOT t.targets_individuals
              AND x.summary IS NOT NULL AND x.anonymised_at IS NULL AND NOT x.contains_personal_data
              AND (p_max_credibility IS NULL OR (x.credibility IS NOT NULL AND x.credibility <= p_max_credibility))
            ORDER BY x.observed_at LIMIT 20001 LOOP
    IF scanned = 20000 THEN capped := true; EXIT; END IF;
    scanned := scanned + 1;
    doc := lower(left(o.summary, 20000));
    v := NULL;
    IF p_match_kind = 'keywords' THEN
      words := ' ' || btrim(regexp_replace(doc, '[^[:alnum:]]+', ' ', 'g')) || ' ';
      FOREACH k IN ARRAY kws LOOP
        IF strpos(words, ' ' || btrim(regexp_replace(k, '[^[:alnum:]]+', ' ', 'g')) || ' ') > 0 THEN v := k; EXIT; END IF;
      END LOOP;
    ELSE
      BEGIN
        m := regexp_match(doc, p_pattern, 'i');
      EXCEPTION WHEN invalid_regular_expression OR program_limit_exceeded THEN
        m := NULL;
      END;
      IF m IS NOT NULL THEN v := COALESCE(m[1], ''); END IF;
    END IF;
    v := left(btrim(COALESCE(v, '')), 500);
    CONTINUE WHEN v = '';
    matched := matched + 1;
    vals := vals || v; times := times || o.observed_at;
  END LOOP;
  -- The volume rule, value by value: an alert when the sightings within the window reach the threshold,
  -- at most one per window (an open alert is not raised again).
  FOR r IN SELECT u.v, u.t, count(*) OVER (PARTITION BY u.v ORDER BY u.t RANGE BETWEEN make_interval(mins => p_window_minutes) PRECEDING AND CURRENT ROW) AS n
             FROM unnest(vals, times) AS u(v, t) ORDER BY u.v, u.t LOOP
    IF cur IS DISTINCT FROM r.v THEN cur := r.v; last_alert := NULL; END IF;
    IF r.n >= p_min_sightings AND (last_alert IS NULL OR r.t - last_alert > make_interval(mins => p_window_minutes)) THEN
      alerts := alerts + 1; last_alert := r.t;
      IF cardinality(alert_times) < 1000 THEN alert_times := alert_times || r.t; END IF;
    END IF;
  END LOOP;
  RETURN jsonb_build_object('days', p_days, 'observations_scanned', scanned, 'observations_matched', matched, 'alerts', alerts,
    'distinct_values', (SELECT count(DISTINCT x) FROM unnest(vals) x), 'capped', capped,
    'alert_times', COALESCE((SELECT jsonb_agg(t ORDER BY t) FROM unnest(alert_times) t), '[]'));
END
$$;
GRANT EXECUTE ON FUNCTION intelligence.dry_run_threat_rule(text, text[], text, smallint, integer, integer, integer) TO thyron_app;

-- ---------------------------------------------------------------- notifications: the person on call
-- (the rule itself is added at the end, as the owner of the catalogue)

-- As in migration 0038, and `alert_on_call`: the person the escalation step recorded as on call.
CREATE OR REPLACE FUNCTION notifications.recipients(p_rule text, p_tenant uuid, p_workspace uuid, p_payload jsonb, p_actor text)
RETURNS TABLE (user_id uuid)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE pid uuid;
BEGIN
  IF p_rule = 'job_requester' THEN
    RETURN QUERY SELECT j.created_by FROM publishing.jobs j WHERE j.id = (p_payload ->> 'job_id')::uuid AND j.tenant_id = p_tenant;
  ELSIF p_rule = 'workspace_deciders' THEN
    RETURN QUERY SELECT DISTINCT m.user_id FROM identity.memberships m JOIN identity.roles r ON r.code = m.role_code
      WHERE m.tenant_id = p_tenant AND m.status = 'active' AND (m.expires_at IS NULL OR m.expires_at > now())
        AND (m.workspace_id IS NULL OR m.workspace_id = p_workspace)
        AND ('approval.decide' = ANY (r.permissions) OR 'approval.*' = ANY (r.permissions))
        AND m.user_id::text IS DISTINCT FROM (p_payload ->> 'requested_by');
  ELSIF p_rule = 'review_requester' THEN
    RETURN QUERY SELECT q.requested_by FROM editorial.approvals a JOIN editorial.review_requests q ON q.id = a.review_request_id
      WHERE a.id = (p_payload ->> 'approval_id')::uuid AND a.tenant_id = p_tenant;
  ELSIF p_rule = 'incident_responders' THEN
    pid := (p_payload ->> 'incident_id')::uuid;
    RETURN QUERY SELECT DISTINCT x.u FROM (
      SELECT i.commander_id AS u FROM intelligence.incidents i WHERE i.id = pid AND i.tenant_id = p_tenant
      UNION
      SELECT m.user_id FROM identity.memberships m WHERE m.tenant_id = p_tenant AND m.status = 'active'
         AND (m.expires_at IS NULL OR m.expires_at > now())
         AND ((m.role_code = 'incident_coordinator' AND (m.workspace_id IS NULL OR m.workspace_id = p_workspace))
              OR m.role_code IN ('tenant_owner', 'compliance_officer'))) x WHERE x.u IS NOT NULL;
  ELSIF p_rule = 'authorisation_officers' THEN
    pid := (p_payload ->> 'authorisation_id')::uuid;
    RETURN QUERY SELECT DISTINCT x.u FROM (
      SELECT a.recorded_by AS u FROM intelligence.legal_authorisations a WHERE a.id = pid AND a.tenant_id = p_tenant
      UNION SELECT a.verified_by FROM intelligence.legal_authorisations a WHERE a.id = pid AND a.tenant_id = p_tenant
      UNION SELECT m.user_id FROM identity.memberships m WHERE m.tenant_id = p_tenant AND m.status = 'active'
         AND (m.expires_at IS NULL OR m.expires_at > now()) AND m.role_code = 'authorisation_officer') x
      WHERE x.u IS NOT NULL
        AND EXISTS (SELECT 1 FROM identity.memberships m WHERE m.tenant_id = p_tenant AND m.user_id = x.u AND m.status = 'active');
  ELSIF p_rule IN ('commercial_contacts', 'tenant_owners', 'compliance_officers') THEN
    RETURN QUERY SELECT DISTINCT m.user_id FROM identity.memberships m
      WHERE m.tenant_id = p_tenant AND m.status = 'active' AND (m.expires_at IS NULL OR m.expires_at > now())
        AND m.role_code = ANY (CASE p_rule WHEN 'commercial_contacts' THEN ARRAY['tenant_owner', 'contract_manager', 'licence_admin']
                                           WHEN 'tenant_owners' THEN ARRAY['tenant_owner']
                                           ELSE ARRAY['tenant_owner', 'compliance_officer'] END);
  ELSIF p_rule = 'alert_on_call' THEN
    RETURN QUERY SELECT DISTINCT e.user_id FROM intelligence.alert_escalations e
      WHERE e.tenant_id = p_tenant AND e.alert_id = (p_payload ->> 'alert_id')::uuid AND e.step_no = (p_payload ->> 'step_no')::smallint
        AND e.user_id IS NOT NULL
        AND EXISTS (SELECT 1 FROM identity.memberships m WHERE m.tenant_id = p_tenant AND m.user_id = e.user_id AND m.status = 'active'
                      AND (m.expires_at IS NULL OR m.expires_at > now()));
  END IF;
END
$$;
REVOKE ALL ON FUNCTION notifications.recipients(text, uuid, uuid, jsonb, text) FROM PUBLIC;

-- As in migration 0038, and the alert and the escalation step.
CREATE OR REPLACE FUNCTION notifications.safe_params(p jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE AS $$
  SELECT COALESCE(jsonb_object_agg(k, v), '{}') FROM jsonb_each(p) AS e(k, v)
   WHERE k IN ('job_id', 'account_id', 'version_id', 'asset_id', 'approval_id', 'review_request_id', 'incident_id', 'authorisation_id',
               'reference', 'valid_until', 'days_remaining', 'threshold_days', 'severity', 'previous_severity', 'category', 'outcome',
               'error_code', 'attempt_no', 'licence_id', 'due_at', 'grant_id', 'scopes', 'expires_at', 'decision', 'alert_id', 'step_no')
     AND jsonb_typeof(v) IN ('string', 'number', 'boolean', 'array') AND pg_column_size(v) <= 512
$$;

-- ---------------------------------------------------------------- isolation and privileges
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['alert_groups', 'on_call_schedules', 'on_call_shifts', 'escalation_policies', 'alert_escalations', 'saved_searches'] LOOP
    EXECUTE format('ALTER TABLE intelligence.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE intelligence.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON intelligence.%I TO thyron_app, thyron_worker, thyron_owner
      USING (tenant_id = security.current_tenant_id() AND (security.tenant_scope() OR workspace_id = security.current_workspace_id()))
      WITH CHECK (tenant_id = security.current_tenant_id() AND (security.tenant_scope() OR workspace_id = security.current_workspace_id()))', t);
    EXECUTE format('REVOKE ALL ON intelligence.%I FROM PUBLIC, thyron_app, thyron_worker', t);
    EXECUTE format('GRANT SELECT ON intelligence.%I TO thyron_app, thyron_worker', t);
  END LOOP;
END
$$;
GRANT UPDATE (snoozed_until, snooze_reason) ON intelligence.alerts TO thyron_app;
GRANT INSERT (tenant_id, workspace_id, name, time_zone) ON intelligence.on_call_schedules TO thyron_app;
GRANT UPDATE (status) ON intelligence.on_call_schedules TO thyron_app;
GRANT INSERT (tenant_id, workspace_id, schedule_id, user_id, starts_at, ends_at) ON intelligence.on_call_shifts TO thyron_app;
GRANT UPDATE (cancelled_at) ON intelligence.on_call_shifts TO thyron_app;
GRANT INSERT (tenant_id, workspace_id, name, min_severity, steps) ON intelligence.escalation_policies TO thyron_app;
GRANT UPDATE (status) ON intelligence.escalation_policies TO thyron_app;
GRANT INSERT (tenant_id, workspace_id, name, query, language, kinds, alert_severity) ON intelligence.saved_searches TO thyron_app;
GRANT UPDATE (name, query, language, kinds, alert_severity, status) ON intelligence.saved_searches TO thyron_app;
GRANT UPDATE (last_alert_at) ON intelligence.saved_searches TO thyron_worker;

RESET ROLE;

-- The catalogue of notification rules belongs to the migration owner (as in migration 0038).
ALTER TABLE notifications.rules DROP CONSTRAINT rules_recipients_check;
ALTER TABLE notifications.rules ADD CONSTRAINT rules_recipients_check CHECK (recipients IN ('job_requester', 'workspace_deciders', 'review_requester',
  'incident_responders', 'authorisation_officers', 'commercial_contacts', 'tenant_owners', 'compliance_officers', 'alert_on_call'));
INSERT INTO notifications.rules (event_type, kind, severity, recipients, match, exclude, mandatory, email_default) VALUES
  ('intelligence.alert.escalation_due', 'alert.on_call', 'critical', 'alert_on_call', '{"on_call": true}', NULL, false, true);
