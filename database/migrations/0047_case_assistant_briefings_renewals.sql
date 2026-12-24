-- THYRON database migration 0047: the case assistant, briefing notes and
-- the renewal of legal authorisations (milestone M21, workstream B; review
-- items 144, 145, 147, 150; specification 19 §4, §11; specification 03 §6).
--
--   * "Ask the case": AI tasks about one case (a question, a summary, a
--     briefing draft). The task names its case; the requester must have
--     access to it, and the task itself is case material: it is visible only
--     to people with access to the case (need-to-know on ai.tasks). The
--     runner reads the case's records as the requester, so retrieval is
--     bounded by row-level security. Answers are suggestions: they go through
--     the AI review, and only an analyst's acceptance (a note or a finding
--     that names the task) puts them into the case.
--   * Cases under an authorisation that permits collection on individuals
--     are not sent to an AI provider, as with observation summaries
--     (migration 0021, ai.individuals_excluded).
--   * Briefing notes: drafted from released findings of the case, then
--     submitted as a content item of type `report` through the existing
--     editorial approval; it is used outside the case only once approved.
--   * Renewals: a renewal is a new authorisation that names the one it
--     renews (one open renewal at a time); expiry reminders stop once an
--     active renewal covers the end date.
SET ROLE thyron_owner;

-- ---------------------------------------------------------------- AI tasks about a case
INSERT INTO global.ai_task_types (code, name, agent_code, module_code, output_kind, primary_tool, requester_roles, requires_asset, requires_review, max_tokens) VALUES
  ('case_question', 'Answer a question from a case''s records, citing them', 'research', 'evidence', 'summary', NULL,
   '{case_investigator,analyst,evidence_custodian}', false, true, 60000),
  ('case_summary',  'Summarise a case''s records, citing them',             'research', 'evidence', 'summary', NULL,
   '{case_investigator,analyst,evidence_custodian}', false, true, 60000),
  ('briefing_note', 'Draft a briefing note from released findings',       'content',  'evidence', 'summary', NULL,
   '{case_investigator,analyst}', false, true, 60000);

ALTER TABLE ai.tasks ADD COLUMN case_id uuid,
  ADD CONSTRAINT tasks_case_fk FOREIGN KEY (case_id, tenant_id) REFERENCES intelligence.cases(id, tenant_id);
CREATE INDEX tasks_case ON ai.tasks (case_id, created_at) WHERE case_id IS NOT NULL;
-- Need-to-know: a task about a case is seen only by people with access to the case.
CREATE POLICY case_need_to_know ON ai.tasks AS RESTRICTIVE FOR ALL TO thyron_app, thyron_worker
  USING (case_id IS NULL OR security.has_case_access(case_id)) WITH CHECK (case_id IS NULL OR security.has_case_access(case_id));

CREATE OR REPLACE FUNCTION ai.is_case_task(p_type text) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT p_type IN ('case_question', 'case_summary', 'briefing_note')
$$;

CREATE OR REPLACE FUNCTION ai.check_case_input() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE c record; ids jsonb; n integer;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.case_id IS DISTINCT FROM OLD.case_id THEN
      RAISE EXCEPTION 'a task''s case never changes' USING ERRCODE = 'check_violation', HINT = 'ai.immutable';
    END IF;
    RETURN NEW;
  END IF;
  IF NOT ai.is_case_task(NEW.task_type) THEN
    IF NEW.case_id IS NOT NULL OR NEW.input ? 'case_id' THEN
      RAISE EXCEPTION 'only case tasks name a case' USING ERRCODE = 'check_violation', HINT = 'ai.input_invalid';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.input->>'case_id') IS NULL OR (NEW.input->>'case_id') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RAISE EXCEPTION 'a case task names its case' USING ERRCODE = 'check_violation', HINT = 'ai.input_invalid';
  END IF;
  NEW.case_id := (NEW.input->>'case_id')::uuid;
  SELECT x.*, a.permits_individuals INTO c FROM intelligence.cases x LEFT JOIN intelligence.legal_authorisations a ON a.id = x.authorisation_id
   WHERE x.id = NEW.case_id;
  -- The case is visible to the requester (row-level security) or it does not exist for them.
  IF c.id IS NULL OR c.workspace_id <> NEW.workspace_id OR NOT security.has_case_access(c.id) THEN
    RAISE EXCEPTION 'no such case' USING ERRCODE = 'check_violation', HINT = 'ai.input_invalid';
  END IF;
  IF c.status NOT IN ('open', 'suspended', 'closed') THEN
    RAISE EXCEPTION 'an archived case is not analysed' USING ERRCODE = 'check_violation', HINT = 'intelligence.case_not_open';
  END IF;
  IF COALESCE(c.permits_individuals, false) THEN
    RAISE EXCEPTION 'a case under an authorisation for named individuals is not sent to AI' USING ERRCODE = 'check_violation', HINT = 'ai.individuals_excluded';
  END IF;
  ids := COALESCE(NEW.input->'finding_ids', '[]');
  IF jsonb_typeof(ids) <> 'array' OR jsonb_array_length(ids) > 50 THEN
    RAISE EXCEPTION 'finding_ids is a list of at most 50 findings' USING ERRCODE = 'check_violation', HINT = 'ai.input_invalid';
  END IF;
  IF NEW.task_type = 'briefing_note' AND jsonb_array_length(ids) = 0 THEN
    RAISE EXCEPTION 'a briefing note is drafted from selected findings' USING ERRCODE = 'check_violation', HINT = 'ai.input_invalid';
  END IF;
  SELECT count(*) INTO n FROM jsonb_array_elements_text(ids) v
   WHERE v !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      OR NOT EXISTS (SELECT 1 FROM intelligence.findings f WHERE f.id = v::uuid AND f.case_id = c.id AND f.status = 'released');
  IF n > 0 THEN
    RAISE EXCEPTION 'every selected finding is a released finding of the case' USING ERRCODE = 'check_violation', HINT = 'ai.input_invalid';
  END IF;
  RETURN NEW;
END
$$;
-- Named to run before tasks_rules (0017), so the input is checked first.
CREATE TRIGGER tasks_input_case BEFORE INSERT OR UPDATE ON ai.tasks
  FOR EACH ROW EXECUTE FUNCTION ai.check_case_input();

-- An AI suggestion enters the case only as a note or a finding an analyst
-- writes, naming an approved task about the same case.
CREATE OR REPLACE FUNCTION intelligence.check_note_ai_task() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.ai_task_id IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM ai.tasks t WHERE t.id = NEW.ai_task_id AND t.case_id = NEW.case_id AND t.status IN ('approved', 'completed')) THEN
      RAISE EXCEPTION 'the AI task is not an approved task about this case' USING ERRCODE = 'check_violation', HINT = 'intelligence.ai_task_invalid';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER case_notes_ai_task BEFORE INSERT ON intelligence.case_notes
  FOR EACH ROW EXECUTE FUNCTION intelligence.check_note_ai_task();
CREATE OR REPLACE FUNCTION intelligence.check_finding_ai_task() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  -- A finding from a case task names a task about this very case.
  IF NEW.ai_task_id IS NOT NULL AND EXISTS (SELECT 1 FROM ai.tasks t WHERE t.id = NEW.ai_task_id AND t.case_id IS DISTINCT FROM NEW.case_id AND ai.is_case_task(t.task_type)) THEN
    RAISE EXCEPTION 'the AI task is about another case' USING ERRCODE = 'check_violation', HINT = 'intelligence.ai_task_invalid';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER findings_case_ai_task BEFORE INSERT ON intelligence.findings
  FOR EACH ROW EXECUTE FUNCTION intelligence.check_finding_ai_task();

-- ---------------------------------------------------------------- briefing notes
CREATE TABLE intelligence.briefing_notes (
    id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id         uuid NOT NULL,
    workspace_id      uuid NOT NULL,
    case_id           uuid NOT NULL,
    title             text NOT NULL CHECK (length(title) BETWEEN 3 AND 300),
    finding_ids       uuid[] NOT NULL CHECK (cardinality(finding_ids) BETWEEN 1 AND 50),
    body              text NOT NULL CHECK (length(body) BETWEEN 10 AND 60000),
    body_sha256       char(64) NOT NULL,
    language          text NOT NULL CHECK (language ~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$'),
    ai_task_id        uuid,
    status            text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'submitted', 'withdrawn')),
    asset_id          uuid,
    version_id        uuid,
    review_request_id uuid,
    created_by        uuid NOT NULL REFERENCES identity.users(id),
    created_at        timestamptz NOT NULL DEFAULT now(),
    submitted_by      uuid REFERENCES identity.users(id),
    submitted_at      timestamptz,
    withdrawn_by      uuid REFERENCES identity.users(id),
    withdrawn_at      timestamptz,
    withdraw_reason   text CHECK (length(withdraw_reason) BETWEEN 5 AND 2000),
    UNIQUE (id, tenant_id),
    CHECK ((status = 'submitted') = (submitted_at IS NOT NULL AND withdrawn_at IS NULL) OR status = 'withdrawn'),
    CHECK ((submitted_at IS NULL) = (asset_id IS NULL AND version_id IS NULL AND review_request_id IS NULL)),
    CHECK ((status = 'withdrawn') = (withdrawn_at IS NOT NULL)),
    FOREIGN KEY (case_id, tenant_id) REFERENCES intelligence.cases(id, tenant_id),
    FOREIGN KEY (asset_id, tenant_id) REFERENCES content.assets(id, tenant_id),
    FOREIGN KEY (ai_task_id, tenant_id) REFERENCES ai.tasks(id, tenant_id)
);
CREATE INDEX briefing_notes_case ON intelligence.briefing_notes (case_id, created_at);

CREATE OR REPLACE FUNCTION intelligence.check_briefing_note() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid; c record; n integer;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'briefing notes are withdrawn, never deleted' USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.immutable';
  END IF;
  SELECT * INTO c FROM intelligence.cases WHERE id = NEW.case_id;
  IF TG_OP = 'INSERT' THEN
    IF current_user = 'thyron_app' THEN
      IF actor IS NULL OR NOT security.case_access_at_least(NEW.case_id, 'contribute') THEN
        RAISE EXCEPTION 'only a contributor to the case drafts briefing notes' USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.not_permitted';
      END IF;
      NEW.created_by := actor; NEW.created_at := now();
    END IF;
    IF c.id IS NULL OR c.workspace_id <> NEW.workspace_id OR c.status = 'archived' THEN
      RAISE EXCEPTION 'briefing notes are drafted from a case of their workspace that is not archived' USING ERRCODE = 'check_violation', HINT = 'intelligence.case_not_open';
    END IF;
    SELECT count(*) INTO n FROM unnest(NEW.finding_ids) f
     WHERE NOT EXISTS (SELECT 1 FROM intelligence.findings x WHERE x.id = f AND x.case_id = NEW.case_id AND x.status = 'released');
    IF n > 0 OR cardinality(NEW.finding_ids) <> (SELECT count(DISTINCT f) FROM unnest(NEW.finding_ids) f) THEN
      RAISE EXCEPTION 'a briefing note is drafted from released findings of its case' USING ERRCODE = 'check_violation', HINT = 'intelligence.briefing_invalid';
    END IF;
    IF NEW.ai_task_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM ai.tasks t WHERE t.id = NEW.ai_task_id AND t.case_id = NEW.case_id
                                                     AND t.task_type = 'briefing_note' AND t.status IN ('approved', 'completed')) THEN
      RAISE EXCEPTION 'the AI draft is not an approved briefing draft of this case' USING ERRCODE = 'check_violation', HINT = 'intelligence.ai_task_invalid';
    END IF;
    NEW.body_sha256 := encode(public.digest(convert_to(NEW.body, 'UTF8'), 'sha256'), 'hex');
    NEW.status := 'draft'; NEW.asset_id := NULL; NEW.version_id := NULL; NEW.review_request_id := NULL;
    NEW.submitted_by := NULL; NEW.submitted_at := NULL; NEW.withdrawn_by := NULL; NEW.withdrawn_at := NULL; NEW.withdraw_reason := NULL;
    RETURN NEW;
  END IF;
  IF ROW(NEW.tenant_id, NEW.workspace_id, NEW.case_id, NEW.title, NEW.finding_ids, NEW.body, NEW.body_sha256, NEW.language, NEW.ai_task_id, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM ROW(OLD.tenant_id, OLD.workspace_id, OLD.case_id, OLD.title, OLD.finding_ids, OLD.body, OLD.body_sha256, OLD.language, OLD.ai_task_id, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION 'a briefing note is never edited; draft another' USING ERRCODE = 'check_violation', HINT = 'intelligence.immutable';
  END IF;
  IF current_user = 'thyron_app' AND (actor IS NULL OR NOT security.case_access_at_least(OLD.case_id, 'contribute')) THEN
    RAISE EXCEPTION 'only a contributor to the case submits or withdraws briefing notes' USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.not_permitted';
  END IF;
  IF OLD.status = 'draft' AND NEW.status = 'submitted' THEN
    -- The content item, its version (holding exactly this text) and the review request, in the case's workspace.
    IF NOT EXISTS (SELECT 1 FROM content.versions v JOIN content.assets a ON a.id = v.asset_id
                     JOIN editorial.review_requests q ON q.version_id = v.id
                    WHERE v.id = NEW.version_id AND a.id = NEW.asset_id AND q.id = NEW.review_request_id AND a.content_type = 'report'
                      AND a.workspace_id = OLD.workspace_id AND v.body = OLD.body) THEN
      RAISE EXCEPTION 'a briefing note is submitted as a report version holding its text, with a review request'
        USING ERRCODE = 'check_violation', HINT = 'intelligence.briefing_invalid';
    END IF;
    NEW.submitted_by := actor; NEW.submitted_at := now();
  ELSIF OLD.status IN ('draft', 'submitted') AND NEW.status = 'withdrawn' THEN
    IF NEW.withdraw_reason IS NULL THEN
      RAISE EXCEPTION 'withdrawing a briefing note needs a reason' USING ERRCODE = 'check_violation', HINT = 'intelligence.reason_required';
    END IF;
    IF ROW(NEW.asset_id, NEW.version_id, NEW.review_request_id) IS DISTINCT FROM ROW(OLD.asset_id, OLD.version_id, OLD.review_request_id) THEN
      RAISE EXCEPTION 'the submitted item never changes' USING ERRCODE = 'check_violation', HINT = 'intelligence.immutable';
    END IF;
    NEW.withdrawn_by := actor; NEW.withdrawn_at := now();
    NEW.submitted_by := OLD.submitted_by; NEW.submitted_at := OLD.submitted_at;
  ELSE
    RAISE EXCEPTION 'a briefing note goes from draft to submitted, and to withdrawn' USING ERRCODE = 'check_violation', HINT = 'intelligence.invalid_transition';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER briefing_notes_authority BEFORE INSERT OR UPDATE OR DELETE ON intelligence.briefing_notes
  FOR EACH ROW EXECUTE FUNCTION intelligence.check_briefing_note();

ALTER TABLE intelligence.briefing_notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE intelligence.briefing_notes FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON intelligence.briefing_notes AS PERMISSIVE FOR ALL TO thyron_app, thyron_worker, thyron_owner
  USING (tenant_id = security.current_tenant_id() AND (security.tenant_scope() OR workspace_id = security.current_workspace_id()))
  WITH CHECK (tenant_id = security.current_tenant_id() AND (security.tenant_scope() OR workspace_id = security.current_workspace_id()));
CREATE POLICY case_need_to_know ON intelligence.briefing_notes AS RESTRICTIVE FOR ALL TO thyron_app, thyron_worker
  USING (security.has_case_access(case_id)) WITH CHECK (security.has_case_access(case_id));
REVOKE ALL ON intelligence.briefing_notes FROM PUBLIC, thyron_app, thyron_worker;
GRANT SELECT ON intelligence.briefing_notes TO thyron_app, thyron_worker;
GRANT INSERT (id, tenant_id, workspace_id, case_id, title, finding_ids, body, body_sha256, language, ai_task_id, created_by),
      UPDATE (status, asset_id, version_id, review_request_id, withdraw_reason) ON intelligence.briefing_notes TO thyron_app;

-- ---------------------------------------------------------------- renewals of legal authorisations
ALTER TABLE intelligence.legal_authorisations ADD COLUMN renews_id uuid,
  ADD CONSTRAINT legal_authorisations_renews_fk FOREIGN KEY (renews_id, tenant_id) REFERENCES intelligence.legal_authorisations(id, tenant_id);
CREATE INDEX legal_authorisations_renews ON intelligence.legal_authorisations (renews_id) WHERE renews_id IS NOT NULL;

CREATE OR REPLACE FUNCTION intelligence.check_authorisation_renewal() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE prev record;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.renews_id IS DISTINCT FROM OLD.renews_id THEN
      RAISE EXCEPTION 'what an authorisation renews never changes' USING ERRCODE = 'check_violation', HINT = 'intelligence.immutable';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.renews_id IS NULL THEN RETURN NEW; END IF;
  SELECT * INTO prev FROM intelligence.legal_authorisations WHERE id = NEW.renews_id FOR UPDATE;
  IF prev.id IS NULL OR prev.workspace_id <> NEW.workspace_id OR prev.status NOT IN ('active', 'expired') THEN
    RAISE EXCEPTION 'a renewal renews an active or expired authorisation of its workspace' USING ERRCODE = 'check_violation', HINT = 'intelligence.renewal_invalid';
  END IF;
  IF EXISTS (SELECT 1 FROM intelligence.legal_authorisations x WHERE x.renews_id = prev.id AND x.status IN ('pending', 'active')) THEN
    RAISE EXCEPTION 'the authorisation already has an open renewal' USING ERRCODE = 'check_violation', HINT = 'intelligence.renewal_exists';
  END IF;
  IF NEW.valid_until <= prev.valid_until THEN
    RAISE EXCEPTION 'a renewal ends after the authorisation it renews' USING ERRCODE = 'check_violation', HINT = 'intelligence.renewal_invalid';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER legal_authorisations_renewal BEFORE INSERT OR UPDATE ON intelligence.legal_authorisations
  FOR EACH ROW EXECUTE FUNCTION intelligence.check_authorisation_renewal();

-- Expiry reminders (migration 0038), except where an active renewal already covers the end date.
CREATE OR REPLACE FUNCTION intelligence.check_authorisation_expiry() RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE a record; th integer; days integer; out jsonb := '[]';
BEGIN
  IF NOT security.worker_session() THEN
    RAISE EXCEPTION 'the expiry check runs in a worker session without tenant context' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM set_config('thyron.intel_maintenance', 'on', true);
  PERFORM set_config('thyron.notify', 'on', true);
  FOR a IN SELECT x.id, x.tenant_id, x.workspace_id, x.reference, x.valid_until FROM intelligence.legal_authorisations x
            WHERE x.status = 'active' AND x.valid_until >= current_date AND x.valid_until <= current_date + 30
              AND NOT EXISTS (SELECT 1 FROM intelligence.legal_authorisations r WHERE r.renews_id = x.id AND r.status = 'active'
                                AND r.valid_from <= x.valid_until + 1)
            ORDER BY x.valid_until, x.id LOOP
    days := a.valid_until - current_date;
    th := CASE WHEN days <= 7 THEN 7 ELSE 30 END;
    IF EXISTS (SELECT 1 FROM intelligence.authorisation_expiry_notices n WHERE n.authorisation_id = a.id AND n.threshold_days = th AND n.valid_until = a.valid_until) THEN
      CONTINUE;
    END IF;
    INSERT INTO intelligence.authorisation_expiry_notices (tenant_id, workspace_id, authorisation_id, threshold_days, valid_until)
    VALUES (a.tenant_id, a.workspace_id, a.id, th, a.valid_until);
    INSERT INTO events.outbox (tenant_id, workspace_id, event_type, aggregate_type, aggregate_id, actor_type, actor_id, payload)
    VALUES (a.tenant_id, a.workspace_id, 'intelligence.authorisation.expiring', 'legal_authorisation', a.id, 'system', 'authorisation-expiry-check',
            jsonb_build_object('authorisation_id', a.id, 'reference', a.reference, 'valid_until', a.valid_until, 'days_remaining', days, 'threshold_days', th));
    out := out || jsonb_build_object('authorisation_id', a.id, 'tenant_id', a.tenant_id, 'threshold_days', th, 'days_remaining', days);
  END LOOP;
  PERFORM set_config('thyron.notify', '', true);
  PERFORM set_config('thyron.intel_maintenance', '', true);
  RETURN out;
END
$$;
REVOKE ALL ON FUNCTION intelligence.check_authorisation_expiry() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION intelligence.check_authorisation_expiry() TO thyron_worker;

RESET ROLE;
