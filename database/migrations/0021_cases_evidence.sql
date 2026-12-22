-- THYRON database migration 0021: cases, findings, evidence and custody
-- (milestone M9, part 2; specification 19 §4, §6; ADR-0033).
--   * cases opened by `case.write` with the opener as lead, crime-intelligence
--     cases only under an active authorisation covering `crime_intel`;
--     suspended, reopened, closed and archived by authority, and suspended
--     when their authorisation is revoked or expires;
--   * need-to-know grants given by the lead or a `manage` holder to members
--     of the workspace, never to oneself, revoked with a reason;
--   * access levels enforced: `read` reads, `contribute` writes, `manage`
--     grants and changes the case;
--   * findings written by `finding.write`, released by a second person with
--     case access, withdrawn with a reason, never deleted;
--   * evidence registered by an evidence custodian, its registration a
--     custody event, custody recorded by authority with the actor from the
--     session, disposal refused under a legal hold, nothing after disposal;
--   * an integrity failure declared as an incident;
--   * court exports recorded with their manifest hash, refused when a
--     custody chain is broken;
--   * an AI task type that summarises a collection task's observations.
SET ROLE thyron_owner;

-- ---------------------------------------------------------------- access levels
-- The actor's access to a case: lead, manage, contribute, read, or NULL.
CREATE OR REPLACE FUNCTION security.case_access_level(p_case uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT CASE
    WHEN EXISTS (SELECT 1 FROM intelligence.cases c WHERE c.id = p_case AND c.tenant_id = security.current_tenant_id()
                   AND c.lead_investigator = security.current_actor_id()) THEN 'lead'
    ELSE (SELECT g.access_level FROM intelligence.case_access_grants g
           WHERE g.case_id = p_case AND g.tenant_id = security.current_tenant_id() AND g.user_id = security.current_actor_id()
             AND g.revoked_at IS NULL AND (g.expires_at IS NULL OR g.expires_at > now()) LIMIT 1)
  END
$$;
REVOKE ALL ON FUNCTION security.case_access_level(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION security.case_access_level(uuid) TO thyron_app, thyron_worker, thyron_owner;

CREATE OR REPLACE FUNCTION security.case_access_at_least(p_case uuid, p_level text) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT COALESCE(array_position(ARRAY['read', 'contribute', 'manage', 'lead'], security.case_access_level(p_case))
                  >= array_position(ARRAY['read', 'contribute', 'manage', 'lead'], p_level), false)
$$;
GRANT EXECUTE ON FUNCTION security.case_access_at_least(uuid, text) TO thyron_app, thyron_worker, thyron_owner;

-- ---------------------------------------------------------------- cases
ALTER TABLE intelligence.cases
  ADD COLUMN status_reason text CHECK (length(status_reason) BETWEEN 5 AND 2000),
  ADD COLUMN closed_by     uuid REFERENCES identity.users(id),
  ADD COLUMN created_by    uuid REFERENCES identity.users(id),
  ADD COLUMN updated_at    timestamptz NOT NULL DEFAULT now(),
  ADD CONSTRAINT cases_text CHECK (length(case_number) BETWEEN 1 AND 100 AND length(title) BETWEEN 3 AND 300);

CREATE OR REPLACE FUNCTION intelligence.check_case() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid;
  maint boolean := COALESCE(current_setting('thyron.intel_maintenance', true), '') = 'on';
  a record;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'cases are closed and archived, never deleted' USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.immutable';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF current_user = 'thyron_app' THEN
      IF actor IS NULL OR NOT identity.actor_has_permission(NEW.tenant_id, NEW.workspace_id, 'case.write') THEN
        RAISE EXCEPTION 'only a case investigator opens cases' USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.not_permitted';
      END IF;
      NEW.lead_investigator := actor; NEW.created_by := actor;
      NEW.status := 'open'; NEW.opened_at := now(); NEW.closed_at := NULL; NEW.closed_by := NULL; NEW.status_reason := NULL;
    END IF;
    -- A crime-intelligence case needs crime_intel; any other case one of the intelligence modules.
    IF NOT (security.module_enabled_in('crime_intel', NEW.workspace_id)
            OR (NEW.case_type <> 'crime_intelligence' AND (security.module_enabled_in('psi', NEW.workspace_id)
                OR security.module_enabled_in('threat_detection', NEW.workspace_id) OR security.module_enabled_in('evidence', NEW.workspace_id)))) THEN
      RAISE EXCEPTION 'no module licensed for this workspace covers this case' USING ERRCODE = 'insufficient_privilege', HINT = 'commercial.module_not_enabled';
    END IF;
  ELSE
    IF NEW.tenant_id <> OLD.tenant_id OR NEW.workspace_id <> OLD.workspace_id OR NEW.case_number <> OLD.case_number OR NEW.case_type <> OLD.case_type
       OR NEW.lead_investigator <> OLD.lead_investigator OR NEW.opened_at <> OLD.opened_at OR NEW.created_by IS DISTINCT FROM OLD.created_by THEN
      RAISE EXCEPTION 'a case''s number, type, workspace and lead never change' USING ERRCODE = 'check_violation', HINT = 'intelligence.immutable';
    END IF;
    IF maint THEN
      -- The authorisation was revoked or expired: an open case is suspended.
      IF NOT (OLD.status = 'open' AND NEW.status = 'suspended') THEN
        RAISE EXCEPTION 'maintenance only suspends cases' USING ERRCODE = 'check_violation';
      END IF;
      NEW.updated_at := now();
      RETURN NEW;
    END IF;
    IF current_user = 'thyron_app' AND (actor IS NULL OR NOT security.case_access_at_least(OLD.id, 'manage')) THEN
      RAISE EXCEPTION 'only the lead or a manager of the case changes it' USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.not_permitted';
    END IF;
    IF OLD.status = 'archived' THEN
      RAISE EXCEPTION 'an archived case is final' USING ERRCODE = 'check_violation', HINT = 'intelligence.case_final';
    END IF;
    IF NEW.authorisation_id IS DISTINCT FROM OLD.authorisation_id AND NOT (OLD.status = 'suspended' AND NEW.status = 'open') THEN
      RAISE EXCEPTION 'a case''s authorisation changes only when it is reopened under a new one' USING ERRCODE = 'check_violation', HINT = 'intelligence.immutable';
    END IF;
    IF NEW.status <> OLD.status THEN
      IF NOT ((OLD.status = 'open' AND NEW.status IN ('suspended', 'closed')) OR (OLD.status = 'suspended' AND NEW.status IN ('open', 'closed'))
              OR (OLD.status = 'closed' AND NEW.status = 'archived')) THEN
        RAISE EXCEPTION 'a case goes from open to suspended or closed, from suspended to open or closed, and from closed to archived'
          USING ERRCODE = 'check_violation', HINT = 'intelligence.invalid_transition';
      END IF;
      IF NEW.status IN ('suspended', 'closed') AND (NEW.status_reason IS NULL OR NEW.status_reason IS NOT DISTINCT FROM OLD.status_reason) THEN
        RAISE EXCEPTION 'suspending or closing a case needs a reason' USING ERRCODE = 'check_violation', HINT = 'intelligence.reason_required';
      END IF;
      IF NEW.status = 'closed' THEN NEW.closed_at := now(); NEW.closed_by := actor; END IF;
      IF NEW.status = 'archived' THEN NEW.closed_at := OLD.closed_at; NEW.closed_by := OLD.closed_by; END IF;
      IF NEW.status = 'open' THEN NEW.closed_at := NULL; NEW.closed_by := NULL; END IF;
    ELSE
      NEW.closed_at := OLD.closed_at; NEW.closed_by := OLD.closed_by;
    END IF;
  END IF;
  -- A crime-intelligence case is open only under an active authorisation covering crime_intel in its workspace.
  IF NEW.authorisation_id IS NOT NULL AND NEW.status = 'open' AND (TG_OP = 'INSERT' OR NEW.status <> OLD.status OR NEW.authorisation_id IS DISTINCT FROM OLD.authorisation_id) THEN
    SELECT * INTO a FROM intelligence.legal_authorisations WHERE id = NEW.authorisation_id;
    IF a.id IS NULL OR a.status <> 'active' OR a.workspace_id <> NEW.workspace_id OR current_date > a.valid_until
       OR (NEW.case_type = 'crime_intelligence' AND NOT 'crime_intel' = ANY (a.permitted_modules)) THEN
      RAISE EXCEPTION 'the case needs an active legal authorisation of its workspace covering its work'
        USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.authorisation_required';
    END IF;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER cases_authority BEFORE INSERT OR UPDATE OR DELETE ON intelligence.cases
  FOR EACH ROW EXECUTE FUNCTION intelligence.check_case();

-- Revocation and expiry of an authorisation also suspend the open cases under it.
CREATE OR REPLACE FUNCTION intelligence.follow_authorisation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NEW.status IN ('revoked', 'expired') AND OLD.status = 'active' THEN
    PERFORM set_config('thyron.intel_maintenance', 'on', true);
    UPDATE intelligence.collection_tasks
       SET status = CASE WHEN NEW.status = 'revoked' THEN 'stopped' ELSE 'paused' END,
           stop_reason = CASE WHEN NEW.status = 'revoked' THEN 'Legal authorisation ' || NEW.reference || ' revoked' ELSE 'Legal authorisation ' || NEW.reference || ' expired' END
     WHERE authorisation_id = NEW.id AND tenant_id = NEW.tenant_id AND status IN ('draft', 'active', 'paused');
    UPDATE intelligence.cases SET status = 'suspended', status_reason = 'Legal authorisation ' || NEW.reference || ' ' || NEW.status
     WHERE authorisation_id = NEW.id AND tenant_id = NEW.tenant_id AND status = 'open';
    PERFORM set_config('thyron.intel_maintenance', COALESCE(NULLIF(current_setting('thyron.intel_outer', true), ''), ''), true);
  END IF;
  RETURN NULL;
END
$$;
CREATE POLICY maintenance ON intelligence.cases FOR ALL TO thyron_owner
  USING (security.worker_session() AND current_setting('thyron.intel_maintenance', true) = 'on') WITH CHECK (security.worker_session());

-- ---------------------------------------------------------------- access grants
ALTER TABLE intelligence.case_access_grants
  DROP CONSTRAINT case_access_grants_case_id_user_id_key,
  ADD COLUMN revoked_by    uuid REFERENCES identity.users(id),
  ADD COLUMN revoke_reason text CHECK (length(revoke_reason) BETWEEN 5 AND 2000),
  ADD COLUMN reason        text CHECK (length(reason) BETWEEN 5 AND 2000),
  ADD CONSTRAINT grants_revoked CHECK ((revoked_at IS NULL) = (revoked_by IS NULL) OR revoked_by IS NULL);
CREATE UNIQUE INDEX case_access_grants_current ON intelligence.case_access_grants (case_id, user_id) WHERE revoked_at IS NULL;

CREATE OR REPLACE FUNCTION intelligence.check_grant() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid; c record;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'grants are revoked, never deleted' USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.immutable';
  END IF;
  IF current_user = 'thyron_app' AND (actor IS NULL OR NOT security.case_access_at_least(NEW.case_id, 'manage')) THEN
    RAISE EXCEPTION 'only the lead or a manager of the case grants access' USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.not_permitted';
  END IF;
  IF TG_OP = 'INSERT' THEN
    SELECT * INTO c FROM intelligence.cases WHERE id = NEW.case_id;
    IF current_user = 'thyron_app' THEN
      NEW.granted_by := actor; NEW.granted_at := now(); NEW.revoked_at := NULL; NEW.revoked_by := NULL; NEW.revoke_reason := NULL;
      IF NEW.user_id = actor THEN
        RAISE EXCEPTION 'nobody grants access to themselves' USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.self_grant';
      END IF;
      IF NEW.reason IS NULL THEN
        RAISE EXCEPTION 'a grant states why the person needs to know' USING ERRCODE = 'check_violation', HINT = 'intelligence.reason_required';
      END IF;
    END IF;
    IF c.id IS NULL OR NEW.workspace_id <> c.workspace_id THEN
      RAISE EXCEPTION 'a grant belongs to its case''s workspace' USING ERRCODE = 'check_violation', HINT = 'intelligence.grant_invalid';
    END IF;
    IF c.status IN ('closed', 'archived') AND current_user = 'thyron_app' THEN
      RAISE EXCEPTION 'a closed case takes no new grants' USING ERRCODE = 'check_violation', HINT = 'intelligence.case_final';
    END IF;
    IF NEW.user_id = c.lead_investigator THEN
      RAISE EXCEPTION 'the lead needs no grant' USING ERRCODE = 'check_violation', HINT = 'intelligence.grant_invalid';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM identity.memberships m WHERE m.tenant_id = NEW.tenant_id AND m.user_id = NEW.user_id AND m.status = 'active'
                     AND (m.expires_at IS NULL OR m.expires_at > now()) AND (m.workspace_id IS NULL OR m.workspace_id = NEW.workspace_id)) THEN
      RAISE EXCEPTION 'access is granted only to a member of the case''s workspace' USING ERRCODE = 'check_violation', HINT = 'intelligence.grant_invalid';
    END IF;
    IF NEW.expires_at IS NOT NULL AND NEW.expires_at <= now() THEN
      RAISE EXCEPTION 'a grant expires in the future' USING ERRCODE = 'check_violation', HINT = 'intelligence.grant_invalid';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.tenant_id <> OLD.tenant_id OR NEW.workspace_id <> OLD.workspace_id OR NEW.case_id <> OLD.case_id OR NEW.user_id <> OLD.user_id
     OR NEW.access_level <> OLD.access_level OR NEW.granted_by <> OLD.granted_by OR NEW.granted_at <> OLD.granted_at
     OR NEW.expires_at IS DISTINCT FROM OLD.expires_at OR NEW.reason IS DISTINCT FROM OLD.reason THEN
    RAISE EXCEPTION 'a grant never changes; revoke it and grant again' USING ERRCODE = 'check_violation', HINT = 'intelligence.immutable';
  END IF;
  IF OLD.revoked_at IS NOT NULL THEN
    RAISE EXCEPTION 'a revoked grant is final' USING ERRCODE = 'check_violation', HINT = 'intelligence.grant_revoked';
  END IF;
  IF NEW.revoked_at IS NULL OR NEW.revoke_reason IS NULL THEN
    RAISE EXCEPTION 'a grant is only revoked, with a reason' USING ERRCODE = 'check_violation', HINT = 'intelligence.reason_required';
  END IF;
  NEW.revoked_at := now(); NEW.revoked_by := COALESCE(actor, NEW.revoked_by);
  RETURN NEW;
END
$$;
CREATE TRIGGER case_access_grants_authority BEFORE INSERT OR UPDATE OR DELETE ON intelligence.case_access_grants
  FOR EACH ROW EXECUTE FUNCTION intelligence.check_grant();
-- Grants are seen only by those with access to the case, and by the grantee.
CREATE POLICY case_need_to_know ON intelligence.case_access_grants AS RESTRICTIVE FOR ALL TO thyron_app, thyron_worker
  USING (user_id = security.current_actor_id() OR security.case_access_level(case_id) IS NOT NULL)
  WITH CHECK (security.case_access_level(case_id) IS NOT NULL);

-- ---------------------------------------------------------------- findings
ALTER TABLE intelligence.findings
  ADD COLUMN submitted_at    timestamptz,
  ADD COLUMN withdrawn_by    uuid REFERENCES identity.users(id),
  ADD COLUMN withdrawn_at    timestamptz,
  ADD COLUMN withdraw_reason text CHECK (length(withdraw_reason) BETWEEN 5 AND 2000),
  ADD COLUMN ai_task_id      uuid,
  ADD COLUMN updated_at      timestamptz NOT NULL DEFAULT now(),
  ADD CONSTRAINT findings_statement CHECK (length(statement) BETWEEN 5 AND 10000),
  ADD CONSTRAINT findings_withdrawn CHECK ((status = 'withdrawn') = (withdrawn_at IS NOT NULL));

CREATE OR REPLACE FUNCTION intelligence.check_finding() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid; c record;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'findings are withdrawn, never deleted' USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.immutable';
  END IF;
  SELECT * INTO c FROM intelligence.cases WHERE id = NEW.case_id;
  IF TG_OP = 'INSERT' THEN
    IF current_user = 'thyron_app' THEN
      IF actor IS NULL OR NOT identity.actor_has_permission(NEW.tenant_id, NEW.workspace_id, 'finding.write')
         OR NOT security.case_access_at_least(NEW.case_id, 'contribute') THEN
        RAISE EXCEPTION 'only a case investigator who contributes to the case writes findings'
          USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.not_permitted';
      END IF;
      NEW.created_by := actor; NEW.created_at := now();
      IF NEW.status NOT IN ('draft', 'pending_review') THEN
        RAISE EXCEPTION 'a finding starts as a draft or pending review' USING ERRCODE = 'check_violation', HINT = 'intelligence.invalid_transition';
      END IF;
      NEW.reviewed_by := NULL; NEW.reviewed_at := NULL; NEW.withdrawn_by := NULL; NEW.withdrawn_at := NULL; NEW.withdraw_reason := NULL;
    END IF;
    IF c.id IS NULL OR c.workspace_id <> NEW.workspace_id OR c.status <> 'open' THEN
      RAISE EXCEPTION 'findings are written in an open case of their workspace' USING ERRCODE = 'check_violation', HINT = 'intelligence.case_not_open';
    END IF;
    IF NEW.ai_task_id IS NOT NULL THEN NEW.ai_assisted := true; END IF;
    NEW.submitted_at := CASE WHEN NEW.status = 'pending_review' THEN now() END;
    NEW.updated_at := now();
    RETURN NEW;
  END IF;
  IF NEW.tenant_id <> OLD.tenant_id OR NEW.workspace_id <> OLD.workspace_id OR NEW.case_id <> OLD.case_id OR NEW.created_by <> OLD.created_by
     OR NEW.created_at <> OLD.created_at OR NEW.ai_assisted <> OLD.ai_assisted OR NEW.ai_task_id IS DISTINCT FROM OLD.ai_task_id THEN
    RAISE EXCEPTION 'a finding''s case, author and AI assistance never change' USING ERRCODE = 'check_violation', HINT = 'intelligence.immutable';
  END IF;
  IF (NEW.statement <> OLD.statement OR NEW.confidence <> OLD.confidence OR NEW.consequential <> OLD.consequential) AND OLD.status <> 'draft' THEN
    RAISE EXCEPTION 'a finding is edited only as a draft' USING ERRCODE = 'check_violation', HINT = 'intelligence.immutable';
  END IF;
  IF current_user = 'thyron_app' THEN
    IF actor IS NULL OR NOT security.case_access_at_least(OLD.case_id, 'contribute') THEN
      RAISE EXCEPTION 'only a contributor to the case acts on its findings' USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.not_permitted';
    END IF;
    IF NEW.status = OLD.status AND OLD.status = 'draft' AND actor <> OLD.created_by THEN
      RAISE EXCEPTION 'only the author edits a draft finding' USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.not_permitted';
    END IF;
  END IF;
  IF NEW.status <> OLD.status THEN
    IF OLD.status = 'draft' AND NEW.status = 'pending_review' THEN
      IF current_user = 'thyron_app' AND actor <> OLD.created_by THEN
        RAISE EXCEPTION 'the author submits a draft finding' USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.not_permitted';
      END IF;
      NEW.submitted_at := now();
    ELSIF OLD.status = 'pending_review' AND NEW.status = 'released' THEN
      IF current_user = 'thyron_app' THEN
        IF OLD.consequential AND actor = OLD.created_by THEN
          RAISE EXCEPTION 'the author of a consequential finding cannot release it' USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.same_person';
        END IF;
        NEW.reviewed_by := actor; NEW.reviewed_at := now();
      END IF;
      IF c.status <> 'open' THEN
        RAISE EXCEPTION 'findings are released only in an open case' USING ERRCODE = 'check_violation', HINT = 'intelligence.case_not_open';
      END IF;
    ELSIF NEW.status = 'withdrawn' AND OLD.status IN ('draft', 'pending_review', 'released') THEN
      IF NEW.withdraw_reason IS NULL THEN
        RAISE EXCEPTION 'withdrawing a finding needs a reason' USING ERRCODE = 'check_violation', HINT = 'intelligence.reason_required';
      END IF;
      NEW.withdrawn_by := actor; NEW.withdrawn_at := now();
    ELSE
      RAISE EXCEPTION 'a finding goes from draft to pending review, from pending review to released, and to withdrawn'
        USING ERRCODE = 'check_violation', HINT = 'intelligence.invalid_transition';
    END IF;
  ELSIF NEW.reviewed_by IS DISTINCT FROM OLD.reviewed_by OR NEW.reviewed_at IS DISTINCT FROM OLD.reviewed_at
        OR NEW.withdraw_reason IS DISTINCT FROM OLD.withdraw_reason THEN
    RAISE EXCEPTION 'review and withdrawal are recorded only with their transition' USING ERRCODE = 'check_violation', HINT = 'intelligence.immutable';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER findings_authority BEFORE INSERT OR UPDATE OR DELETE ON intelligence.findings
  FOR EACH ROW EXECUTE FUNCTION intelligence.check_finding();

-- ---------------------------------------------------------------- evidence
ALTER TABLE intelligence.evidence_items
  ADD COLUMN registered_by uuid REFERENCES identity.users(id),
  ADD CONSTRAINT evidence_text CHECK (length(evidence_number) BETWEEN 1 AND 100 AND length(description) BETWEEN 3 AND 2000
    AND length(storage_ref) BETWEEN 1 AND 1000 AND length(acquisition_method) BETWEEN 3 AND 300);

CREATE OR REPLACE FUNCTION intelligence.check_evidence() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid; c record;
BEGIN
  SELECT * INTO c FROM intelligence.cases WHERE id = NEW.case_id;
  IF current_user = 'thyron_app' THEN
    IF actor IS NULL OR NOT identity.actor_has_permission(NEW.tenant_id, NEW.workspace_id, 'evidence.register')
       OR NOT security.case_access_at_least(NEW.case_id, 'contribute') THEN
      RAISE EXCEPTION 'only an evidence custodian who contributes to the case registers evidence'
        USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.not_permitted';
    END IF;
    NEW.registered_by := actor; NEW.created_at := now();
    IF NEW.acquired_at > now() + interval '5 minutes' THEN
      RAISE EXCEPTION 'evidence cannot be acquired in the future' USING ERRCODE = 'check_violation', HINT = 'intelligence.evidence_invalid';
    END IF;
  END IF;
  IF NOT security.module_enabled_in('evidence', NEW.workspace_id) THEN
    RAISE EXCEPTION 'the evidence module is not licensed for this workspace' USING ERRCODE = 'insufficient_privilege', HINT = 'commercial.module_not_enabled';
  END IF;
  IF c.id IS NULL OR c.workspace_id <> NEW.workspace_id OR c.status NOT IN ('open', 'suspended') THEN
    RAISE EXCEPTION 'evidence is registered to an open or suspended case of its workspace' USING ERRCODE = 'check_violation', HINT = 'intelligence.case_not_open';
  END IF;
  IF NEW.observation_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM intelligence.observations o WHERE o.id = NEW.observation_id AND o.workspace_id = NEW.workspace_id) THEN
    RAISE EXCEPTION 'the observation belongs to another workspace' USING ERRCODE = 'check_violation', HINT = 'intelligence.evidence_invalid';
  END IF;
  IF NEW.source_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM intelligence.sources s WHERE s.id = NEW.source_id AND s.workspace_id = NEW.workspace_id) THEN
    RAISE EXCEPTION 'the source belongs to another workspace' USING ERRCODE = 'check_violation', HINT = 'intelligence.evidence_invalid';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER evidence_items_authority BEFORE INSERT ON intelligence.evidence_items
  FOR EACH ROW EXECUTE FUNCTION intelligence.check_evidence();

-- Registration is the item's first custody event.
CREATE OR REPLACE FUNCTION intelligence.record_registration() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('thyron.evidence_registration', NEW.id::text, true);
  INSERT INTO intelligence.custody_events (tenant_id, workspace_id, evidence_id, action, actor_id, observed_sha256, reason, seq, prev_hash, row_hash)
  VALUES (NEW.tenant_id, NEW.workspace_id, NEW.id, 'registered', COALESCE(NEW.registered_by, NEW.acquired_by), NEW.sha256,
          'Registered as ' || NEW.evidence_number || ' (' || NEW.acquisition_method || ')', 0, '', '');
  PERFORM set_config('thyron.evidence_registration', '', true);
  RETURN NULL;
END
$$;
CREATE TRIGGER evidence_items_registration AFTER INSERT ON intelligence.evidence_items
  FOR EACH ROW EXECUTE FUNCTION intelligence.record_registration();

ALTER TABLE intelligence.custody_events
  ADD CONSTRAINT custody_reason CHECK (length(reason) BETWEEN 1 AND 2000);

-- Who records which custody action. The custodian (custody.write) records
-- any; anyone with access to the case records their own access and
-- analysis. The actor is always the session's. Disposal waits for no legal
-- hold; after disposal nothing more happens, and a sealed item is only
-- accessed, exported, returned or disposed.
CREATE OR REPLACE FUNCTION intelligence.check_custody() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid; e record; last_action text; sealed boolean;
BEGIN
  SELECT * INTO e FROM intelligence.evidence_items WHERE id = NEW.evidence_id;
  IF e.id IS NULL THEN RAISE EXCEPTION 'no such evidence item' USING ERRCODE = 'check_violation', HINT = 'intelligence.evidence_invalid'; END IF;
  NEW.tenant_id := e.tenant_id; NEW.workspace_id := e.workspace_id;
  IF COALESCE(current_setting('thyron.evidence_registration', true), '') = NEW.evidence_id::text THEN
    RETURN NEW;
  END IF;
  IF NEW.action = 'registered' THEN
    RAISE EXCEPTION 'registration is recorded when the item is registered' USING ERRCODE = 'check_violation', HINT = 'intelligence.custody_invalid';
  END IF;
  IF current_user = 'thyron_app' THEN
    IF actor IS NULL OR NOT security.case_access_at_least(e.case_id, CASE WHEN NEW.action IN ('accessed', 'analysed') THEN 'read' ELSE 'contribute' END)
       OR (NEW.action NOT IN ('accessed', 'analysed') AND NOT identity.actor_has_permission(e.tenant_id, e.workspace_id, 'custody.write')) THEN
      RAISE EXCEPTION 'only the evidence custodian records this custody action' USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.not_permitted';
    END IF;
    NEW.actor_id := actor;
  END IF;
  SELECT action INTO last_action FROM intelligence.custody_events WHERE evidence_id = NEW.evidence_id ORDER BY seq DESC LIMIT 1;
  sealed := EXISTS (SELECT 1 FROM intelligence.custody_events WHERE evidence_id = NEW.evidence_id AND action = 'sealed');
  IF last_action = 'disposed' THEN
    RAISE EXCEPTION 'a disposed item has no further custody' USING ERRCODE = 'check_violation', HINT = 'intelligence.evidence_disposed';
  END IF;
  IF sealed AND NEW.action NOT IN ('accessed', 'exported', 'returned', 'disposed') THEN
    RAISE EXCEPTION 'a sealed item is only accessed, exported, returned or disposed' USING ERRCODE = 'check_violation', HINT = 'intelligence.evidence_sealed';
  END IF;
  IF NEW.action = 'transferred' AND (NEW.to_custodian IS NULL OR NOT EXISTS (
       SELECT 1 FROM identity.memberships m WHERE m.tenant_id = e.tenant_id AND m.user_id = NEW.to_custodian AND m.status = 'active'
          AND (m.workspace_id IS NULL OR m.workspace_id = e.workspace_id))) THEN
    RAISE EXCEPTION 'a transfer names a receiving custodian of the workspace' USING ERRCODE = 'check_violation', HINT = 'intelligence.custody_invalid';
  END IF;
  IF NEW.action = 'disposed' AND EXISTS (SELECT 1 FROM compliance.legal_holds h WHERE h.tenant_id = e.tenant_id AND h.released_at IS NULL
       AND (h.scope->'evidence_ids' ? e.id::text OR h.scope->>'case_id' = e.case_id::text OR h.scope->>'workspace_id' = e.workspace_id::text)) THEN
    RAISE EXCEPTION 'the item is under a legal hold' USING ERRCODE = 'check_violation', HINT = 'intelligence.legal_hold';
  END IF;
  NEW.occurred_at := now();
  RETURN NEW;
END
$$;
-- Named to run before custody_events_chain (0006), which numbers and hashes the row.
CREATE TRIGGER custody_events_authority BEFORE INSERT ON intelligence.custody_events
  FOR EACH ROW EXECUTE FUNCTION intelligence.check_custody();
GRANT SELECT ON compliance.legal_holds TO thyron_app;

-- An integrity failure (a custody event refused because the observed hash
-- differs) is declared as a SEV2 incident commanded by the case lead
-- (specification 19 §6 step 4; I-010). Called in its own transaction after
-- the refusal; it checks that the hash really differs.
CREATE OR REPLACE FUNCTION intelligence.declare_integrity_failure(p_evidence uuid, p_observed text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE e record; c record; inc uuid; actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid;
BEGIN
  SELECT * INTO e FROM intelligence.evidence_items WHERE id = p_evidence;
  IF e.id IS NULL OR NOT security.case_access_at_least(e.case_id, 'read') THEN
    RAISE EXCEPTION 'no such evidence item' USING ERRCODE = 'check_violation', HINT = 'intelligence.evidence_invalid';
  END IF;
  IF p_observed IS NULL OR p_observed !~ '^[0-9a-f]{64}$' OR p_observed = e.sha256 THEN
    RAISE EXCEPTION 'the observed hash matches: there is no integrity failure' USING ERRCODE = 'check_violation', HINT = 'intelligence.no_integrity_failure';
  END IF;
  SELECT * INTO c FROM intelligence.cases WHERE id = e.case_id;
  INSERT INTO intelligence.incidents (tenant_id, workspace_id, incident_number, title, severity, category, case_id, commander_id)
  VALUES (e.tenant_id, e.workspace_id, 'INT-' || e.evidence_number || '-' || to_char(clock_timestamp(), 'YYYYMMDDHH24MISSUS'),
          'Evidence integrity failure: ' || e.evidence_number, 'SEV2', 'data_breach', e.case_id, c.lead_investigator)
  RETURNING id INTO inc;
  INSERT INTO intelligence.incident_actions (tenant_id, workspace_id, incident_id, action_type, description, actor_id)
  VALUES (e.tenant_id, e.workspace_id, inc, 'declared',
          'Custody event refused: observed hash ' || p_observed || ' differs from registered hash ' || e.sha256, COALESCE(actor, c.lead_investigator));
  RETURN inc;
END
$$;
REVOKE ALL ON FUNCTION intelligence.declare_integrity_failure(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION intelligence.declare_integrity_failure(uuid, text) TO thyron_app;

-- ---------------------------------------------------------------- court exports
-- One row per disclosure package (I-016): its manifest hash and the
-- package. Each item's chain must verify, and each item gets an `exported`
-- custody event in the same transaction, before the package is built.
CREATE TABLE intelligence.case_exports (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL,
    workspace_id    uuid NOT NULL,
    case_id         uuid NOT NULL,
    purpose         text NOT NULL CHECK (length(purpose) BETWEEN 5 AND 2000),
    manifest_sha256 char(64) NOT NULL CHECK (manifest_sha256 ~ '^[0-9a-f]{64}$'),
    item_count      integer NOT NULL CHECK (item_count >= 0),
    bundle          jsonb NOT NULL,
    exported_by     uuid NOT NULL REFERENCES identity.users(id),
    created_at      timestamptz NOT NULL DEFAULT now(),
    UNIQUE (id, tenant_id),
    FOREIGN KEY (case_id, tenant_id) REFERENCES intelligence.cases(id, tenant_id)
);
ALTER TABLE intelligence.case_exports ENABLE ROW LEVEL SECURITY;
ALTER TABLE intelligence.case_exports FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON intelligence.case_exports TO thyron_app, thyron_worker, thyron_owner
  USING (tenant_id = security.current_tenant_id() AND (security.tenant_scope() OR workspace_id = security.current_workspace_id()))
  WITH CHECK (tenant_id = security.current_tenant_id() AND (security.tenant_scope() OR workspace_id = security.current_workspace_id()));
CREATE POLICY case_need_to_know ON intelligence.case_exports AS RESTRICTIVE FOR ALL TO thyron_app, thyron_worker
  USING (security.has_case_access(case_id)) WITH CHECK (security.has_case_access(case_id));
CREATE TRIGGER case_exports_append_only BEFORE UPDATE OR DELETE ON intelligence.case_exports
  FOR EACH ROW EXECUTE FUNCTION security.forbid_change();

CREATE OR REPLACE FUNCTION intelligence.check_export() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid; c record; broken record;
BEGIN
  SELECT * INTO c FROM intelligence.cases WHERE id = NEW.case_id;
  IF current_user = 'thyron_app' THEN
    IF actor IS NULL OR NOT identity.actor_has_permission(NEW.tenant_id, NEW.workspace_id, 'evidence.export')
       OR NOT security.case_access_at_least(NEW.case_id, 'contribute') THEN
      RAISE EXCEPTION 'only an evidence custodian who contributes to the case exports it' USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.not_permitted';
    END IF;
    NEW.exported_by := actor; NEW.created_at := now();
  END IF;
  IF c.id IS NULL OR c.workspace_id <> NEW.workspace_id OR c.status = 'archived' THEN
    RAISE EXCEPTION 'an archived case is not exported' USING ERRCODE = 'check_violation', HINT = 'intelligence.case_final';
  END IF;
  SELECT e.evidence_number INTO broken FROM intelligence.evidence_items e
   WHERE e.case_id = NEW.case_id AND intelligence.verify_custody_chain(e.id) IS NOT NULL LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'the custody chain of % does not verify', broken.evidence_number USING ERRCODE = 'check_violation', HINT = 'intelligence.custody_broken';
  END IF;
  IF NEW.item_count <> (SELECT count(*) FROM intelligence.evidence_items e WHERE e.case_id = NEW.case_id) THEN
    RAISE EXCEPTION 'the package holds every evidence item of the case' USING ERRCODE = 'check_violation', HINT = 'intelligence.export_incomplete';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER case_exports_authority BEFORE INSERT ON intelligence.case_exports
  FOR EACH ROW EXECUTE FUNCTION intelligence.check_export();
GRANT SELECT, INSERT ON intelligence.case_exports TO thyron_app;

-- ---------------------------------------------------------------- privileges
REVOKE UPDATE ON intelligence.cases, intelligence.case_access_grants, intelligence.findings FROM thyron_app, thyron_worker;
REVOKE INSERT ON intelligence.cases, intelligence.case_access_grants, intelligence.findings, intelligence.evidence_items,
  intelligence.custody_events FROM thyron_worker;
GRANT UPDATE (title, classification, status, status_reason, authorisation_id) ON intelligence.cases TO thyron_app;
GRANT UPDATE (revoked_at, revoke_reason) ON intelligence.case_access_grants TO thyron_app;
GRANT UPDATE (statement, confidence, consequential, status, withdraw_reason) ON intelligence.findings TO thyron_app;

-- ---------------------------------------------------------------- AI summaries of observations
ALTER TABLE global.ai_task_types DROP CONSTRAINT ai_task_types_output_kind_check;
ALTER TABLE global.ai_task_types ADD CONSTRAINT ai_task_types_output_kind_check
  CHECK (output_kind IN ('draft', 'verification', 'review', 'research', 'plan', 'summary'));
INSERT INTO global.ai_task_types (code, name, agent_code, module_code, output_kind, primary_tool, requester_roles, requires_asset, requires_review, max_tokens)
VALUES ('observation_summary', 'Summarise a collection task''s observations', 'monitoring', 'psi', 'summary', NULL,
        '{analyst,case_investigator}', false, true, 60000);

-- The task names a topic-level collection task of its workspace. Material
-- about named individuals is not sent to an AI provider for summary.
CREATE OR REPLACE FUNCTION ai.check_summary_input() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE t record;
BEGIN
  IF NEW.task_type <> 'observation_summary' THEN RETURN NEW; END IF;
  IF NOT (NEW.input ? 'collection_task_id') OR (NEW.input->>'collection_task_id') !~ '^[0-9a-f-]{36}$' THEN
    RAISE EXCEPTION 'an observation summary names its collection task' USING ERRCODE = 'check_violation', HINT = 'ai.input_invalid';
  END IF;
  SELECT * INTO t FROM intelligence.collection_tasks WHERE id = (NEW.input->>'collection_task_id')::uuid;
  IF t.id IS NULL OR t.workspace_id <> NEW.workspace_id THEN
    RAISE EXCEPTION 'the collection task belongs to another workspace' USING ERRCODE = 'check_violation', HINT = 'ai.input_invalid';
  END IF;
  IF t.targets_individuals THEN
    RAISE EXCEPTION 'observations about named individuals are not summarised by AI' USING ERRCODE = 'check_violation', HINT = 'ai.individuals_excluded';
  END IF;
  RETURN NEW;
END
$$;
-- Named to run before tasks_rules (0017), so the input is checked first.
CREATE TRIGGER tasks_input_summary BEFORE INSERT ON ai.tasks
  FOR EACH ROW EXECUTE FUNCTION ai.check_summary_input();

RESET ROLE;
