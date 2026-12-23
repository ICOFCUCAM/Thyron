-- Migration 0037 — minimum digital threat detection (specification 19 §3,
-- milestone M18 workstream F).
--
--   * intelligence.threat_rules: detection rules as data, per workspace.
--     A rule matches the text of an observation by keywords (whole words,
--     any case) or by one regular expression, optionally only observations
--     at least as credible as a threshold (admiralty score 1-6, lower is
--     more credible). It raises an alert when its indicator has been seen
--     at least `min_sightings` times within `window_minutes` (volume). A
--     rule is drafted and activated by the workspace's analysts or
--     administrators, never edited (a change is a new rule), and retired
--     with a reason. Nothing is built in: no rule exists by default.
--   * intelligence.threat_indicators gains its origin (rule or analyst),
--     the rule, a sightings count, a description and the reason of its last
--     status change. Values stay unique per workspace and type, so repeat
--     sightings update one record. Analysts may add an indicator by hand and
--     change its status, confidence and description; the worker writes only
--     through intelligence.evaluate_threat_rules. A false positive stays a
--     false positive: later sightings of it are ignored.
--   * intelligence.indicator_sightings: which observation each sighting came
--     from, append-only; an observation deleted under its retention policy
--     leaves the sighting without it.
--   * intelligence.evaluate_threat_rules(observation, text): the worker's
--     rule round for one new observation, in its tenant's context. Only
--     topic-level tasks are evaluated (indicators about individuals belong in
--     a case under a legal authorisation, G-3) and only where the workspace
--     holds threat_detection. The text is the collected item's own text,
--     handed over by the worker and never stored.
--   * intelligence.alerts records what an alert was escalated to (an
--     incident, a case or both), set once with the escalation.
SET ROLE thyron_owner;

-- ---------------------------------------------------------------- rules
CREATE TABLE intelligence.threat_rules (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL,
    workspace_id    uuid NOT NULL,
    rule_code       text NOT NULL CHECK (rule_code ~ '^[A-Z]{3}-[0-9]{2}$'),
    name            text NOT NULL CHECK (length(name) BETWEEN 3 AND 200),
    indicator_type  text NOT NULL CHECK (indicator_type IN (
                      'disinformation_narrative', 'impersonation', 'coordinated_inauthentic_behaviour',
                      'phishing_domain', 'malicious_url', 'threat_to_staff', 'threat_to_facility',
                      'public_safety', 'cyber', 'other')),
    match_kind      text NOT NULL CHECK (match_kind IN ('keywords', 'pattern')),
    keywords        text[] CHECK (keywords IS NULL OR (cardinality(keywords) BETWEEN 1 AND 50
                      AND array_position(keywords, NULL) IS NULL)),
    pattern         text CHECK (pattern IS NULL OR length(pattern) BETWEEN 1 AND 200),
    max_credibility smallint CHECK (max_credibility BETWEEN 1 AND 6),
    min_sightings   integer NOT NULL DEFAULT 1 CHECK (min_sightings BETWEEN 1 AND 100000),
    window_minutes  integer NOT NULL DEFAULT 1440 CHECK (window_minutes BETWEEN 5 AND 43200),
    confidence      smallint NOT NULL CHECK (confidence BETWEEN 0 AND 100),
    severity        text NOT NULL CHECK (severity IN ('info', 'low', 'medium', 'high', 'critical')),
    status          text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'retired')),
    created_by      uuid NOT NULL REFERENCES identity.users(id),
    created_at      timestamptz NOT NULL DEFAULT now(),
    activated_by    uuid REFERENCES identity.users(id),
    activated_at    timestamptz,
    retired_by      uuid REFERENCES identity.users(id),
    retired_at      timestamptz,
    retire_reason   text CHECK (retire_reason IS NULL OR length(retire_reason) BETWEEN 5 AND 2000),
    UNIQUE (id, tenant_id),
    UNIQUE (tenant_id, workspace_id, rule_code),
    CONSTRAINT threat_rules_match CHECK ((match_kind = 'keywords') = (keywords IS NOT NULL) AND (match_kind = 'pattern') = (pattern IS NOT NULL)),
    CONSTRAINT threat_rules_retired CHECK ((status = 'retired') = (retired_at IS NOT NULL) AND (retired_at IS NULL OR retire_reason IS NOT NULL)),
    FOREIGN KEY (workspace_id, tenant_id) REFERENCES organisation.workspaces(id, tenant_id)
);
CREATE INDEX threat_rules_active ON intelligence.threat_rules (workspace_id) WHERE status = 'active';

CREATE OR REPLACE FUNCTION intelligence.check_threat_rule_change() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid; k text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'a rule is retired, never deleted' USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.immutable';
  END IF;
  IF current_user = 'thyron_app' AND (actor IS NULL OR NOT identity.actor_holds_role(NEW.tenant_id, NEW.workspace_id,
                                        ARRAY['analyst', 'client_admin', 'tenant_owner'])) THEN
    RAISE EXCEPTION 'only the workspace''s analysts and administrators manage detection rules' USING ERRCODE = 'insufficient_privilege',
      HINT = 'intelligence.not_permitted';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NOT security.module_enabled_in('threat_detection', NEW.workspace_id) THEN
      RAISE EXCEPTION 'module threat_detection is not licensed' USING ERRCODE = 'insufficient_privilege', HINT = 'commercial.module_not_enabled';
    END IF;
    IF NEW.match_kind = 'keywords' THEN
      FOREACH k IN ARRAY NEW.keywords LOOP
        IF length(btrim(k)) NOT BETWEEN 1 AND 200 THEN
          RAISE EXCEPTION 'a keyword has 1 to 200 characters' USING ERRCODE = 'check_violation', HINT = 'intelligence.rule_invalid';
        END IF;
      END LOOP;
      NEW.keywords := ARRAY(SELECT DISTINCT lower(btrim(x)) FROM unnest(NEW.keywords) x ORDER BY 1);
    ELSE
      BEGIN
        PERFORM '' ~* NEW.pattern;
      EXCEPTION WHEN invalid_regular_expression THEN
        RAISE EXCEPTION 'the pattern is not a valid regular expression' USING ERRCODE = 'check_violation', HINT = 'intelligence.rule_invalid';
      END;
    END IF;
    IF current_user = 'thyron_app' THEN NEW.created_by := actor; END IF;
    NEW.status := 'draft'; NEW.created_at := now();
    NEW.activated_by := NULL; NEW.activated_at := NULL; NEW.retired_by := NULL; NEW.retired_at := NULL; NEW.retire_reason := NULL;
    RETURN NEW;
  END IF;
  IF (NEW.tenant_id, NEW.workspace_id, NEW.rule_code, NEW.name, NEW.indicator_type, NEW.match_kind, NEW.pattern, NEW.max_credibility,
      NEW.min_sightings, NEW.window_minutes, NEW.confidence, NEW.severity, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM (OLD.tenant_id, OLD.workspace_id, OLD.rule_code, OLD.name, OLD.indicator_type, OLD.match_kind, OLD.pattern, OLD.max_credibility,
      OLD.min_sightings, OLD.window_minutes, OLD.confidence, OLD.severity, OLD.created_by, OLD.created_at)
     OR NEW.keywords IS DISTINCT FROM OLD.keywords THEN
    RAISE EXCEPTION 'a rule never changes: retire it and draft a new one' USING ERRCODE = 'check_violation', HINT = 'intelligence.immutable';
  END IF;
  IF NEW.status = OLD.status THEN
    RAISE EXCEPTION 'nothing to change' USING ERRCODE = 'check_violation', HINT = 'intelligence.invalid_transition';
  END IF;
  IF OLD.status = 'draft' AND NEW.status = 'active' THEN
    IF NOT security.module_enabled_in('threat_detection', NEW.workspace_id) THEN
      RAISE EXCEPTION 'module threat_detection is not licensed' USING ERRCODE = 'insufficient_privilege', HINT = 'commercial.module_not_enabled';
    END IF;
    NEW.activated_by := actor; NEW.activated_at := now();
  ELSIF OLD.status IN ('draft', 'active') AND NEW.status = 'retired' THEN
    IF NEW.retire_reason IS NULL THEN
      RAISE EXCEPTION 'retiring a rule gives a reason' USING ERRCODE = 'check_violation', HINT = 'intelligence.reason_required';
    END IF;
    NEW.retired_by := actor; NEW.retired_at := now();
  ELSE
    RAISE EXCEPTION 'a rule goes from draft to active to retired, and does not go back' USING ERRCODE = 'check_violation',
      HINT = 'intelligence.invalid_transition';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER threat_rules_change BEFORE INSERT OR UPDATE OR DELETE ON intelligence.threat_rules
  FOR EACH ROW EXECUTE FUNCTION intelligence.check_threat_rule_change();

-- ---------------------------------------------------------------- indicators
ALTER TABLE intelligence.threat_indicators
  ADD COLUMN origin            text NOT NULL DEFAULT 'rule' CHECK (origin IN ('rule', 'analyst')),
  ADD COLUMN rule_id           uuid,
  ADD COLUMN sightings         integer NOT NULL DEFAULT 0 CHECK (sightings >= 0),
  ADD COLUMN description       text CHECK (description IS NULL OR length(description) BETWEEN 1 AND 2000),
  ADD COLUMN created_by        uuid REFERENCES identity.users(id),
  ADD COLUMN status_reason     text CHECK (status_reason IS NULL OR length(status_reason) BETWEEN 5 AND 2000),
  ADD COLUMN status_changed_by uuid REFERENCES identity.users(id),
  ADD COLUMN status_changed_at timestamptz,
  ADD COLUMN updated_at        timestamptz NOT NULL DEFAULT now(),
  ADD CONSTRAINT threat_indicators_value CHECK (length(value) BETWEEN 1 AND 500 AND value = btrim(value)),
  ADD CONSTRAINT threat_indicators_rule FOREIGN KEY (rule_id, tenant_id) REFERENCES intelligence.threat_rules(id, tenant_id),
  ADD CONSTRAINT threat_indicators_origin CHECK ((origin = 'rule') = (rule_id IS NOT NULL));
CREATE INDEX threat_indicators_board ON intelligence.threat_indicators (workspace_id, status, last_seen DESC);

CREATE OR REPLACE FUNCTION intelligence.check_indicator_change() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'an indicator is expired or marked a false positive, never deleted' USING ERRCODE = 'insufficient_privilege',
      HINT = 'intelligence.immutable';
  END IF;
  IF current_user <> 'thyron_app' THEN
    NEW.updated_at := now();
    RETURN NEW;
  END IF;
  IF actor IS NULL OR NOT identity.actor_holds_role(NEW.tenant_id, NEW.workspace_id, ARRAY['analyst', 'incident_coordinator']) THEN
    RAISE EXCEPTION 'only the workspace''s analysts and incident coordinators manage indicators' USING ERRCODE = 'insufficient_privilege',
      HINT = 'intelligence.not_permitted';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NOT security.module_enabled_in('threat_detection', NEW.workspace_id) THEN
      RAISE EXCEPTION 'module threat_detection is not licensed' USING ERRCODE = 'insufficient_privilege', HINT = 'commercial.module_not_enabled';
    END IF;
    NEW.origin := 'analyst'; NEW.rule_id := NULL; NEW.created_by := actor; NEW.sightings := 0; NEW.status := 'active';
    NEW.first_seen := now(); NEW.last_seen := now(); NEW.updated_at := now();
    NEW.status_reason := NULL; NEW.status_changed_by := NULL; NEW.status_changed_at := NULL;
    RETURN NEW;
  END IF;
  IF (NEW.tenant_id, NEW.workspace_id, NEW.indicator_type, NEW.value, NEW.origin, NEW.rule_id, NEW.sightings, NEW.first_seen, NEW.last_seen, NEW.created_by)
     IS DISTINCT FROM (OLD.tenant_id, OLD.workspace_id, OLD.indicator_type, OLD.value, OLD.origin, OLD.rule_id, OLD.sightings, OLD.first_seen,
                       OLD.last_seen, OLD.created_by) THEN
    RAISE EXCEPTION 'only an indicator''s status, confidence and description change' USING ERRCODE = 'check_violation', HINT = 'intelligence.immutable';
  END IF;
  IF NEW.status <> OLD.status THEN
    IF OLD.status = 'false_positive' THEN
      RAISE EXCEPTION 'a false positive stays a false positive' USING ERRCODE = 'check_violation', HINT = 'intelligence.invalid_transition';
    END IF;
    IF NEW.status_reason IS NULL OR NEW.status_reason IS NOT DISTINCT FROM OLD.status_reason THEN
      RAISE EXCEPTION 'changing an indicator''s status gives a reason' USING ERRCODE = 'check_violation', HINT = 'intelligence.reason_required';
    END IF;
    NEW.status_changed_by := actor; NEW.status_changed_at := now();
  ELSIF NEW.status_reason IS DISTINCT FROM OLD.status_reason THEN
    RAISE EXCEPTION 'a reason goes with a status change' USING ERRCODE = 'check_violation', HINT = 'intelligence.invalid_transition';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER threat_indicators_change BEFORE INSERT OR UPDATE OR DELETE ON intelligence.threat_indicators
  FOR EACH ROW EXECUTE FUNCTION intelligence.check_indicator_change();

-- ---------------------------------------------------------------- sightings
CREATE TABLE intelligence.indicator_sightings (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id      uuid NOT NULL,
    workspace_id   uuid NOT NULL,
    indicator_id   uuid NOT NULL,
    rule_id        uuid NOT NULL,
    observation_id uuid,
    seen_at        timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (workspace_id, tenant_id) REFERENCES organisation.workspaces(id, tenant_id),
    FOREIGN KEY (indicator_id, tenant_id) REFERENCES intelligence.threat_indicators(id, tenant_id),
    FOREIGN KEY (rule_id, tenant_id) REFERENCES intelligence.threat_rules(id, tenant_id),
    FOREIGN KEY (observation_id, tenant_id) REFERENCES intelligence.observations(id, tenant_id) ON DELETE SET NULL (observation_id)
);
CREATE INDEX indicator_sightings_window ON intelligence.indicator_sightings (indicator_id, seen_at DESC);
CREATE INDEX indicator_sightings_observation ON intelligence.indicator_sightings (observation_id) WHERE observation_id IS NOT NULL;

-- Append-only, except that retention may remove the observation it points to.
CREATE OR REPLACE FUNCTION intelligence.check_sighting_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.observation_id IS NULL AND OLD.observation_id IS NOT NULL
     AND (NEW.id, NEW.tenant_id, NEW.workspace_id, NEW.indicator_id, NEW.rule_id, NEW.seen_at)
         = (OLD.id, OLD.tenant_id, OLD.workspace_id, OLD.indicator_id, OLD.rule_id, OLD.seen_at) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'sightings are append-only' USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.immutable';
END
$$;
CREATE TRIGGER indicator_sightings_append_only BEFORE UPDATE OR DELETE ON intelligence.indicator_sightings
  FOR EACH ROW EXECUTE FUNCTION intelligence.check_sighting_change();

-- ---------------------------------------------------------------- escalation of alerts
ALTER TABLE intelligence.alerts
  ADD COLUMN escalated_incident_id uuid,
  ADD COLUMN escalated_case_id     uuid,
  ADD CONSTRAINT alerts_escalated_incident FOREIGN KEY (escalated_incident_id, tenant_id) REFERENCES intelligence.incidents(id, tenant_id),
  ADD CONSTRAINT alerts_escalated_case FOREIGN KEY (escalated_case_id, tenant_id) REFERENCES intelligence.cases(id, tenant_id),
  ADD CONSTRAINT alerts_escalation_links CHECK (status IN ('escalated', 'closed', 'dismissed') OR (escalated_incident_id IS NULL AND escalated_case_id IS NULL));

-- As in migration 0020, and: the incident and the case an alert was
-- escalated to are set once, only while it is (or becomes) escalated.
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
     OR NEW.collection_task_id IS DISTINCT FROM OLD.collection_task_id OR NEW.created_at <> OLD.created_at THEN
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
  NEW.triaged_by := actor; NEW.triaged_at := now(); NEW.updated_at := now();
  RETURN NEW;
END
$$;

-- ---------------------------------------------------------------- the worker's rule round
CREATE OR REPLACE FUNCTION intelligence.evaluate_threat_rules(p_observation uuid, p_text text)
RETURNS TABLE (indicator_id uuid, alert_id uuid, rule_code text, new_indicator boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE o record; r record; doc text; words text; v text; k text; m text[]; ind record; n integer; al uuid; created boolean;
BEGIN
  SELECT x.id, x.tenant_id, x.workspace_id, x.collection_task_id, x.credibility, x.summary, t.targets_individuals
    INTO o FROM intelligence.observations x JOIN intelligence.collection_tasks t ON t.id = x.collection_task_id
   WHERE x.id = p_observation;
  IF o.id IS NULL THEN
    RAISE EXCEPTION 'no such observation in this tenant' USING ERRCODE = 'check_violation', HINT = 'intelligence.observation_invalid';
  END IF;
  IF o.targets_individuals OR NOT security.module_enabled_in('threat_detection', o.workspace_id) THEN
    RETURN;
  END IF;
  doc := lower(left(COALESCE(p_text, o.summary, ''), 20000));
  IF doc = '' THEN RETURN; END IF;
  -- Keywords match whole words: the text and each keyword as words separated by single spaces.
  words := ' ' || btrim(regexp_replace(doc, '[^[:alnum:]]+', ' ', 'g')) || ' ';
  FOR r IN SELECT * FROM intelligence.threat_rules tr
            WHERE tr.workspace_id = o.workspace_id AND tr.status = 'active'
              AND (tr.max_credibility IS NULL OR (o.credibility IS NOT NULL AND o.credibility <= tr.max_credibility))
            ORDER BY tr.rule_code LOOP
    v := NULL;
    IF r.match_kind = 'keywords' THEN
      FOREACH k IN ARRAY r.keywords LOOP
        IF strpos(words, ' ' || btrim(regexp_replace(k, '[^[:alnum:]]+', ' ', 'g')) || ' ') > 0 THEN
          v := k; EXIT;
        END IF;
      END LOOP;
    ELSE
      -- A pattern the regular-expression engine gives up on skips the rule; it never stops the item being recorded.
      BEGIN
        m := regexp_match(doc, r.pattern, 'i');
      EXCEPTION WHEN invalid_regular_expression OR program_limit_exceeded THEN
        m := NULL;
      END;
      IF m IS NOT NULL THEN v := m[1]; END IF;
    END IF;
    v := left(btrim(COALESCE(v, '')), 500);
    CONTINUE WHEN v = '';
    SELECT * INTO ind FROM intelligence.threat_indicators ti
     WHERE ti.tenant_id = o.tenant_id AND ti.workspace_id = o.workspace_id AND ti.indicator_type = r.indicator_type AND ti.value = v FOR UPDATE;
    created := ind.id IS NULL;
    IF created THEN
      INSERT INTO intelligence.threat_indicators (tenant_id, workspace_id, indicator_type, value, confidence, origin, rule_id, sightings)
      VALUES (o.tenant_id, o.workspace_id, r.indicator_type, v, r.confidence, 'rule', r.id, 1)
      RETURNING * INTO ind;
    ELSIF ind.status = 'false_positive' THEN
      CONTINUE;
    ELSE
      UPDATE intelligence.threat_indicators ti SET last_seen = now(), sightings = ti.sightings + 1, confidence = GREATEST(ti.confidence, r.confidence),
             status = 'active', status_reason = CASE WHEN ti.status = 'expired' THEN 'Seen again by rule ' || r.rule_code ELSE ti.status_reason END
       WHERE ti.id = ind.id RETURNING * INTO ind;
    END IF;
    INSERT INTO intelligence.indicator_sightings (tenant_id, workspace_id, indicator_id, rule_id, observation_id)
    VALUES (o.tenant_id, o.workspace_id, ind.id, r.id, o.id);
    SELECT count(*) INTO n FROM intelligence.indicator_sightings s
     WHERE s.indicator_id = ind.id AND s.seen_at > now() - make_interval(mins => r.window_minutes);
    al := NULL;
    IF n >= r.min_sightings AND NOT EXISTS (
         SELECT 1 FROM intelligence.alerts a WHERE a.indicator_id = ind.id
            AND (a.status IN ('open', 'acknowledged') OR a.created_at > now() - make_interval(mins => r.window_minutes))) THEN
      INSERT INTO intelligence.alerts (tenant_id, workspace_id, module_code, severity, title, observation_id, indicator_id, generated_by, rule_code,
                                       collection_task_id)
      VALUES (o.tenant_id, o.workspace_id, 'threat_detection', r.severity,
              left(r.rule_code || ': ' || r.name || ' (' || r.indicator_type || ' "' || v || '", ' || n || ' in ' || r.window_minutes || ' min)', 500),
              o.id, ind.id, 'rule', r.rule_code, o.collection_task_id)
      RETURNING id INTO al;
    END IF;
    RETURN QUERY SELECT ind.id, al, r.rule_code, created;
  END LOOP;
END
$$;
REVOKE ALL ON FUNCTION intelligence.evaluate_threat_rules(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION intelligence.evaluate_threat_rules(uuid, text) TO thyron_worker;

-- ---------------------------------------------------------------- isolation and privileges
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['threat_rules', 'indicator_sightings'] LOOP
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
GRANT INSERT (tenant_id, workspace_id, rule_code, name, indicator_type, match_kind, keywords, pattern, max_credibility, min_sightings, window_minutes,
              confidence, severity) ON intelligence.threat_rules TO thyron_app;
GRANT UPDATE (status, retire_reason) ON intelligence.threat_rules TO thyron_app;

REVOKE INSERT, UPDATE, DELETE ON intelligence.threat_indicators FROM thyron_app, thyron_worker;
GRANT INSERT (tenant_id, workspace_id, indicator_type, value, confidence, description) ON intelligence.threat_indicators TO thyron_app;
GRANT UPDATE (status, confidence, description, status_reason) ON intelligence.threat_indicators TO thyron_app;
GRANT UPDATE (escalated_incident_id, escalated_case_id) ON intelligence.alerts TO thyron_app;

RESET ROLE;
