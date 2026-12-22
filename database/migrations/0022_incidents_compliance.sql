-- THYRON database migration 0022: incidents and compliance operations
-- (milestone M9, part 3; specification 19 §7, 22 §4–§5; ADR-0034).
--   * incidents declared by the incident coordinator with the `incident`
--     module, commanded by a member who holds incident authority, changed
--     only by the commander or a coordinator, every change written to the
--     append-only log by the database with its reason; the acknowledgement
--     target set from the severity; SEV1 and SEV2 closed only with a
--     post-incident review date within 5 or 10 business days (I-017);
--   * the audit log read and its chain verified only through functions that
--     check `audit.read`;
--   * compliance cases opened and changed by `compliance.case`, owned by a
--     compliance officer, closed with an outcome and never deleted;
--   * data subject requests logged on a `dsr` case, due within 30 days, in
--     progress only once the subject's identity is verified, extended only
--     with a reason and to at most 90 days, closed with a response or a
--     refusal reason (NFR-PR-03);
--   * legal holds with a checked scope, placed and released with a reason by
--     the compliance officer, never changed otherwise;
--   * retention policies approved by the compliance officer, effective from
--     today or later, never changed: a new policy supersedes.
SET ROLE thyron_owner;

-- ---------------------------------------------------------------- helpers
-- True when the user has an active membership in the tenant, for the whole
-- tenant or in this workspace, with a role granting the permission.
CREATE OR REPLACE FUNCTION security.user_has_permission(p_tenant uuid, p_workspace uuid, p_user uuid, p_permission text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM identity.memberships m JOIN identity.roles r ON r.code = m.role_code
                  WHERE m.tenant_id = p_tenant AND m.user_id = p_user AND m.status = 'active' AND (m.expires_at IS NULL OR m.expires_at > now())
                    AND (m.workspace_id IS NULL OR m.workspace_id = p_workspace)
                    AND (p_permission IS NULL OR p_permission = ANY (r.permissions) OR split_part(p_permission, '.', 1) || '.*' = ANY (r.permissions)))
$$;
REVOKE ALL ON FUNCTION security.user_has_permission(uuid, uuid, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION security.user_has_permission(uuid, uuid, uuid, text) TO thyron_app, thyron_owner;

-- The date n business days (Monday to Friday) after d.
CREATE OR REPLACE FUNCTION security.business_days_after(d date, n integer) RETURNS date
LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE r date := d; k integer := 0;
BEGIN
  WHILE k < n LOOP
    r := r + 1;
    IF extract(isodow FROM r) < 6 THEN k := k + 1; END IF;
  END LOOP;
  RETURN r;
END
$$;
GRANT EXECUTE ON FUNCTION security.business_days_after(date, integer) TO thyron_app, thyron_worker, thyron_owner;

-- The reason the API gives for a change, for the rows that log their changes.
CREATE OR REPLACE FUNCTION security.change_reason() RETURNS text
LANGUAGE sql STABLE AS $$ SELECT NULLIF(btrim(current_setting('thyron.change_reason', true)), '') $$;
GRANT EXECUTE ON FUNCTION security.change_reason() TO thyron_app, thyron_worker, thyron_owner;

-- ---------------------------------------------------------------- incidents
ALTER TABLE intelligence.incidents
  ADD COLUMN declared_by     uuid REFERENCES identity.users(id),
  ADD COLUMN acknowledge_by  timestamptz,
  ADD COLUMN acknowledged_at timestamptz,
  ADD COLUMN closed_at       timestamptz,
  ADD COLUMN closed_by       uuid REFERENCES identity.users(id),
  ADD COLUMN updated_at      timestamptz NOT NULL DEFAULT now(),
  ADD CONSTRAINT incidents_text CHECK (length(incident_number) BETWEEN 1 AND 100 AND length(title) BETWEEN 3 AND 300),
  ADD CONSTRAINT incidents_closed CHECK ((status = 'closed') = (closed_at IS NOT NULL));

DO $$
DECLARE n text;
BEGIN
  SELECT conname INTO n FROM pg_constraint WHERE conrelid = 'intelligence.incident_actions'::regclass AND contype = 'c'
     AND pg_get_constraintdef(oid) LIKE '%severity_changed%';
  EXECUTE format('ALTER TABLE intelligence.incident_actions DROP CONSTRAINT %I', n);
END
$$;
ALTER TABLE intelligence.incident_actions
  ADD CONSTRAINT incident_actions_type CHECK (action_type IN (
    'declared', 'severity_changed', 'assigned', 'status_changed', 'containment', 'communication',
    'escalation', 'decision', 'resolved', 'reopened', 'closed', 'note')),
  ADD CONSTRAINT incident_actions_text CHECK (length(description) BETWEEN 3 AND 4000);

-- Acknowledgement targets by severity (specification 19 §7.1).
CREATE OR REPLACE FUNCTION intelligence.acknowledge_within(p_severity text) RETURNS interval
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE p_severity WHEN 'SEV1' THEN interval '15 minutes' WHEN 'SEV2' THEN interval '1 hour'
                         WHEN 'SEV3' THEN interval '4 hours' ELSE interval '1 day' END
$$;

CREATE OR REPLACE FUNCTION intelligence.check_incident() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid;
  app boolean := current_user = 'thyron_app';
  limit_days integer;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'incidents are closed, never deleted' USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.immutable';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF app THEN
      IF actor IS NULL OR NOT identity.actor_has_permission(NEW.tenant_id, NEW.workspace_id, 'incident.declare') THEN
        RAISE EXCEPTION 'only an incident coordinator declares incidents' USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.not_permitted';
      END IF;
      IF NOT security.module_enabled_in('incident', NEW.workspace_id) THEN
        RAISE EXCEPTION 'the incident module is not licensed for this workspace' USING ERRCODE = 'insufficient_privilege', HINT = 'commercial.module_not_enabled';
      END IF;
      IF NOT security.user_has_permission(NEW.tenant_id, NEW.workspace_id, NEW.commander_id, 'incident.command') THEN
        RAISE EXCEPTION 'the commander must hold incident authority in the workspace' USING ERRCODE = 'check_violation', HINT = 'intelligence.commander_invalid';
      END IF;
      IF NEW.case_id IS NOT NULL AND NOT security.case_access_at_least(NEW.case_id, 'read') THEN
        RAISE EXCEPTION 'an incident is linked only to a case the declarer may read' USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.not_permitted';
      END IF;
    ELSIF NOT security.user_has_permission(NEW.tenant_id, NEW.workspace_id, NEW.commander_id, NULL) THEN
      RAISE EXCEPTION 'the commander must be a member of the workspace' USING ERRCODE = 'check_violation', HINT = 'intelligence.commander_invalid';
    END IF;
    IF NEW.case_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM intelligence.cases c WHERE c.id = NEW.case_id AND c.workspace_id = NEW.workspace_id) THEN
      RAISE EXCEPTION 'the case belongs to another workspace' USING ERRCODE = 'check_violation', HINT = 'intelligence.case_invalid';
    END IF;
    NEW.declared_by := COALESCE(actor, NEW.declared_by, NEW.commander_id);
    NEW.status := 'declared'; NEW.declared_at := now(); NEW.resolved_at := NULL; NEW.review_due := NULL;
    NEW.closed_at := NULL; NEW.closed_by := NULL; NEW.acknowledged_at := NULL;
    NEW.acknowledge_by := NEW.declared_at + intelligence.acknowledge_within(NEW.severity);
    NEW.updated_at := now();
    RETURN NEW;
  END IF;

  IF NEW.tenant_id <> OLD.tenant_id OR NEW.workspace_id <> OLD.workspace_id OR NEW.incident_number <> OLD.incident_number
     OR NEW.category <> OLD.category OR NEW.case_id IS DISTINCT FROM OLD.case_id OR NEW.declared_at <> OLD.declared_at
     OR NEW.declared_by IS DISTINCT FROM OLD.declared_by OR NEW.acknowledge_by IS DISTINCT FROM OLD.acknowledge_by THEN
    RAISE EXCEPTION 'an incident''s number, workspace, category, case and declaration never change' USING ERRCODE = 'check_violation', HINT = 'intelligence.immutable';
  END IF;
  IF OLD.status = 'closed' THEN
    RAISE EXCEPTION 'a closed incident is final' USING ERRCODE = 'check_violation', HINT = 'intelligence.incident_closed';
  END IF;
  IF app THEN
    IF actor IS NULL OR NOT (actor = OLD.commander_id OR identity.actor_has_permission(OLD.tenant_id, OLD.workspace_id, 'incident.manage')) THEN
      RAISE EXCEPTION 'only the commander or an incident coordinator changes an incident' USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.not_permitted';
    END IF;
    IF security.change_reason() IS NULL OR length(security.change_reason()) < 5 THEN
      RAISE EXCEPTION 'every change to an incident gives its reason' USING ERRCODE = 'check_violation', HINT = 'intelligence.reason_required';
    END IF;
  END IF;
  IF NEW.commander_id <> OLD.commander_id AND NOT security.user_has_permission(OLD.tenant_id, OLD.workspace_id, NEW.commander_id, 'incident.command') THEN
    RAISE EXCEPTION 'the commander must hold incident authority in the workspace' USING ERRCODE = 'check_violation', HINT = 'intelligence.commander_invalid';
  END IF;
  IF NEW.status <> OLD.status THEN
    IF NOT ((OLD.status = 'declared' AND NEW.status IN ('responding', 'stabilised', 'resolved'))
            OR (OLD.status = 'responding' AND NEW.status IN ('stabilised', 'resolved'))
            OR (OLD.status = 'stabilised' AND NEW.status IN ('responding', 'resolved'))
            OR (OLD.status = 'resolved' AND NEW.status IN ('responding', 'closed'))) THEN
      RAISE EXCEPTION 'an incident goes from declared to responding, stabilised or resolved, back and forth between responding and stabilised, to resolved, then to closed or back to responding'
        USING ERRCODE = 'check_violation', HINT = 'intelligence.invalid_transition';
    END IF;
    IF OLD.status = 'declared' THEN NEW.acknowledged_at := now(); END IF;
    IF NEW.status = 'resolved' THEN NEW.resolved_at := now(); END IF;
    IF OLD.status = 'resolved' AND NEW.status = 'responding' THEN NEW.resolved_at := NULL; NEW.review_due := NULL; END IF;
  ELSE
    NEW.resolved_at := OLD.resolved_at;
  END IF;
  NEW.acknowledged_at := COALESCE(NEW.acknowledged_at, OLD.acknowledged_at);
  IF NEW.review_due IS DISTINCT FROM OLD.review_due AND NEW.review_due IS NOT NULL THEN
    IF NEW.status NOT IN ('resolved', 'closed') THEN
      RAISE EXCEPTION 'the post-incident review is scheduled once the incident is resolved' USING ERRCODE = 'check_violation', HINT = 'intelligence.review_invalid';
    END IF;
    limit_days := CASE NEW.severity WHEN 'SEV1' THEN 5 WHEN 'SEV2' THEN 10 END;
    IF NEW.review_due < NEW.resolved_at::date
       OR (limit_days IS NOT NULL AND NEW.review_due > security.business_days_after(NEW.resolved_at::date, limit_days)) THEN
      RAISE EXCEPTION 'a SEV1 review is due within 5 business days of resolution, a SEV2 review within 10, and never before it'
        USING ERRCODE = 'check_violation', HINT = 'intelligence.review_invalid';
    END IF;
  END IF;
  IF NEW.status = 'closed' THEN
    IF NEW.severity IN ('SEV1', 'SEV2') AND NEW.review_due IS NULL THEN
      RAISE EXCEPTION 'a SEV1 or SEV2 incident is closed only with a post-incident review date' USING ERRCODE = 'check_violation', HINT = 'intelligence.review_required';
    END IF;
    NEW.closed_at := now(); NEW.closed_by := actor;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER incidents_authority BEFORE INSERT OR UPDATE OR DELETE ON intelligence.incidents
  FOR EACH ROW EXECUTE FUNCTION intelligence.check_incident();

-- The database writes the log of every declaration and change.
CREATE OR REPLACE FUNCTION intelligence.log_incident() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  actor uuid := COALESCE(NULLIF(current_setting('app.actor_id', true), '')::uuid, NEW.declared_by);
  why text := COALESCE(security.change_reason(), 'recorded by the platform');
BEGIN
  PERFORM set_config('thyron.incident_log', 'on', true);
  IF TG_OP = 'INSERT' THEN
    INSERT INTO intelligence.incident_actions (tenant_id, workspace_id, incident_id, action_type, description, actor_id)
    VALUES (NEW.tenant_id, NEW.workspace_id, NEW.id, 'declared',
            COALESCE(CASE WHEN current_user = 'thyron_owner' THEN NULLIF(current_setting('thyron.incident_declaration', true), '') END,
                     'Declared at ' || NEW.severity || ' (' || NEW.category || '): ' || NEW.title || '. Commander ' || NEW.commander_id),
            actor);
  ELSE
    IF NEW.severity <> OLD.severity THEN
      INSERT INTO intelligence.incident_actions (tenant_id, workspace_id, incident_id, action_type, description, actor_id)
      VALUES (NEW.tenant_id, NEW.workspace_id, NEW.id, 'severity_changed', OLD.severity || ' to ' || NEW.severity || ': ' || why, actor);
    END IF;
    IF NEW.commander_id <> OLD.commander_id THEN
      INSERT INTO intelligence.incident_actions (tenant_id, workspace_id, incident_id, action_type, description, actor_id)
      VALUES (NEW.tenant_id, NEW.workspace_id, NEW.id, 'assigned', 'Commander ' || OLD.commander_id || ' to ' || NEW.commander_id || ': ' || why, actor);
    END IF;
    IF NEW.status <> OLD.status THEN
      INSERT INTO intelligence.incident_actions (tenant_id, workspace_id, incident_id, action_type, description, actor_id)
      VALUES (NEW.tenant_id, NEW.workspace_id, NEW.id,
              CASE WHEN NEW.status = 'resolved' THEN 'resolved' WHEN NEW.status = 'closed' THEN 'closed'
                   WHEN OLD.status = 'resolved' THEN 'reopened' ELSE 'status_changed' END,
              OLD.status || ' to ' || NEW.status || ': ' || why
                || CASE WHEN NEW.status = 'closed' AND NEW.review_due IS NOT NULL THEN '. Post-incident review due ' || NEW.review_due ELSE '' END,
              actor);
    END IF;
    IF NEW.title <> OLD.title OR (NEW.review_due IS DISTINCT FROM OLD.review_due AND NEW.status = OLD.status) THEN
      INSERT INTO intelligence.incident_actions (tenant_id, workspace_id, incident_id, action_type, description, actor_id)
      VALUES (NEW.tenant_id, NEW.workspace_id, NEW.id, 'note',
              concat_ws('; ', CASE WHEN NEW.title <> OLD.title THEN 'Title changed to ' || NEW.title END,
                              CASE WHEN NEW.review_due IS DISTINCT FROM OLD.review_due THEN 'Post-incident review due ' || COALESCE(NEW.review_due::text, 'unset') END)
                || ': ' || why, actor);
    END IF;
  END IF;
  PERFORM set_config('thyron.incident_log', 'off', true);
  RETURN NULL;
END
$$;
CREATE TRIGGER incidents_log AFTER INSERT OR UPDATE ON intelligence.incidents
  FOR EACH ROW EXECUTE FUNCTION intelligence.log_incident();

-- People log containment, communication, escalation, decisions and notes;
-- the declaration and the changes are the database's.
CREATE OR REPLACE FUNCTION intelligence.check_incident_action() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid;
  i record;
BEGIN
  SELECT * INTO i FROM intelligence.incidents WHERE id = NEW.incident_id;
  IF i.id IS NULL THEN
    RAISE EXCEPTION 'no such incident' USING ERRCODE = 'check_violation', HINT = 'intelligence.action_invalid';
  END IF;
  NEW.tenant_id := i.tenant_id; NEW.workspace_id := i.workspace_id;
  -- Only the log trigger, inside the incident's own change, writes the platform's entries.
  IF COALESCE(current_setting('thyron.incident_log', true), '') = 'on' AND pg_trigger_depth() > 1 THEN
    NEW.occurred_at := now();
    RETURN NEW;
  END IF;
  IF NEW.action_type NOT IN ('containment', 'communication', 'escalation', 'decision', 'note') THEN
    RAISE EXCEPTION 'the declaration and changes of an incident are logged by the platform' USING ERRCODE = 'check_violation', HINT = 'intelligence.action_invalid';
  END IF;
  IF i.status = 'closed' THEN
    RAISE EXCEPTION 'a closed incident takes no more actions' USING ERRCODE = 'check_violation', HINT = 'intelligence.incident_closed';
  END IF;
  IF current_user = 'thyron_app' THEN
    IF actor IS NULL OR NOT (actor = i.commander_id OR identity.actor_has_permission(i.tenant_id, i.workspace_id, 'incident.respond')) THEN
      RAISE EXCEPTION 'only the commander or an incident coordinator logs actions' USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.not_permitted';
    END IF;
    NEW.actor_id := actor;
  END IF;
  NEW.occurred_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER incident_actions_authority BEFORE INSERT ON intelligence.incident_actions
  FOR EACH ROW EXECUTE FUNCTION intelligence.check_incident_action();

-- The integrity-failure declaration of migration 0021, its first action now
-- written by the log trigger with the hashes.
CREATE OR REPLACE FUNCTION intelligence.declare_integrity_failure(p_evidence uuid, p_observed text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE e record; c record; inc uuid;
BEGIN
  SELECT * INTO e FROM intelligence.evidence_items WHERE id = p_evidence;
  IF e.id IS NULL OR NOT security.case_access_at_least(e.case_id, 'read') THEN
    RAISE EXCEPTION 'no such evidence item' USING ERRCODE = 'check_violation', HINT = 'intelligence.evidence_invalid';
  END IF;
  IF p_observed IS NULL OR p_observed !~ '^[0-9a-f]{64}$' OR p_observed = e.sha256 THEN
    RAISE EXCEPTION 'the observed hash matches: there is no integrity failure' USING ERRCODE = 'check_violation', HINT = 'intelligence.no_integrity_failure';
  END IF;
  SELECT * INTO c FROM intelligence.cases WHERE id = e.case_id;
  PERFORM set_config('thyron.incident_declaration',
    'Custody event refused: observed hash ' || p_observed || ' differs from registered hash ' || e.sha256, true);
  INSERT INTO intelligence.incidents (tenant_id, workspace_id, incident_number, title, severity, category, case_id, commander_id, declared_by)
  VALUES (e.tenant_id, e.workspace_id, 'INT-' || e.evidence_number || '-' || to_char(clock_timestamp(), 'YYYYMMDDHH24MISSUS'),
          'Evidence integrity failure: ' || e.evidence_number, 'SEV2', 'data_breach', e.case_id, c.lead_investigator,
          COALESCE(NULLIF(current_setting('app.actor_id', true), '')::uuid, c.lead_investigator))
  RETURNING id INTO inc;
  PERFORM set_config('thyron.incident_declaration', '', true);
  RETURN inc;
END
$$;
REVOKE ALL ON FUNCTION intelligence.declare_integrity_failure(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION intelligence.declare_integrity_failure(uuid, text) TO thyron_app;

REVOKE INSERT, UPDATE ON intelligence.incidents, intelligence.incident_actions FROM thyron_worker;
REVOKE UPDATE ON intelligence.incidents FROM thyron_app;
GRANT UPDATE (title, severity, status, commander_id, review_due) ON intelligence.incidents TO thyron_app;

-- ---------------------------------------------------------------- audit log
-- The application reads its tenant's audit chain only through these, and
-- only for holders of `audit.read` (the auditor and the compliance officer).
CREATE OR REPLACE FUNCTION compliance.read_audit_events(p_from timestamptz, p_to timestamptz, p_action text, p_object_type text,
  p_object_id uuid, p_actor uuid, p_after_seq bigint, p_limit integer) RETURNS SETOF compliance.audit_events
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE t uuid := security.current_tenant_id();
BEGIN
  IF t IS NULL OR NOT identity.actor_has_permission(t, security.current_workspace_id(), 'audit.read') THEN
    RAISE EXCEPTION 'only an auditor or a compliance officer reads the audit log' USING ERRCODE = 'insufficient_privilege', HINT = 'audit.not_permitted';
  END IF;
  RETURN QUERY SELECT * FROM compliance.audit_events e
   WHERE e.chain_id = t
     AND (p_from IS NULL OR e.occurred_at >= p_from) AND (p_to IS NULL OR e.occurred_at < p_to)
     AND (p_action IS NULL OR e.action = p_action OR (right(p_action, 2) = '.*' AND e.action LIKE left(p_action, -1) || '%'))
     AND (p_object_type IS NULL OR e.object_type = p_object_type) AND (p_object_id IS NULL OR e.object_id = p_object_id)
     AND (p_actor IS NULL OR e.actor_id = p_actor) AND (p_after_seq IS NULL OR e.seq > p_after_seq)
   ORDER BY e.seq LIMIT LEAST(GREATEST(COALESCE(p_limit, 50), 1), 501);
END
$$;
REVOKE ALL ON FUNCTION compliance.read_audit_events(timestamptz, timestamptz, text, text, uuid, uuid, bigint, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION compliance.read_audit_events(timestamptz, timestamptz, text, text, uuid, uuid, bigint, integer) TO thyron_app;

CREATE OR REPLACE FUNCTION compliance.verify_tenant_audit_chain(OUT first_broken_seq bigint, OUT events bigint, OUT last_seq bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE t uuid := security.current_tenant_id();
BEGIN
  IF t IS NULL OR NOT identity.actor_has_permission(t, security.current_workspace_id(), 'audit.read') THEN
    RAISE EXCEPTION 'only an auditor or a compliance officer verifies the audit log' USING ERRCODE = 'insufficient_privilege', HINT = 'audit.not_permitted';
  END IF;
  first_broken_seq := compliance.verify_audit_chain(t);
  SELECT count(*), max(seq) INTO events, last_seq FROM compliance.audit_events WHERE chain_id = t;
END
$$;
REVOKE ALL ON FUNCTION compliance.verify_tenant_audit_chain() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION compliance.verify_tenant_audit_chain() TO thyron_app;

-- ---------------------------------------------------------------- compliance cases
ALTER TABLE compliance.compliance_cases
  ADD COLUMN opened_by  uuid REFERENCES identity.users(id),
  ADD COLUMN closed_by  uuid REFERENCES identity.users(id),
  ADD COLUMN outcome    text CHECK (length(outcome) BETWEEN 5 AND 4000),
  ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now(),
  ADD CONSTRAINT compliance_cases_text CHECK (length(subject_ref) BETWEEN 1 AND 300 AND length(description) BETWEEN 5 AND 4000),
  ADD CONSTRAINT compliance_cases_outcome CHECK (status <> 'closed' OR outcome IS NOT NULL);

CREATE OR REPLACE FUNCTION compliance.check_compliance_case() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid; app boolean := current_user = 'thyron_app';
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'compliance cases are closed, never deleted' USING ERRCODE = 'insufficient_privilege', HINT = 'compliance.immutable';
  END IF;
  IF app AND (actor IS NULL OR NOT identity.actor_has_permission(COALESCE(NEW.tenant_id, OLD.tenant_id), COALESCE(NEW.workspace_id, OLD.workspace_id), 'compliance.case')) THEN
    RAISE EXCEPTION 'only a compliance officer opens and changes compliance cases' USING ERRCODE = 'insufficient_privilege', HINT = 'compliance.not_permitted';
  END IF;
  IF (TG_OP = 'INSERT' OR NEW.owner_id <> OLD.owner_id) AND NOT security.user_has_permission(NEW.tenant_id, NULL, NEW.owner_id, 'compliance.case') THEN
    RAISE EXCEPTION 'a compliance case is owned by a compliance officer of the tenant' USING ERRCODE = 'check_violation', HINT = 'compliance.owner_invalid';
  END IF;
  IF (TG_OP = 'INSERT' OR NEW.due_at IS DISTINCT FROM OLD.due_at) AND NEW.due_at IS NOT NULL AND NEW.due_at <= now() THEN
    RAISE EXCEPTION 'a due date is in the future' USING ERRCODE = 'check_violation', HINT = 'compliance.case_invalid';
  END IF;
  IF TG_OP = 'INSERT' THEN
    NEW.opened_by := COALESCE(actor, NEW.opened_by); NEW.status := 'open'; NEW.opened_at := now();
    NEW.closed_at := NULL; NEW.closed_by := NULL; NEW.outcome := NULL; NEW.updated_at := now();
    RETURN NEW;
  END IF;
  IF NEW.tenant_id <> OLD.tenant_id OR NEW.workspace_id IS DISTINCT FROM OLD.workspace_id OR NEW.case_type <> OLD.case_type
     OR NEW.subject_ref <> OLD.subject_ref OR NEW.opened_at <> OLD.opened_at OR NEW.opened_by IS DISTINCT FROM OLD.opened_by THEN
    RAISE EXCEPTION 'a compliance case''s type, subject and opening never change' USING ERRCODE = 'check_violation', HINT = 'compliance.immutable';
  END IF;
  IF OLD.status = 'closed' THEN
    RAISE EXCEPTION 'a closed compliance case is final' USING ERRCODE = 'check_violation', HINT = 'compliance.case_closed';
  END IF;
  IF NEW.status = 'closed' THEN
    IF NEW.outcome IS NULL THEN
      RAISE EXCEPTION 'a compliance case is closed with its outcome' USING ERRCODE = 'check_violation', HINT = 'compliance.outcome_required';
    END IF;
    IF NEW.case_type = 'dsr' AND EXISTS (SELECT 1 FROM compliance.data_subject_requests d WHERE d.compliance_case_id = NEW.id
                                            AND d.status NOT IN ('completed', 'refused')) THEN
      RAISE EXCEPTION 'a data subject request case is closed once its request is completed or refused' USING ERRCODE = 'check_violation', HINT = 'compliance.dsr_open';
    END IF;
    NEW.closed_at := now(); NEW.closed_by := actor;
  ELSIF NEW.outcome IS DISTINCT FROM OLD.outcome THEN
    RAISE EXCEPTION 'the outcome is recorded when the case is closed' USING ERRCODE = 'check_violation', HINT = 'compliance.case_invalid';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER compliance_cases_authority BEFORE INSERT OR UPDATE OR DELETE ON compliance.compliance_cases
  FOR EACH ROW EXECUTE FUNCTION compliance.check_compliance_case();

-- ---------------------------------------------------------------- data subject requests
DO $$
DECLARE n text;
BEGIN
  SELECT conname INTO n FROM pg_constraint WHERE conrelid = 'compliance.data_subject_requests'::regclass AND contype = 'c'
     AND pg_get_constraintdef(oid) LIKE '%30 days%';
  EXECUTE format('ALTER TABLE compliance.data_subject_requests DROP CONSTRAINT %I', n);
END
$$;
ALTER TABLE compliance.data_subject_requests
  ADD COLUMN verified_by      uuid REFERENCES identity.users(id),
  ADD COLUMN verified_at      timestamptz,
  ADD COLUMN extension_reason text CHECK (length(extension_reason) BETWEEN 5 AND 2000),
  ADD COLUMN refusal_reason   text CHECK (length(refusal_reason) BETWEEN 5 AND 2000),
  ADD COLUMN completed_by     uuid REFERENCES identity.users(id),
  ADD COLUMN updated_at       timestamptz NOT NULL DEFAULT now(),
  -- NFR-PR-03: due within 30 days, or within 90 when formally extended with a reason.
  ADD CONSTRAINT dsr_due CHECK (due_at > received_at AND (due_at <= received_at + interval '30 days'
                                OR (extension_reason IS NOT NULL AND due_at <= received_at + interval '90 days'))),
  ADD CONSTRAINT dsr_verified CHECK (identity_verified = (verified_at IS NOT NULL)),
  ADD CONSTRAINT dsr_closed CHECK ((status IN ('completed', 'refused')) = (completed_at IS NOT NULL)),
  ADD CONSTRAINT dsr_outcome CHECK ((status <> 'completed' OR response_ref IS NOT NULL) AND (status <> 'refused' OR refusal_reason IS NOT NULL));
CREATE UNIQUE INDEX data_subject_requests_one_per_case ON compliance.data_subject_requests (compliance_case_id);

CREATE OR REPLACE FUNCTION compliance.check_dsr() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid; k record;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'data subject requests are completed or refused, never deleted' USING ERRCODE = 'insufficient_privilege', HINT = 'compliance.immutable';
  END IF;
  IF current_user = 'thyron_app' AND (actor IS NULL OR NOT identity.actor_has_permission(COALESCE(NEW.tenant_id, OLD.tenant_id), NULL, 'compliance.dsr')) THEN
    RAISE EXCEPTION 'only a compliance officer handles data subject requests' USING ERRCODE = 'insufficient_privilege', HINT = 'compliance.not_permitted';
  END IF;
  IF TG_OP = 'INSERT' THEN
    SELECT * INTO k FROM compliance.compliance_cases WHERE id = NEW.compliance_case_id AND tenant_id = NEW.tenant_id;
    IF k.id IS NULL OR k.case_type <> 'dsr' OR k.status = 'closed' THEN
      RAISE EXCEPTION 'a data subject request is logged on an open compliance case of type dsr' USING ERRCODE = 'check_violation', HINT = 'compliance.dsr_invalid';
    END IF;
    IF NEW.received_at > now() THEN
      RAISE EXCEPTION 'a request is not received in the future' USING ERRCODE = 'check_violation', HINT = 'compliance.dsr_invalid';
    END IF;
    NEW.due_at := COALESCE(NEW.due_at, NEW.received_at + interval '30 days');
    IF NEW.due_at <= NEW.received_at OR NEW.due_at > NEW.received_at + interval '30 days' THEN
      RAISE EXCEPTION 'a request is due within 30 days of receipt (NFR-PR-03)' USING ERRCODE = 'check_violation', HINT = 'compliance.dsr_invalid';
    END IF;
    NEW.status := 'received'; NEW.identity_verified := false; NEW.verified_by := NULL; NEW.verified_at := NULL;
    NEW.extension_reason := NULL; NEW.refusal_reason := NULL; NEW.response_ref := NULL; NEW.completed_at := NULL; NEW.completed_by := NULL;
    NEW.updated_at := now();
    RETURN NEW;
  END IF;
  IF NEW.tenant_id <> OLD.tenant_id OR NEW.compliance_case_id <> OLD.compliance_case_id OR NEW.request_type <> OLD.request_type
     OR NEW.received_at <> OLD.received_at THEN
    RAISE EXCEPTION 'a request''s case, type and receipt never change' USING ERRCODE = 'check_violation', HINT = 'compliance.immutable';
  END IF;
  IF OLD.status IN ('completed', 'refused') THEN
    RAISE EXCEPTION 'a completed or refused request is final' USING ERRCODE = 'check_violation', HINT = 'compliance.dsr_final';
  END IF;
  IF NEW.identity_verified <> OLD.identity_verified THEN
    IF OLD.identity_verified OR OLD.status NOT IN ('received', 'verifying') THEN
      RAISE EXCEPTION 'identity is verified once, before the request is worked on' USING ERRCODE = 'check_violation', HINT = 'compliance.immutable';
    END IF;
    NEW.verified_by := actor; NEW.verified_at := now();
  ELSE
    NEW.verified_by := OLD.verified_by; NEW.verified_at := OLD.verified_at;
  END IF;
  IF NEW.extension_reason IS DISTINCT FROM OLD.extension_reason AND OLD.extension_reason IS NOT NULL THEN
    RAISE EXCEPTION 'a request is extended once' USING ERRCODE = 'check_violation', HINT = 'compliance.extension_invalid';
  END IF;
  IF NEW.due_at <> OLD.due_at AND NOT (NEW.status = 'extended' AND OLD.status <> 'extended' AND NEW.due_at > OLD.due_at) THEN
    RAISE EXCEPTION 'the due date moves only by a formal extension, and only later' USING ERRCODE = 'check_violation', HINT = 'compliance.extension_invalid';
  END IF;
  IF NEW.status <> OLD.status THEN
    IF NOT ((OLD.status = 'received' AND NEW.status IN ('verifying', 'refused'))
            OR (OLD.status = 'verifying' AND NEW.status IN ('in_progress', 'extended', 'refused'))
            OR (OLD.status = 'in_progress' AND NEW.status IN ('extended', 'completed', 'refused'))
            OR (OLD.status = 'extended' AND NEW.status IN ('in_progress', 'completed', 'refused'))) THEN
      RAISE EXCEPTION 'a request goes from received to verifying, to in progress (or extended), to completed; it may be refused at any step'
        USING ERRCODE = 'check_violation', HINT = 'compliance.invalid_transition';
    END IF;
    IF NEW.status IN ('in_progress', 'completed') AND NOT NEW.identity_verified THEN
      RAISE EXCEPTION 'a request is worked on only once the subject''s identity is verified' USING ERRCODE = 'check_violation', HINT = 'compliance.identity_unverified';
    END IF;
    IF NEW.status = 'extended' AND (NEW.extension_reason IS NULL OR OLD.extension_reason IS NOT NULL OR NEW.due_at <= OLD.due_at
                                    OR NEW.due_at > NEW.received_at + interval '90 days') THEN
      RAISE EXCEPTION 'an extension gives its reason and a later due date, at most 90 days after receipt' USING ERRCODE = 'check_violation', HINT = 'compliance.extension_invalid';
    END IF;
    IF NEW.status = 'completed' AND NEW.response_ref IS NULL THEN
      RAISE EXCEPTION 'a completed request records its response' USING ERRCODE = 'check_violation', HINT = 'compliance.response_required';
    END IF;
    IF NEW.status = 'refused' AND NEW.refusal_reason IS NULL THEN
      RAISE EXCEPTION 'a refusal gives its reason' USING ERRCODE = 'check_violation', HINT = 'compliance.response_required';
    END IF;
    IF NEW.status IN ('completed', 'refused') THEN NEW.completed_at := now(); NEW.completed_by := actor; END IF;
  ELSIF NEW.extension_reason IS DISTINCT FROM OLD.extension_reason OR NEW.refusal_reason IS DISTINCT FROM OLD.refusal_reason THEN
    RAISE EXCEPTION 'an extension or a refusal is recorded with its change of status' USING ERRCODE = 'check_violation', HINT = 'compliance.dsr_invalid';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER data_subject_requests_authority BEFORE INSERT OR UPDATE OR DELETE ON compliance.data_subject_requests
  FOR EACH ROW EXECUTE FUNCTION compliance.check_dsr();

-- ---------------------------------------------------------------- legal holds
ALTER TABLE compliance.legal_holds
  ADD COLUMN release_reason text CHECK (length(release_reason) BETWEEN 5 AND 2000),
  ADD CONSTRAINT legal_holds_reason CHECK (length(reason) BETWEEN 5 AND 2000),
  ADD CONSTRAINT legal_holds_released CHECK ((released_at IS NULL) = (release_reason IS NULL));

-- A hold's scope names what it keeps, in the tenant: observation or evidence
-- ids, a collection task, a case or a workspace (as migrations 0020 and 0021 read it).
CREATE OR REPLACE FUNCTION compliance.hold_scope_valid(p_tenant uuid, p_scope jsonb) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE k text; v jsonb; ids uuid[]; ok boolean := true;
  was_tenant text := current_setting('app.tenant_id', true); was_scope text := current_setting('app.scope', true);
BEGIN
  IF jsonb_typeof(p_scope) <> 'object' OR p_scope = '{}'::jsonb THEN RETURN false; END IF;
  -- Look in the hold's own tenant, across its workspaces, whatever the caller's context.
  PERFORM set_config('app.tenant_id', p_tenant::text, true), set_config('app.scope', 'tenant', true);
  ok := compliance.hold_scope_exists(p_tenant, p_scope);
  PERFORM set_config('app.tenant_id', COALESCE(was_tenant, ''), true), set_config('app.scope', COALESCE(was_scope, ''), true);
  RETURN ok;
END
$$;

CREATE OR REPLACE FUNCTION compliance.hold_scope_exists(p_tenant uuid, p_scope jsonb) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE k text; v jsonb; ids uuid[];
BEGIN
  FOR k, v IN SELECT * FROM jsonb_each(p_scope) LOOP
    IF k IN ('observation_ids', 'evidence_ids') THEN
      IF jsonb_typeof(v) <> 'array' OR jsonb_array_length(v) NOT BETWEEN 1 AND 1000
         OR EXISTS (SELECT 1 FROM jsonb_array_elements(v) x WHERE jsonb_typeof(x) <> 'string'
                      OR x #>> '{}' !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') THEN
        RETURN false;
      END IF;
      ids := ARRAY(SELECT (x #>> '{}')::uuid FROM jsonb_array_elements(v) x);
      IF k = 'observation_ids' AND (SELECT count(*) FROM intelligence.observations o WHERE o.tenant_id = p_tenant AND o.id = ANY (ids))
                                   <> cardinality(ARRAY(SELECT DISTINCT unnest(ids))) THEN RETURN false; END IF;
      IF k = 'evidence_ids' AND (SELECT count(*) FROM intelligence.evidence_items e WHERE e.tenant_id = p_tenant AND e.id = ANY (ids))
                                <> cardinality(ARRAY(SELECT DISTINCT unnest(ids))) THEN RETURN false; END IF;
    ELSIF k IN ('collection_task_id', 'case_id', 'workspace_id') THEN
      IF jsonb_typeof(v) <> 'string' OR v #>> '{}' !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN RETURN false; END IF;
      IF k = 'collection_task_id' AND NOT EXISTS (SELECT 1 FROM intelligence.collection_tasks t WHERE t.tenant_id = p_tenant AND t.id = (v #>> '{}')::uuid) THEN RETURN false; END IF;
      IF k = 'case_id' AND NOT EXISTS (SELECT 1 FROM intelligence.cases c WHERE c.tenant_id = p_tenant AND c.id = (v #>> '{}')::uuid) THEN RETURN false; END IF;
      IF k = 'workspace_id' AND NOT EXISTS (SELECT 1 FROM organisation.workspaces w WHERE w.tenant_id = p_tenant AND w.id = (v #>> '{}')::uuid) THEN RETURN false; END IF;
    ELSE
      RETURN false;
    END IF;
  END LOOP;
  RETURN true;
END
$$;
REVOKE ALL ON FUNCTION compliance.hold_scope_exists(uuid, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION compliance.hold_scope_valid(uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION compliance.hold_scope_valid(uuid, jsonb) TO thyron_app, thyron_owner;

CREATE OR REPLACE FUNCTION compliance.check_legal_hold() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'legal holds are released, never deleted' USING ERRCODE = 'insufficient_privilege', HINT = 'compliance.immutable';
  END IF;
  IF current_user = 'thyron_app' AND (actor IS NULL OR NOT identity.actor_has_permission(COALESCE(NEW.tenant_id, OLD.tenant_id), NULL, 'compliance.hold')) THEN
    RAISE EXCEPTION 'only a compliance officer places and releases legal holds' USING ERRCODE = 'insufficient_privilege', HINT = 'compliance.not_permitted';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NOT compliance.hold_scope_valid(NEW.tenant_id, NEW.scope) THEN
      RAISE EXCEPTION 'a hold''s scope names observation_ids, evidence_ids, a collection_task_id, a case_id or a workspace_id of the tenant'
        USING ERRCODE = 'check_violation', HINT = 'compliance.hold_scope_invalid';
    END IF;
    IF current_user = 'thyron_app' THEN NEW.placed_by := actor; END IF;
    NEW.placed_at := now(); NEW.released_at := NULL; NEW.released_by := NULL; NEW.release_reason := NULL;
    RETURN NEW;
  END IF;
  IF NEW.tenant_id <> OLD.tenant_id OR NEW.scope <> OLD.scope OR NEW.reason <> OLD.reason OR NEW.placed_by <> OLD.placed_by OR NEW.placed_at <> OLD.placed_at THEN
    RAISE EXCEPTION 'a legal hold never changes; it is released' USING ERRCODE = 'check_violation', HINT = 'compliance.immutable';
  END IF;
  IF OLD.released_at IS NOT NULL THEN
    RAISE EXCEPTION 'a released hold is final' USING ERRCODE = 'check_violation', HINT = 'compliance.hold_released';
  END IF;
  IF NEW.released_at IS NULL OR NEW.release_reason IS NULL THEN
    RAISE EXCEPTION 'a hold is released with a reason' USING ERRCODE = 'check_violation', HINT = 'compliance.reason_required';
  END IF;
  NEW.released_at := now(); NEW.released_by := COALESCE(actor, NEW.released_by);
  RETURN NEW;
END
$$;
CREATE TRIGGER legal_holds_authority BEFORE INSERT OR UPDATE OR DELETE ON compliance.legal_holds
  FOR EACH ROW EXECUTE FUNCTION compliance.check_legal_hold();

-- ---------------------------------------------------------------- retention policies
ALTER TABLE compliance.retention_policies
  ADD COLUMN created_at timestamptz NOT NULL DEFAULT now(),
  ADD CONSTRAINT retention_policies_class CHECK (data_class IN (
    'identity_accounts', 'draft_content', 'published_content', 'ai_execution_logs', 'ai_usage', 'editorial_approvals',
    'publishing_records', 'monitoring_events', 'observations', 'intelligence_cases', 'evidence', 'legal_authorisations',
    'audit_events', 'commercial_records')),
  ADD CONSTRAINT retention_policies_text CHECK (length(legal_basis) BETWEEN 3 AND 500 AND retention_days <= 36500);

CREATE OR REPLACE FUNCTION compliance.check_retention_policy() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'a retention policy never changes; a later one supersedes it' USING ERRCODE = 'insufficient_privilege', HINT = 'compliance.immutable';
  END IF;
  IF current_user = 'thyron_app' THEN
    IF actor IS NULL OR NOT identity.actor_has_permission(NEW.tenant_id, NULL, 'compliance.retention') THEN
      RAISE EXCEPTION 'only a compliance officer approves retention policies' USING ERRCODE = 'insufficient_privilege', HINT = 'compliance.not_permitted';
    END IF;
    NEW.approved_by := actor;
  END IF;
  IF NEW.effective_from < current_date THEN
    RAISE EXCEPTION 'a retention policy takes effect today or later, never retroactively' USING ERRCODE = 'check_violation', HINT = 'compliance.retention_invalid';
  END IF;
  NEW.created_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER retention_policies_authority BEFORE INSERT OR UPDATE OR DELETE ON compliance.retention_policies
  FOR EACH ROW EXECUTE FUNCTION compliance.check_retention_policy();

-- ---------------------------------------------------------------- privileges
REVOKE INSERT, UPDATE ON compliance.compliance_cases, compliance.data_subject_requests, compliance.legal_holds, compliance.retention_policies
  FROM thyron_worker;
REVOKE UPDATE ON compliance.compliance_cases, compliance.data_subject_requests, compliance.legal_holds, compliance.retention_policies FROM thyron_app;
GRANT SELECT, INSERT ON compliance.compliance_cases, compliance.data_subject_requests, compliance.legal_holds, compliance.retention_policies TO thyron_app;
GRANT UPDATE (description, status, owner_id, due_at, outcome) ON compliance.compliance_cases TO thyron_app;
GRANT UPDATE (identity_verified, status, response_ref, due_at, extension_reason, refusal_reason) ON compliance.data_subject_requests TO thyron_app;
GRANT UPDATE (released_at, release_reason) ON compliance.legal_holds TO thyron_app;

RESET ROLE;
