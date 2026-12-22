-- THYRON database migration 0019: the publishing engine (M8, ADR-0031; F-010,
-- F-011, S-004; specification 04 §8, 07 §3.6).
--
--   * A publishing job is created only by a person holding publishing.create,
--     for the approved latest version of an approved or published item
--     (migrations 0005, 0018), with an optional campaign of the same workspace
--     and a schedule within a year.
--   * Only the publishing worker moves a job, and only through the functions
--     below, which check the gate again when a job starts, count every
--     attempt, respect the platform's and the account's rate limits, and hold
--     (never fail) jobs while a kill switch is on.
--   * An attempt ends succeeded (a receipt, the job completed, the item
--     published), failed (retried with backoff while the platform says it
--     may be, up to 5 attempts) or ambiguous. An ambiguous job is never
--     retried blindly: it is retried only after a reconciliation against the
--     platform found no publication, and completed if one was found.
--   * Withdrawn content asks the worker to take its live posts down where
--     the platform allows it.
SET ROLE thyron_owner;

-- ---------------------------------------------------------------- jobs
ALTER TABLE publishing.jobs
  ADD COLUMN attempts_made   smallint NOT NULL DEFAULT 0 CHECK (attempts_made BETWEEN 0 AND 5),
  ADD COLUMN next_attempt_at timestamptz,
  ADD COLUMN last_error      text CHECK (last_error IS NULL OR length(last_error) <= 1000),
  ADD COLUMN started_at      timestamptz,
  ADD COLUMN finished_at     timestamptz,
  ADD COLUMN cancelled_by    uuid REFERENCES identity.users(id),
  ADD COLUMN cancelled_at    timestamptz,
  ADD COLUMN updated_at      timestamptz NOT NULL DEFAULT now(),
  ADD CONSTRAINT jobs_idempotency_key_format CHECK (length(idempotency_key) BETWEEN 8 AND 300);
CREATE INDEX jobs_queue ON publishing.jobs (COALESCE(next_attempt_at, scheduled_at, created_at)) WHERE status IN ('queued', 'ambiguous');
CREATE INDEX jobs_account ON publishing.jobs (account_id, status);

ALTER TABLE publishing.attempts
  ADD COLUMN error_code text CHECK (error_code IS NULL OR error_code ~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$'),
  ADD COLUMN retryable  boolean,
  ADD CONSTRAINT attempts_error_length CHECK (error IS NULL OR length(error) <= 1000),
  ADD CONSTRAINT attempts_max CHECK (attempt_no <= 5);
CREATE INDEX attempts_started ON publishing.attempts (job_id, started_at);

ALTER TABLE publishing.receipts
  ADD COLUMN external_url    text CHECK (external_url IS NULL OR (external_url ~ '^https://' AND length(external_url) <= 2000)),
  ADD COLUMN takedown_status text NOT NULL DEFAULT 'none' CHECK (takedown_status IN ('none', 'pending', 'removed', 'unsupported', 'failed')),
  ADD COLUMN takedown_error  text CHECK (takedown_error IS NULL OR length(takedown_error) <= 1000),
  ADD COLUMN created_at      timestamptz NOT NULL DEFAULT now(),
  ADD CONSTRAINT receipts_external_id_length CHECK (length(external_post_id) BETWEEN 1 AND 300);

-- What the worker learnt when it asked the platform about an ambiguous attempt.
CREATE TABLE publishing.reconciliations (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id        uuid NOT NULL,
    workspace_id     uuid NOT NULL,
    job_id           uuid NOT NULL,
    attempt_no       smallint NOT NULL,
    result           text NOT NULL CHECK (result IN ('found', 'not_found', 'unknown')),
    external_post_id text CHECK (external_post_id IS NULL OR length(external_post_id) BETWEEN 1 AND 300),
    detail           text CHECK (detail IS NULL OR length(detail) <= 1000),
    checked_at       timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (job_id, tenant_id) REFERENCES publishing.jobs(id, tenant_id),
    CHECK ((result = 'found') = (external_post_id IS NOT NULL))
);
ALTER TABLE publishing.reconciliations ENABLE ROW LEVEL SECURITY;
ALTER TABLE publishing.reconciliations FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON publishing.reconciliations TO thyron_app, thyron_worker, thyron_owner
  USING (tenant_id = security.current_tenant_id() AND (security.tenant_scope() OR workspace_id = security.current_workspace_id()))
  WITH CHECK (tenant_id = security.current_tenant_id() AND (security.tenant_scope() OR workspace_id = security.current_workspace_id()));
CREATE TRIGGER reconciliations_append_only BEFORE UPDATE OR DELETE ON publishing.reconciliations
  FOR EACH ROW EXECUTE FUNCTION security.forbid_change();
CREATE TRIGGER attempts_no_delete BEFORE DELETE ON publishing.attempts
  FOR EACH ROW EXECUTE FUNCTION security.forbid_change();
CREATE TRIGGER receipts_no_delete BEFORE DELETE ON publishing.receipts
  FOR EACH ROW EXECUTE FUNCTION security.forbid_change();
CREATE TRIGGER jobs_no_delete BEFORE DELETE ON publishing.jobs
  FOR EACH ROW EXECUTE FUNCTION security.forbid_change();

-- ---------------------------------------------------------------- the gate
-- Why a job may not go out now: null when it may; a problem code otherwise.
-- 'publishing.held' (a kill switch) holds the job; any other code fails it.
CREATE OR REPLACE FUNCTION publishing.gate_reason(p_job uuid) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE j record; a record; acc record; item record;
BEGIN
  SELECT * INTO j FROM publishing.jobs WHERE id = p_job;
  SELECT version_id, decision INTO a FROM editorial.approvals WHERE id = j.approval_id;
  IF a.version_id IS DISTINCT FROM j.version_id OR a.decision <> 'approved' THEN
    RETURN 'publishing.approval_mismatch';
  END IF;
  SELECT s.workspace_id, s.ownership_status, s.connection_status, s.publishing_suspended INTO acc FROM accounts.social_accounts s WHERE s.id = j.account_id;
  IF acc.publishing_suspended OR EXISTS (SELECT 1 FROM organisation.tenants t WHERE t.id = j.tenant_id AND t.publishing_suspended) THEN
    RETURN 'publishing.held';
  END IF;
  IF acc.workspace_id <> j.workspace_id OR acc.ownership_status <> 'verified' OR acc.connection_status <> 'connected' THEN
    RETURN 'publishing.account_not_connected';
  END IF;
  IF NOT security.module_enabled_in('comms_ops', j.workspace_id) THEN
    RETURN 'commercial.module_not_enabled';
  END IF;
  SELECT s.status, v.version_number, (SELECT max(version_number) FROM content.versions x WHERE x.asset_id = v.asset_id) AS latest INTO item
    FROM content.versions v JOIN content.assets s ON s.id = v.asset_id WHERE v.id = j.version_id;
  IF item.status NOT IN ('approved', 'published') OR item.version_number <> item.latest THEN
    RETURN 'publishing.not_approved_item';
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION publishing.gate_reason(uuid) FROM PUBLIC;

-- Whether the account may publish once more now: the platform's per-account
-- `publish` limit (global.platform_rate_limits) and the customer's own
-- `posts_per_day` (accounts.social_accounts.publishing_limits).
CREATE OR REPLACE FUNCTION publishing.rate_ok(p_account uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT NOT EXISTS (
           SELECT 1 FROM accounts.social_accounts s JOIN global.platform_rate_limits l ON l.platform_id = s.platform_id
            WHERE s.id = p_account AND l.scope = 'per_account' AND l.operation = 'publish'
              AND (SELECT count(*) FROM publishing.attempts t JOIN publishing.jobs j ON j.id = t.job_id
                    WHERE j.account_id = p_account AND t.started_at > now() - make_interval(secs => l.window_seconds)) >= l.max_requests)
     AND NOT EXISTS (
           SELECT 1 FROM accounts.social_accounts s
            WHERE s.id = p_account AND s.publishing_limits ? 'posts_per_day'
              AND (SELECT count(*) FROM publishing.attempts t JOIN publishing.jobs j ON j.id = t.job_id
                    WHERE j.account_id = p_account AND t.started_at > now() - interval '1 day') >= (s.publishing_limits->>'posts_per_day')::integer)
$$;
REVOKE ALL ON FUNCTION publishing.rate_ok(uuid) FROM PUBLIC;

-- ---------------------------------------------------------------- the request gate (migration 0018), with problem codes
-- The same checks as migration 0018, each refusal now naming its problem
-- code so the API can say which check refused the request.
CREATE OR REPLACE FUNCTION publishing.check_job() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE a record; acc record; item record;
BEGIN
  SELECT version_id, decision INTO a FROM editorial.approvals WHERE id = NEW.approval_id;
  IF a.version_id IS DISTINCT FROM NEW.version_id OR a.decision <> 'approved' THEN
    RAISE EXCEPTION 'publishing requires an approval of this exact version' USING ERRCODE = 'insufficient_privilege', HINT = 'publishing.approval_mismatch';
  END IF;
  SELECT workspace_id, ownership_status, connection_status, publishing_suspended INTO acc
    FROM accounts.social_accounts WHERE id = NEW.account_id;
  IF acc.publishing_suspended OR EXISTS (
       SELECT 1 FROM organisation.tenants t WHERE t.id = NEW.tenant_id AND t.publishing_suspended) THEN
    RAISE EXCEPTION 'publishing is suspended for this tenant or account' USING ERRCODE = 'insufficient_privilege', HINT = 'publishing.held';
  END IF;
  IF acc.workspace_id <> NEW.workspace_id THEN
    RAISE EXCEPTION 'account belongs to another workspace' USING ERRCODE = 'insufficient_privilege', HINT = 'publishing.account_mismatch';
  END IF;
  IF acc.ownership_status <> 'verified' OR acc.connection_status <> 'connected' THEN
    RAISE EXCEPTION 'account is not verified and connected' USING ERRCODE = 'check_violation', HINT = 'publishing.account_not_connected';
  END IF;
  IF NOT security.module_enabled('comms_ops') THEN
    RAISE EXCEPTION 'module comms_ops is not licensed for this tenant or workspace' USING ERRCODE = 'insufficient_privilege', HINT = 'commercial.module_not_enabled';
  END IF;
  SELECT s.status, v.version_number, (SELECT max(version_number) FROM content.versions x WHERE x.asset_id = v.asset_id) AS latest INTO item
    FROM content.versions v JOIN content.assets s ON s.id = v.asset_id WHERE v.id = NEW.version_id;
  IF item.status NOT IN ('approved', 'published') OR item.version_number <> item.latest THEN
    RAISE EXCEPTION 'only the approved latest version of an approved or published item is published'
      USING ERRCODE = 'check_violation', HINT = 'publishing.not_approved_item';
  END IF;
  RETURN NEW;
END
$$;

-- ---------------------------------------------------------------- campaigns
-- A campaign carries the attribution and sponsor disclosure published with
-- every post (specification 09 §1 B). It is part of the publication record,
-- so it is never changed; a different attribution is a new campaign.
ALTER TABLE publishing.campaigns
  ADD COLUMN objective text CHECK (length(objective) <= 2000),
  ADD CONSTRAINT campaigns_name_length CHECK (length(name) BETWEEN 1 AND 200),
  ADD CONSTRAINT campaigns_attribution_length CHECK (length(attribution_statement) <= 500),
  ADD CONSTRAINT campaigns_sponsor_length CHECK (sponsor_disclosure IS NULL OR length(sponsor_disclosure) BETWEEN 1 AND 500);
CREATE OR REPLACE FUNCTION publishing.check_campaign() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'a campaign is part of the publication record and never changes' USING ERRCODE = 'insufficient_privilege', HINT = 'publishing.immutable';
  END IF;
  IF current_user = 'thyron_app' THEN
    IF actor IS NULL OR NOT (identity.actor_has_permission(NEW.tenant_id, NEW.workspace_id, 'publishing.create')
                             OR identity.actor_has_permission(NEW.tenant_id, NEW.workspace_id, 'approval.decide')) THEN
      RAISE EXCEPTION 'only a publishing operator or an editorial manager creates campaigns in this workspace'
        USING ERRCODE = 'insufficient_privilege', HINT = 'publishing.not_permitted';
    END IF;
    NEW.created_by := actor;
  END IF;
  NEW.created_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER campaigns_authority BEFORE INSERT OR UPDATE OR DELETE ON publishing.campaigns
  FOR EACH ROW EXECUTE FUNCTION publishing.check_campaign();

-- ---------------------------------------------------------------- creating and cancelling
CREATE OR REPLACE FUNCTION publishing.check_job_request() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid;
BEGIN
  IF current_user = 'thyron_app' THEN
    IF actor IS NULL OR NOT identity.actor_has_permission(NEW.tenant_id, NEW.workspace_id, 'publishing.create') THEN
      RAISE EXCEPTION 'only a person holding publishing.create queues publishing in this workspace' USING ERRCODE = 'insufficient_privilege', HINT = 'publishing.not_permitted';
    END IF;
    NEW.created_by := actor;
  END IF;
  IF NEW.campaign_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM publishing.campaigns c WHERE c.id = NEW.campaign_id AND c.tenant_id = NEW.tenant_id
                                                     AND c.workspace_id = NEW.workspace_id) THEN
    RAISE EXCEPTION 'the campaign belongs to another workspace' USING ERRCODE = 'check_violation', HINT = 'publishing.campaign_mismatch';
  END IF;
  IF NEW.scheduled_at IS NOT NULL AND (NEW.scheduled_at < now() - interval '5 minutes' OR NEW.scheduled_at > now() + interval '1 year') THEN
    RAISE EXCEPTION 'a schedule is from now to one year ahead' USING ERRCODE = 'check_violation', HINT = 'publishing.schedule_invalid';
  END IF;
  NEW.status := 'queued';
  NEW.attempts_made := 0;
  NEW.next_attempt_at := NULL; NEW.last_error := NULL; NEW.started_at := NULL; NEW.finished_at := NULL;
  NEW.cancelled_by := NULL; NEW.cancelled_at := NULL;
  NEW.created_at := now(); NEW.updated_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER jobs_authority BEFORE INSERT ON publishing.jobs
  FOR EACH ROW EXECUTE FUNCTION publishing.check_job_request();

-- A job's request never changes. Its progress changes only through the
-- worker's functions below (which set thyron.publishing_job), and people
-- only cancel a queued job: the requester, a holder of publishing.create, or
-- an editorial manager (approval.decide).
CREATE OR REPLACE FUNCTION publishing.check_job_change() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid;
BEGIN
  IF NEW.tenant_id <> OLD.tenant_id OR NEW.workspace_id <> OLD.workspace_id OR NEW.campaign_id IS DISTINCT FROM OLD.campaign_id
     OR NEW.version_id <> OLD.version_id OR NEW.account_id <> OLD.account_id OR NEW.approval_id <> OLD.approval_id
     OR NEW.idempotency_key <> OLD.idempotency_key OR NEW.scheduled_at IS DISTINCT FROM OLD.scheduled_at
     OR NEW.created_by <> OLD.created_by OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'a publishing job''s request never changes' USING ERRCODE = 'check_violation', HINT = 'publishing.immutable';
  END IF;
  IF COALESCE(current_setting('thyron.publishing_job', true), '') = OLD.id::text THEN
    NEW.updated_at := now();
    RETURN NEW;
  END IF;
  IF OLD.status = 'queued' AND NEW.status = 'cancelled'
     AND NEW.attempts_made = OLD.attempts_made AND NEW.next_attempt_at IS NOT DISTINCT FROM OLD.next_attempt_at
     AND NEW.last_error IS NOT DISTINCT FROM OLD.last_error AND NEW.started_at IS NOT DISTINCT FROM OLD.started_at
     AND NEW.finished_at IS NOT DISTINCT FROM OLD.finished_at THEN
    IF current_user = 'thyron_app' AND (actor IS NULL OR NOT (actor = OLD.created_by
         OR identity.actor_has_permission(OLD.tenant_id, OLD.workspace_id, 'publishing.create')
         OR identity.actor_has_permission(OLD.tenant_id, OLD.workspace_id, 'approval.decide'))) THEN
      RAISE EXCEPTION 'your role cannot cancel this job' USING ERRCODE = 'insufficient_privilege', HINT = 'publishing.not_permitted';
    END IF;
    IF current_user NOT IN ('thyron_app', 'thyron_owner') THEN
      RAISE EXCEPTION 'only a person cancels a job' USING ERRCODE = 'insufficient_privilege', HINT = 'publishing.not_permitted';
    END IF;
    NEW.cancelled_by := actor;
    NEW.cancelled_at := now();
    NEW.finished_at := now();
    NEW.updated_at := now();
    RETURN NEW;
  END IF;
  IF OLD.status <> 'queued' AND NEW.status = 'cancelled' THEN
    RAISE EXCEPTION 'only a queued job is cancelled (it is %)', OLD.status USING ERRCODE = 'check_violation', HINT = 'publishing.not_cancellable';
  END IF;
  RAISE EXCEPTION 'a job''s progress is recorded only by the publishing worker' USING ERRCODE = 'insufficient_privilege', HINT = 'publishing.not_permitted';
END
$$;
CREATE TRIGGER jobs_change BEFORE UPDATE ON publishing.jobs
  FOR EACH ROW EXECUTE FUNCTION publishing.check_job_change();

-- Attempts and receipts are written only by the functions below.
CREATE OR REPLACE FUNCTION publishing.by_worker_functions() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF COALESCE(current_setting('thyron.publishing_job', true), '') <> NEW.job_id::text THEN
    RAISE EXCEPTION '% is recorded only by the publishing worker', TG_TABLE_NAME USING ERRCODE = 'insufficient_privilege', HINT = 'publishing.not_permitted';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER attempts_by_worker BEFORE INSERT OR UPDATE ON publishing.attempts
  FOR EACH ROW EXECUTE FUNCTION publishing.by_worker_functions();
CREATE TRIGGER receipts_by_worker BEFORE INSERT OR UPDATE ON publishing.receipts
  FOR EACH ROW EXECUTE FUNCTION publishing.by_worker_functions();
CREATE TRIGGER reconciliations_by_worker BEFORE INSERT ON publishing.reconciliations
  FOR EACH ROW EXECUTE FUNCTION publishing.by_worker_functions();

-- ---------------------------------------------------------------- the worker's queue
CREATE POLICY queue_read ON publishing.jobs FOR SELECT TO thyron_owner
  USING (COALESCE(current_setting('app.tenant_id', true), '') = '');
CREATE POLICY queue_lock ON publishing.jobs FOR UPDATE TO thyron_owner
  USING (status IN ('queued', 'ambiguous', 'started') AND COALESCE(current_setting('app.tenant_id', true), '') = '')
  WITH CHECK (false);
CREATE POLICY queue_read ON publishing.receipts FOR SELECT TO thyron_owner
  USING (takedown_status = 'pending' AND COALESCE(current_setting('app.tenant_id', true), '') = '');
CREATE POLICY queue_lock ON publishing.receipts FOR UPDATE TO thyron_owner
  USING (takedown_status = 'pending' AND COALESCE(current_setting('app.tenant_id', true), '') = '')
  WITH CHECK (false);
CREATE POLICY queue_read ON accounts.social_accounts FOR SELECT TO thyron_owner
  USING (COALESCE(current_setting('app.tenant_id', true), '') = '');
CREATE POLICY queue_read ON organisation.tenants FOR SELECT TO thyron_owner
  USING (COALESCE(current_setting('app.tenant_id', true), '') = '');
CREATE POLICY queue_read ON publishing.attempts FOR SELECT TO thyron_owner
  USING (COALESCE(current_setting('app.tenant_id', true), '') = '');

-- The next job due: queued, its time come, not held by a kill switch and
-- within its account's rate limits; ambiguous and due for reconciliation; or
-- started more than 15 minutes ago by a worker that stopped (the worker then
-- records that attempt as ambiguous). Locked for the caller's transaction
-- (FOR UPDATE SKIP LOCKED).
CREATE OR REPLACE FUNCTION publishing.next_job() RETURNS TABLE (job_id uuid, tenant_id uuid, workspace_id uuid, status text, created_by uuid)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT j.id, j.tenant_id, j.workspace_id, j.status, j.created_by FROM publishing.jobs j
   WHERE (j.status = 'started' AND j.updated_at < now() - interval '15 minutes')
      OR (j.status IN ('queued', 'ambiguous')
     AND COALESCE(j.next_attempt_at, j.scheduled_at, j.created_at) <= now()
     AND (j.status = 'ambiguous' OR (
           NOT EXISTS (SELECT 1 FROM accounts.social_accounts s WHERE s.id = j.account_id AND s.publishing_suspended)
       AND NOT EXISTS (SELECT 1 FROM organisation.tenants t WHERE t.id = j.tenant_id AND t.publishing_suspended)
       AND publishing.rate_ok(j.account_id))))
   ORDER BY COALESCE(j.next_attempt_at, j.scheduled_at, j.created_at), j.id
   LIMIT 1 FOR UPDATE OF j SKIP LOCKED
$$;
REVOKE ALL ON FUNCTION publishing.next_job() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION publishing.next_job() TO thyron_worker;

CREATE OR REPLACE FUNCTION publishing.next_takedown() RETURNS TABLE (receipt_id uuid, tenant_id uuid, workspace_id uuid)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT r.id, r.tenant_id, r.workspace_id FROM publishing.receipts r WHERE r.takedown_status = 'pending'
   ORDER BY r.published_at, r.id LIMIT 1 FOR UPDATE SKIP LOCKED
$$;
REVOKE ALL ON FUNCTION publishing.next_takedown() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION publishing.next_takedown() TO thyron_worker;

-- ---------------------------------------------------------------- the worker's steps
-- Each runs in the job's tenant context, for a job of that tenant. Only the
-- worker may execute them; worker_job itself is executable by no one.
CREATE OR REPLACE FUNCTION publishing.worker_job(p_job uuid) RETURNS publishing.jobs
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE j publishing.jobs;
BEGIN
  SELECT * INTO j FROM publishing.jobs WHERE id = p_job AND tenant_id = security.current_tenant_id() FOR UPDATE;
  IF j.id IS NULL THEN
    RAISE EXCEPTION 'no such publishing job' USING ERRCODE = 'check_violation', HINT = 'publishing.not_found';
  END IF;
  PERFORM set_config('thyron.publishing_job', p_job::text, true);
  RETURN j;
END
$$;
REVOKE ALL ON FUNCTION publishing.worker_job(uuid) FROM PUBLIC;

-- Starts the next attempt of a queued job. Returns the attempt number, or
-- null with the job left queued (held, rate-limited) or failed (the gate
-- refused it), and the reason.
CREATE OR REPLACE FUNCTION publishing.start_attempt(p_job uuid, OUT attempt_no smallint, OUT reason text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE j publishing.jobs := publishing.worker_job(p_job);
BEGIN
  IF j.status <> 'queued' THEN
    RAISE EXCEPTION 'only a queued job starts (it is %)', j.status USING ERRCODE = 'check_violation', HINT = 'publishing.not_queued';
  END IF;
  reason := publishing.gate_reason(p_job);
  IF reason = 'publishing.held' THEN
    UPDATE publishing.jobs SET next_attempt_at = now() + interval '1 minute' WHERE id = p_job;
    RETURN;
  ELSIF reason IS NOT NULL THEN
    UPDATE publishing.jobs SET status = 'failed', last_error = reason, finished_at = now() WHERE id = p_job;
    RETURN;
  ELSIF NOT publishing.rate_ok(j.account_id) THEN
    reason := 'publishing.rate_limited';
    UPDATE publishing.jobs SET next_attempt_at = now() + interval '5 minutes' WHERE id = p_job;
    RETURN;
  ELSIF j.attempts_made >= 5 THEN
    reason := 'publishing.attempts_exhausted';
    UPDATE publishing.jobs SET status = 'failed', last_error = reason, finished_at = now() WHERE id = p_job;
    RETURN;
  END IF;
  attempt_no := j.attempts_made + 1;
  UPDATE publishing.jobs SET status = 'started', attempts_made = attempt_no, started_at = COALESCE(started_at, now()), next_attempt_at = NULL WHERE id = p_job;
  INSERT INTO publishing.attempts (tenant_id, workspace_id, job_id, attempt_no) VALUES (j.tenant_id, j.workspace_id, p_job, attempt_no);
END
$$;
REVOKE ALL ON FUNCTION publishing.start_attempt(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION publishing.start_attempt(uuid) TO thyron_worker;

-- A publication the platform confirmed: the receipt, the job completed, the
-- item published (or, if it was withdrawn meanwhile, the post to be taken down).
CREATE OR REPLACE FUNCTION publishing.record_receipt(j publishing.jobs, p_external_id text, p_url text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE rid uuid; asset uuid; st text;
BEGIN
  SELECT v.asset_id, s.status INTO asset, st FROM content.versions v JOIN content.assets s ON s.id = v.asset_id WHERE v.id = j.version_id;
  INSERT INTO publishing.receipts (tenant_id, workspace_id, job_id, external_post_id, external_url, published_at, takedown_status)
  VALUES (j.tenant_id, j.workspace_id, j.id, p_external_id, p_url, now(), CASE WHEN st = 'withdrawn' THEN 'pending' ELSE 'none' END)
  RETURNING id INTO rid;
  UPDATE publishing.jobs SET status = 'completed', finished_at = now(), last_error = NULL, next_attempt_at = NULL WHERE id = j.id;
  IF st = 'approved' THEN
    PERFORM content.move_item(asset, 'published', NULL);
  END IF;
  RETURN rid;
END
$$;
REVOKE ALL ON FUNCTION publishing.record_receipt(publishing.jobs, text, text) FROM PUBLIC;

-- Ends the running attempt. succeeded needs the platform's post id; failed is
-- retried (1, 2, 4, 8 minutes, or the platform's retry-after) while the
-- platform says it may be and attempts remain; ambiguous waits for reconciliation.
CREATE OR REPLACE FUNCTION publishing.finish_attempt(p_job uuid, p_outcome text, p_error_code text, p_error text, p_retryable boolean,
                                                     p_external_id text, p_url text, p_retry_after_seconds integer DEFAULT NULL) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  j publishing.jobs := publishing.worker_job(p_job);
  delay interval;
BEGIN
  IF j.status <> 'started' THEN
    RAISE EXCEPTION 'only a started job finishes an attempt (it is %)', j.status USING ERRCODE = 'check_violation', HINT = 'publishing.not_started';
  END IF;
  IF p_outcome NOT IN ('succeeded', 'failed', 'ambiguous') OR (p_outcome = 'succeeded') <> (p_external_id IS NOT NULL)
     OR (p_outcome = 'failed' AND (p_error_code IS NULL OR p_retryable IS NULL)) THEN
    RAISE EXCEPTION 'an attempt succeeds with the platform''s post id, or fails with a code and whether it may be retried'
      USING ERRCODE = 'check_violation', HINT = 'publishing.outcome_invalid';
  END IF;
  UPDATE publishing.attempts SET finished_at = now(), outcome = p_outcome, error_code = p_error_code, error = left(p_error, 1000),
         retryable = CASE WHEN p_outcome = 'failed' THEN p_retryable END
   WHERE job_id = p_job AND attempt_no = j.attempts_made AND finished_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'the attempt is not open' USING ERRCODE = 'check_violation', HINT = 'publishing.not_started';
  END IF;
  IF p_outcome = 'succeeded' THEN
    PERFORM publishing.record_receipt(j, p_external_id, p_url);
    RETURN 'completed';
  ELSIF p_outcome = 'ambiguous' THEN
    UPDATE publishing.jobs SET status = 'ambiguous', last_error = COALESCE(p_error_code, 'publishing.ambiguous'), next_attempt_at = now() + interval '1 minute' WHERE id = p_job;
    RETURN 'ambiguous';
  ELSIF p_retryable AND j.attempts_made < 5 THEN
    delay := COALESCE(make_interval(secs => LEAST(GREATEST(p_retry_after_seconds, 1), 86400)), make_interval(mins => (2 ^ (j.attempts_made - 1))::integer));
    UPDATE publishing.jobs SET status = 'queued', last_error = p_error_code, next_attempt_at = now() + delay WHERE id = p_job;
    RETURN 'queued';
  ELSE
    UPDATE publishing.jobs SET status = 'failed', last_error = p_error_code, finished_at = now() WHERE id = p_job;
    RETURN 'failed';
  END IF;
END
$$;
REVOKE ALL ON FUNCTION publishing.finish_attempt(uuid, text, text, text, boolean, text, text, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION publishing.finish_attempt(uuid, text, text, text, boolean, text, text, integer) TO thyron_worker;

-- What the platform says about an ambiguous attempt. found: completed with a
-- receipt. not_found: retried, if attempts remain (the only way an ambiguous
-- job is retried). unknown: asked again later; after a day, failed for a person to check.
CREATE OR REPLACE FUNCTION publishing.reconcile(p_job uuid, p_result text, p_external_id text, p_url text, p_detail text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE j publishing.jobs := publishing.worker_job(p_job);
BEGIN
  IF j.status <> 'ambiguous' THEN
    RAISE EXCEPTION 'only an ambiguous job is reconciled (it is %)', j.status USING ERRCODE = 'check_violation', HINT = 'publishing.not_ambiguous';
  END IF;
  INSERT INTO publishing.reconciliations (tenant_id, workspace_id, job_id, attempt_no, result, external_post_id, detail)
  VALUES (j.tenant_id, j.workspace_id, p_job, j.attempts_made, p_result, p_external_id, left(p_detail, 1000));
  IF p_result = 'found' THEN
    PERFORM publishing.record_receipt(j, p_external_id, p_url);
    RETURN 'completed';
  ELSIF p_result = 'not_found' AND j.attempts_made < 5 THEN
    UPDATE publishing.jobs SET status = 'queued', last_error = 'publishing.not_found_on_platform', next_attempt_at = now() WHERE id = p_job;
    RETURN 'queued';
  ELSIF p_result = 'not_found' THEN
    UPDATE publishing.jobs SET status = 'failed', last_error = 'publishing.attempts_exhausted', finished_at = now() WHERE id = p_job;
    RETURN 'failed';
  ELSIF (SELECT a.started_at FROM publishing.attempts a WHERE a.job_id = p_job AND a.attempt_no = j.attempts_made) < now() - interval '1 day' THEN
    UPDATE publishing.jobs SET status = 'failed', last_error = 'publishing.unreconciled', finished_at = now() WHERE id = p_job;
    RETURN 'failed';
  ELSE
    UPDATE publishing.jobs SET next_attempt_at = now() + interval '10 minutes' WHERE id = p_job;
    RETURN 'ambiguous';
  END IF;
END
$$;
REVOKE ALL ON FUNCTION publishing.reconcile(uuid, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION publishing.reconcile(uuid, text, text, text, text) TO thyron_worker;

-- The result of taking a withdrawn item's post down at the platform.
CREATE OR REPLACE FUNCTION publishing.record_takedown(p_receipt uuid, p_result text, p_error text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE r record;
BEGIN
  SELECT * INTO r FROM publishing.receipts WHERE id = p_receipt AND tenant_id = security.current_tenant_id();
  IF r.id IS NULL OR r.takedown_status <> 'pending' THEN
    RAISE EXCEPTION 'no takedown is pending for this receipt' USING ERRCODE = 'check_violation', HINT = 'publishing.no_takedown';
  END IF;
  IF p_result NOT IN ('removed', 'unsupported', 'failed') THEN
    RAISE EXCEPTION 'a takedown is removed, unsupported or failed' USING ERRCODE = 'check_violation', HINT = 'publishing.outcome_invalid';
  END IF;
  PERFORM publishing.worker_job(r.job_id);
  UPDATE publishing.receipts SET takedown_status = p_result, takedown_error = left(p_error, 1000),
         withdrawn_at = CASE WHEN p_result = 'removed' THEN now() END WHERE id = p_receipt;
END
$$;
REVOKE ALL ON FUNCTION publishing.record_takedown(uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION publishing.record_takedown(uuid, text, text) TO thyron_worker;

-- Receipts change only in their takedown fields.
CREATE OR REPLACE FUNCTION publishing.check_receipt_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.tenant_id <> OLD.tenant_id OR NEW.workspace_id <> OLD.workspace_id OR NEW.job_id <> OLD.job_id OR NEW.external_post_id <> OLD.external_post_id
     OR NEW.external_url IS DISTINCT FROM OLD.external_url OR NEW.published_at <> OLD.published_at OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'a publication receipt never changes' USING ERRCODE = 'check_violation', HINT = 'publishing.immutable';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER receipts_change BEFORE UPDATE ON publishing.receipts
  FOR EACH ROW EXECUTE FUNCTION publishing.check_receipt_change();
CREATE OR REPLACE FUNCTION publishing.check_attempt_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.finished_at IS NOT NULL OR NEW.job_id <> OLD.job_id OR NEW.attempt_no <> OLD.attempt_no OR NEW.started_at <> OLD.started_at THEN
    RAISE EXCEPTION 'a finished attempt never changes' USING ERRCODE = 'check_violation', HINT = 'publishing.immutable';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER attempts_change BEFORE UPDATE ON publishing.attempts
  FOR EACH ROW EXECUTE FUNCTION publishing.check_attempt_change();

-- ---------------------------------------------------------------- withdrawal takes posts down
-- Replaces migration 0018's follow-up: the item's live posts are also marked
-- to be taken down by the worker, where the platform allows it.
CREATE OR REPLACE FUNCTION editorial.follow_withdrawal() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE r record;
BEGIN
  UPDATE editorial.review_requests SET status = 'cancelled' WHERE asset_id = NEW.asset_id AND status = 'open';
  UPDATE editorial.corrections SET status = 'abandoned' WHERE asset_id = NEW.asset_id AND status = 'open';
  PERFORM content.move_item(NEW.asset_id, 'withdrawn', NEW.reason);
  FOR r IN SELECT p.id, p.job_id FROM publishing.receipts p JOIN publishing.jobs j ON j.id = p.job_id JOIN content.versions v ON v.id = j.version_id
            WHERE v.asset_id = NEW.asset_id AND p.takedown_status = 'none' LOOP
    PERFORM set_config('thyron.publishing_job', r.job_id::text, true);
    UPDATE publishing.receipts SET takedown_status = 'pending' WHERE id = r.id;
  END LOOP;
  PERFORM set_config('thyron.publishing_job', '', true);
  RETURN NULL;
END
$$;

-- ---------------------------------------------------------------- privileges
REVOKE INSERT, UPDATE ON publishing.jobs, publishing.attempts, publishing.receipts FROM thyron_app, thyron_worker;
GRANT INSERT (id, tenant_id, workspace_id, campaign_id, version_id, account_id, approval_id, idempotency_key, scheduled_at, created_by)
  ON publishing.jobs TO thyron_app;
GRANT UPDATE (status) ON publishing.jobs TO thyron_app;
REVOKE UPDATE, DELETE ON publishing.campaigns FROM thyron_app, thyron_worker;
GRANT SELECT ON publishing.reconciliations TO thyron_app, thyron_worker;

RESET ROLE;
