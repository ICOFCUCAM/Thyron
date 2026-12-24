-- THYRON database migration 0070: the training sandbox and the training
-- academy (milestone M22, workstream E, D-45; premium upgrade review items
-- 233, 234, 235).
--
--   * organisation.sandboxes: one training sandbox per customer, a workspace
--     of its own that holds example data only. It is created by the tenant
--     owner, who chooses its language and time zone (nothing is assumed), and
--     reset by retiring its workspace (archived, never deleted: the audit
--     chain and the deletion rules stay whole) and opening a fresh one. The
--     sandbox's workspaces are left out of every success measurement, health
--     score and business review (organisation.is_sandbox_workspace).
--   * organisation.load_sandbox_dataset: writes a generated dataset (the
--     generator is services/core-api/src/success/sample-data.ts) into the
--     sandbox's workspace only: sources, alerts, incidents and content
--     drafts, every one titled with the dataset's example label, and lists
--     each row in organisation.sandbox_records. Invented organisations and
--     places only; the database refuses a dataset without its label.
--   * In a sandbox workspace nothing reaches the outside world or the bill:
--     publishing jobs, platform account connections, AI tasks and collection
--     tasks are refused (`sandbox.simulator_only`); a publication is
--     simulated instead (organisation.sandbox_simulations), so no usage
--     record is ever written from a sandbox.
--   * The academy: courses with versioned content per language (lessons and
--     a quiz; the answer key in a table no customer role can read), fixed
--     once published, and translations kept as drafts marked for review
--     until a person reviews them. Per-person progress, quiz attempts and
--     certificates with a verification code, for customer staff (tenant
--     tables) and for certified partners' engineers (the partner track,
--     read and taken through the partner portal's narrow role).
--     global.verify_certificate answers a verification code with the course,
--     the holder's name and the dates only.
--
--   * Feature switches (D-45 leaves "Training academy and sandbox" open):
--     the sandbox works only where the national environment switches
--     `training_sandbox` on, and the customer track of the academy only
--     where it switches `training_academy` on
--     (configuration.feature_switches, national.feature_switch). Both are
--     off by default. Certificates already issued always verify.
--
-- Course content is an owner decision (THYRON or partners write it, D-45);
-- this migration ships one short course, "Getting started with THYRON", in
-- English (published), with French and Arabic drafts marked for review.

SET ROLE thyron_owner;

-- ======================================================================
-- 1. Sandboxes
-- ======================================================================
CREATE TABLE organisation.sandboxes (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES organisation.tenants(id),
    workspace_id    uuid NOT NULL UNIQUE,
    generation      integer NOT NULL DEFAULT 1 CHECK (generation >= 1),
    -- Chosen by the trainer (BCP 47 and an IANA zone); never assumed.
    language        text NOT NULL CHECK (language ~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$'),
    time_zone       text NOT NULL CHECK (length(time_zone) BETWEEN 1 AND 64),
    seed            integer NOT NULL,
    status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'retired')),
    dataset_summary jsonb NOT NULL DEFAULT '{}',
    created_by      uuid NOT NULL REFERENCES identity.users(id),
    created_at      timestamptz NOT NULL DEFAULT now(),
    loaded_at       timestamptz,
    retired_at      timestamptz,
    retired_reason  text CHECK (length(retired_reason) BETWEEN 5 AND 500),
    replaced_by     uuid REFERENCES organisation.sandboxes(id),
    UNIQUE (id, tenant_id),
    FOREIGN KEY (workspace_id, tenant_id) REFERENCES organisation.workspaces(id, tenant_id),
    CHECK ((status = 'retired') = (retired_at IS NOT NULL))
);
CREATE UNIQUE INDEX sandboxes_one_active ON organisation.sandboxes (tenant_id) WHERE status = 'active';

-- Every example row, so that the product can label it wherever it shows.
CREATE TABLE organisation.sandbox_records (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id    uuid NOT NULL,
    sandbox_id   uuid NOT NULL,
    workspace_id uuid NOT NULL,
    table_name   text NOT NULL CHECK (table_name IN ('intelligence.sources', 'intelligence.alerts', 'intelligence.incidents', 'content.assets')),
    record_id    uuid NOT NULL,
    UNIQUE (table_name, record_id),
    FOREIGN KEY (sandbox_id, tenant_id) REFERENCES organisation.sandboxes(id, tenant_id),
    FOREIGN KEY (workspace_id, tenant_id) REFERENCES organisation.workspaces(id, tenant_id)
);

-- Publications simulated in the sandbox (no platform is ever called).
CREATE TABLE organisation.sandbox_simulations (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id      uuid NOT NULL,
    workspace_id   uuid NOT NULL,
    sandbox_id     uuid NOT NULL,
    asset_id       uuid NOT NULL,
    simulator      text NOT NULL CHECK (simulator ~ '^[a-z][a-z0-9_]{1,40}$'),
    simulated_post text NOT NULL CHECK (simulated_post ~ '^sim-[0-9a-f]{16}$'),
    simulated_by   uuid NOT NULL REFERENCES identity.users(id),
    simulated_at   timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (sandbox_id, tenant_id) REFERENCES organisation.sandboxes(id, tenant_id),
    FOREIGN KEY (workspace_id, tenant_id) REFERENCES organisation.workspaces(id, tenant_id),
    FOREIGN KEY (asset_id, tenant_id) REFERENCES content.assets(id, tenant_id)
);
CREATE TRIGGER sandbox_simulations_append_only BEFORE UPDATE OR DELETE ON organisation.sandbox_simulations
  FOR EACH ROW EXECUTE FUNCTION security.forbid_change();
CREATE TRIGGER sandbox_records_append_only BEFORE UPDATE OR DELETE ON organisation.sandbox_records
  FOR EACH ROW EXECUTE FUNCTION security.forbid_change();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['organisation.sandboxes', 'organisation.sandbox_records', 'organisation.sandbox_simulations'] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON %s FROM PUBLIC', t);
    EXECUTE format('GRANT SELECT ON %s TO thyron_app, thyron_worker', t);
  END LOOP;
END $$;
CREATE POLICY tenant_isolation ON organisation.sandboxes FOR ALL TO thyron_app, thyron_worker, thyron_owner
  USING (tenant_id = security.current_tenant_id() AND (security.tenant_scope() OR workspace_id = security.current_workspace_id()))
  WITH CHECK (tenant_id = security.current_tenant_id() AND (security.tenant_scope() OR workspace_id = security.current_workspace_id()));
CREATE POLICY tenant_isolation ON organisation.sandbox_records FOR ALL TO thyron_app, thyron_worker, thyron_owner
  USING (tenant_id = security.current_tenant_id() AND (security.tenant_scope() OR workspace_id = security.current_workspace_id()))
  WITH CHECK (tenant_id = security.current_tenant_id() AND (security.tenant_scope() OR workspace_id = security.current_workspace_id()));
CREATE POLICY tenant_isolation ON organisation.sandbox_simulations FOR ALL TO thyron_app, thyron_worker, thyron_owner
  USING (tenant_id = security.current_tenant_id() AND (security.tenant_scope() OR workspace_id = security.current_workspace_id()))
  WITH CHECK (tenant_id = security.current_tenant_id() AND (security.tenant_scope() OR workspace_id = security.current_workspace_id()));
-- Whether a workspace is a sandbox, for every check below, whatever the caller may read.
CREATE POLICY sandbox_lookup ON organisation.sandboxes FOR SELECT TO thyron_owner USING (current_setting('thyron.sandbox_lookup', true) = 'on');

CREATE OR REPLACE FUNCTION organisation.is_sandbox_workspace(p_workspace uuid) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE r boolean; was text := current_setting('thyron.sandbox_lookup', true);
BEGIN
  IF p_workspace IS NULL THEN RETURN false; END IF;
  PERFORM set_config('thyron.sandbox_lookup', 'on', true);
  SELECT EXISTS (SELECT 1 FROM organisation.sandboxes s WHERE s.workspace_id = p_workspace) INTO r;
  PERFORM set_config('thyron.sandbox_lookup', COALESCE(was, ''), true);
  RETURN r;
END
$$;

-- ---------------------------------------------------------------- nothing leaves a sandbox
-- Named to run before the tables' own rules, so that the refusal is the sandbox's.
CREATE FUNCTION organisation.refuse_in_sandbox() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF organisation.is_sandbox_workspace(NEW.workspace_id) THEN
    RAISE EXCEPTION '% is not done in the training sandbox: it uses example data and simulators only', TG_ARGV[0]
      USING ERRCODE = 'check_violation', HINT = 'sandbox.simulator_only';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER aa_not_in_sandbox BEFORE INSERT ON publishing.jobs
  FOR EACH ROW EXECUTE FUNCTION organisation.refuse_in_sandbox('publishing to a platform');
CREATE TRIGGER aa_not_in_sandbox BEFORE INSERT ON accounts.social_accounts
  FOR EACH ROW EXECUTE FUNCTION organisation.refuse_in_sandbox('connecting a platform account');
CREATE TRIGGER aa_not_in_sandbox BEFORE INSERT ON ai.tasks
  FOR EACH ROW EXECUTE FUNCTION organisation.refuse_in_sandbox('AI work');
CREATE TRIGGER aa_not_in_sandbox BEFORE INSERT ON intelligence.collection_tasks
  FOR EACH ROW EXECUTE FUNCTION organisation.refuse_in_sandbox('collecting from real sources');

-- ---------------------------------------------------------------- creating, loading and resetting
CREATE FUNCTION organisation.check_sandbox_choice(p_language text, p_time_zone text) RETURNS void
LANGUAGE plpgsql STABLE AS $$
BEGIN
  IF p_language IS NULL OR p_language !~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$' THEN
    RAISE EXCEPTION 'the trainer chooses the sandbox''s language (BCP 47)' USING ERRCODE = 'check_violation', HINT = 'sandbox.language_required';
  END IF;
  IF p_time_zone IS NULL OR NOT EXISTS (SELECT 1 FROM pg_timezone_names z WHERE z.name = p_time_zone) THEN
    RAISE EXCEPTION 'the trainer chooses the sandbox''s time zone (IANA)' USING ERRCODE = 'check_violation', HINT = 'sandbox.time_zone_required';
  END IF;
END
$$;

-- Opens the sandbox workspace (the tenant owner, in the tenant's context).
CREATE FUNCTION organisation.create_sandbox(p_organisation uuid, p_language text, p_time_zone text, p_seed integer) RETURNS organisation.sandboxes
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE t uuid := security.current_tenant_id(); actor uuid := security.current_actor_id(); ws uuid; gen integer; s organisation.sandboxes;
BEGIN
  IF t IS NULL OR actor IS NULL OR NOT identity.actor_holds_role(t, NULL, ARRAY['tenant_owner']) THEN
    RAISE EXCEPTION 'the tenant owner opens the training sandbox' USING ERRCODE = 'insufficient_privilege', HINT = 'sandbox.not_permitted';
  END IF;
  IF NOT national.feature_switch(t, 'training_sandbox') THEN
    RAISE EXCEPTION 'the training sandbox is not switched on in this country' USING ERRCODE = 'check_violation', HINT = 'sandbox.not_enabled';
  END IF;
  PERFORM organisation.check_sandbox_choice(p_language, p_time_zone);
  IF NOT EXISTS (SELECT 1 FROM organisation.organisations o WHERE o.id = p_organisation AND o.tenant_id = t) THEN
    RAISE EXCEPTION 'no such organisation' USING ERRCODE = 'check_violation', HINT = 'sandbox.organisation_invalid';
  END IF;
  IF EXISTS (SELECT 1 FROM organisation.sandboxes x WHERE x.tenant_id = t AND x.status = 'active') THEN
    RAISE EXCEPTION 'the customer already has a training sandbox: reset it instead' USING ERRCODE = 'unique_violation', HINT = 'sandbox.exists';
  END IF;
  SELECT COALESCE(max(x.generation), 0) + 1 INTO gen FROM organisation.sandboxes x WHERE x.tenant_id = t;
  INSERT INTO organisation.workspaces (tenant_id, organisation_id, name, purpose)
  VALUES (t, p_organisation, 'Training sandbox ' || gen, 'Training sandbox: example data only, isolated from real work; nothing is published or billed')
  RETURNING id INTO ws;
  INSERT INTO organisation.sandboxes (tenant_id, workspace_id, generation, language, time_zone, seed, created_by)
  VALUES (t, ws, gen, p_language, p_time_zone, p_seed, actor) RETURNING * INTO s;
  RETURN s;
END
$$;

-- Writes a generated dataset into the sandbox's own workspace. Every title
-- and name begins with the dataset's label (for example "Example data:");
-- nothing goes anywhere else.
CREATE FUNCTION organisation.load_sandbox_dataset(p_sandbox uuid, p_dataset jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  t uuid := security.current_tenant_id(); actor uuid := security.current_actor_id();
  s organisation.sandboxes; label text; x jsonb; rid uuid; org uuid; commander uuid; n_src int := 0; n_alert int := 0; n_inc int := 0; n_content int := 0;
  was_ws text := current_setting('app.workspace_id', true); was_scope text := current_setting('app.scope', true);
BEGIN
  SELECT * INTO s FROM organisation.sandboxes x WHERE x.id = p_sandbox AND x.tenant_id = t;
  IF s.id IS NULL OR actor IS NULL OR NOT identity.actor_holds_role(t, NULL, ARRAY['tenant_owner']) THEN
    RAISE EXCEPTION 'the tenant owner loads the training sandbox' USING ERRCODE = 'insufficient_privilege', HINT = 'sandbox.not_permitted';
  END IF;
  IF s.status <> 'active' OR s.loaded_at IS NOT NULL THEN
    RAISE EXCEPTION 'example data is loaded once into a fresh sandbox: reset it for new data' USING ERRCODE = 'check_violation', HINT = 'sandbox.already_loaded';
  END IF;
  label := btrim(p_dataset ->> 'label');
  IF label IS NULL OR length(label) NOT BETWEEN 3 AND 60 OR (p_dataset ->> 'synthetic') IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'a sandbox dataset is synthetic and labelled as example data' USING ERRCODE = 'check_violation', HINT = 'sandbox.label_required';
  END IF;
  IF p_dataset ->> 'language' IS DISTINCT FROM s.language OR p_dataset ->> 'time_zone' IS DISTINCT FROM s.time_zone THEN
    RAISE EXCEPTION 'the dataset is generated in the sandbox''s language and time zone' USING ERRCODE = 'check_violation', HINT = 'sandbox.dataset_invalid';
  END IF;
  PERFORM set_config('app.workspace_id', s.workspace_id::text, true), set_config('app.scope', 'workspace', true);
  SELECT w.organisation_id INTO org FROM organisation.workspaces w WHERE w.id = s.workspace_id;
  FOR x IN SELECT * FROM jsonb_array_elements(COALESCE(p_dataset -> 'sources', '[]')) LOOP
    IF left(x ->> 'name', length(label)) <> label THEN RAISE EXCEPTION 'every example row carries the label' USING ERRCODE = 'check_violation', HINT = 'sandbox.label_required'; END IF;
    INSERT INTO intelligence.sources (tenant_id, workspace_id, source_type, name, access_terms, reliability, created_by)
    VALUES (t, s.workspace_id, x ->> 'source_type', x ->> 'name', x ->> 'access_terms', x ->> 'reliability', actor) RETURNING intelligence.sources.id INTO rid;
    INSERT INTO organisation.sandbox_records (tenant_id, sandbox_id, workspace_id, table_name, record_id) VALUES (t, s.id, s.workspace_id, 'intelligence.sources', rid);
    n_src := n_src + 1;
  END LOOP;
  FOR x IN SELECT * FROM jsonb_array_elements(COALESCE(p_dataset -> 'alerts', '[]')) LOOP
    IF left(x ->> 'title', length(label)) <> label THEN RAISE EXCEPTION 'every example row carries the label' USING ERRCODE = 'check_violation', HINT = 'sandbox.label_required'; END IF;
    INSERT INTO intelligence.alerts (tenant_id, workspace_id, module_code, severity, title, generated_by, created_at)
    VALUES (t, s.workspace_id, x ->> 'module_code', x ->> 'severity', x ->> 'title', 'rule', now() - make_interval(mins => COALESCE((x ->> 'minutes_ago')::int, 0)))
    RETURNING intelligence.alerts.id INTO rid;
    INSERT INTO organisation.sandbox_records (tenant_id, sandbox_id, workspace_id, table_name, record_id) VALUES (t, s.id, s.workspace_id, 'intelligence.alerts', rid);
    n_alert := n_alert + 1;
  END LOOP;
  -- Incidents need a commander who is a member of the workspace; with none yet, they are left out.
  SELECT m.user_id INTO commander FROM identity.memberships m WHERE m.tenant_id = t AND m.workspace_id = s.workspace_id AND m.status = 'active' ORDER BY m.granted_at LIMIT 1;
  IF commander IS NOT NULL THEN
    FOR x IN SELECT * FROM jsonb_array_elements(COALESCE(p_dataset -> 'incidents', '[]')) LOOP
      IF left(x ->> 'title', length(label)) <> label THEN RAISE EXCEPTION 'every example row carries the label' USING ERRCODE = 'check_violation', HINT = 'sandbox.label_required'; END IF;
      INSERT INTO intelligence.incidents (tenant_id, workspace_id, incident_number, title, severity, category, commander_id)
      VALUES (t, s.workspace_id, 'SBX-' || s.generation || '-' || (n_inc + 1), x ->> 'title', x ->> 'severity', x ->> 'category', commander)
      RETURNING intelligence.incidents.id INTO rid;
      INSERT INTO organisation.sandbox_records (tenant_id, sandbox_id, workspace_id, table_name, record_id) VALUES (t, s.id, s.workspace_id, 'intelligence.incidents', rid);
      n_inc := n_inc + 1;
    END LOOP;
  END IF;
  FOR x IN SELECT * FROM jsonb_array_elements(COALESCE(p_dataset -> 'content', '[]')) LOOP
    IF left(x ->> 'title', length(label)) <> label THEN RAISE EXCEPTION 'every example row carries the label' USING ERRCODE = 'check_violation', HINT = 'sandbox.label_required'; END IF;
    INSERT INTO content.assets (tenant_id, workspace_id, content_type, responsible_organisation_id, created_by)
    VALUES (t, s.workspace_id, x ->> 'content_type', org, actor) RETURNING content.assets.id INTO rid;
    INSERT INTO content.versions (tenant_id, workspace_id, asset_id, version_number, title, body, language, created_by)
    VALUES (t, s.workspace_id, rid, 1, x ->> 'title', x ->> 'body', s.language, actor);
    INSERT INTO organisation.sandbox_records (tenant_id, sandbox_id, workspace_id, table_name, record_id) VALUES (t, s.id, s.workspace_id, 'content.assets', rid);
    n_content := n_content + 1;
  END LOOP;
  UPDATE organisation.sandboxes SET loaded_at = now(),
         dataset_summary = jsonb_build_object('label', label, 'generator', p_dataset -> 'generator', 'seed', s.seed,
           'organisations', COALESCE(p_dataset -> 'organisations', '[]'), 'places', COALESCE(p_dataset -> 'places', '[]'),
           'sources', n_src, 'alerts', n_alert, 'incidents', n_inc, 'content', n_content)
   WHERE organisation.sandboxes.id = s.id;
  PERFORM set_config('app.workspace_id', COALESCE(was_ws, ''), true), set_config('app.scope', COALESCE(was_scope, ''), true);
  RETURN jsonb_build_object('sources', n_src, 'alerts', n_alert, 'incidents', n_inc, 'content', n_content);
END
$$;

-- Resets the sandbox: its workspace is archived (kept, as everything in
-- THYRON) and a fresh one opened with the same language and time zone
-- unless new ones are chosen. Load the new dataset in the same transaction.
CREATE FUNCTION organisation.reset_sandbox(p_sandbox uuid, p_reason text, p_language text, p_time_zone text, p_seed integer) RETURNS organisation.sandboxes
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE t uuid := security.current_tenant_id(); actor uuid := security.current_actor_id(); old organisation.sandboxes; org uuid; fresh organisation.sandboxes;
BEGIN
  SELECT * INTO old FROM organisation.sandboxes WHERE id = p_sandbox AND tenant_id = t FOR UPDATE;
  IF old.id IS NULL OR actor IS NULL OR NOT identity.actor_holds_role(t, NULL, ARRAY['tenant_owner']) THEN
    RAISE EXCEPTION 'the tenant owner resets the training sandbox' USING ERRCODE = 'insufficient_privilege', HINT = 'sandbox.not_permitted';
  END IF;
  IF old.status <> 'active' THEN
    RAISE EXCEPTION 'this sandbox was already reset' USING ERRCODE = 'check_violation', HINT = 'sandbox.retired';
  END IF;
  IF p_reason IS NULL OR length(btrim(p_reason)) NOT BETWEEN 5 AND 500 THEN
    RAISE EXCEPTION 'a reset gives its reason' USING ERRCODE = 'check_violation', HINT = 'sandbox.reason_required';
  END IF;
  SELECT w.organisation_id INTO org FROM organisation.workspaces w WHERE w.id = old.workspace_id;
  UPDATE organisation.sandboxes SET status = 'retired', retired_at = now(), retired_reason = btrim(p_reason) WHERE id = old.id;
  UPDATE organisation.workspaces SET status = 'archived' WHERE id = old.workspace_id;
  fresh := organisation.create_sandbox(org, COALESCE(p_language, old.language), COALESCE(p_time_zone, old.time_zone), p_seed);
  UPDATE organisation.sandboxes SET replaced_by = fresh.id WHERE id = old.id;
  RETURN fresh;
END
$$;

CREATE FUNCTION organisation.simulate_sandbox_publication(p_asset uuid, p_simulator text) RETURNS organisation.sandbox_simulations
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE t uuid := security.current_tenant_id(); actor uuid := security.current_actor_id(); a record; s organisation.sandboxes; r organisation.sandbox_simulations;
BEGIN
  SELECT x.id, x.workspace_id INTO a FROM content.assets x WHERE x.id = p_asset AND x.tenant_id = t;
  SELECT * INTO s FROM organisation.sandboxes x WHERE x.workspace_id = a.workspace_id AND x.tenant_id = t AND x.status = 'active';
  IF a.id IS NULL OR s.id IS NULL THEN
    RAISE EXCEPTION 'publications are simulated only for content of the active training sandbox' USING ERRCODE = 'check_violation', HINT = 'sandbox.not_sandbox_content';
  END IF;
  IF actor IS NULL OR NOT identity.actor_holds_role(t, a.workspace_id, ARRAY['tenant_owner', 'client_admin', 'publishing_operator', 'editorial_manager', 'content_creator']) THEN
    RAISE EXCEPTION 'your role does not publish in this workspace' USING ERRCODE = 'insufficient_privilege', HINT = 'sandbox.not_permitted';
  END IF;
  INSERT INTO organisation.sandbox_simulations (tenant_id, workspace_id, sandbox_id, asset_id, simulator, simulated_post, simulated_by)
  VALUES (t, a.workspace_id, s.id, a.id, p_simulator, 'sim-' || encode(public.gen_random_bytes(8), 'hex'), actor) RETURNING * INTO r;
  RETURN r;
END
$$;
REVOKE ALL ON FUNCTION organisation.create_sandbox(uuid, text, text, integer), organisation.load_sandbox_dataset(uuid, jsonb),
  organisation.reset_sandbox(uuid, text, text, text, integer), organisation.simulate_sandbox_publication(uuid, text),
  organisation.check_sandbox_choice(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION organisation.create_sandbox(uuid, text, text, integer), organisation.load_sandbox_dataset(uuid, jsonb),
  organisation.reset_sandbox(uuid, text, text, text, integer), organisation.simulate_sandbox_publication(uuid, text) TO thyron_app;

-- ======================================================================
-- 2. The academy: courses and versioned content
-- ======================================================================
CREATE TABLE global.academy_courses (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    code       text NOT NULL UNIQUE CHECK (code ~ '^[a-z][a-z0-9_]{2,60}$'),
    tracks     text[] NOT NULL CHECK (cardinality(tracks) BETWEEN 1 AND 2 AND tracks <@ ARRAY['customer', 'partner']),
    -- Who wrote it: THYRON or a named partner (owner decision, D-45).
    authored_by text NOT NULL CHECK (length(authored_by) BETWEEN 2 AND 200),
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE global.academy_course_versions (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    course_id        uuid NOT NULL REFERENCES global.academy_courses(id),
    version          integer NOT NULL CHECK (version >= 1),
    language         text NOT NULL CHECK (language ~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$'),
    title            text NOT NULL CHECK (length(title) BETWEEN 3 AND 200),
    summary          text NOT NULL CHECK (length(summary) BETWEEN 10 AND 1000),
    -- [{"id": "l1", "title": "...", "body": "..."}]
    lessons          jsonb NOT NULL CHECK (jsonb_typeof(lessons) = 'array' AND jsonb_array_length(lessons) BETWEEN 1 AND 50),
    -- [{"id": "q1", "question": "...", "options": ["...", ...]}]; the answers are in academy_quiz_keys.
    quiz             jsonb NOT NULL CHECK (jsonb_typeof(quiz) = 'array' AND jsonb_array_length(quiz) BETWEEN 1 AND 50),
    pass_mark_pct    smallint NOT NULL CHECK (pass_mark_pct BETWEEN 50 AND 100),
    estimated_minutes smallint NOT NULL CHECK (estimated_minutes BETWEEN 1 AND 600),
    -- draft: being written; review_required: a translation or a draft waiting for a person's review; published: shown to learners.
    review_status    text NOT NULL DEFAULT 'draft' CHECK (review_status IN ('draft', 'review_required', 'published', 'withdrawn')),
    translated_from  uuid REFERENCES global.academy_course_versions(id),
    reviewed_by      text CHECK (length(reviewed_by) BETWEEN 2 AND 200),
    published_at     timestamptz,
    content_sha256   char(64) GENERATED ALWAYS AS (encode(public.digest(title || E'\x1f' || summary || E'\x1f' || lessons::text || E'\x1f' || quiz::text, 'sha256'), 'hex')) STORED,
    created_at       timestamptz NOT NULL DEFAULT now(),
    UNIQUE (course_id, version, language),
    CHECK ((review_status IN ('published', 'withdrawn')) = (published_at IS NOT NULL)),
    CHECK (review_status NOT IN ('published', 'withdrawn') OR reviewed_by IS NOT NULL)
);
CREATE TABLE global.academy_quiz_keys (
    course_version_id uuid NOT NULL REFERENCES global.academy_course_versions(id),
    question_id       text NOT NULL CHECK (question_id ~ '^[a-z0-9_]{1,20}$'),
    answer            smallint NOT NULL CHECK (answer >= 0),
    PRIMARY KEY (course_version_id, question_id)
);

-- A published version is fixed (a change is a new version); it may only be withdrawn.
CREATE FUNCTION global.check_course_version() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'course versions are withdrawn, never deleted' USING ERRCODE = 'check_violation', HINT = 'academy.version_fixed';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.review_status IN ('published', 'withdrawn') THEN
    IF NEW.review_status = 'withdrawn' AND OLD.review_status = 'published'
       AND (NEW.title, NEW.summary, NEW.lessons, NEW.quiz, NEW.pass_mark_pct, NEW.language, NEW.version, NEW.course_id)
           IS NOT DISTINCT FROM (OLD.title, OLD.summary, OLD.lessons, OLD.quiz, OLD.pass_mark_pct, OLD.language, OLD.version, OLD.course_id) THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'a published course version is fixed: publish a new version' USING ERRCODE = 'check_violation', HINT = 'academy.version_fixed';
  END IF;
  IF NEW.review_status = 'published' AND (SELECT count(*) FROM jsonb_array_elements(NEW.quiz) q
       WHERE NOT EXISTS (SELECT 1 FROM global.academy_quiz_keys k WHERE k.course_version_id = NEW.id AND k.question_id = q ->> 'id')) > 0 THEN
    RAISE EXCEPTION 'every quiz question has its answer before the version is published' USING ERRCODE = 'check_violation', HINT = 'academy.quiz_incomplete';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER course_versions_rules BEFORE INSERT OR UPDATE OR DELETE ON global.academy_course_versions
  FOR EACH ROW EXECUTE FUNCTION global.check_course_version();

-- ======================================================================
-- 3. Progress, attempts and certificates
-- ======================================================================
CREATE TABLE organisation.academy_progress (
    id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id         uuid NOT NULL REFERENCES organisation.tenants(id),
    user_id           uuid NOT NULL REFERENCES identity.users(id),
    course_version_id uuid NOT NULL REFERENCES global.academy_course_versions(id),
    completed_lessons text[] NOT NULL DEFAULT '{}',
    started_at        timestamptz NOT NULL DEFAULT now(),
    updated_at        timestamptz NOT NULL DEFAULT now(),
    completed_at      timestamptz,
    UNIQUE (tenant_id, user_id, course_version_id)
);
CREATE TABLE organisation.academy_attempts (
    id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id         uuid NOT NULL REFERENCES organisation.tenants(id),
    user_id           uuid NOT NULL REFERENCES identity.users(id),
    course_version_id uuid NOT NULL REFERENCES global.academy_course_versions(id),
    answers           jsonb NOT NULL,
    score_pct         smallint NOT NULL CHECK (score_pct BETWEEN 0 AND 100),
    passed            boolean NOT NULL,
    attempted_at      timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE organisation.academy_certificates (
    id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id         uuid NOT NULL REFERENCES organisation.tenants(id),
    user_id           uuid NOT NULL REFERENCES identity.users(id),
    course_version_id uuid NOT NULL REFERENCES global.academy_course_versions(id),
    attempt_id        uuid NOT NULL REFERENCES organisation.academy_attempts(id),
    verification_code text NOT NULL UNIQUE CHECK (verification_code ~ '^THY-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$'),
    -- Personal data, kept minimal: the name printed on the certificate, as it was when issued.
    holder_name       text NOT NULL CHECK (length(holder_name) BETWEEN 1 AND 200),
    issued_at         timestamptz NOT NULL DEFAULT now(),
    revoked_at        timestamptz,
    revoke_reason     text CHECK (length(revoke_reason) BETWEEN 5 AND 500),
    UNIQUE (tenant_id, user_id, course_version_id),
    CHECK ((revoked_at IS NULL) = (revoke_reason IS NULL))
);
COMMENT ON COLUMN organisation.academy_certificates.holder_name IS 'Personal data: the holder''s name on the certificate, shown to anyone who verifies its code.';
CREATE TRIGGER academy_attempts_append_only BEFORE UPDATE OR DELETE ON organisation.academy_attempts
  FOR EACH ROW EXECUTE FUNCTION security.forbid_change();

-- The partner track: certified partners' engineers (global records).
CREATE TABLE global.partner_academy_progress (
    id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    engineer_id       uuid NOT NULL REFERENCES global.partner_engineers(id),
    course_version_id uuid NOT NULL REFERENCES global.academy_course_versions(id),
    completed_lessons text[] NOT NULL DEFAULT '{}',
    started_at        timestamptz NOT NULL DEFAULT now(),
    updated_at        timestamptz NOT NULL DEFAULT now(),
    completed_at      timestamptz,
    UNIQUE (engineer_id, course_version_id)
);
CREATE TABLE global.partner_academy_attempts (
    id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    engineer_id       uuid NOT NULL REFERENCES global.partner_engineers(id),
    course_version_id uuid NOT NULL REFERENCES global.academy_course_versions(id),
    answers           jsonb NOT NULL,
    score_pct         smallint NOT NULL CHECK (score_pct BETWEEN 0 AND 100),
    passed            boolean NOT NULL,
    attempted_at      timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE global.partner_academy_certificates (
    id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    engineer_id       uuid NOT NULL REFERENCES global.partner_engineers(id),
    course_version_id uuid NOT NULL REFERENCES global.academy_course_versions(id),
    attempt_id        uuid NOT NULL REFERENCES global.partner_academy_attempts(id),
    verification_code text NOT NULL UNIQUE CHECK (verification_code ~ '^THY-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$'),
    holder_name       text NOT NULL CHECK (length(holder_name) BETWEEN 1 AND 200),
    issued_at         timestamptz NOT NULL DEFAULT now(),
    revoked_at        timestamptz,
    revoke_reason     text CHECK (length(revoke_reason) BETWEEN 5 AND 500),
    UNIQUE (engineer_id, course_version_id),
    CHECK ((revoked_at IS NULL) = (revoke_reason IS NULL))
);
CREATE TRIGGER partner_academy_attempts_append_only BEFORE UPDATE OR DELETE ON global.partner_academy_attempts
  FOR EACH ROW EXECUTE FUNCTION security.forbid_change();

-- ---------------------------------------------------------------- security
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['global.academy_courses', 'global.academy_course_versions', 'global.academy_quiz_keys', 'organisation.academy_progress',
      'organisation.academy_attempts', 'organisation.academy_certificates', 'global.partner_academy_progress', 'global.partner_academy_attempts',
      'global.partner_academy_certificates'] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON %s FROM PUBLIC', t);
    EXECUTE format('CREATE POLICY owner_all ON %s FOR ALL TO thyron_owner USING (true) WITH CHECK (true)', t);
  END LOOP;
END $$;
-- Course content: every customer session and THYRON staff read the courses and their versions (not the answer key).
GRANT SELECT ON global.academy_courses, global.academy_course_versions TO thyron_app, thyron_worker, thyron_platform_admin, thyron_commercial_admin;
CREATE POLICY catalogue_read ON global.academy_courses FOR SELECT TO thyron_app, thyron_worker, thyron_platform_admin, thyron_commercial_admin USING (true);
CREATE POLICY catalogue_read ON global.academy_course_versions FOR SELECT TO thyron_app, thyron_worker, thyron_platform_admin, thyron_commercial_admin USING (true);
-- Customer progress: one's own, in one's tenant; the tenant's owners and administrators read the tenant's.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['organisation.academy_progress', 'organisation.academy_attempts', 'organisation.academy_certificates'] LOOP
    EXECUTE format('CREATE POLICY tenant_isolation ON %s FOR ALL TO thyron_app, thyron_worker
      USING (tenant_id = security.current_tenant_id()) WITH CHECK (tenant_id = security.current_tenant_id())', t);
    EXECUTE format('GRANT SELECT ON %s TO thyron_app, thyron_worker', t);
  END LOOP;
END $$;
GRANT INSERT (tenant_id, user_id, course_version_id, completed_lessons), UPDATE (completed_lessons, updated_at) ON organisation.academy_progress TO thyron_app;

-- Lessons are ticked by the person themselves, of a published version.
CREATE FUNCTION organisation.check_academy_progress() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE v record;
BEGIN
  IF current_user = 'thyron_app' AND NEW.user_id IS DISTINCT FROM security.current_actor_id() THEN
    RAISE EXCEPTION 'each person records their own progress' USING ERRCODE = 'insufficient_privilege', HINT = 'academy.not_permitted';
  END IF;
  IF TG_OP = 'INSERT' AND NOT national.feature_switch(NEW.tenant_id, 'training_academy') THEN
    RAISE EXCEPTION 'the training academy is not switched on in this country' USING ERRCODE = 'check_violation', HINT = 'academy.not_enabled';
  END IF;
  SELECT cv.review_status, cv.lessons, c.tracks INTO v FROM global.academy_course_versions cv JOIN global.academy_courses c ON c.id = cv.course_id
   WHERE cv.id = NEW.course_version_id;
  IF v.review_status IS DISTINCT FROM 'published' OR NOT ('customer' = ANY (v.tracks)) THEN
    RAISE EXCEPTION 'courses are taken in a published version of the customer track' USING ERRCODE = 'check_violation', HINT = 'academy.not_published';
  END IF;
  IF EXISTS (SELECT 1 FROM unnest(NEW.completed_lessons) l WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v.lessons) x WHERE x ->> 'id' = l)) THEN
    RAISE EXCEPTION 'no such lesson in this course' USING ERRCODE = 'check_violation', HINT = 'academy.lesson_unknown';
  END IF;
  SELECT array_agg(DISTINCT l ORDER BY l) INTO NEW.completed_lessons FROM unnest(NEW.completed_lessons) l;
  NEW.completed_lessons := COALESCE(NEW.completed_lessons, '{}');
  NEW.updated_at := now();
  -- Completion is recorded by the quiz (organisation.academy_submit_quiz), never by the learner's own write.
  IF current_user = 'thyron_app' THEN
    IF TG_OP = 'UPDATE' THEN NEW.started_at := OLD.started_at; NEW.completed_at := OLD.completed_at; ELSE NEW.completed_at := NULL; END IF;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER academy_progress_rules BEFORE INSERT OR UPDATE ON organisation.academy_progress
  FOR EACH ROW EXECUTE FUNCTION organisation.check_academy_progress();

-- A verification code: THY-XXXX-XXXX-XXXX from an alphabet without 0, 1, I and O.
CREATE FUNCTION global.new_verification_code() RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE alphabet text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; b bytea := public.gen_random_bytes(12); out text := 'THY-'; i int;
BEGIN
  FOR i IN 0..11 LOOP
    out := out || substr(alphabet, (get_byte(b, i) % 32) + 1, 1);
    IF i IN (3, 7) THEN out := out || '-'; END IF;
  END LOOP;
  RETURN out;
END
$$;

-- Grades a quiz against the hidden key: the score, and per question whether it was right (not the right answer).
CREATE FUNCTION global.grade_quiz(p_version uuid, p_answers jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE total int; right_n int; per jsonb; pass smallint;
BEGIN
  IF jsonb_typeof(p_answers) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'answers are an object of question ids and option numbers' USING ERRCODE = 'check_violation', HINT = 'academy.answers_invalid';
  END IF;
  SELECT cv.pass_mark_pct INTO pass FROM global.academy_course_versions cv WHERE cv.id = p_version;
  SELECT count(*), count(*) FILTER (WHERE (p_answers ->> k.question_id) ~ '^[0-9]+$' AND (p_answers ->> k.question_id)::int = k.answer),
         jsonb_object_agg(k.question_id, (p_answers ->> k.question_id) ~ '^[0-9]+$' AND (p_answers ->> k.question_id)::int = k.answer)
    INTO total, right_n, per FROM global.academy_quiz_keys k WHERE k.course_version_id = p_version;
  IF total = 0 THEN RAISE EXCEPTION 'this course has no quiz key' USING ERRCODE = 'check_violation', HINT = 'academy.quiz_incomplete'; END IF;
  RETURN jsonb_build_object('score_pct', (100 * right_n / total), 'passed', (100 * right_n / total) >= pass, 'questions', per, 'pass_mark_pct', pass);
END
$$;

-- A customer's attempt: graded, recorded; with every lesson done and a
-- pass, the course is complete and the certificate issued (once).
CREATE FUNCTION organisation.academy_submit_quiz(p_version uuid, p_answers jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE t uuid := security.current_tenant_id(); actor uuid := security.current_actor_id(); g jsonb; att uuid; p organisation.academy_progress;
  lessons jsonb; cert organisation.academy_certificates; holder text;
BEGIN
  IF t IS NULL OR actor IS NULL OR NOT EXISTS (SELECT 1 FROM identity.memberships m WHERE m.tenant_id = t AND m.user_id = actor AND m.status = 'active') THEN
    RAISE EXCEPTION 'a quiz is taken by a member of the customer' USING ERRCODE = 'insufficient_privilege', HINT = 'academy.not_permitted';
  END IF;
  IF NOT national.feature_switch(t, 'training_academy') THEN
    RAISE EXCEPTION 'the training academy is not switched on in this country' USING ERRCODE = 'check_violation', HINT = 'academy.not_enabled';
  END IF;
  SELECT * INTO p FROM organisation.academy_progress WHERE tenant_id = t AND user_id = actor AND course_version_id = p_version FOR UPDATE;
  IF p.id IS NULL THEN
    RAISE EXCEPTION 'start the course before its quiz' USING ERRCODE = 'check_violation', HINT = 'academy.not_started';
  END IF;
  g := global.grade_quiz(p_version, p_answers);
  INSERT INTO organisation.academy_attempts (tenant_id, user_id, course_version_id, answers, score_pct, passed)
  VALUES (t, actor, p_version, p_answers, (g ->> 'score_pct')::smallint, (g ->> 'passed')::boolean) RETURNING id INTO att;
  SELECT cv.lessons INTO lessons FROM global.academy_course_versions cv WHERE cv.id = p_version;
  IF (g ->> 'passed')::boolean AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(lessons) x WHERE NOT (x ->> 'id' = ANY (p.completed_lessons))) THEN
    SELECT * INTO cert FROM organisation.academy_certificates WHERE tenant_id = t AND user_id = actor AND course_version_id = p_version;
    IF cert.id IS NULL THEN
      SELECT COALESCE(NULLIF(btrim(u.display_name), ''), 'THYRON learner') INTO holder FROM identity.users u WHERE u.id = actor;
      INSERT INTO organisation.academy_certificates (tenant_id, user_id, course_version_id, attempt_id, verification_code, holder_name)
      VALUES (t, actor, p_version, att, global.new_verification_code(), holder) RETURNING * INTO cert;
      UPDATE organisation.academy_progress SET completed_at = now() WHERE id = p.id;
    END IF;
  END IF;
  RETURN g || jsonb_build_object('attempt_id', att, 'certificate_id', cert.id, 'verification_code', cert.verification_code,
    'lessons_complete', NOT EXISTS (SELECT 1 FROM jsonb_array_elements(lessons) x WHERE NOT (x ->> 'id' = ANY (p.completed_lessons))));
END
$$;
-- Verification: anyone with a code learns whether it is a valid certificate,
-- of which course, to whom and when. Nothing else.
CREATE FUNCTION global.verify_certificate(p_code text) RETURNS TABLE (valid boolean, course_title text, course_language text, course_version integer,
    holder_name text, issued_at timestamptz, revoked_at timestamptz, track text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT c.revoked_at IS NULL, v.title, v.language, v.version, c.holder_name, c.issued_at, c.revoked_at, 'customer'
    FROM organisation.academy_certificates c JOIN global.academy_course_versions v ON v.id = c.course_version_id
   WHERE c.verification_code = upper(btrim(p_code))
  UNION ALL
  SELECT c.revoked_at IS NULL, v.title, v.language, v.version, c.holder_name, c.issued_at, c.revoked_at, 'partner'
    FROM global.partner_academy_certificates c JOIN global.academy_course_versions v ON v.id = c.course_version_id
   WHERE c.verification_code = upper(btrim(p_code))
$$;

-- ---------------------------------------------------------------- the partner track (partner portal role)
CREATE FUNCTION global.partner_academy_overview(p_engineer uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT jsonb_build_object(
    'courses', COALESCE((SELECT jsonb_agg(jsonb_build_object('version_id', v.id, 'code', c.code, 'version', v.version, 'language', v.language, 'title', v.title,
        'summary', v.summary, 'estimated_minutes', v.estimated_minutes, 'pass_mark_pct', v.pass_mark_pct, 'lessons', v.lessons, 'quiz', v.quiz,
        'completed_lessons', COALESCE(p.completed_lessons, '{}'), 'completed_at', p.completed_at) ORDER BY c.code, v.language)
      FROM global.academy_course_versions v JOIN global.academy_courses c ON c.id = v.course_id
      LEFT JOIN global.partner_academy_progress p ON p.course_version_id = v.id AND p.engineer_id = p_engineer
     WHERE v.review_status = 'published' AND 'partner' = ANY (c.tracks)), '[]'),
    'certificates', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', x.id, 'course_version_id', x.course_version_id, 'verification_code', x.verification_code,
        'holder_name', x.holder_name, 'issued_at', x.issued_at, 'revoked_at', x.revoked_at, 'course_title', v.title) ORDER BY x.issued_at)
      FROM global.partner_academy_certificates x JOIN global.academy_course_versions v ON v.id = x.course_version_id WHERE x.engineer_id = p_engineer), '[]'))
$$;

CREATE FUNCTION global.partner_academy_complete_lesson(p_engineer uuid, p_version uuid, p_lesson text) RETURNS text[]
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE v record; out text[];
BEGIN
  SELECT cv.review_status, cv.lessons, c.tracks INTO v FROM global.academy_course_versions cv JOIN global.academy_courses c ON c.id = cv.course_id WHERE cv.id = p_version;
  IF v.review_status IS DISTINCT FROM 'published' OR NOT ('partner' = ANY (v.tracks)) THEN
    RAISE EXCEPTION 'courses are taken in a published version of the partner track' USING ERRCODE = 'check_violation', HINT = 'academy.not_published';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v.lessons) x WHERE x ->> 'id' = p_lesson) THEN
    RAISE EXCEPTION 'no such lesson in this course' USING ERRCODE = 'check_violation', HINT = 'academy.lesson_unknown';
  END IF;
  INSERT INTO global.partner_academy_progress (engineer_id, course_version_id, completed_lessons) VALUES (p_engineer, p_version, ARRAY[p_lesson])
  ON CONFLICT (engineer_id, course_version_id) DO UPDATE
    SET completed_lessons = (SELECT array_agg(DISTINCT l ORDER BY l) FROM unnest(global.partner_academy_progress.completed_lessons || p_lesson) l), updated_at = now()
  RETURNING completed_lessons INTO out;
  RETURN out;
END
$$;

CREATE FUNCTION global.partner_academy_submit_quiz(p_engineer uuid, p_version uuid, p_answers jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE g jsonb; att uuid; p global.partner_academy_progress; lessons jsonb; cert global.partner_academy_certificates; holder text;
BEGIN
  SELECT * INTO p FROM global.partner_academy_progress WHERE engineer_id = p_engineer AND course_version_id = p_version FOR UPDATE;
  IF p.id IS NULL THEN RAISE EXCEPTION 'start the course before its quiz' USING ERRCODE = 'check_violation', HINT = 'academy.not_started'; END IF;
  g := global.grade_quiz(p_version, p_answers);
  INSERT INTO global.partner_academy_attempts (engineer_id, course_version_id, answers, score_pct, passed)
  VALUES (p_engineer, p_version, p_answers, (g ->> 'score_pct')::smallint, (g ->> 'passed')::boolean) RETURNING id INTO att;
  SELECT cv.lessons INTO lessons FROM global.academy_course_versions cv WHERE cv.id = p_version;
  IF (g ->> 'passed')::boolean AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(lessons) x WHERE NOT (x ->> 'id' = ANY (p.completed_lessons))) THEN
    SELECT * INTO cert FROM global.partner_academy_certificates WHERE engineer_id = p_engineer AND course_version_id = p_version;
    IF cert.id IS NULL THEN
      SELECT e.display_name INTO holder FROM global.partner_engineers e WHERE e.id = p_engineer;
      INSERT INTO global.partner_academy_certificates (engineer_id, course_version_id, attempt_id, verification_code, holder_name)
      VALUES (p_engineer, p_version, att, global.new_verification_code(), COALESCE(holder, 'THYRON partner engineer')) RETURNING * INTO cert;
      UPDATE global.partner_academy_progress SET completed_at = now() WHERE id = p.id;
    END IF;
  END IF;
  RETURN g || jsonb_build_object('attempt_id', att, 'certificate_id', cert.id, 'verification_code', cert.verification_code);
END
$$;

REVOKE ALL ON FUNCTION global.new_verification_code(), global.grade_quiz(uuid, jsonb), organisation.academy_submit_quiz(uuid, jsonb),
  global.verify_certificate(text), global.partner_academy_overview(uuid), global.partner_academy_complete_lesson(uuid, uuid, text),
  global.partner_academy_submit_quiz(uuid, uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION organisation.academy_submit_quiz(uuid, jsonb), global.verify_certificate(text) TO thyron_app;
GRANT EXECUTE ON FUNCTION global.partner_academy_overview(uuid), global.partner_academy_complete_lesson(uuid, uuid, text),
  global.partner_academy_submit_quiz(uuid, uuid, jsonb) TO thyron_partner_portal;

-- ======================================================================
-- 4. The first course: Getting started with THYRON
-- ======================================================================
INSERT INTO global.academy_courses (id, code, tracks, authored_by) VALUES
  ('7a0c0000-0000-4000-8000-000000000001', 'getting_started', '{customer,partner}', 'THYRON');

INSERT INTO global.academy_course_versions (id, course_id, version, language, title, summary, lessons, quiz, pass_mark_pct, estimated_minutes, review_status) VALUES
('7a0c0000-0000-4000-8000-0000000000e1', '7a0c0000-0000-4000-8000-000000000001', 1, 'en', 'Getting started with THYRON',
 'A short introduction to how THYRON works: your organisation''s workspaces and roles, writing and approving content, publishing, monitoring and alerts, incidents, and how your data is governed. About 20 minutes, with a five-question quiz.',
 $j$[
  {"id": "l1", "title": "What THYRON is",
   "body": "THYRON is a platform for institutions that communicate with the public and watch the public information space. Your organisation has its own tenant: no other customer can see your records, and THYRON staff cannot read your content. Inside the tenant, work happens in workspaces (for example a communications team or a monitoring team). What each person can do is set by their roles in a workspace or across the tenant, and by the modules your organisation has licensed. Every action that changes something is written to a tamper-evident audit chain that your auditors can verify."},
  {"id": "l2", "title": "Finding your way",
   "body": "You sign in through your organisation's identity provider, with a second factor. The side navigation shows only the sections your roles allow, so two colleagues may see different menus. Use the command palette (Ctrl+K or Cmd+K) to jump to any page you may open, and the language switcher to change the language of the interface. On the dashboard, the first-run checklist lists the first things your roles let you do; tick them off or dismiss them."},
  {"id": "l3", "title": "Writing and approving content",
   "body": "People with a content role write drafts. A draft can be started from a template or with the help of an AI assistant; AI-written text is always labelled as such. When a draft is ready, its author requests a review. Another person who holds approval rights decides on that exact version: they approve it, ask for changes or reject it with a reason. The author never approves their own work. Only the approved latest version of an item can be published, and a correction reopens the item with a public notice."},
  {"id": "l4", "title": "Publishing to your accounts",
   "body": "Your organisation connects its own platform accounts after proving it owns them; THYRON keeps the access tokens in a credential vault, never in the database. A publishing operator queues approved content to one or more accounts. THYRON checks the approval again just before each attempt, respects each platform's rate limits, and records a receipt with the post's address. If an answer from a platform is lost, THYRON looks the post up before it ever tries again, so nothing is published twice."},
  {"id": "l5", "title": "Monitoring, alerts and incidents",
   "body": "Administrators register the sources your organisation may monitor, with the terms under which each may be used. Rules and saved searches raise alerts. Whoever triages an alert acknowledges it, escalates it to an incident or a case, or dismisses it with a note; the decision is recorded. An incident coordinator declares incidents and names a commander; the incident's timeline, decisions and post-incident review are kept. Serious incidents are closed only with a review date."},
  {"id": "l6", "title": "Your data and governance",
   "body": "Your compliance officer handles data-subject requests, legal holds and retention policies, and can export your organisation's data at any time. Records are kept for the periods your policies set and are never changed silently. To practise without touching real work, your tenant owner can open a training sandbox: it holds example data only, with invented organisations and places, and nothing done there is published or billed."}
 ]$j$::jsonb,
 $j$[
  {"id": "q1", "question": "Who can approve a draft for publication?", "options": ["Its author", "A person with approval rights who is not the author", "Anyone in the workspace", "THYRON staff"]},
  {"id": "q2", "question": "What can THYRON publish to your accounts?", "options": ["Only the approved latest version of an item", "Any draft", "Whatever an AI assistant writes", "The first version of every item"]},
  {"id": "q3", "question": "What happens when you dismiss an alert?", "options": ["It is deleted", "You add a note and the decision is recorded", "It is sent to THYRON", "Nothing is kept"]},
  {"id": "q4", "question": "What does the training sandbox contain?", "options": ["A copy of your real data", "Example data only, with invented organisations and places", "Another customer's data", "Live posts from social media"]},
  {"id": "q5", "question": "Why might a colleague see sections of THYRON that you do not?", "options": ["Their roles and your organisation's modules allow them", "The menu is random", "Their browser is newer", "They signed in earlier"]}
 ]$j$::jsonb, 80, 20, 'draft');
INSERT INTO global.academy_quiz_keys (course_version_id, question_id, answer) VALUES
  ('7a0c0000-0000-4000-8000-0000000000e1', 'q1', 1), ('7a0c0000-0000-4000-8000-0000000000e1', 'q2', 0), ('7a0c0000-0000-4000-8000-0000000000e1', 'q3', 1),
  ('7a0c0000-0000-4000-8000-0000000000e1', 'q4', 1), ('7a0c0000-0000-4000-8000-0000000000e1', 'q5', 0);
UPDATE global.academy_course_versions SET review_status = 'published', published_at = now(), reviewed_by = 'THYRON product team (written from the product as built, M22)'
 WHERE id = '7a0c0000-0000-4000-8000-0000000000e1';

-- French and Arabic: drafts marked for review by a translator; not shown to learners until a person reviews and publishes them.
INSERT INTO global.academy_course_versions (id, course_id, version, language, title, summary, lessons, quiz, pass_mark_pct, estimated_minutes, review_status, translated_from) VALUES
('7a0c0000-0000-4000-8000-0000000000f1', '7a0c0000-0000-4000-8000-000000000001', 1, 'fr', 'Bien démarrer avec THYRON',
 'Une courte introduction au fonctionnement de THYRON : les espaces de travail et les rôles de votre organisation, la rédaction et l''approbation des contenus, la publication, la veille et les alertes, les incidents et la gouvernance de vos données. Environ 20 minutes, avec un quiz de cinq questions.',
 $j$[
  {"id": "l1", "title": "Ce qu'est THYRON", "body": "THYRON est une plateforme pour les institutions qui communiquent avec le public et suivent l'espace public de l'information. Votre organisation dispose de son propre locataire : aucun autre client ne voit vos données et le personnel de THYRON ne peut pas lire vos contenus. Le travail se fait dans des espaces de travail. Ce que chacun peut faire dépend de ses rôles et des modules sous licence. Chaque action qui modifie quelque chose est inscrite dans une chaîne d'audit inviolable que vos auditeurs peuvent vérifier."},
  {"id": "l2", "title": "Se repérer", "body": "Vous vous connectez par le fournisseur d'identité de votre organisation, avec un second facteur. La navigation latérale n'affiche que les sections que vos rôles autorisent. La palette de commandes (Ctrl+K ou Cmd+K) mène à toute page que vous pouvez ouvrir ; le sélecteur de langue change la langue de l'interface. Sur le tableau de bord, la liste de démarrage indique vos premières actions possibles."},
  {"id": "l3", "title": "Rédiger et approuver", "body": "Les personnes ayant un rôle de contenu rédigent des brouillons. Un texte écrit par une IA est toujours signalé comme tel. Quand un brouillon est prêt, son auteur demande une relecture. Une autre personne disposant du droit d'approbation décide sur cette version exacte : elle approuve, demande des modifications ou refuse avec un motif. L'auteur n'approuve jamais son propre travail. Seule la dernière version approuvée peut être publiée."},
  {"id": "l4", "title": "Publier sur vos comptes", "body": "Votre organisation connecte ses propres comptes après avoir prouvé qu'elle en est propriétaire ; les jetons d'accès restent dans un coffre-fort d'identifiants. Un opérateur de publication programme les contenus approuvés. THYRON vérifie à nouveau l'approbation avant chaque tentative, respecte les limites de chaque plateforme et enregistre un reçu. Si une réponse est perdue, THYRON recherche la publication avant de réessayer : rien n'est publié deux fois."},
  {"id": "l5", "title": "Veille, alertes et incidents", "body": "Les administrateurs enregistrent les sources que votre organisation peut suivre, avec leurs conditions d'utilisation. Des règles et des recherches enregistrées déclenchent des alertes. La personne qui trie une alerte en accuse réception, l'escalade ou l'écarte avec une note ; la décision est conservée. Un coordinateur déclare les incidents et nomme un commandant ; les incidents graves ne sont clos qu'avec une date de revue."},
  {"id": "l6", "title": "Vos données et la gouvernance", "body": "Votre responsable de la conformité traite les demandes des personnes concernées, les conservations légales et les politiques de conservation, et peut exporter les données de votre organisation à tout moment. Pour s'exercer sans toucher au travail réel, le propriétaire du locataire peut ouvrir un bac à sable de formation : il ne contient que des données d'exemple, avec des organisations et des lieux inventés, et rien n'y est publié ni facturé."}
 ]$j$::jsonb,
 $j$[
  {"id": "q1", "question": "Qui peut approuver un brouillon pour publication ?", "options": ["Son auteur", "Une personne disposant du droit d'approbation qui n'en est pas l'auteur", "N'importe qui dans l'espace de travail", "Le personnel de THYRON"]},
  {"id": "q2", "question": "Que peut publier THYRON sur vos comptes ?", "options": ["Uniquement la dernière version approuvée d'un contenu", "N'importe quel brouillon", "Tout ce qu'écrit un assistant IA", "La première version de chaque contenu"]},
  {"id": "q3", "question": "Que se passe-t-il quand vous écartez une alerte ?", "options": ["Elle est supprimée", "Vous ajoutez une note et la décision est conservée", "Elle est envoyée à THYRON", "Rien n'est conservé"]},
  {"id": "q4", "question": "Que contient le bac à sable de formation ?", "options": ["Une copie de vos données réelles", "Uniquement des données d'exemple, avec des organisations et des lieux inventés", "Les données d'un autre client", "Des publications en direct des réseaux sociaux"]},
  {"id": "q5", "question": "Pourquoi un collègue peut-il voir des sections que vous ne voyez pas ?", "options": ["Ses rôles et les modules de votre organisation le permettent", "Le menu est aléatoire", "Son navigateur est plus récent", "Il s'est connecté plus tôt"]}
 ]$j$::jsonb, 80, 20, 'review_required', '7a0c0000-0000-4000-8000-0000000000e1'),
('7a0c0000-0000-4000-8000-0000000000a1', '7a0c0000-0000-4000-8000-000000000001', 1, 'ar', 'البدء مع THYRON',
 'مقدمة قصيرة لطريقة عمل THYRON: مساحات العمل والأدوار في مؤسستك، وكتابة المحتوى واعتماده، والنشر، والرصد والتنبيهات، والحوادث، وحوكمة بياناتك. نحو 20 دقيقة مع اختبار من خمسة أسئلة.',
 $j$[
  {"id": "l1", "title": "ما هو THYRON", "body": "THYRON منصة للمؤسسات التي تتواصل مع الجمهور وتتابع الفضاء العام للمعلومات. لمؤسستك مستأجر خاص بها: لا يرى أي عميل آخر سجلاتك، ولا يستطيع موظفو THYRON قراءة محتواك. يجري العمل داخل مساحات عمل، وتحدد أدوار كل شخص والوحدات المرخّصة ما يمكنه فعله. وكل إجراء يغيّر شيئًا يُسجَّل في سلسلة تدقيق مقاومة للتلاعب يستطيع مدققوك التحقق منها."},
  {"id": "l2", "title": "التنقل في المنصة", "body": "تسجّل الدخول عبر مزوّد الهوية في مؤسستك مع عامل تحقق ثانٍ. لا تعرض القائمة الجانبية إلا الأقسام التي تسمح بها أدوارك. تنقلك لوحة الأوامر (Ctrl+K أو Cmd+K) إلى أي صفحة يحق لك فتحها، ويغيّر محدد اللغة لغة الواجهة. وتعرض قائمة البدء في لوحة المعلومات أولى الخطوات المتاحة لك."},
  {"id": "l3", "title": "كتابة المحتوى واعتماده", "body": "يكتب أصحاب أدوار المحتوى المسودات، ويُوسَم أي نص كتبه الذكاء الاصطناعي بذلك دائمًا. عندما تكتمل المسودة يطلب كاتبها مراجعتها، ويقرر شخص آخر يملك صلاحية الاعتماد بشأن تلك النسخة بعينها: يعتمدها أو يطلب تعديلات أو يرفضها مع ذكر السبب. لا يعتمد الكاتب عمله أبدًا، ولا يُنشر إلا آخر نسخة معتمدة."},
  {"id": "l4", "title": "النشر على حساباتك", "body": "تربط مؤسستك حساباتها بعد إثبات ملكيتها، وتبقى رموز الوصول في خزنة بيانات الاعتماد. يضع مشغّل النشر المحتوى المعتمد في قائمة النشر، ويتحقق THYRON من الاعتماد مجددًا قبل كل محاولة، ويحترم حدود كل منصة، ويسجّل إيصالًا. وإذا ضاع رد المنصة يبحث THYRON عن المنشور قبل أي محاولة جديدة، فلا يُنشر شيء مرتين."},
  {"id": "l5", "title": "الرصد والتنبيهات والحوادث", "body": "يسجّل المسؤولون المصادر التي يحق لمؤسستك رصدها مع شروط استخدامها. تُطلق القواعد وعمليات البحث المحفوظة التنبيهات. ومن يفرز تنبيهًا يقرّ به أو يصعّده أو يستبعده مع ملاحظة، ويُحفظ القرار. ويعلن منسق الحوادث الحادثة ويعيّن قائدًا لها، ولا تُغلق الحوادث الجسيمة إلا بموعد للمراجعة."},
  {"id": "l6", "title": "بياناتك والحوكمة", "body": "يتولى مسؤول الامتثال طلبات أصحاب البيانات والحجوزات القانونية وسياسات الاحتفاظ، ويمكنه تصدير بيانات مؤسستك في أي وقت. وللتدرّب دون المساس بالعمل الحقيقي، يستطيع مالك المستأجر فتح بيئة تدريب تجريبية لا تحتوي إلا على بيانات مثال بمؤسسات وأماكن مختلَقة، ولا يُنشر فيها شيء ولا يُحتسب في الفواتير."}
 ]$j$::jsonb,
 $j$[
  {"id": "q1", "question": "من يستطيع اعتماد مسودة للنشر؟", "options": ["كاتبها", "شخص يملك صلاحية الاعتماد وليس كاتبها", "أي شخص في مساحة العمل", "موظفو THYRON"]},
  {"id": "q2", "question": "ما الذي يستطيع THYRON نشره على حساباتك؟", "options": ["آخر نسخة معتمدة فقط من المحتوى", "أي مسودة", "كل ما يكتبه مساعد الذكاء الاصطناعي", "النسخة الأولى من كل محتوى"]},
  {"id": "q3", "question": "ماذا يحدث عندما تستبعد تنبيهًا؟", "options": ["يُحذف", "تضيف ملاحظة ويُحفظ القرار", "يُرسل إلى THYRON", "لا يُحفظ شيء"]},
  {"id": "q4", "question": "ماذا تحتوي بيئة التدريب التجريبية؟", "options": ["نسخة من بياناتك الحقيقية", "بيانات مثال فقط بمؤسسات وأماكن مختلَقة", "بيانات عميل آخر", "منشورات مباشرة من وسائل التواصل"]},
  {"id": "q5", "question": "لماذا قد يرى زميلك أقسامًا لا تراها؟", "options": ["لأن أدواره ووحدات مؤسستك تسمح بذلك", "لأن القائمة عشوائية", "لأن متصفحه أحدث", "لأنه سجّل الدخول قبلك"]}
 ]$j$::jsonb, 80, 20, 'review_required', '7a0c0000-0000-4000-8000-0000000000e1');
INSERT INTO global.academy_quiz_keys (course_version_id, question_id, answer)
SELECT v, q, a FROM (VALUES ('7a0c0000-0000-4000-8000-0000000000f1'::uuid), ('7a0c0000-0000-4000-8000-0000000000a1'::uuid)) vs(v)
 CROSS JOIN (VALUES ('q1', 1), ('q2', 0), ('q3', 1), ('q4', 1), ('q5', 0)) k(q, a);

-- ======================================================================
-- 5. Export and deletion
-- ======================================================================
-- The sandbox, its records and simulations, and academy progress, attempts
-- and certificates are the customer's (exported; deleted on exit, after
-- which a certificate's code no longer verifies).
RESET ROLE;
