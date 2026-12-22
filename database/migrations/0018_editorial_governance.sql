-- THYRON database migration 0018: editorial governance (M7, ADR-0030; F-009;
-- specification 09 section 1 B, 07 section 3.5, ADR-0018).
--
--   * A content item moves through draft, in review, approved, published,
--     withdrawn and archived only along allowed transitions, each recorded
--     in an append-only status history. Nobody writes the status directly.
--   * A review is requested on the item's latest version by a person with a
--     content role; while it is open, the item is in review and no version can
--     be added.
--   * A decision answers one open review request. Only a person holding
--     approval.decide in the workspace decides; never the version's author
--     (for an AI draft, the person who asked for it); always on the exact
--     text (its SHA-256); an approval only when every source of the version is
--     verified; a reason for every rejection or request for changes.
--   * Publishing needs the approval of the item's latest version while the
--     item is approved or published.
--   * A correction reopens an approved or published item with a reason and a
--     public notice, and closes with the next approval. A withdrawal, by a
--     person with approval.decide, gives a reason and a public notice, is
--     final, and cancels the item's queued publishing jobs.
SET ROLE thyron_owner;

-- ---------------------------------------------------------------- who holds a permission
RESET ROLE;
GRANT CREATE ON SCHEMA identity TO thyron_authn;
SET ROLE thyron_authn;
-- True when one of the caller's active memberships, for the whole tenant or
-- in this workspace, has a role granting the permission (exactly, or by a
-- wildcard such as content.*).
CREATE FUNCTION identity.actor_has_permission(p_tenant uuid, p_workspace uuid, p_permission text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM identity.memberships m JOIN identity.roles r ON r.code = m.role_code
                  WHERE m.tenant_id = p_tenant AND m.user_id = NULLIF(current_setting('app.actor_id', true), '')::uuid
                    AND m.status = 'active' AND (m.expires_at IS NULL OR m.expires_at > now())
                    AND (m.workspace_id IS NULL OR m.workspace_id = p_workspace)
                    AND (p_permission = ANY (r.permissions) OR split_part(p_permission, '.', 1) || '.*' = ANY (r.permissions)))
$$;
RESET ROLE;
REVOKE CREATE ON SCHEMA identity FROM thyron_authn;
SET ROLE thyron_owner;
REVOKE ALL ON FUNCTION identity.actor_has_permission(uuid, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION identity.actor_has_permission(uuid, uuid, text) TO thyron_app, thyron_owner;

-- The roles that write content (specification 08: content creation is separate from approval and publishing).
CREATE OR REPLACE FUNCTION content.actor_writes(p_tenant uuid, p_workspace uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT identity.actor_holds_role(p_tenant, p_workspace, ARRAY['content_creator', 'editorial_manager', 'client_admin', 'tenant_owner'])
$$;
REVOKE ALL ON FUNCTION content.actor_writes(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION content.actor_writes(uuid, uuid) TO thyron_app;

-- ---------------------------------------------------------------- the item's status
ALTER TABLE content.assets
  ADD COLUMN status_reason     text CHECK (status_reason IS NULL OR length(status_reason) <= 1000),
  ADD COLUMN status_changed_at timestamptz,
  ADD COLUMN status_changed_by uuid REFERENCES identity.users(id);

CREATE TABLE content.status_history (
    id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    tenant_id   uuid NOT NULL,
    workspace_id uuid NOT NULL,
    asset_id    uuid NOT NULL,
    from_status text NOT NULL,
    to_status   text NOT NULL,
    reason      text CHECK (reason IS NULL OR length(reason) <= 1000),
    changed_by  uuid REFERENCES identity.users(id),
    created_at  timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (asset_id, tenant_id) REFERENCES content.assets(id, tenant_id)
);
CREATE INDEX status_history_asset ON content.status_history (asset_id, id);
ALTER TABLE content.status_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE content.status_history FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON content.status_history TO thyron_app, thyron_worker, thyron_owner
  USING (tenant_id = security.current_tenant_id() AND (security.tenant_scope() OR workspace_id = security.current_workspace_id())) WITH CHECK (tenant_id = security.current_tenant_id() AND (security.tenant_scope() OR workspace_id = security.current_workspace_id()));
CREATE TRIGGER status_history_append_only BEFORE UPDATE OR DELETE ON content.status_history
  FOR EACH ROW EXECUTE FUNCTION security.forbid_change();

-- The only way an item's status changes. Not granted to anyone: called by
-- the editorial functions and triggers below (and the publishing worker, M8).
CREATE OR REPLACE FUNCTION content.move_item(p_asset uuid, p_to text, p_reason text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  a record;
  actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid;
  ok boolean;
BEGIN
  SELECT * INTO a FROM content.assets WHERE id = p_asset AND tenant_id = security.current_tenant_id() FOR UPDATE;
  IF a.id IS NULL THEN
    RAISE EXCEPTION 'no such content item' USING ERRCODE = 'check_violation';
  END IF;
  ok := (a.status, p_to) IN (('draft', 'in_review'), ('draft', 'archived'), ('draft', 'withdrawn'),
                             ('in_review', 'draft'), ('in_review', 'approved'), ('in_review', 'withdrawn'),
                             ('approved', 'draft'), ('approved', 'published'), ('approved', 'withdrawn'), ('approved', 'archived'),
                             ('published', 'draft'), ('published', 'withdrawn'),
                             ('withdrawn', 'archived'));
  IF NOT ok THEN
    RAISE EXCEPTION 'a content item cannot move from % to %', a.status, p_to USING ERRCODE = 'check_violation', HINT = 'content.status_transition';
  END IF;
  PERFORM set_config('thyron.moving_item', p_asset::text, true);
  UPDATE content.assets SET status = p_to, status_reason = p_reason, status_changed_at = now(), status_changed_by = actor WHERE id = p_asset;
  PERFORM set_config('thyron.moving_item', '', true);
  INSERT INTO content.status_history (tenant_id, workspace_id, asset_id, from_status, to_status, reason, changed_by)
  VALUES (a.tenant_id, a.workspace_id, p_asset, a.status, p_to, p_reason, actor);
END
$$;
REVOKE ALL ON FUNCTION content.move_item(uuid, text, text) FROM PUBLIC;

-- Even the owner cannot change a status, or its record, other than through
-- content.move_item, so every change is in the history.
CREATE OR REPLACE FUNCTION content.status_by_move_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.status IS DISTINCT FROM OLD.status OR NEW.status_reason IS DISTINCT FROM OLD.status_reason
      OR NEW.status_changed_at IS DISTINCT FROM OLD.status_changed_at OR NEW.status_changed_by IS DISTINCT FROM OLD.status_changed_by)
     AND COALESCE(current_setting('thyron.moving_item', true), '') <> OLD.id::text THEN
    RAISE EXCEPTION 'a content item''s status changes only through the editorial workflow' USING ERRCODE = 'insufficient_privilege', HINT = 'content.status_transition';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER assets_status_by_move BEFORE UPDATE ON content.assets
  FOR EACH ROW EXECUTE FUNCTION content.status_by_move_only();

-- ---------------------------------------------------------------- review requests
ALTER TABLE editorial.review_requests
  ADD COLUMN asset_id     uuid,
  ADD COLUMN note         text CHECK (note IS NULL OR length(note) <= 2000),
  ADD COLUMN decided_at   timestamptz,
  ADD COLUMN cancelled_by uuid REFERENCES identity.users(id),
  ADD COLUMN cancelled_at timestamptz,
  ADD COLUMN updated_at   timestamptz NOT NULL DEFAULT now(),
  ADD CONSTRAINT review_requests_unique UNIQUE (id, tenant_id),
  ADD CONSTRAINT review_requests_asset_fk FOREIGN KEY (asset_id, tenant_id) REFERENCES content.assets(id, tenant_id);
-- One open review at a time for an item.
CREATE UNIQUE INDEX review_requests_one_open ON editorial.review_requests (asset_id) WHERE status = 'open';

CREATE OR REPLACE FUNCTION editorial.check_review_request() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid;
  v record;
  a record;
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT * INTO v FROM content.versions WHERE id = NEW.version_id AND tenant_id = NEW.tenant_id;
    SELECT * INTO a FROM content.assets WHERE id = v.asset_id AND tenant_id = NEW.tenant_id;
    NEW.asset_id := v.asset_id;
    IF a.workspace_id IS DISTINCT FROM NEW.workspace_id THEN
      RAISE EXCEPTION 'a review request belongs to its item''s workspace' USING ERRCODE = 'check_violation';
    END IF;
    IF current_user = 'thyron_app' THEN
      IF actor IS NULL OR NOT content.actor_writes(NEW.tenant_id, NEW.workspace_id) THEN
        RAISE EXCEPTION 'your role cannot ask for a review in this workspace' USING ERRCODE = 'insufficient_privilege', HINT = 'editorial.not_permitted';
      END IF;
      IF NOT security.module_enabled_in('comms_ops', NEW.workspace_id) THEN
        RAISE EXCEPTION 'the workspace does not hold the comms_ops module' USING ERRCODE = 'insufficient_privilege', HINT = 'commercial.module_not_enabled';
      END IF;
      NEW.requested_by := actor;
    END IF;
    IF a.status <> 'draft' THEN
      RAISE EXCEPTION 'a review is asked for only while the item is a draft (it is %)', a.status USING ERRCODE = 'check_violation', HINT = 'editorial.not_draft';
    END IF;
    IF v.version_number <> (SELECT max(version_number) FROM content.versions WHERE asset_id = v.asset_id) THEN
      RAISE EXCEPTION 'a review is asked for on the item''s latest version' USING ERRCODE = 'check_violation', HINT = 'editorial.not_latest_version';
    END IF;
    IF v.body IS NULL OR length(btrim(v.body)) = 0 THEN
      RAISE EXCEPTION 'an empty version cannot be reviewed' USING ERRCODE = 'check_violation', HINT = 'editorial.empty_version';
    END IF;
    NEW.status := 'open';
    NEW.created_at := now();
    NEW.updated_at := now();
    NEW.decided_at := NULL; NEW.cancelled_by := NULL; NEW.cancelled_at := NULL;
    RETURN NEW;
  END IF;
  IF NEW.tenant_id <> OLD.tenant_id OR NEW.workspace_id <> OLD.workspace_id OR NEW.version_id <> OLD.version_id
     OR NEW.asset_id IS DISTINCT FROM OLD.asset_id OR NEW.requested_by <> OLD.requested_by OR NEW.note IS DISTINCT FROM OLD.note
     OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'a review request never changes' USING ERRCODE = 'check_violation', HINT = 'editorial.immutable';
  END IF;
  IF NEW.status <> OLD.status THEN
    IF OLD.status <> 'open' THEN
      RAISE EXCEPTION 'this review request is already %', OLD.status USING ERRCODE = 'check_violation', HINT = 'editorial.request_closed';
    END IF;
    IF current_user = 'thyron_app' THEN
      IF NEW.status <> 'cancelled' THEN
        RAISE EXCEPTION 'a review request is decided only by a decision' USING ERRCODE = 'insufficient_privilege', HINT = 'editorial.not_permitted';
      END IF;
      IF actor IS NULL OR NOT (actor = OLD.requested_by
           OR identity.actor_holds_role(OLD.tenant_id, OLD.workspace_id, ARRAY['editorial_manager', 'client_admin', 'tenant_owner'])) THEN
        RAISE EXCEPTION 'only the requester or a workspace manager cancels a review request' USING ERRCODE = 'insufficient_privilege', HINT = 'editorial.not_permitted';
      END IF;
    END IF;
    IF NEW.status = 'cancelled' THEN
      NEW.cancelled_by := actor;
      NEW.cancelled_at := now();
    ELSE
      NEW.decided_at := now();
    END IF;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER review_requests_rules BEFORE INSERT OR UPDATE ON editorial.review_requests
  FOR EACH ROW EXECUTE FUNCTION editorial.check_review_request();

CREATE OR REPLACE FUNCTION editorial.follow_review_request() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM content.move_item(NEW.asset_id, 'in_review', NEW.note);
  ELSIF NEW.status = 'cancelled' AND OLD.status = 'open' AND (SELECT status FROM content.assets WHERE id = NEW.asset_id) = 'in_review' THEN
    PERFORM content.move_item(NEW.asset_id, 'draft', 'review request cancelled');
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER review_requests_follow AFTER INSERT OR UPDATE OF status ON editorial.review_requests
  FOR EACH ROW EXECUTE FUNCTION editorial.follow_review_request();
CREATE TRIGGER review_requests_no_delete BEFORE DELETE ON editorial.review_requests
  FOR EACH ROW EXECUTE FUNCTION security.forbid_change();

-- ---------------------------------------------------------------- decisions
ALTER TABLE editorial.approvals
  ADD COLUMN review_request_id uuid,
  ADD CONSTRAINT approvals_request_fk FOREIGN KEY (review_request_id, tenant_id) REFERENCES editorial.review_requests(id, tenant_id),
  ADD CONSTRAINT approvals_one_per_request UNIQUE (review_request_id),
  ADD CONSTRAINT approvals_comment_length CHECK (reviewer_comment IS NULL OR length(reviewer_comment) <= 2000);

-- Replaces migration 0005's check: the exact text and the two-person rule
-- still hold for everyone; for people, the decision also answers an open
-- review request and comes from a person with approval.decide.
CREATE OR REPLACE FUNCTION editorial.check_approval() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid;
  v record;
  rr record;
  author uuid;
BEGIN
  SELECT * INTO v FROM content.versions WHERE id = NEW.version_id AND tenant_id = NEW.tenant_id;
  IF v.workspace_id IS DISTINCT FROM NEW.workspace_id THEN
    RAISE EXCEPTION 'a decision belongs to its version''s workspace' USING ERRCODE = 'check_violation';
  END IF;
  IF current_user = 'thyron_app' THEN
    NEW.reviewer_id := actor;
    IF actor IS NULL OR NOT identity.actor_has_permission(NEW.tenant_id, NEW.workspace_id, 'approval.decide') THEN
      RAISE EXCEPTION 'only a person holding approval.decide in this workspace decides' USING ERRCODE = 'insufficient_privilege', HINT = 'editorial.not_permitted';
    END IF;
    IF NOT security.module_enabled_in('comms_ops', NEW.workspace_id) THEN
      RAISE EXCEPTION 'the workspace does not hold the comms_ops module' USING ERRCODE = 'insufficient_privilege', HINT = 'commercial.module_not_enabled';
    END IF;
    SELECT * INTO rr FROM editorial.review_requests WHERE id = NEW.review_request_id AND tenant_id = NEW.tenant_id;
    IF rr.id IS NULL OR rr.status <> 'open' OR rr.version_id <> NEW.version_id THEN
      RAISE EXCEPTION 'a decision answers an open review request of this version' USING ERRCODE = 'check_violation', HINT = 'editorial.no_open_request';
    END IF;
  END IF;
  IF v.content_sha256 <> NEW.version_sha256 THEN
    RAISE EXCEPTION 'the decision does not match the text of version %', v.version_number USING ERRCODE = 'check_violation', HINT = 'editorial.version_mismatch';
  END IF;
  -- The author: the person who wrote the version, or who asked for the AI draft.
  author := COALESCE(v.created_by, (SELECT t.requested_by FROM ai.tasks t WHERE t.id = v.ai_task_id AND t.tenant_id = v.tenant_id));
  IF author IS NOT NULL AND author = NEW.reviewer_id THEN
    RAISE EXCEPTION 'the author of a version cannot decide on it (two-person rule)' USING ERRCODE = 'insufficient_privilege', HINT = 'editorial.two_person_rule';
  END IF;
  IF NEW.decision <> 'approved' AND (NEW.reviewer_comment IS NULL OR length(btrim(NEW.reviewer_comment)) < 5) THEN
    RAISE EXCEPTION 'a rejection or a request for changes says why' USING ERRCODE = 'check_violation', HINT = 'editorial.reason_required';
  END IF;
  IF NEW.decision = 'approved' AND EXISTS (SELECT 1 FROM content.sources s WHERE s.version_id = NEW.version_id AND s.verification_status <> 'verified') THEN
    RAISE EXCEPTION 'every source of the version must be verified before it is approved' USING ERRCODE = 'check_violation', HINT = 'editorial.sources_not_verified';
  END IF;
  NEW.created_at := now();
  RETURN NEW;
END
$$;

CREATE OR REPLACE FUNCTION editorial.follow_approval() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE asset uuid;
BEGIN
  IF NEW.review_request_id IS NULL THEN
    RETURN NULL;
  END IF;
  UPDATE editorial.review_requests SET status = 'decided' WHERE id = NEW.review_request_id;
  SELECT asset_id INTO asset FROM editorial.review_requests WHERE id = NEW.review_request_id;
  IF NEW.decision = 'approved' THEN
    PERFORM content.move_item(asset, 'approved', NEW.reviewer_comment);
    UPDATE editorial.corrections SET status = 'closed', closed_approval_id = NEW.id, closed_at = now()
     WHERE asset_id = asset AND status = 'open';
  ELSE
    PERFORM content.move_item(asset, 'draft', NEW.reviewer_comment);
  END IF;
  RETURN NULL;
END
$$;

-- ---------------------------------------------------------------- corrections and withdrawals
CREATE TABLE editorial.corrections (
    id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id          uuid NOT NULL,
    workspace_id       uuid NOT NULL,
    asset_id           uuid NOT NULL,
    reason             text NOT NULL CHECK (length(reason) BETWEEN 5 AND 1000),
    public_notice      text NOT NULL CHECK (length(public_notice) BETWEEN 5 AND 1000),
    from_status        text NOT NULL,
    status             text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed', 'abandoned')),
    opened_by          uuid NOT NULL REFERENCES identity.users(id),
    closed_approval_id uuid,
    closed_at          timestamptz,
    created_at         timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (asset_id, tenant_id) REFERENCES content.assets(id, tenant_id),
    FOREIGN KEY (closed_approval_id, tenant_id) REFERENCES editorial.approvals(id, tenant_id),
    CHECK ((status = 'closed') = (closed_approval_id IS NOT NULL))
);
CREATE UNIQUE INDEX corrections_one_open ON editorial.corrections (asset_id) WHERE status = 'open';

CREATE TABLE editorial.withdrawals (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id     uuid NOT NULL,
    workspace_id  uuid NOT NULL,
    asset_id      uuid NOT NULL UNIQUE,
    reason        text NOT NULL CHECK (length(reason) BETWEEN 5 AND 1000),
    public_notice text NOT NULL CHECK (length(public_notice) BETWEEN 5 AND 1000),
    from_status   text NOT NULL,
    withdrawn_by  uuid NOT NULL REFERENCES identity.users(id),
    jobs_cancelled integer NOT NULL DEFAULT 0,
    created_at    timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (asset_id, tenant_id) REFERENCES content.assets(id, tenant_id)
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['editorial.corrections', 'editorial.withdrawals'] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %s TO thyron_app, thyron_worker, thyron_owner
      USING (tenant_id = security.current_tenant_id() AND (security.tenant_scope() OR workspace_id = security.current_workspace_id())) WITH CHECK (tenant_id = security.current_tenant_id() AND (security.tenant_scope() OR workspace_id = security.current_workspace_id()))', t);
  END LOOP;
END $$;
CREATE TRIGGER withdrawals_append_only BEFORE UPDATE OR DELETE ON editorial.withdrawals
  FOR EACH ROW EXECUTE FUNCTION security.forbid_change();
CREATE TRIGGER corrections_no_delete BEFORE DELETE ON editorial.corrections
  FOR EACH ROW EXECUTE FUNCTION security.forbid_change();

CREATE OR REPLACE FUNCTION editorial.check_correction() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid;
  a record;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF current_user = 'thyron_app' THEN
      RAISE EXCEPTION 'a correction closes with the next approval' USING ERRCODE = 'insufficient_privilege', HINT = 'editorial.not_permitted';
    END IF;
    RETURN NEW;
  END IF;
  SELECT * INTO a FROM content.assets WHERE id = NEW.asset_id AND tenant_id = NEW.tenant_id;
  IF a.workspace_id IS DISTINCT FROM NEW.workspace_id THEN
    RAISE EXCEPTION 'a correction belongs to its item''s workspace' USING ERRCODE = 'check_violation';
  END IF;
  IF current_user = 'thyron_app' THEN
    IF actor IS NULL OR NOT content.actor_writes(NEW.tenant_id, NEW.workspace_id) THEN
      RAISE EXCEPTION 'your role cannot correct content in this workspace' USING ERRCODE = 'insufficient_privilege', HINT = 'editorial.not_permitted';
    END IF;
    NEW.opened_by := actor;
  END IF;
  IF a.status NOT IN ('approved', 'published') THEN
    RAISE EXCEPTION 'only an approved or published item is corrected (it is %)', a.status USING ERRCODE = 'check_violation', HINT = 'editorial.not_correctable';
  END IF;
  NEW.from_status := a.status;
  NEW.status := 'open';
  NEW.closed_approval_id := NULL; NEW.closed_at := NULL;
  NEW.created_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER corrections_rules BEFORE INSERT OR UPDATE ON editorial.corrections
  FOR EACH ROW EXECUTE FUNCTION editorial.check_correction();

CREATE OR REPLACE FUNCTION editorial.follow_correction() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  PERFORM content.move_item(NEW.asset_id, 'draft', 'correction: ' || NEW.reason);
  RETURN NULL;
END
$$;
CREATE TRIGGER corrections_follow AFTER INSERT ON editorial.corrections
  FOR EACH ROW EXECUTE FUNCTION editorial.follow_correction();

CREATE OR REPLACE FUNCTION editorial.check_withdrawal() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid;
  a record;
BEGIN
  SELECT * INTO a FROM content.assets WHERE id = NEW.asset_id AND tenant_id = NEW.tenant_id;
  IF a.workspace_id IS DISTINCT FROM NEW.workspace_id THEN
    RAISE EXCEPTION 'a withdrawal belongs to its item''s workspace' USING ERRCODE = 'check_violation';
  END IF;
  IF current_user = 'thyron_app' THEN
    IF actor IS NULL OR NOT identity.actor_has_permission(NEW.tenant_id, NEW.workspace_id, 'approval.decide') THEN
      RAISE EXCEPTION 'only a person holding approval.decide withdraws content' USING ERRCODE = 'insufficient_privilege', HINT = 'editorial.not_permitted';
    END IF;
    NEW.withdrawn_by := actor;
  END IF;
  -- Approved or published content, or content under correction (its earlier text may be out).
  IF NOT (a.status IN ('approved', 'published')
          OR (a.status IN ('draft', 'in_review') AND EXISTS (SELECT 1 FROM editorial.corrections c WHERE c.asset_id = a.id AND c.status = 'open'))) THEN
    RAISE EXCEPTION 'only approved, published or corrected content is withdrawn (it is %); archive a draft instead', a.status
      USING ERRCODE = 'check_violation', HINT = 'editorial.not_withdrawable';
  END IF;
  NEW.from_status := a.status;
  NEW.jobs_cancelled := editorial.cancel_item_jobs(NEW.asset_id);
  NEW.created_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER withdrawals_rules BEFORE INSERT ON editorial.withdrawals
  FOR EACH ROW EXECUTE FUNCTION editorial.check_withdrawal();

-- A withdrawal is final: the item's queued publishing jobs are cancelled
-- (counted on the record), its open review and correction end, and the item
-- is withdrawn. Removing what was already published at each platform is the
-- publishing workers' task (M8), where the platform allows it.
CREATE OR REPLACE FUNCTION editorial.cancel_item_jobs(p_asset uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE n integer; ws uuid;
BEGIN
  SELECT workspace_id INTO ws FROM content.assets WHERE id = p_asset AND tenant_id = security.current_tenant_id();
  IF ws IS NULL OR NOT identity.actor_has_permission(security.current_tenant_id(), ws, 'approval.decide') THEN
    RAISE EXCEPTION 'only a person holding approval.decide stops an item''s publishing' USING ERRCODE = 'insufficient_privilege', HINT = 'editorial.not_permitted';
  END IF;
  UPDATE publishing.jobs j SET status = 'cancelled' FROM content.versions v
   WHERE v.id = j.version_id AND v.asset_id = p_asset AND j.status = 'queued' AND j.tenant_id = security.current_tenant_id();
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END
$$;
REVOKE ALL ON FUNCTION editorial.cancel_item_jobs(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION editorial.cancel_item_jobs(uuid) TO thyron_app;

CREATE OR REPLACE FUNCTION editorial.follow_withdrawal() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  UPDATE editorial.review_requests SET status = 'cancelled' WHERE asset_id = NEW.asset_id AND status = 'open';
  UPDATE editorial.corrections SET status = 'abandoned' WHERE asset_id = NEW.asset_id AND status = 'open';
  PERFORM content.move_item(NEW.asset_id, 'withdrawn', NEW.reason);
  RETURN NULL;
END
$$;
CREATE TRIGGER withdrawals_follow AFTER INSERT ON editorial.withdrawals
  FOR EACH ROW EXECUTE FUNCTION editorial.follow_withdrawal();

-- An item no longer needed: a draft (with no open review), an approved item
-- never published, or a withdrawn one. Archiving is final.
CREATE OR REPLACE FUNCTION content.archive_item(p_asset uuid, p_reason text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE a record;
BEGIN
  SELECT * INTO a FROM content.assets WHERE id = p_asset AND tenant_id = security.current_tenant_id();
  IF a.id IS NULL THEN
    RAISE EXCEPTION 'no such content item' USING ERRCODE = 'check_violation', HINT = 'content.not_found';
  END IF;
  IF NOT content.actor_writes(a.tenant_id, a.workspace_id) THEN
    RAISE EXCEPTION 'your role cannot archive content in this workspace' USING ERRCODE = 'insufficient_privilege', HINT = 'editorial.not_permitted';
  END IF;
  IF p_reason IS NULL OR length(btrim(p_reason)) < 5 THEN
    RAISE EXCEPTION 'archiving needs a reason' USING ERRCODE = 'check_violation', HINT = 'editorial.reason_required';
  END IF;
  PERFORM content.move_item(p_asset, 'archived', p_reason);
  RETURN a.status;
END
$$;
REVOKE ALL ON FUNCTION content.archive_item(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION content.archive_item(uuid, text) TO thyron_app;

-- The decision triggers were created in 0005; add the follow-up now that corrections exist.
CREATE TRIGGER approvals_follow AFTER INSERT ON editorial.approvals
  FOR EACH ROW EXECUTE FUNCTION editorial.follow_approval();

-- Sources are added and judged only while the item is a draft or in review:
-- an approval stands on the sources as they were.
CREATE OR REPLACE FUNCTION content.sources_open() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE st text;
BEGIN
  IF current_user IN ('thyron_app', 'thyron_worker') THEN
    SELECT a.status INTO st FROM content.versions v JOIN content.assets a ON a.id = v.asset_id WHERE v.id = NEW.version_id;
    IF st NOT IN ('draft', 'in_review') THEN
      RAISE EXCEPTION 'sources change only while the item is a draft or in review (it is %)', st USING ERRCODE = 'check_violation', HINT = 'editorial.sources_frozen';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER sources_open BEFORE INSERT OR UPDATE ON content.sources
  FOR EACH ROW EXECUTE FUNCTION content.sources_open();

-- ---------------------------------------------------------------- the publishing gate
-- Adds to migration 0005's check: the approval is of the item's latest
-- version and the item is approved or published.
CREATE OR REPLACE FUNCTION publishing.check_job() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE a record; acc record; item record;
BEGIN
  SELECT version_id, decision INTO a FROM editorial.approvals WHERE id = NEW.approval_id;
  IF a.version_id IS DISTINCT FROM NEW.version_id OR a.decision <> 'approved' THEN
    RAISE EXCEPTION 'publishing requires an approval of this exact version' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT workspace_id, ownership_status, connection_status, publishing_suspended INTO acc
    FROM accounts.social_accounts WHERE id = NEW.account_id;
  IF acc.publishing_suspended OR EXISTS (
       SELECT 1 FROM organisation.tenants t WHERE t.id = NEW.tenant_id AND t.publishing_suspended) THEN
    RAISE EXCEPTION 'publishing is suspended for this tenant or account' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF acc.workspace_id <> NEW.workspace_id THEN
    RAISE EXCEPTION 'account belongs to another workspace' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF acc.ownership_status <> 'verified' OR acc.connection_status <> 'connected' THEN
    RAISE EXCEPTION 'account is not verified and connected' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT security.module_enabled('comms_ops') THEN
    RAISE EXCEPTION 'module comms_ops is not licensed for this tenant or workspace' USING ERRCODE = 'insufficient_privilege';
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

-- ---------------------------------------------------------------- privileges
-- Statuses change only through content.move_item.
REVOKE UPDATE ON content.assets FROM thyron_app, thyron_worker;
REVOKE INSERT, UPDATE ON editorial.review_requests, editorial.approvals FROM thyron_app, thyron_worker;
GRANT INSERT (id, tenant_id, workspace_id, version_id, note) ON editorial.review_requests TO thyron_app;
GRANT UPDATE (status) ON editorial.review_requests TO thyron_app;
GRANT INSERT (id, tenant_id, workspace_id, version_id, version_sha256, decision, reviewer_comment, review_request_id) ON editorial.approvals TO thyron_app;
GRANT SELECT ON content.status_history, editorial.corrections, editorial.withdrawals TO thyron_app, thyron_worker;
GRANT INSERT (id, tenant_id, workspace_id, asset_id, reason, public_notice) ON editorial.corrections, editorial.withdrawals TO thyron_app;

RESET ROLE;
