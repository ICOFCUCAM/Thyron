-- THYRON database migration 0020: public-information monitoring and analytics
-- (milestone M9, part 1; specification 19 §2, §5, §8; ADR-0032).
--   * legal authorisations recorded and verified by authority, by two people,
--     never edited (a renewal is a new authorisation), revoked with a reason,
--     expired by the worker, which pauses the collection that relied on them;
--   * sources registered by the workspace's administrators with their terms;
--   * collection tasks created as drafts by authority, with a closed query
--     vocabulary (no persuasion or voter profiles can be asked for), activated
--     and stopped by authority, ended and paused only by the worker;
--   * observations written only by the worker, inside an active task's period,
--     with a retention date from the tenant's policy; the volume threshold of
--     a person-level authorisation raises alert ALR-09; retention deletes or
--     anonymises expired observations unless a legal hold covers them;
--   * alerts raised only by the worker and triaged by the monitoring roles;
--   * analytics reports asked for by analytics.read, from a fixed catalogue,
--     built by the worker as aggregates of the workspace's own data only.
SET ROLE thyron_owner;

-- A session of a worker login (thyron_worker) with no tenant context: the
-- only session in which the worker's cross-tenant queues and maintenance see
-- rows. The application's login is not a member of thyron_worker, so even a
-- definer function it may call never widens what it sees.
CREATE OR REPLACE FUNCTION security.worker_session() RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT COALESCE(current_setting('app.tenant_id', true), '') = '' AND pg_has_role(session_user, 'thyron_worker', 'MEMBER')
$$;
REVOKE ALL ON FUNCTION security.worker_session() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION security.worker_session() TO thyron_owner;

-- The publishing queue (migration 0019) gets the same guard.
ALTER POLICY queue_read ON publishing.jobs USING (security.worker_session());
ALTER POLICY queue_lock ON publishing.jobs USING (status IN ('queued', 'ambiguous', 'started') AND security.worker_session());
ALTER POLICY queue_read ON publishing.receipts USING (takedown_status = 'pending' AND security.worker_session());
ALTER POLICY queue_lock ON publishing.receipts USING (takedown_status = 'pending' AND security.worker_session());
ALTER POLICY queue_read ON accounts.social_accounts USING (security.worker_session());
ALTER POLICY queue_read ON organisation.tenants USING (security.worker_session());
ALTER POLICY queue_read ON publishing.attempts USING (security.worker_session());

-- ---------------------------------------------------------------- legal authorisations
ALTER TABLE intelligence.legal_authorisations
  ADD COLUMN volume_threshold integer CHECK (volume_threshold BETWEEN 1 AND 10000000),
  ADD COLUMN verified_at      timestamptz,
  ADD COLUMN verification_note text CHECK (length(verification_note) <= 2000),
  ADD COLUMN revoked_by       uuid REFERENCES identity.users(id),
  ADD COLUMN revoked_at       timestamptz,
  ADD COLUMN revoke_reason    text CHECK (length(revoke_reason) BETWEEN 5 AND 2000),
  ADD COLUMN expired_at       timestamptz,
  ADD COLUMN updated_at       timestamptz NOT NULL DEFAULT now(),
  ADD CONSTRAINT legal_authorisations_text CHECK (length(reference) BETWEEN 1 AND 200 AND length(legal_basis) BETWEEN 1 AND 500
    AND length(issuing_authority) BETWEEN 1 AND 300 AND length(purpose) BETWEEN 5 AND 2000 AND length(subject_scope) BETWEEN 1 AND 2000
    AND length(document_ref) BETWEEN 1 AND 500),
  ADD CONSTRAINT legal_authorisations_modules CHECK (permitted_modules <@ ARRAY['psi', 'threat_detection', 'crime_intel', 'media_monitoring', 'evidence']),
  ADD CONSTRAINT legal_authorisations_revoked CHECK ((status = 'revoked') = (revoked_at IS NOT NULL));
ALTER TABLE intelligence.legal_authorisations DROP CONSTRAINT legal_authorisations_check1;
ALTER TABLE intelligence.legal_authorisations ADD CONSTRAINT legal_authorisations_verified
  CHECK (status NOT IN ('active', 'expired') OR (verified_by IS NOT NULL AND verified_by <> recorded_by));

CREATE OR REPLACE FUNCTION intelligence.check_authorisation() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'legal authorisations are never deleted' USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.immutable';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF current_user = 'thyron_app' THEN
      IF actor IS NULL OR NOT identity.actor_has_permission(NEW.tenant_id, NEW.workspace_id, 'legal_authorisation.record') THEN
        RAISE EXCEPTION 'only an authorisation officer records legal authorisations' USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.not_permitted';
      END IF;
      NEW.recorded_by := actor;
      NEW.status := 'pending';
      NEW.verified_by := NULL; NEW.verified_at := NULL; NEW.verification_note := NULL;
      NEW.revoked_by := NULL; NEW.revoked_at := NULL; NEW.revoke_reason := NULL; NEW.expired_at := NULL;
      NEW.created_at := now();
    END IF;
    NEW.updated_at := now();
    RETURN NEW;
  END IF;
  -- A renewal or a correction is a new authorisation.
  IF NEW.tenant_id <> OLD.tenant_id OR NEW.workspace_id <> OLD.workspace_id OR NEW.reference <> OLD.reference OR NEW.legal_basis <> OLD.legal_basis
     OR NEW.issuing_authority <> OLD.issuing_authority OR NEW.purpose <> OLD.purpose OR NEW.permitted_modules <> OLD.permitted_modules
     OR NEW.permits_individuals <> OLD.permits_individuals OR NEW.subject_scope <> OLD.subject_scope OR NEW.valid_from <> OLD.valid_from
     OR NEW.valid_until <> OLD.valid_until OR NEW.recorded_by <> OLD.recorded_by OR NEW.document_ref <> OLD.document_ref
     OR NEW.volume_threshold IS DISTINCT FROM OLD.volume_threshold OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'a legal authorisation is never edited; record a new one' USING ERRCODE = 'check_violation', HINT = 'intelligence.immutable';
  END IF;
  IF COALESCE(current_setting('thyron.intel_maintenance', true), '') = 'on' THEN
    IF NOT (OLD.status = 'active' AND NEW.status = 'expired') THEN
      RAISE EXCEPTION 'maintenance only expires authorisations' USING ERRCODE = 'check_violation';
    END IF;
    NEW.expired_at := now(); NEW.updated_at := now();
    RETURN NEW;
  END IF;
  IF NEW.status = OLD.status THEN
    RAISE EXCEPTION 'nothing to change' USING ERRCODE = 'check_violation', HINT = 'intelligence.invalid_transition';
  END IF;
  IF current_user = 'thyron_app' AND (actor IS NULL OR NOT (identity.actor_has_permission(NEW.tenant_id, NEW.workspace_id, 'legal_authorisation.verify')
                                                          OR identity.actor_has_permission(NEW.tenant_id, NEW.workspace_id, 'compliance.oversight'))) THEN
    RAISE EXCEPTION 'only an authorisation officer or a compliance officer decides on legal authorisations'
      USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.not_permitted';
  END IF;
  IF OLD.status = 'pending' AND NEW.status = 'active' THEN
    IF actor = OLD.recorded_by THEN
      RAISE EXCEPTION 'the person who recorded an authorisation cannot verify it' USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.same_person';
    END IF;
    IF OLD.valid_until < current_date THEN
      RAISE EXCEPTION 'the authorisation has already ended' USING ERRCODE = 'check_violation', HINT = 'intelligence.authorisation_ended';
    END IF;
    NEW.verified_by := actor; NEW.verified_at := now();
  ELSIF NEW.status = 'revoked' AND OLD.status IN ('pending', 'active') THEN
    IF NEW.revoke_reason IS NULL THEN
      RAISE EXCEPTION 'a rejection or a revocation needs a reason' USING ERRCODE = 'check_violation', HINT = 'intelligence.reason_required';
    END IF;
    IF OLD.status = 'pending' AND actor = OLD.recorded_by THEN
      RAISE EXCEPTION 'the person who recorded an authorisation cannot reject it' USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.same_person';
    END IF;
    NEW.revoked_by := actor; NEW.revoked_at := now();
    NEW.verified_by := OLD.verified_by; NEW.verified_at := OLD.verified_at;
  ELSE
    RAISE EXCEPTION 'an authorisation goes from pending to active or revoked, and from active to revoked or expired'
      USING ERRCODE = 'check_violation', HINT = 'intelligence.invalid_transition';
  END IF;
  NEW.expired_at := OLD.expired_at;
  NEW.updated_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER legal_authorisations_authority BEFORE INSERT OR UPDATE OR DELETE ON intelligence.legal_authorisations
  FOR EACH ROW EXECUTE FUNCTION intelligence.check_authorisation();

-- Revoking or expiring an authorisation stops or pauses what relied on it.
CREATE OR REPLACE FUNCTION intelligence.follow_authorisation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NEW.status IN ('revoked', 'expired') AND OLD.status = 'active' THEN
    PERFORM set_config('thyron.intel_maintenance', 'on', true);
    UPDATE intelligence.collection_tasks
       SET status = CASE WHEN NEW.status = 'revoked' THEN 'stopped' ELSE 'paused' END,
           stop_reason = CASE WHEN NEW.status = 'revoked' THEN 'Legal authorisation ' || NEW.reference || ' revoked' ELSE 'Legal authorisation ' || NEW.reference || ' expired' END
     WHERE authorisation_id = NEW.id AND tenant_id = NEW.tenant_id AND status IN ('draft', 'active', 'paused');
    PERFORM set_config('thyron.intel_maintenance', COALESCE(NULLIF(current_setting('thyron.intel_outer', true), ''), ''), true);
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER legal_authorisations_follow AFTER UPDATE ON intelligence.legal_authorisations
  FOR EACH ROW EXECUTE FUNCTION intelligence.follow_authorisation();

-- ---------------------------------------------------------------- sources
ALTER TABLE intelligence.sources
  ADD COLUMN created_by uuid REFERENCES identity.users(id),
  ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now(),
  ADD CONSTRAINT sources_text CHECK (length(name) BETWEEN 1 AND 200 AND length(access_terms) BETWEEN 5 AND 2000);

CREATE OR REPLACE FUNCTION intelligence.check_source() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'sources are retired, never deleted' USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.immutable';
  END IF;
  IF current_user = 'thyron_app' AND (actor IS NULL OR NOT identity.actor_manages_workspace(NEW.tenant_id, NEW.workspace_id)) THEN
    RAISE EXCEPTION 'only the workspace''s administrators register sources' USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.not_permitted';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF current_user = 'thyron_app' THEN NEW.created_by := actor; NEW.status := 'active'; NEW.created_at := now(); END IF;
  ELSE
    IF NEW.tenant_id <> OLD.tenant_id OR NEW.workspace_id <> OLD.workspace_id OR NEW.source_type <> OLD.source_type
       OR NEW.created_by IS DISTINCT FROM OLD.created_by OR NEW.created_at <> OLD.created_at THEN
      RAISE EXCEPTION 'a source''s type and workspace never change' USING ERRCODE = 'check_violation', HINT = 'intelligence.immutable';
    END IF;
    IF OLD.status = 'retired' THEN
      RAISE EXCEPTION 'a retired source is final' USING ERRCODE = 'check_violation', HINT = 'intelligence.source_retired';
    END IF;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER sources_authority BEFORE INSERT OR UPDATE OR DELETE ON intelligence.sources
  FOR EACH ROW EXECUTE FUNCTION intelligence.check_source();

-- ---------------------------------------------------------------- collection tasks
ALTER TABLE intelligence.collection_tasks
  ADD COLUMN activated_by uuid REFERENCES identity.users(id),
  ADD COLUMN activated_at timestamptz,
  ADD COLUMN stopped_by   uuid REFERENCES identity.users(id),
  ADD COLUMN stopped_at   timestamptz,
  ADD COLUMN stop_reason  text CHECK (length(stop_reason) BETWEEN 5 AND 2000),
  ADD COLUMN ended_at     timestamptz,
  ADD COLUMN updated_at   timestamptz NOT NULL DEFAULT now(),
  ADD CONSTRAINT collection_tasks_purpose CHECK (length(purpose) BETWEEN 5 AND 2000);

-- The query vocabulary is closed (specification 19 §2, G-12): topics,
-- keywords, languages and regions for topic-level work; approved own terms
-- for the add-on; named subjects only under a person-level authorisation.
-- Nothing else can be asked for, so no voter or persuasion profile can be.
CREATE OR REPLACE FUNCTION intelligence.query_problem(q jsonb, p_individuals boolean) RETURNS text
LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE k text; v jsonb; n integer := 0;
BEGIN
  IF jsonb_typeof(q) <> 'object' THEN RETURN 'the query is an object'; END IF;
  FOR k, v IN SELECT * FROM jsonb_each(q) LOOP
    IF k NOT IN ('topics', 'keywords', 'languages', 'regions', 'term_ids', 'subjects') THEN
      RETURN 'unknown query field ' || k;
    END IF;
    IF jsonb_typeof(v) <> 'array' OR jsonb_array_length(v) > 100
       OR EXISTS (SELECT 1 FROM jsonb_array_elements(v) e WHERE jsonb_typeof(e) <> 'string' OR length(e #>> '{}') NOT BETWEEN 1 AND 200) THEN
      RETURN k || ' is a list of up to 100 short strings';
    END IF;
    IF k = 'subjects' AND NOT p_individuals THEN RETURN 'named subjects are only for a task that targets individuals'; END IF;
    IF k <> 'languages' AND k <> 'regions' THEN n := n + jsonb_array_length(v); END IF;
  END LOOP;
  IF n = 0 THEN RETURN 'the query names at least one topic, keyword, term or subject'; END IF;
  IF p_individuals AND NOT q ? 'subjects' THEN RETURN 'a task that targets individuals names its subjects'; END IF;
  RETURN NULL;
END
$$;

CREATE OR REPLACE FUNCTION intelligence.check_task_authority() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid;
  problem text;
  may boolean;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'collection tasks are stopped, never deleted' USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.immutable';
  END IF;
  may := CASE WHEN NEW.module_code = 'own_mention_monitoring' THEN identity.actor_manages_workspace(NEW.tenant_id, NEW.workspace_id)
              ELSE identity.actor_has_permission(NEW.tenant_id, NEW.workspace_id, 'case.write') END;
  IF TG_OP = 'INSERT' THEN
    IF current_user = 'thyron_app' THEN
      IF actor IS NULL OR NOT may THEN
        RAISE EXCEPTION 'only a case investigator (or, for the own-mention add-on, the workspace''s administrators) creates collection tasks'
          USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.not_permitted';
      END IF;
      IF NEW.status <> 'draft' THEN
        RAISE EXCEPTION 'a collection task is created as a draft and activated separately' USING ERRCODE = 'check_violation', HINT = 'intelligence.not_draft';
      END IF;
      NEW.created_by := actor; NEW.created_at := now();
      NEW.activated_by := NULL; NEW.activated_at := NULL; NEW.stopped_by := NULL; NEW.stopped_at := NULL; NEW.stop_reason := NULL; NEW.ended_at := NULL;
    END IF;
    problem := intelligence.query_problem(NEW.query_definition, NEW.targets_individuals);
    IF problem IS NOT NULL AND NEW.module_code <> 'own_mention_monitoring' THEN
      RAISE EXCEPTION 'query not accepted: %', problem USING ERRCODE = 'check_violation', HINT = 'intelligence.query_invalid';
    END IF;
    IF NEW.ends_at > NEW.starts_at + interval '1 year' THEN
      RAISE EXCEPTION 'a collection task runs for at most a year' USING ERRCODE = 'check_violation', HINT = 'intelligence.period_too_long';
    END IF;
    NEW.updated_at := now();
    RETURN NEW;
  END IF;
  IF NEW.tenant_id <> OLD.tenant_id OR NEW.workspace_id <> OLD.workspace_id OR NEW.module_code <> OLD.module_code OR NEW.purpose <> OLD.purpose
     OR NEW.query_definition <> OLD.query_definition OR NEW.targets_individuals <> OLD.targets_individuals
     OR NEW.authorisation_id IS DISTINCT FROM OLD.authorisation_id OR NEW.starts_at <> OLD.starts_at OR NEW.ends_at <> OLD.ends_at
     OR NEW.created_by <> OLD.created_by OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'a collection task''s purpose, query and period never change; create a new task' USING ERRCODE = 'check_violation', HINT = 'intelligence.immutable';
  END IF;
  IF COALESCE(current_setting('thyron.intel_maintenance', true), '') = 'on' THEN
    -- The worker pauses tasks whose authorisation expired, stops those whose authorisation was revoked, and ends those whose time is over.
    IF NOT ((OLD.status IN ('draft', 'active', 'paused') AND NEW.status IN ('paused', 'stopped')) OR (OLD.status IN ('active', 'paused') AND NEW.status = 'ended')) THEN
      RAISE EXCEPTION 'maintenance only pauses, stops or ends tasks' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.status = 'stopped' THEN NEW.stopped_at := now(); END IF;
    IF NEW.status = 'ended' THEN NEW.ended_at := now(); END IF;
    NEW.updated_at := now();
    RETURN NEW;
  END IF;
  IF OLD.status IN ('ended', 'stopped') THEN
    RAISE EXCEPTION 'an ended or stopped task is final' USING ERRCODE = 'check_violation', HINT = 'intelligence.task_final';
  END IF;
  IF NEW.status = 'active' AND OLD.status IN ('draft', 'paused') THEN
    IF current_user = 'thyron_app' AND (actor IS NULL OR NOT may) THEN
      RAISE EXCEPTION 'only a case investigator activates collection' USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.not_permitted';
    END IF;
    IF NEW.ends_at <= now() THEN
      RAISE EXCEPTION 'the task''s period is over' USING ERRCODE = 'check_violation', HINT = 'intelligence.period_over';
    END IF;
    NEW.activated_by := actor; NEW.activated_at := now();
  ELSIF NEW.status = 'stopped' THEN
    IF current_user = 'thyron_app' AND (actor IS NULL OR NOT (may OR identity.actor_has_permission(NEW.tenant_id, NEW.workspace_id, 'compliance.oversight'))) THEN
      RAISE EXCEPTION 'only a case investigator or a compliance officer stops collection' USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.not_permitted';
    END IF;
    IF NEW.stop_reason IS NULL THEN
      RAISE EXCEPTION 'stopping collection needs a reason' USING ERRCODE = 'check_violation', HINT = 'intelligence.reason_required';
    END IF;
    NEW.stopped_by := actor; NEW.stopped_at := now();
  ELSE
    RAISE EXCEPTION 'people activate a draft or paused task, or stop a task' USING ERRCODE = 'check_violation', HINT = 'intelligence.invalid_transition';
  END IF;
  NEW.ended_at := OLD.ended_at;
  NEW.updated_at := now();
  RETURN NEW;
END
$$;
-- Named to run before collection_tasks_check (0006) and collection_tasks_own_mention (0011).
CREATE TRIGGER collection_tasks_authority BEFORE INSERT OR UPDATE OR DELETE ON intelligence.collection_tasks
  FOR EACH ROW EXECUTE FUNCTION intelligence.check_task_authority();

-- The licence and authorisation checks of migration 0006, now naming their
-- problem codes, and run on every activation.
CREATE OR REPLACE FUNCTION intelligence.check_collection_task() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE a record; needs_auth boolean;
BEGIN
  IF NEW.status <> 'active' THEN
    RETURN NEW;
  END IF;
  IF NOT security.module_enabled(NEW.module_code) THEN
    RAISE EXCEPTION 'module % is not licensed for this tenant or workspace', NEW.module_code
      USING ERRCODE = 'insufficient_privilege', HINT = 'commercial.module_not_enabled';
  END IF;
  SELECT requires_legal_authorisation INTO needs_auth FROM global.service_modules WHERE code = NEW.module_code;
  IF NEW.targets_individuals OR needs_auth THEN
    SELECT * INTO a FROM intelligence.legal_authorisations WHERE id = NEW.authorisation_id;
    IF a.id IS NULL OR a.status <> 'active' THEN
      RAISE EXCEPTION 'collection requires an active legal authorisation' USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.authorisation_required';
    END IF;
    IF a.workspace_id <> NEW.workspace_id THEN
      RAISE EXCEPTION 'the legal authorisation belongs to another workspace' USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.authorisation_required';
    END IF;
    IF NOT NEW.module_code = ANY (a.permitted_modules) THEN
      RAISE EXCEPTION 'legal authorisation % does not cover module %', a.reference, NEW.module_code
        USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.authorisation_required';
    END IF;
    IF NEW.targets_individuals AND NOT a.permits_individuals THEN
      RAISE EXCEPTION 'legal authorisation % does not permit collection on individuals', a.reference
        USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.authorisation_required';
    END IF;
    IF NEW.starts_at::date < a.valid_from OR NEW.ends_at::date > a.valid_until THEN
      RAISE EXCEPTION 'collection period falls outside legal authorisation %', a.reference
        USING ERRCODE = 'check_violation', HINT = 'intelligence.outside_authorisation';
    END IF;
  END IF;
  RETURN NEW;
END
$$;

-- ---------------------------------------------------------------- observations
ALTER TABLE intelligence.observations
  ADD COLUMN anonymised_at timestamptz,
  ADD CONSTRAINT observations_text CHECK (summary IS NULL OR length(summary) <= 5000),
  ADD CONSTRAINT observations_hash CHECK (content_sha256 ~ '^[0-9a-f]{64}$');
CREATE INDEX observations_retention ON intelligence.observations (retention_until) WHERE anonymised_at IS NULL;
CREATE INDEX observations_task_time ON intelligence.observations (collection_task_id, created_at);

-- People never write observations, alerts, metrics or report results.
REVOKE INSERT, UPDATE ON intelligence.observations, analytics.metrics, analytics.snapshots FROM thyron_app, thyron_worker;
REVOKE INSERT ON intelligence.alerts FROM thyron_app, thyron_worker;

-- How long an observation is kept: the tenant's policy for 'observations'
-- in force today, or 90 days.
CREATE OR REPLACE FUNCTION intelligence.retention_for(p_tenant uuid) RETURNS TABLE (days integer, action text)
LANGUAGE sql STABLE AS $$
  SELECT COALESCE((SELECT r.retention_days FROM compliance.retention_policies r WHERE r.tenant_id = p_tenant AND r.data_class = 'observations'
                    AND r.effective_from <= current_date ORDER BY r.effective_from DESC LIMIT 1), 90),
         COALESCE((SELECT r.action FROM compliance.retention_policies r WHERE r.tenant_id = p_tenant AND r.data_class = 'observations'
                    AND r.effective_from <= current_date ORDER BY r.effective_from DESC LIMIT 1), 'delete')
$$;

-- Records what an active task collected. The worker calls it in the task's
-- tenant context. A person-level task whose authorisation has a volume
-- threshold raises ALR-09 (once a day) when today's count passes it.
CREATE OR REPLACE FUNCTION intelligence.record_observation(p_task uuid, p_source uuid, p_observed_at timestamptz, p_language text,
    p_content_ref text, p_sha256 text, p_summary text, p_credibility smallint, p_personal boolean)
RETURNS TABLE (observation_id uuid, alert_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE t record; s record; a record; obs uuid; al uuid; today integer; keep record; threshold integer; auth_ref text;
BEGIN
  SELECT * INTO t FROM intelligence.collection_tasks WHERE id = p_task FOR SHARE;
  IF t.id IS NULL THEN RAISE EXCEPTION 'no such task in this tenant' USING ERRCODE = 'check_violation', HINT = 'intelligence.task_not_active'; END IF;
  IF t.status <> 'active' OR now() < t.starts_at OR now() > t.ends_at THEN
    RAISE EXCEPTION 'the task is not collecting' USING ERRCODE = 'check_violation', HINT = 'intelligence.task_not_active';
  END IF;
  IF NOT security.module_enabled_in(t.module_code, t.workspace_id) THEN
    RAISE EXCEPTION 'module % is not licensed', t.module_code USING ERRCODE = 'insufficient_privilege', HINT = 'commercial.module_not_enabled';
  END IF;
  IF t.authorisation_id IS NOT NULL THEN
    SELECT * INTO a FROM intelligence.legal_authorisations WHERE id = t.authorisation_id;
    IF a.status <> 'active' OR current_date > a.valid_until THEN
      RAISE EXCEPTION 'the task''s authorisation is no longer active' USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.authorisation_required';
    END IF;
    threshold := a.volume_threshold; auth_ref := a.reference;
  END IF;
  SELECT * INTO s FROM intelligence.sources WHERE id = p_source;
  IF s.id IS NULL OR s.workspace_id <> t.workspace_id OR s.status <> 'active' THEN
    RAISE EXCEPTION 'the source is not an active source of the task''s workspace' USING ERRCODE = 'check_violation', HINT = 'intelligence.source_invalid';
  END IF;
  IF p_observed_at > now() + interval '5 minutes' THEN
    RAISE EXCEPTION 'an observation cannot be from the future' USING ERRCODE = 'check_violation', HINT = 'intelligence.observation_invalid';
  END IF;
  SELECT * INTO keep FROM intelligence.retention_for(t.tenant_id);
  INSERT INTO intelligence.observations (tenant_id, workspace_id, collection_task_id, source_id, observed_at, language, content_ref,
                                         content_sha256, summary, credibility, contains_personal_data, retention_until)
  VALUES (t.tenant_id, t.workspace_id, t.id, s.id, p_observed_at, p_language, p_content_ref, p_sha256, p_summary, p_credibility,
          COALESCE(p_personal, false) OR t.targets_individuals, (GREATEST(p_observed_at, now() - interval '10 years')::date + keep.days))
  RETURNING id INTO obs;
  IF t.targets_individuals AND threshold IS NOT NULL THEN
    SELECT count(*) INTO today FROM intelligence.observations o WHERE o.collection_task_id = t.id AND o.created_at >= date_trunc('day', now());
    IF today > threshold AND NOT EXISTS (
         SELECT 1 FROM intelligence.alerts x WHERE x.rule_code = 'ALR-09' AND x.collection_task_id = t.id AND x.created_at >= date_trunc('day', now())) THEN
      INSERT INTO intelligence.alerts (tenant_id, workspace_id, module_code, severity, title, observation_id, generated_by, rule_code, collection_task_id)
      VALUES (t.tenant_id, t.workspace_id, t.module_code, 'high',
              'ALR-09: collection volume above the threshold of authorisation ' || auth_ref || ' (' || today || ' today, threshold ' || threshold || ')',
              obs, 'rule', 'ALR-09', t.id)
      RETURNING id INTO al;
    END IF;
  END IF;
  RETURN QUERY SELECT obs, al;
END
$$;
REVOKE ALL ON FUNCTION intelligence.record_observation(uuid, uuid, timestamptz, text, text, text, text, smallint, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION intelligence.record_observation(uuid, uuid, timestamptz, text, text, text, text, smallint, boolean) TO thyron_worker;

-- ---------------------------------------------------------------- alerts
ALTER TABLE intelligence.alerts
  ADD COLUMN rule_code          text CHECK (rule_code ~ '^[A-Z]{3}-[0-9]{2}$'),
  ADD COLUMN collection_task_id uuid,
  ADD COLUMN triaged_by         uuid REFERENCES identity.users(id),
  ADD COLUMN triaged_at         timestamptz,
  ADD COLUMN note               text CHECK (length(note) <= 2000),
  ADD COLUMN updated_at         timestamptz NOT NULL DEFAULT now(),
  ADD CONSTRAINT alerts_title CHECK (length(title) BETWEEN 1 AND 500),
  ADD CONSTRAINT alerts_task FOREIGN KEY (collection_task_id, tenant_id) REFERENCES intelligence.collection_tasks(id, tenant_id);

-- Raised by the worker's rules or by an AI agent's proposal (generated_by),
-- never by people writing rows.
CREATE OR REPLACE FUNCTION intelligence.raise_alert(p_task uuid, p_severity text, p_title text, p_observation uuid, p_generated_by text, p_rule_code text)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE t record; al uuid;
BEGIN
  SELECT * INTO t FROM intelligence.collection_tasks WHERE id = p_task;
  IF t.id IS NULL THEN RAISE EXCEPTION 'no such task in this tenant' USING ERRCODE = 'check_violation', HINT = 'intelligence.task_not_active'; END IF;
  IF p_generated_by NOT IN ('rule', 'ai_agent') THEN
    RAISE EXCEPTION 'the worker raises rule and AI alerts' USING ERRCODE = 'check_violation';
  END IF;
  IF p_observation IS NOT NULL AND NOT EXISTS (SELECT 1 FROM intelligence.observations o WHERE o.id = p_observation AND o.collection_task_id = t.id) THEN
    RAISE EXCEPTION 'the observation belongs to another task' USING ERRCODE = 'check_violation', HINT = 'intelligence.observation_invalid';
  END IF;
  INSERT INTO intelligence.alerts (tenant_id, workspace_id, module_code, severity, title, observation_id, generated_by, rule_code, collection_task_id)
  VALUES (t.tenant_id, t.workspace_id, t.module_code, p_severity, p_title, p_observation, p_generated_by, p_rule_code, t.id)
  RETURNING id INTO al;
  RETURN al;
END
$$;
REVOKE ALL ON FUNCTION intelligence.raise_alert(uuid, text, text, uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION intelligence.raise_alert(uuid, text, text, uuid, text, text) TO thyron_worker;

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
  IF NEW.assigned_to IS DISTINCT FROM OLD.assigned_to AND NEW.assigned_to IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM identity.memberships m WHERE m.tenant_id = NEW.tenant_id AND m.user_id = NEW.assigned_to AND m.status = 'active'
                       AND (m.workspace_id IS NULL OR m.workspace_id = NEW.workspace_id)) THEN
    RAISE EXCEPTION 'an alert is assigned to a member of its workspace' USING ERRCODE = 'check_violation', HINT = 'intelligence.assignee_invalid';
  END IF;
  NEW.triaged_by := actor; NEW.triaged_at := now(); NEW.updated_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER alerts_triage BEFORE UPDATE OR DELETE ON intelligence.alerts
  FOR EACH ROW EXECUTE FUNCTION intelligence.check_alert_change();

-- ---------------------------------------------------------------- maintenance
-- The worker's daily round, across tenants, in a worker session only:
-- authorisations past valid_until expire (their tasks pause); tasks past
-- ends_at end; observations past retention_until are deleted, or anonymised
-- when the tenant's policy says so or other records refer to them, unless a
-- legal hold covers them. A hold's scope names {"observation_ids": [...]},
-- {"collection_task_id": "..."} or {"workspace_id": "..."}.
CREATE POLICY maintenance ON intelligence.legal_authorisations FOR ALL TO thyron_owner
  USING (security.worker_session() AND current_setting('thyron.intel_maintenance', true) = 'on') WITH CHECK (security.worker_session());
CREATE POLICY maintenance ON intelligence.collection_tasks FOR ALL TO thyron_owner
  USING (security.worker_session() AND current_setting('thyron.intel_maintenance', true) = 'on') WITH CHECK (security.worker_session());
CREATE POLICY maintenance ON intelligence.observations FOR ALL TO thyron_owner
  USING (security.worker_session() AND current_setting('thyron.intel_maintenance', true) = 'on') WITH CHECK (security.worker_session());
CREATE POLICY maintenance ON intelligence.alerts FOR ALL TO thyron_owner
  USING (security.worker_session() AND current_setting('thyron.intel_maintenance', true) = 'on') WITH CHECK (security.worker_session());
CREATE POLICY maintenance ON intelligence.evidence_items FOR SELECT TO thyron_owner
  USING (security.worker_session() AND current_setting('thyron.intel_maintenance', true) = 'on');
CREATE POLICY maintenance ON compliance.retention_policies FOR SELECT TO thyron_owner
  USING (security.worker_session() AND current_setting('thyron.intel_maintenance', true) = 'on');
CREATE POLICY maintenance ON compliance.legal_holds FOR SELECT TO thyron_owner
  USING (security.worker_session() AND current_setting('thyron.intel_maintenance', true) = 'on');

CREATE OR REPLACE FUNCTION intelligence.held(o intelligence.observations) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM compliance.legal_holds h WHERE h.tenant_id = o.tenant_id AND h.released_at IS NULL
                   AND (h.scope->'observation_ids' ? o.id::text OR h.scope->>'collection_task_id' = o.collection_task_id::text
                        OR h.scope->>'workspace_id' = o.workspace_id::text))
$$;

CREATE OR REPLACE FUNCTION intelligence.run_maintenance() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE expired integer; ended integer; expired_list jsonb; ended_list jsonb; deleted integer := 0; anonymised integer := 0; held integer; o record; keep record; referenced boolean;
BEGIN
  IF NOT security.worker_session() THEN
    RAISE EXCEPTION 'maintenance runs in a worker session without tenant context' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM set_config('thyron.intel_maintenance', 'on', true);
  PERFORM set_config('thyron.intel_outer', 'on', true);
  WITH x AS (UPDATE intelligence.legal_authorisations SET status = 'expired' WHERE status = 'active' AND valid_until < current_date
             RETURNING id, tenant_id, workspace_id, reference)
  SELECT count(*), COALESCE(jsonb_agg(to_jsonb(x)), '[]') INTO expired, expired_list FROM x;
  WITH x AS (UPDATE intelligence.collection_tasks SET status = 'ended' WHERE status IN ('active', 'paused') AND ends_at < now()
             RETURNING id, tenant_id, workspace_id)
  SELECT count(*), COALESCE(jsonb_agg(to_jsonb(x)), '[]') INTO ended, ended_list FROM x;
  SELECT count(*) INTO held FROM intelligence.observations x WHERE x.retention_until < current_date AND x.anonymised_at IS NULL AND intelligence.held(x);
  FOR o IN SELECT * FROM intelligence.observations x WHERE x.retention_until < current_date AND x.anonymised_at IS NULL AND NOT intelligence.held(x)
           ORDER BY x.retention_until LIMIT 10000 FOR UPDATE SKIP LOCKED LOOP
    SELECT * INTO keep FROM intelligence.retention_for(o.tenant_id);
    referenced := EXISTS (SELECT 1 FROM intelligence.evidence_items e WHERE e.observation_id = o.id);
    IF keep.action = 'delete' AND NOT referenced THEN
      UPDATE intelligence.alerts SET observation_id = NULL WHERE observation_id = o.id;
      DELETE FROM intelligence.observations WHERE id = o.id;
      deleted := deleted + 1;
    ELSE
      UPDATE intelligence.observations SET content_ref = 'erased', summary = NULL, language = NULL, contains_personal_data = false, anonymised_at = now()
       WHERE id = o.id;
      anonymised := anonymised + 1;
    END IF;
  END LOOP;
  PERFORM set_config('thyron.intel_maintenance', '', true);
  PERFORM set_config('thyron.intel_outer', '', true);
  RETURN jsonb_build_object('authorisations_expired', expired, 'tasks_ended', ended, 'observations_deleted', deleted,
                            'observations_anonymised', anonymised, 'observations_held', held,
                            'expired', expired_list, 'ended', ended_list);
END
$$;
REVOKE ALL ON FUNCTION intelligence.run_maintenance() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION intelligence.run_maintenance() TO thyron_worker;

-- Observations change only by anonymisation in maintenance.
CREATE OR REPLACE FUNCTION intelligence.check_observation_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF COALESCE(current_setting('thyron.intel_maintenance', true), '') <> 'on' THEN
    RAISE EXCEPTION 'observations are changed only by retention' USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.immutable';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END
$$;
CREATE TRIGGER observations_retention_only BEFORE UPDATE OR DELETE ON intelligence.observations
  FOR EACH ROW EXECUTE FUNCTION intelligence.check_observation_change();

-- ---------------------------------------------------------------- analytics reports
ALTER TABLE analytics.reports
  ADD COLUMN period_start    timestamptz,
  ADD COLUMN period_end      timestamptz,
  ADD COLUMN idempotency_key text CHECK (idempotency_key ~ '^[A-Za-z0-9._:-]{8,128}$'),
  ADD COLUMN data            jsonb,
  ADD COLUMN error           text,
  ADD COLUMN finished_at     timestamptz,
  ADD CONSTRAINT reports_type CHECK (report_type IN ('communications_summary', 'publishing_activity', 'monitoring_summary')),
  ADD CONSTRAINT reports_title CHECK (length(title) BETWEEN 1 AND 200),
  ADD CONSTRAINT reports_period CHECK (period_end > period_start AND period_end - period_start <= interval '366 days'),
  ADD CONSTRAINT reports_ready CHECK ((status = 'ready') = (data IS NOT NULL));
CREATE UNIQUE INDEX reports_idempotency ON analytics.reports (tenant_id, idempotency_key) WHERE idempotency_key IS NOT NULL;

CREATE OR REPLACE FUNCTION analytics.check_report() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'reports are never deleted' USING ERRCODE = 'insufficient_privilege', HINT = 'analytics.immutable';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF current_user = 'thyron_app' THEN
      IF actor IS NULL OR NOT identity.actor_has_permission(NEW.tenant_id, NEW.workspace_id, 'analytics.read') THEN
        RAISE EXCEPTION 'only an analyst asks for reports' USING ERRCODE = 'insufficient_privilege', HINT = 'analytics.not_permitted';
      END IF;
      NEW.requested_by := actor;
    END IF;
    IF NOT security.module_enabled_in('analytics', NEW.workspace_id) THEN
      RAISE EXCEPTION 'module analytics is not licensed for this workspace' USING ERRCODE = 'insufficient_privilege', HINT = 'commercial.module_not_enabled';
    END IF;
    IF NEW.period_start IS NULL OR NEW.period_end IS NULL THEN
      RAISE EXCEPTION 'a report covers a period' USING ERRCODE = 'check_violation', HINT = 'analytics.period_invalid';
    END IF;
    NEW.status := 'requested'; NEW.data := NULL; NEW.error := NULL; NEW.finished_at := NULL; NEW.storage_ref := NULL; NEW.created_at := now();
    RETURN NEW;
  END IF;
  IF COALESCE(current_setting('thyron.report_build', true), '') <> OLD.id::text THEN
    RAISE EXCEPTION 'reports are built only by the worker' USING ERRCODE = 'insufficient_privilege', HINT = 'analytics.immutable';
  END IF;
  IF NEW.report_type <> OLD.report_type OR NEW.title <> OLD.title OR NEW.workspace_id <> OLD.workspace_id OR NEW.requested_by <> OLD.requested_by
     OR NEW.period_start <> OLD.period_start OR NEW.period_end <> OLD.period_end OR OLD.status IN ('ready', 'failed') THEN
    RAISE EXCEPTION 'a report''s request never changes, and a finished report is final' USING ERRCODE = 'check_violation', HINT = 'analytics.immutable';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER reports_authority BEFORE INSERT OR UPDATE OR DELETE ON analytics.reports
  FOR EACH ROW EXECUTE FUNCTION analytics.check_report();
GRANT INSERT (tenant_id, workspace_id, report_type, title, period_start, period_end, idempotency_key, requested_by) ON analytics.reports TO thyron_app;
REVOKE UPDATE ON analytics.reports FROM thyron_app, thyron_worker;
REVOKE INSERT ON analytics.reports FROM thyron_worker;

CREATE POLICY queue_read ON analytics.reports FOR SELECT TO thyron_owner USING (status IN ('requested', 'generating') AND security.worker_session());
CREATE POLICY queue_lock ON analytics.reports FOR UPDATE TO thyron_owner USING (status = 'requested' AND security.worker_session()) WITH CHECK (false);

CREATE OR REPLACE FUNCTION analytics.next_report() RETURNS TABLE (report_id uuid, tenant_id uuid, workspace_id uuid, requested_by uuid)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT r.id, r.tenant_id, r.workspace_id, r.requested_by FROM analytics.reports r
   WHERE r.status = 'requested' AND security.worker_session() ORDER BY r.created_at LIMIT 1 FOR UPDATE SKIP LOCKED
$$;
REVOKE ALL ON FUNCTION analytics.next_report() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION analytics.next_report() TO thyron_worker;

-- Builds a report from the workspace's own data, as aggregates only: counts
-- by status, platform, module, language, severity and day. No content text,
-- no observation, no person and no account identifier beyond the workspace's
-- own official accounts appears in it (NFR-PR-02; specification 19 G-12).
-- Called by the worker in the report's tenant and workspace context.
CREATE OR REPLACE FUNCTION analytics.build_report(p_report uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE r record; d jsonb; s timestamptz; e timestamptz;
BEGIN
  SELECT * INTO r FROM analytics.reports WHERE id = p_report FOR UPDATE;
  IF r.id IS NULL OR r.workspace_id::text <> current_setting('app.workspace_id', true) THEN
    RAISE EXCEPTION 'no such report in this workspace' USING ERRCODE = 'check_violation', HINT = 'analytics.not_found';
  END IF;
  IF r.status NOT IN ('requested', 'generating') THEN
    RAISE EXCEPTION 'the report is finished' USING ERRCODE = 'check_violation', HINT = 'analytics.immutable';
  END IF;
  PERFORM set_config('thyron.report_build', r.id::text, true);
  IF NOT security.module_enabled_in('analytics', r.workspace_id) THEN
    UPDATE analytics.reports SET status = 'failed', error = 'commercial.module_not_enabled', finished_at = now() WHERE id = r.id;
    PERFORM set_config('thyron.report_build', '', true);
    RETURN 'failed';
  END IF;
  s := r.period_start; e := r.period_end;
  d := jsonb_build_object('report_type', r.report_type, 'workspace_id', r.workspace_id, 'period_start', s, 'period_end', e, 'generated_at', now());
  IF r.report_type IN ('communications_summary', 'publishing_activity') THEN
    d := d || jsonb_build_object(
      'publications', (SELECT count(*) FROM publishing.receipts x JOIN publishing.jobs j ON j.id = x.job_id
                        WHERE j.workspace_id = r.workspace_id AND x.published_at >= s AND x.published_at < e),
      'publications_by_platform', COALESCE((SELECT jsonb_object_agg(code, n) FROM (
          SELECT p.code, count(*) AS n FROM publishing.receipts x JOIN publishing.jobs j ON j.id = x.job_id
            JOIN accounts.social_accounts a ON a.id = j.account_id JOIN global.platforms p ON p.id = a.platform_id
           WHERE j.workspace_id = r.workspace_id AND x.published_at >= s AND x.published_at < e GROUP BY p.code) z), '{}'),
      'publications_by_day', COALESCE((SELECT jsonb_object_agg(day, n) FROM (
          SELECT to_char(x.published_at, 'YYYY-MM-DD') AS day, count(*) AS n FROM publishing.receipts x JOIN publishing.jobs j ON j.id = x.job_id
           WHERE j.workspace_id = r.workspace_id AND x.published_at >= s AND x.published_at < e GROUP BY 1) z), '{}'),
      'jobs_by_status', COALESCE((SELECT jsonb_object_agg(status, n) FROM (
          SELECT j.status, count(*) AS n FROM publishing.jobs j WHERE j.workspace_id = r.workspace_id AND j.created_at >= s AND j.created_at < e GROUP BY 1) z), '{}'),
      'takedowns', (SELECT count(*) FROM publishing.receipts x JOIN publishing.jobs j ON j.id = x.job_id
                     WHERE j.workspace_id = r.workspace_id AND x.withdrawn_at >= s AND x.withdrawn_at < e),
      'impressions', (SELECT sum(m.value) FROM analytics.metrics m WHERE m.workspace_id = r.workspace_id AND m.metric_code = 'impressions'
                       AND m.measured_at >= s AND m.measured_at < e),
      'engagements', (SELECT sum(m.value) FROM analytics.metrics m WHERE m.workspace_id = r.workspace_id AND m.metric_code = 'engagements'
                       AND m.measured_at >= s AND m.measured_at < e));
  END IF;
  IF r.report_type = 'communications_summary' THEN
    d := d || jsonb_build_object(
      'items_by_status', COALESCE((SELECT jsonb_object_agg(status, n) FROM (
          SELECT c.status, count(*) AS n FROM content.assets c WHERE c.workspace_id = r.workspace_id GROUP BY 1) z), '{}'),
      'decisions', COALESCE((SELECT jsonb_object_agg(decision, n) FROM (
          SELECT a.decision, count(*) AS n FROM editorial.approvals a WHERE a.workspace_id = r.workspace_id AND a.created_at >= s AND a.created_at < e GROUP BY 1) z), '{}'),
      'corrections', (SELECT count(*) FROM editorial.corrections c WHERE c.workspace_id = r.workspace_id AND c.created_at >= s AND c.created_at < e),
      'withdrawals', (SELECT count(*) FROM editorial.withdrawals w WHERE w.workspace_id = r.workspace_id AND w.created_at >= s AND w.created_at < e),
      'ai_drafts', (SELECT count(*) FROM content.versions v WHERE v.workspace_id = r.workspace_id AND v.ai_generated AND v.created_at >= s AND v.created_at < e));
  END IF;
  IF r.report_type = 'monitoring_summary' THEN
    d := d || jsonb_build_object(
      'observations', (SELECT count(*) FROM intelligence.observations o WHERE o.workspace_id = r.workspace_id AND o.observed_at >= s AND o.observed_at < e),
      'observations_by_module', COALESCE((SELECT jsonb_object_agg(module_code, n) FROM (
          SELECT t.module_code, count(*) AS n FROM intelligence.observations o JOIN intelligence.collection_tasks t ON t.id = o.collection_task_id
           WHERE o.workspace_id = r.workspace_id AND o.observed_at >= s AND o.observed_at < e GROUP BY 1) z), '{}'),
      'observations_by_language', COALESCE((SELECT jsonb_object_agg(COALESCE(language, 'unknown'), n) FROM (
          SELECT o.language, count(*) AS n FROM intelligence.observations o
           WHERE o.workspace_id = r.workspace_id AND o.observed_at >= s AND o.observed_at < e GROUP BY 1) z), '{}'),
      'observations_by_source_type', COALESCE((SELECT jsonb_object_agg(source_type, n) FROM (
          SELECT so.source_type, count(*) AS n FROM intelligence.observations o JOIN intelligence.sources so ON so.id = o.source_id
           WHERE o.workspace_id = r.workspace_id AND o.observed_at >= s AND o.observed_at < e GROUP BY 1) z), '{}'),
      'alerts_by_severity', COALESCE((SELECT jsonb_object_agg(severity, n) FROM (
          SELECT a.severity, count(*) AS n FROM intelligence.alerts a WHERE a.workspace_id = r.workspace_id AND a.created_at >= s AND a.created_at < e GROUP BY 1) z), '{}'),
      'alerts_by_status', COALESCE((SELECT jsonb_object_agg(status, n) FROM (
          SELECT a.status, count(*) AS n FROM intelligence.alerts a WHERE a.workspace_id = r.workspace_id AND a.created_at >= s AND a.created_at < e GROUP BY 1) z), '{}'),
      'active_tasks', (SELECT count(*) FROM intelligence.collection_tasks t WHERE t.workspace_id = r.workspace_id AND t.status = 'active'));
  END IF;
  UPDATE analytics.reports SET status = 'ready', data = d, finished_at = now() WHERE id = r.id;
  PERFORM set_config('thyron.report_build', '', true);
  RETURN 'ready';
END
$$;
REVOKE ALL ON FUNCTION analytics.build_report(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION analytics.build_report(uuid) TO thyron_worker;

-- Metrics read from the platforms (analytics collectors) are written only by the worker.
CREATE OR REPLACE FUNCTION analytics.record_metric(p_metric text, p_dimension jsonb, p_value numeric, p_measured_at timestamptz) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF p_metric NOT IN ('impressions', 'engagements', 'followers', 'reach') THEN
    RAISE EXCEPTION 'unknown metric %', p_metric USING ERRCODE = 'check_violation', HINT = 'analytics.metric_invalid';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_object_keys(p_dimension) k WHERE k NOT IN ('account_id', 'asset_id', 'platform')) THEN
    RAISE EXCEPTION 'metrics are aggregates by account, content item or platform' USING ERRCODE = 'check_violation', HINT = 'analytics.metric_invalid';
  END IF;
  INSERT INTO analytics.metrics (tenant_id, workspace_id, metric_code, dimension, value, measured_at)
  VALUES (security.current_tenant_id(), security.current_workspace_id(), p_metric, p_dimension, p_value, p_measured_at);
END
$$;
REVOKE ALL ON FUNCTION analytics.record_metric(text, jsonb, numeric, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION analytics.record_metric(text, jsonb, numeric, timestamptz) TO thyron_worker;

-- ---------------------------------------------------------------- privileges
REVOKE UPDATE ON intelligence.legal_authorisations, intelligence.collection_tasks, intelligence.alerts, intelligence.sources FROM thyron_app, thyron_worker;
REVOKE INSERT ON intelligence.legal_authorisations, intelligence.collection_tasks, intelligence.sources FROM thyron_worker;
GRANT UPDATE (status, revoke_reason, verification_note) ON intelligence.legal_authorisations TO thyron_app;
GRANT UPDATE (status, stop_reason) ON intelligence.collection_tasks TO thyron_app;
GRANT UPDATE (status, assigned_to, note) ON intelligence.alerts TO thyron_app;
GRANT UPDATE (name, access_terms, reliability, status) ON intelligence.sources TO thyron_app;

RESET ROLE;
