-- THYRON database migration 0048 (M21 workstream C, "Content studio and
-- media"; review items 151, 156-160, 162): the structured document of a
-- content version, the media library, templates, approved message blocks
-- and the crisis kit, and the institution's style guide.
--
--   * content.versions gains `document`: the version as a structured,
--     sanitised document (headings, paragraphs, list items, quotes, tables,
--     media and footnotes; inline bold, italic, links and claims). No HTML is
--     stored: the API validates the document against a closed schema and the
--     database refuses any node or mark type outside it, and any link that is
--     not https or mailto. `body` stays the plain-text rendering, so every
--     earlier reader of a version keeps working.
--   * content_sha256 now covers the document too (recreated: identical for
--     every version without a document), so an approval binds to the exact
--     structure, links, claims and media of the version, not only its text.
--   * The media library: content.media_assets (0005, unused until now)
--     becomes the workspace's library, with tags, rights holder, licence and
--     rights expiry, and required alternative text for images and video.
--     Files are stored write-once in the object store; the worker sniffs,
--     measures and makes per-platform renditions (content.media_renditions);
--     captions are WebVTT files per language (content.media_captions). A
--     version's media are the media blocks of its document, recorded in
--     content.version_media when the version is written: only ready media
--     of the same workspace, with rights in force and alternative text.
--   * Templates, approved message blocks and holding statements per crisis
--     scenario (content.templates): written by a content role, approved by a
--     second person holding approval.decide, never edited (a change is a new
--     template that supersedes the old). Content made from one still goes
--     through review and approval before publication (M7).
--   * The style guide (content.style_guides, one revision per change) and
--     recorded style and readability checks (content.style_checks).
SET ROLE thyron_owner;

-- ---------------------------------------------------------------- the tenant's languages
-- The languages the tenant's national environment is configured with (M3):
-- nothing here names a language.
CREATE OR REPLACE FUNCTION content.tenant_languages(p_tenant uuid) RETURNS text[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT ARRAY[e.default_language] || e.additional_languages
    FROM organisation.tenants t JOIN national.environments e ON e.id = t.national_environment_id
   WHERE t.id = p_tenant
$$;
REVOKE ALL ON FUNCTION content.tenant_languages(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION content.tenant_languages(uuid) TO thyron_app, thyron_worker;

CREATE OR REPLACE FUNCTION content.language_permitted(p_tenant uuid, p_language text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT p_language = ANY (content.tenant_languages(p_tenant)) OR split_part(p_language, '-', 1) = ANY (content.tenant_languages(p_tenant))
$$;
REVOKE ALL ON FUNCTION content.language_permitted(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION content.language_permitted(uuid, text) TO thyron_app, thyron_worker;

-- ---------------------------------------------------------------- the structured document
-- Defence in depth: the API validates the full schema (services/core-api/src/content/document.ts).
CREATE OR REPLACE FUNCTION content.document_ok(d jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$
  SELECT d IS NULL OR (
    jsonb_typeof(d) = 'object' AND d->>'type' = 'doc' AND d->'schema' = '1'::jsonb AND jsonb_typeof(d->'blocks') = 'array'
    AND jsonb_array_length(d->'blocks') <= 2000
    AND length(d::text) <= 400000
    AND NOT jsonb_path_exists(d, 'strict $.**.type ? (!(@ == "doc" || @ == "heading" || @ == "paragraph" || @ == "list_item" || @ == "quote"
          || @ == "table" || @ == "media" || @ == "footnote" || @ == "text" || @ == "footnote_ref" || @ == "bold" || @ == "italic"
          || @ == "link" || @ == "claim"))')
    AND NOT jsonb_path_exists(d, 'strict $.**.href ? (!(@ like_regex "^(https://|mailto:)[^\\s<>\"]+$"))')
    AND NOT jsonb_path_exists(d, 'strict $.**.html')
  )
$$;

ALTER TABLE content.versions
  ADD COLUMN document jsonb,
  ADD COLUMN template_id uuid,
  ADD CONSTRAINT versions_document_ok CHECK (content.document_ok(document));
-- The hash of what was approved covers the document (0005's expression for a version without one).
ALTER TABLE content.versions DROP COLUMN content_sha256;
ALTER TABLE content.versions ADD COLUMN content_sha256 char(64) GENERATED ALWAYS AS (
  encode(digest(coalesce(title, '') || E'\x1f' || coalesce(body, '')
    || CASE WHEN document IS NULL THEN '' ELSE E'\x1f' || document::text END, 'sha256'), 'hex')) STORED;
COMMENT ON COLUMN content.versions.content_sha256 IS 'SHA-256 of title, body and (when present) the structured document: what an approval binds to (M7, M21)';
COMMENT ON COLUMN content.versions.document IS 'The version as a structured, sanitised document (M21; no HTML); body is its plain-text rendering';

-- ---------------------------------------------------------------- the media library
-- Media files are kept in the tenant's object store (the evidence store, in its data region) with their own retention.
ALTER TABLE compliance.stored_objects DROP CONSTRAINT stored_objects_purpose_check,
  ADD CONSTRAINT stored_objects_purpose_check CHECK (purpose IN ('evidence', 'export', 'collected', 'media'));
ALTER TABLE content.media_assets
  ALTER COLUMN asset_id DROP NOT NULL,
  ADD COLUMN title                  text,
  ADD COLUMN alt_text               text,
  ADD COLUMN tags                   text[] NOT NULL DEFAULT '{}',
  ADD COLUMN rights_holder          text,
  ADD COLUMN licence                text,
  ADD COLUMN rights_expires_at      timestamptz,
  ADD COLUMN mime_type              text,
  ADD COLUMN size_bytes             bigint,
  ADD COLUMN width                  integer,
  ADD COLUMN height                 integer,
  ADD COLUMN duration_ms            integer,
  ADD COLUMN status                 text NOT NULL DEFAULT 'processing',
  ADD COLUMN rejection_reason       text,
  ADD COLUMN retired_reason         text,
  ADD COLUMN storage_backend        text,
  ADD COLUMN contains_personal_data boolean NOT NULL DEFAULT false,
  ADD COLUMN uploaded_by            uuid REFERENCES identity.users(id),
  ADD COLUMN updated_at             timestamptz NOT NULL DEFAULT now(),
  ADD CONSTRAINT media_status CHECK (status IN ('processing', 'ready', 'rejected', 'retired')),
  ADD CONSTRAINT media_title CHECK (title IS NOT NULL AND length(btrim(title)) BETWEEN 1 AND 300),
  -- Alternative text is required for anything seen (spec 25, M21 item 156).
  ADD CONSTRAINT media_alt_required CHECK (media_type NOT IN ('image', 'video') OR (alt_text IS NOT NULL AND length(btrim(alt_text)) BETWEEN 1 AND 1000)),
  ADD CONSTRAINT media_alt_length CHECK (alt_text IS NULL OR length(alt_text) <= 1000),
  ADD CONSTRAINT media_rights CHECK (rights_holder IS NOT NULL AND length(btrim(rights_holder)) BETWEEN 1 AND 300
                                     AND licence IS NOT NULL AND length(btrim(licence)) BETWEEN 1 AND 300),
  ADD CONSTRAINT media_tags CHECK (cardinality(tags) <= 30 AND array_to_string(tags, '') !~ '[,\n]'),
  -- Types THYRON accepts: no SVG, HTML or scripts; nothing uploaded is ever executed or rendered as markup.
  ADD CONSTRAINT media_mime CHECK (mime_type IS NOT NULL AND mime_type IN ('image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/webm', 'application/pdf')),
  ADD CONSTRAINT media_mime_kind CHECK ((media_type = 'image') = (mime_type LIKE 'image/%') AND (media_type = 'video') = (mime_type LIKE 'video/%')
                                        AND (media_type = 'document') = (mime_type = 'application/pdf') AND media_type <> 'audio'),
  ADD CONSTRAINT media_size CHECK (size_bytes IS NOT NULL AND size_bytes BETWEEN 1 AND 2147483648),
  ADD CONSTRAINT media_dimensions CHECK ((width IS NULL OR width BETWEEN 1 AND 20000) AND (height IS NULL OR height BETWEEN 1 AND 20000)
                                         AND (duration_ms IS NULL OR duration_ms BETWEEN 0 AND 86400000)),
  ADD CONSTRAINT media_reasons CHECK ((status = 'rejected') = (rejection_reason IS NOT NULL) AND (status = 'retired') = (retired_reason IS NOT NULL)
                                      AND (rejection_reason IS NULL OR length(rejection_reason) <= 500) AND (retired_reason IS NULL OR length(retired_reason) BETWEEN 5 AND 500)),
  ADD CONSTRAINT media_backend CHECK (storage_backend IS NOT NULL AND storage_backend IN ('fs', 's3')),
  ADD CONSTRAINT media_workspace_fk FOREIGN KEY (workspace_id, tenant_id) REFERENCES organisation.workspaces(id, tenant_id),
  ADD CONSTRAINT media_id_tenant UNIQUE (id, tenant_id);
CREATE UNIQUE INDEX media_one_object ON content.media_assets (workspace_id, content_sha256) WHERE status <> 'retired';
CREATE INDEX media_library ON content.media_assets (tenant_id, workspace_id, created_at DESC);
CREATE INDEX media_tags_gin ON content.media_assets USING gin (tags);

CREATE OR REPLACE FUNCTION content.check_media() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF current_user = 'thyron_worker' THEN
      RAISE EXCEPTION 'media are uploaded by people' USING ERRCODE = 'insufficient_privilege', HINT = 'content.not_permitted';
    END IF;
    IF current_user = 'thyron_app' THEN
      IF actor IS NULL OR NOT content.actor_writes(NEW.tenant_id, NEW.workspace_id) THEN
        RAISE EXCEPTION 'your role cannot add media in this workspace' USING ERRCODE = 'insufficient_privilege', HINT = 'content.not_permitted';
      END IF;
      IF NOT security.module_enabled_in('comms_ops', NEW.workspace_id) THEN
        RAISE EXCEPTION 'the workspace does not hold the comms_ops module' USING ERRCODE = 'insufficient_privilege', HINT = 'commercial.module_not_enabled';
      END IF;
      IF NEW.ai_generated AND NEW.disclosure_label IS NULL THEN
        RAISE EXCEPTION 'AI-generated media carry a disclosure label' USING ERRCODE = 'check_violation';
      END IF;
      NEW.uploaded_by := actor;
    END IF;
    IF NEW.asset_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM content.assets a WHERE a.id = NEW.asset_id AND a.workspace_id = NEW.workspace_id) THEN
      RAISE EXCEPTION 'the media belong to their content item''s workspace' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.rights_expires_at IS NOT NULL AND NEW.rights_expires_at <= now() THEN
      RAISE EXCEPTION 'the rights to these media have already expired' USING ERRCODE = 'check_violation', HINT = 'media.rights_expired';
    END IF;
    NEW.status := 'processing';
    NEW.width := NULL; NEW.height := NULL; NEW.duration_ms := NULL;
    NEW.rejection_reason := NULL; NEW.retired_reason := NULL;
    NEW.created_at := now(); NEW.updated_at := now();
    RETURN NEW;
  END IF;
  IF NEW.tenant_id <> OLD.tenant_id OR NEW.workspace_id <> OLD.workspace_id OR NEW.asset_id IS DISTINCT FROM OLD.asset_id
     OR NEW.storage_key <> OLD.storage_key OR NEW.media_type <> OLD.media_type OR NEW.content_sha256 <> OLD.content_sha256
     OR NEW.mime_type IS DISTINCT FROM OLD.mime_type OR NEW.size_bytes IS DISTINCT FROM OLD.size_bytes
     OR NEW.storage_backend IS DISTINCT FROM OLD.storage_backend OR NEW.ai_generated <> OLD.ai_generated
     OR NEW.disclosure_label IS DISTINCT FROM OLD.disclosure_label OR NEW.uploaded_by IS DISTINCT FROM OLD.uploaded_by
     OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'a stored media file never changes: upload a new one' USING ERRCODE = 'check_violation', HINT = 'content.immutable';
  END IF;
  IF current_user = 'thyron_app' THEN
    IF actor IS NULL OR NOT content.actor_writes(OLD.tenant_id, OLD.workspace_id) THEN
      RAISE EXCEPTION 'your role cannot change media in this workspace' USING ERRCODE = 'insufficient_privilege', HINT = 'content.not_permitted';
    END IF;
    IF NEW.width IS DISTINCT FROM OLD.width OR NEW.height IS DISTINCT FROM OLD.height OR NEW.duration_ms IS DISTINCT FROM OLD.duration_ms
       OR NEW.rejection_reason IS DISTINCT FROM OLD.rejection_reason THEN
      RAISE EXCEPTION 'only the media worker measures and checks a file' USING ERRCODE = 'insufficient_privilege', HINT = 'content.not_permitted';
    END IF;
    IF NEW.status <> OLD.status AND NOT (NEW.status = 'retired' AND OLD.status IN ('ready', 'rejected', 'processing')) THEN
      RAISE EXCEPTION 'people only retire media' USING ERRCODE = 'insufficient_privilege', HINT = 'content.not_permitted';
    END IF;
  ELSIF current_user = 'thyron_worker' THEN
    IF NEW.title IS DISTINCT FROM OLD.title OR NEW.alt_text IS DISTINCT FROM OLD.alt_text OR NEW.tags <> OLD.tags
       OR NEW.rights_holder IS DISTINCT FROM OLD.rights_holder OR NEW.licence IS DISTINCT FROM OLD.licence
       OR NEW.rights_expires_at IS DISTINCT FROM OLD.rights_expires_at OR NEW.retired_reason IS DISTINCT FROM OLD.retired_reason
       OR NEW.contains_personal_data <> OLD.contains_personal_data THEN
      RAISE EXCEPTION 'the media worker changes only what it measured' USING ERRCODE = 'insufficient_privilege', HINT = 'content.not_permitted';
    END IF;
    IF NEW.status <> OLD.status AND NOT (OLD.status = 'processing' AND NEW.status IN ('ready', 'rejected')) THEN
      RAISE EXCEPTION 'the media worker only finishes processing' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF OLD.status = 'retired' AND NEW.status <> 'retired' THEN
    RAISE EXCEPTION 'retired media stay retired' USING ERRCODE = 'check_violation';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER media_assets_rules BEFORE INSERT OR UPDATE ON content.media_assets
  FOR EACH ROW EXECUTE FUNCTION content.check_media();
CREATE TRIGGER media_assets_no_delete BEFORE DELETE ON content.media_assets
  FOR EACH ROW EXECUTE FUNCTION security.forbid_change();

-- Whether media may be used now: processed, not retired, rights in force.
CREATE OR REPLACE FUNCTION content.media_usable(p_media uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM content.media_assets m WHERE m.id = p_media AND m.status = 'ready'
                   AND (m.rights_expires_at IS NULL OR m.rights_expires_at > now()))
$$;
REVOKE ALL ON FUNCTION content.media_usable(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION content.media_usable(uuid) TO thyron_app, thyron_worker;

-- Per-platform renditions, made by the media worker from the original.
CREATE TABLE content.media_renditions (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id      uuid NOT NULL,
    workspace_id   uuid NOT NULL,
    media_id       uuid NOT NULL,
    target         text NOT NULL CHECK (target ~ '^[a-z][a-z0-9_]{1,40}$'),
    mime_type      text NOT NULL CHECK (mime_type IN ('image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/webm')),
    width          integer CHECK (width BETWEEN 1 AND 20000),
    height         integer CHECK (height BETWEEN 1 AND 20000),
    size_bytes     bigint NOT NULL CHECK (size_bytes BETWEEN 1 AND 2147483648),
    storage_key    text NOT NULL CHECK (length(storage_key) <= 500),
    content_sha256 char(64) NOT NULL CHECK (content_sha256 ~ '^[0-9a-f]{64}$'),
    created_at     timestamptz NOT NULL DEFAULT now(),
    UNIQUE (media_id, target),
    FOREIGN KEY (media_id, tenant_id) REFERENCES content.media_assets(id, tenant_id)
);

CREATE OR REPLACE FUNCTION content.check_rendition() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF current_user = 'thyron_app' THEN
    RAISE EXCEPTION 'renditions are made by the media worker' USING ERRCODE = 'insufficient_privilege', HINT = 'content.not_permitted';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM content.media_assets m WHERE m.id = NEW.media_id AND m.workspace_id = NEW.workspace_id AND m.status = 'processing') THEN
    RAISE EXCEPTION 'renditions are made while the media are processed' USING ERRCODE = 'check_violation';
  END IF;
  NEW.created_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER media_renditions_rules BEFORE INSERT ON content.media_renditions
  FOR EACH ROW EXECUTE FUNCTION content.check_rendition();
CREATE TRIGGER media_renditions_immutable BEFORE UPDATE OR DELETE ON content.media_renditions
  FOR EACH ROW EXECUTE FUNCTION security.forbid_change();

-- Captions and subtitles: one WebVTT file per language of the tenant.
CREATE TABLE content.media_captions (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id      uuid NOT NULL,
    workspace_id   uuid NOT NULL,
    media_id       uuid NOT NULL,
    language       text NOT NULL CHECK (language ~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$'),
    kind           text NOT NULL CHECK (kind IN ('captions', 'subtitles')),
    format         text NOT NULL DEFAULT 'vtt' CHECK (format = 'vtt'),
    cue_count      integer NOT NULL CHECK (cue_count BETWEEN 1 AND 20000),
    size_bytes     integer NOT NULL CHECK (size_bytes BETWEEN 1 AND 2097152),
    storage_key    text NOT NULL CHECK (length(storage_key) <= 500),
    content_sha256 char(64) NOT NULL CHECK (content_sha256 ~ '^[0-9a-f]{64}$'),
    created_by     uuid REFERENCES identity.users(id),
    created_at     timestamptz NOT NULL DEFAULT now(),
    UNIQUE (media_id, language, kind),
    FOREIGN KEY (media_id, tenant_id) REFERENCES content.media_assets(id, tenant_id)
);

CREATE OR REPLACE FUNCTION content.check_caption() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid; m record;
BEGIN
  SELECT workspace_id, media_type INTO m FROM content.media_assets WHERE id = NEW.media_id AND tenant_id = NEW.tenant_id;
  IF m.workspace_id IS DISTINCT FROM NEW.workspace_id OR m.media_type <> 'video' THEN
    RAISE EXCEPTION 'captions belong to a video of the same workspace' USING ERRCODE = 'check_violation';
  END IF;
  IF current_user = 'thyron_app' THEN
    IF actor IS NULL OR NOT content.actor_writes(NEW.tenant_id, NEW.workspace_id) THEN
      RAISE EXCEPTION 'your role cannot add captions in this workspace' USING ERRCODE = 'insufficient_privilege', HINT = 'content.not_permitted';
    END IF;
    NEW.created_by := actor;
  END IF;
  IF NOT content.language_permitted(NEW.tenant_id, NEW.language) THEN
    RAISE EXCEPTION 'captions are in one of the tenant''s configured languages' USING ERRCODE = 'check_violation', HINT = 'content.language_not_configured';
  END IF;
  NEW.created_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER media_captions_rules BEFORE INSERT ON content.media_captions
  FOR EACH ROW EXECUTE FUNCTION content.check_caption();
CREATE TRIGGER media_captions_immutable BEFORE UPDATE OR DELETE ON content.media_captions
  FOR EACH ROW EXECUTE FUNCTION security.forbid_change();

-- The processing queue: one job per upload, leased by the media worker.
CREATE TABLE content.media_jobs (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id    uuid NOT NULL,
    workspace_id uuid NOT NULL,
    media_id     uuid NOT NULL UNIQUE,
    status       text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'failed')),
    attempts     smallint NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
    lease_until  timestamptz,
    last_error   text CHECK (last_error IS NULL OR length(last_error) <= 500),
    created_at   timestamptz NOT NULL DEFAULT now(),
    updated_at   timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (media_id, tenant_id) REFERENCES content.media_assets(id, tenant_id)
);
CREATE INDEX media_jobs_queue ON content.media_jobs (created_at) WHERE status IN ('queued', 'running');

CREATE OR REPLACE FUNCTION content.queue_media_job() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  INSERT INTO content.media_jobs (tenant_id, workspace_id, media_id) VALUES (NEW.tenant_id, NEW.workspace_id, NEW.id);
  RETURN NULL;
END
$$;
CREATE TRIGGER media_assets_queue AFTER INSERT ON content.media_assets
  FOR EACH ROW EXECUTE FUNCTION content.queue_media_job();

CREATE OR REPLACE FUNCTION content.media_jobs_by_functions() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF current_user IN ('thyron_app', 'thyron_worker') AND COALESCE(current_setting('thyron.media_job', true), '') <> OLD.id::text THEN
    RAISE EXCEPTION 'media jobs change only through the worker''s functions' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER media_jobs_change BEFORE UPDATE OR DELETE ON content.media_jobs
  FOR EACH ROW EXECUTE FUNCTION content.media_jobs_by_functions();

-- The next job (a queued one, or a running one whose lease ran out), leased for p_lease_seconds.
CREATE OR REPLACE FUNCTION content.next_media_job(p_lease_seconds integer DEFAULT 300)
RETURNS TABLE (job_id uuid, tenant_id uuid, workspace_id uuid, media_id uuid, attempts smallint)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE j record;
BEGIN
  IF NOT pg_has_role(session_user, 'thyron_worker', 'MEMBER') THEN
    RAISE EXCEPTION 'only the media worker takes media jobs' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT x.* INTO j FROM content.media_jobs x
   WHERE x.status = 'queued' OR (x.status = 'running' AND x.lease_until < now())
   ORDER BY x.created_at FOR UPDATE SKIP LOCKED LIMIT 1;
  IF j.id IS NULL THEN
    RETURN;
  END IF;
  -- The changes below are made in the job's tenant (row-level security applies to this function's owner too).
  PERFORM set_config('app.tenant_id', j.tenant_id::text, true);
  PERFORM set_config('app.scope', 'tenant', true);
  IF j.attempts >= 5 THEN
    PERFORM set_config('thyron.media_job', j.id::text, true);
    UPDATE content.media_jobs SET status = 'failed', last_error = COALESCE(last_error, 'given up after five attempts'), updated_at = now() WHERE id = j.id;
    UPDATE content.media_assets SET status = 'rejected', rejection_reason = 'processing failed five times' WHERE id = j.media_id AND status = 'processing';
    PERFORM set_config('thyron.media_job', '', true);
    PERFORM set_config('app.tenant_id', '', true);
    PERFORM set_config('app.scope', '', true);
    RETURN;
  END IF;
  PERFORM set_config('thyron.media_job', j.id::text, true);
  UPDATE content.media_jobs SET status = 'running', attempts = j.attempts + 1, lease_until = now() + make_interval(secs => GREATEST(30, p_lease_seconds)),
         updated_at = now() WHERE id = j.id;
  PERFORM set_config('thyron.media_job', '', true);
  PERFORM set_config('app.tenant_id', '', true);
  PERFORM set_config('app.scope', '', true);
  RETURN QUERY SELECT j.id, j.tenant_id, j.workspace_id, j.media_id, (j.attempts + 1)::smallint;
END
$$;
REVOKE ALL ON FUNCTION content.next_media_job(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION content.next_media_job(integer) TO thyron_worker;

-- Ends a job: done (the worker has set the media ready or rejected) or a retryable error,
-- retried after a pause that grows with each attempt (the lease runs on: one, two, ... minutes).
CREATE OR REPLACE FUNCTION content.finish_media_job(p_job uuid, p_done boolean, p_error text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE s text;
BEGIN
  IF NOT pg_has_role(session_user, 'thyron_worker', 'MEMBER') THEN
    RAISE EXCEPTION 'only the media worker finishes media jobs' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM set_config('thyron.media_job', p_job::text, true);
  UPDATE content.media_jobs SET status = CASE WHEN p_done THEN 'done' ELSE 'running' END,
         lease_until = CASE WHEN p_done THEN NULL ELSE now() + make_interval(secs => 60 * attempts) END,
         last_error = CASE WHEN p_done THEN NULL ELSE left(p_error, 500) END, updated_at = now()
   WHERE id = p_job AND status = 'running' RETURNING status INTO s;
  PERFORM set_config('thyron.media_job', '', true);
  RETURN s;
END
$$;
REVOKE ALL ON FUNCTION content.finish_media_job(uuid, boolean, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION content.finish_media_job(uuid, boolean, text) TO thyron_worker;

-- For the queue alert (THY-MON-54): every tenant, counts only.
CREATE OR REPLACE FUNCTION content.media_queue_stats(OUT queued bigint, OUT oldest_seconds double precision, OUT failed_24h bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT count(*) FILTER (WHERE status IN ('queued', 'running')),
         COALESCE(EXTRACT(EPOCH FROM now() - min(created_at) FILTER (WHERE status IN ('queued', 'running'))), 0),
         count(*) FILTER (WHERE status = 'failed' AND updated_at > now() - interval '24 hours')
    FROM content.media_jobs
$$;
REVOKE ALL ON FUNCTION content.media_queue_stats() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION content.media_queue_stats() TO thyron_worker;

-- ---------------------------------------------------------------- templates, message blocks and the crisis kit
CREATE TABLE content.templates (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id      uuid NOT NULL,
    workspace_id   uuid NOT NULL,
    kind           text NOT NULL CHECK (kind IN ('template', 'message_block', 'holding_statement')),
    name           text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200),
    scenario       text CHECK (scenario IS NULL OR length(btrim(scenario)) BETWEEN 3 AND 200),
    content_type   text CHECK (content_type IS NULL OR content_type IN ('policy_article', 'public_statement', 'press_release', 'infographic',
                     'educational_video', 'short_video', 'public_announcement', 'event_notice', 'fact_sheet', 'faq', 'public_information', 'report')),
    language       text NOT NULL CHECK (language ~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$'),
    title          text CHECK (title IS NULL OR length(title) <= 500),
    document       jsonb NOT NULL CHECK (content.document_ok(document)),
    body           text NOT NULL CHECK (length(body) BETWEEN 1 AND 200000),
    status         text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'retired')),
    supersedes_id  uuid,
    created_by     uuid REFERENCES identity.users(id),
    approved_by    uuid REFERENCES identity.users(id),
    approved_at    timestamptz,
    retired_by     uuid REFERENCES identity.users(id),
    retired_at     timestamptz,
    retired_reason text CHECK (retired_reason IS NULL OR length(retired_reason) BETWEEN 5 AND 500),
    content_sha256 char(64) GENERATED ALWAYS AS (encode(digest(coalesce(title, '') || E'\x1f' || body || E'\x1f' || document::text, 'sha256'), 'hex')) STORED,
    created_at     timestamptz NOT NULL DEFAULT now(),
    UNIQUE (id, tenant_id),
    FOREIGN KEY (workspace_id, tenant_id) REFERENCES organisation.workspaces(id, tenant_id),
    FOREIGN KEY (supersedes_id, tenant_id) REFERENCES content.templates(id, tenant_id),
    -- A holding statement is for a named crisis scenario.
    CHECK (kind <> 'holding_statement' OR scenario IS NOT NULL),
    CHECK ((status = 'approved') = (approved_by IS NOT NULL) OR status = 'retired'),
    CHECK ((status = 'retired') = (retired_reason IS NOT NULL))
);
CREATE INDEX templates_kind ON content.templates (tenant_id, workspace_id, kind, status);

CREATE OR REPLACE FUNCTION content.check_template() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF current_user = 'thyron_worker' THEN
      RAISE EXCEPTION 'templates are written by people' USING ERRCODE = 'insufficient_privilege', HINT = 'content.not_permitted';
    END IF;
    IF current_user = 'thyron_app' THEN
      IF actor IS NULL OR NOT content.actor_writes(NEW.tenant_id, NEW.workspace_id) THEN
        RAISE EXCEPTION 'your role cannot write templates in this workspace' USING ERRCODE = 'insufficient_privilege', HINT = 'content.not_permitted';
      END IF;
      IF NOT security.module_enabled_in('comms_ops', NEW.workspace_id) THEN
        RAISE EXCEPTION 'the workspace does not hold the comms_ops module' USING ERRCODE = 'insufficient_privilege', HINT = 'commercial.module_not_enabled';
      END IF;
      NEW.created_by := actor;
    END IF;
    IF NOT content.language_permitted(NEW.tenant_id, NEW.language) THEN
      RAISE EXCEPTION 'a template is in one of the tenant''s configured languages' USING ERRCODE = 'check_violation', HINT = 'content.language_not_configured';
    END IF;
    IF NEW.supersedes_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM content.templates t WHERE t.id = NEW.supersedes_id
                                                       AND t.workspace_id = NEW.workspace_id AND t.kind = NEW.kind) THEN
      RAISE EXCEPTION 'a template supersedes one of the same kind in the same workspace' USING ERRCODE = 'check_violation';
    END IF;
    NEW.status := 'draft';
    NEW.approved_by := NULL; NEW.approved_at := NULL; NEW.retired_by := NULL; NEW.retired_at := NULL; NEW.retired_reason := NULL;
    NEW.created_at := now();
    RETURN NEW;
  END IF;
  IF NEW.tenant_id <> OLD.tenant_id OR NEW.workspace_id <> OLD.workspace_id OR NEW.kind <> OLD.kind OR NEW.name <> OLD.name
     OR NEW.scenario IS DISTINCT FROM OLD.scenario OR NEW.content_type IS DISTINCT FROM OLD.content_type OR NEW.language <> OLD.language
     OR NEW.title IS DISTINCT FROM OLD.title OR NEW.document <> OLD.document OR NEW.body <> OLD.body
     OR NEW.supersedes_id IS DISTINCT FROM OLD.supersedes_id OR NEW.created_by IS DISTINCT FROM OLD.created_by OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'a template never changes: write a new one that supersedes it' USING ERRCODE = 'check_violation', HINT = 'content.immutable';
  END IF;
  IF NEW.status = OLD.status THEN
    IF NEW.approved_by IS DISTINCT FROM OLD.approved_by OR NEW.retired_by IS DISTINCT FROM OLD.retired_by THEN
      RAISE EXCEPTION 'a template''s decisions never change' USING ERRCODE = 'check_violation', HINT = 'content.immutable';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status = 'draft' AND NEW.status = 'approved' THEN
    IF current_user = 'thyron_app' THEN
      IF actor IS NULL OR NOT identity.actor_has_permission(OLD.tenant_id, OLD.workspace_id, 'approval.decide') THEN
        RAISE EXCEPTION 'only a person holding approval.decide approves a template' USING ERRCODE = 'insufficient_privilege', HINT = 'editorial.not_permitted';
      END IF;
      IF actor = OLD.created_by THEN
        RAISE EXCEPTION 'the author of a template cannot approve it (two-person rule)' USING ERRCODE = 'insufficient_privilege', HINT = 'editorial.two_person_rule';
      END IF;
    END IF;
    NEW.approved_by := actor;
    NEW.approved_at := now();
  ELSIF NEW.status = 'retired' AND OLD.status IN ('draft', 'approved') THEN
    IF current_user = 'thyron_app' AND (actor IS NULL OR NOT content.actor_writes(OLD.tenant_id, OLD.workspace_id)) THEN
      RAISE EXCEPTION 'your role cannot retire templates in this workspace' USING ERRCODE = 'insufficient_privilege', HINT = 'content.not_permitted';
    END IF;
    IF NEW.retired_reason IS NULL THEN
      RAISE EXCEPTION 'retiring a template says why' USING ERRCODE = 'check_violation';
    END IF;
    NEW.retired_by := COALESCE(actor, NEW.retired_by);
    NEW.retired_at := now();
  ELSE
    RAISE EXCEPTION 'a template cannot move from % to %', OLD.status, NEW.status USING ERRCODE = 'check_violation', HINT = 'content.status_transition';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER templates_rules BEFORE INSERT OR UPDATE ON content.templates
  FOR EACH ROW EXECUTE FUNCTION content.check_template();
-- The template an approved one supersedes is retired with it.
CREATE OR REPLACE FUNCTION content.follow_template() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NEW.status = 'approved' AND OLD.status = 'draft' AND NEW.supersedes_id IS NOT NULL THEN
    UPDATE content.templates SET status = 'retired', retired_by = NEW.approved_by, retired_at = now(),
           retired_reason = 'superseded by a newer approved template'
     WHERE id = NEW.supersedes_id AND status <> 'retired';
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER templates_follow AFTER UPDATE OF status ON content.templates
  FOR EACH ROW EXECUTE FUNCTION content.follow_template();
CREATE TRIGGER templates_no_delete BEFORE DELETE ON content.templates
  FOR EACH ROW EXECUTE FUNCTION security.forbid_change();

ALTER TABLE content.versions
  ADD CONSTRAINT versions_template_fk FOREIGN KEY (template_id, tenant_id) REFERENCES content.templates(id, tenant_id);

-- A version made from a template names an approved one of its workspace; every version's language is one of the tenant's.
CREATE OR REPLACE FUNCTION content.check_version_studio() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.template_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM content.templates t WHERE t.id = NEW.template_id
                                                   AND t.workspace_id = NEW.workspace_id AND t.status = 'approved') THEN
    RAISE EXCEPTION 'a version is made only from an approved template of its workspace' USING ERRCODE = 'check_violation', HINT = 'content.template_not_approved';
  END IF;
  IF NEW.document IS NOT NULL AND current_user IN ('thyron_app', 'thyron_worker') AND NOT content.language_permitted(NEW.tenant_id, NEW.language) THEN
    RAISE EXCEPTION 'a version is in one of the tenant''s configured languages' USING ERRCODE = 'check_violation', HINT = 'content.language_not_configured';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER versions_studio BEFORE INSERT ON content.versions
  FOR EACH ROW EXECUTE FUNCTION content.check_version_studio();

-- ---------------------------------------------------------------- media on versions
CREATE TABLE content.version_media (
    tenant_id      uuid NOT NULL,
    workspace_id   uuid NOT NULL,
    version_id     uuid NOT NULL,
    media_id       uuid NOT NULL,
    position       smallint NOT NULL CHECK (position BETWEEN 1 AND 50),
    block_id       text NOT NULL CHECK (length(block_id) BETWEEN 1 AND 64),
    alt_text       text CHECK (alt_text IS NULL OR length(alt_text) <= 1000),
    media_sha256   char(64) NOT NULL,
    created_at     timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (version_id, position),
    FOREIGN KEY (version_id, tenant_id) REFERENCES content.versions(id, tenant_id),
    FOREIGN KEY (media_id, tenant_id) REFERENCES content.media_assets(id, tenant_id)
);
CREATE INDEX version_media_media ON content.version_media (media_id);

-- Records a version's media from its document, checking each one: the
-- media blocks are part of the hash, so what was approved names exactly these files.
CREATE OR REPLACE FUNCTION content.record_version_media() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE b record; m record; n integer := 0;
BEGIN
  IF NEW.document IS NULL THEN
    RETURN NULL;
  END IF;
  FOR b IN SELECT x.value AS blk FROM jsonb_array_elements(NEW.document->'blocks') x WHERE x.value->>'type' = 'media' LOOP
    n := n + 1;
    IF n > 50 THEN
      RAISE EXCEPTION 'a version has at most 50 media' USING ERRCODE = 'check_violation', HINT = 'content.too_many_media';
    END IF;
    SELECT * INTO m FROM content.media_assets WHERE id::text = b.blk->>'media_id' AND tenant_id = NEW.tenant_id;
    IF m.id IS NULL OR m.workspace_id <> NEW.workspace_id THEN
      RAISE EXCEPTION 'a version''s media are from its workspace''s library' USING ERRCODE = 'check_violation', HINT = 'content.media_not_found';
    END IF;
    IF m.status <> 'ready' THEN
      RAISE EXCEPTION 'media % are not ready (%)', m.id, m.status USING ERRCODE = 'check_violation', HINT = 'content.media_not_ready';
    END IF;
    IF m.rights_expires_at IS NOT NULL AND m.rights_expires_at <= now() THEN
      RAISE EXCEPTION 'the rights to media % have expired', m.id USING ERRCODE = 'check_violation', HINT = 'media.rights_expired';
    END IF;
    IF m.media_type IN ('image', 'video') AND length(btrim(COALESCE(b.blk->>'alt', ''))) = 0 THEN
      RAISE EXCEPTION 'every image and video in a version has alternative text' USING ERRCODE = 'check_violation', HINT = 'content.alt_text_required';
    END IF;
    INSERT INTO content.version_media (tenant_id, workspace_id, version_id, media_id, position, block_id, alt_text, media_sha256)
    VALUES (NEW.tenant_id, NEW.workspace_id, NEW.id, m.id, n, left(b.blk->>'id', 64), left(b.blk->>'alt', 1000), m.content_sha256);
  END LOOP;
  RETURN NULL;
END
$$;
CREATE TRIGGER versions_media AFTER INSERT ON content.versions
  FOR EACH ROW EXECUTE FUNCTION content.record_version_media();
CREATE TRIGGER version_media_immutable BEFORE UPDATE OR DELETE ON content.version_media
  FOR EACH ROW EXECUTE FUNCTION security.forbid_change();

-- ---------------------------------------------------------------- style guide and checks
CREATE TABLE content.style_guides (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id    uuid NOT NULL,
    workspace_id uuid NOT NULL,
    revision     integer NOT NULL CHECK (revision >= 1),
    name         text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200),
    rules        jsonb NOT NULL CHECK (jsonb_typeof(rules) = 'object' AND length(rules::text) <= 100000),
    created_by   uuid REFERENCES identity.users(id),
    created_at   timestamptz NOT NULL DEFAULT now(),
    UNIQUE (workspace_id, revision),
    UNIQUE (id, tenant_id),
    FOREIGN KEY (workspace_id, tenant_id) REFERENCES organisation.workspaces(id, tenant_id)
);

CREATE OR REPLACE FUNCTION content.check_style_guide() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid;
BEGIN
  IF current_user = 'thyron_worker' OR (current_user = 'thyron_app' AND (actor IS NULL
       OR NOT identity.actor_holds_role(NEW.tenant_id, NEW.workspace_id, ARRAY['editorial_manager', 'client_admin', 'tenant_owner']))) THEN
    RAISE EXCEPTION 'an editorial manager or a workspace manager sets the style guide' USING ERRCODE = 'insufficient_privilege', HINT = 'content.not_permitted';
  END IF;
  NEW.created_by := COALESCE(actor, NEW.created_by);
  PERFORM pg_advisory_xact_lock(hashtextextended('style:' || NEW.workspace_id::text, 0));
  SELECT COALESCE(max(revision), 0) + 1 INTO NEW.revision FROM content.style_guides WHERE workspace_id = NEW.workspace_id;
  NEW.created_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER style_guides_rules BEFORE INSERT ON content.style_guides
  FOR EACH ROW EXECUTE FUNCTION content.check_style_guide();
CREATE TRIGGER style_guides_immutable BEFORE UPDATE OR DELETE ON content.style_guides
  FOR EACH ROW EXECUTE FUNCTION security.forbid_change();

CREATE TABLE content.style_checks (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id      uuid NOT NULL,
    workspace_id   uuid NOT NULL,
    version_id     uuid NOT NULL,
    style_guide_id uuid,
    result         jsonb NOT NULL CHECK (jsonb_typeof(result) = 'object' AND length(result::text) <= 200000),
    error_count    integer NOT NULL CHECK (error_count >= 0),
    warning_count  integer NOT NULL CHECK (warning_count >= 0),
    checked_by     uuid REFERENCES identity.users(id),
    created_at     timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (version_id, tenant_id) REFERENCES content.versions(id, tenant_id),
    FOREIGN KEY (style_guide_id, tenant_id) REFERENCES content.style_guides(id, tenant_id)
);
CREATE INDEX style_checks_version ON content.style_checks (version_id, created_at DESC);

CREATE OR REPLACE FUNCTION content.check_style_check() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM content.versions v WHERE v.id = NEW.version_id AND v.workspace_id = NEW.workspace_id) THEN
    RAISE EXCEPTION 'a check belongs to its version''s workspace' USING ERRCODE = 'check_violation';
  END IF;
  IF current_user = 'thyron_app' THEN
    IF actor IS NULL OR NOT content.actor_writes(NEW.tenant_id, NEW.workspace_id) THEN
      RAISE EXCEPTION 'your role cannot check content in this workspace' USING ERRCODE = 'insufficient_privilege', HINT = 'content.not_permitted';
    END IF;
    NEW.checked_by := actor;
  END IF;
  NEW.created_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER style_checks_rules BEFORE INSERT ON content.style_checks
  FOR EACH ROW EXECUTE FUNCTION content.check_style_check();
CREATE TRIGGER style_checks_immutable BEFORE UPDATE OR DELETE ON content.style_checks
  FOR EACH ROW EXECUTE FUNCTION security.forbid_change();

-- ---------------------------------------------------------------- isolation and privileges
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['media_renditions', 'media_captions', 'media_jobs', 'templates', 'version_media', 'style_guides', 'style_checks'] LOOP
    EXECUTE format('ALTER TABLE content.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE content.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON content.%I TO thyron_app, thyron_worker, thyron_owner
      USING (tenant_id = security.current_tenant_id() AND (security.tenant_scope() OR workspace_id = security.current_workspace_id()))
      WITH CHECK (tenant_id = security.current_tenant_id() AND (security.tenant_scope() OR workspace_id = security.current_workspace_id()))', t);
    EXECUTE format('REVOKE ALL ON content.%I FROM PUBLIC, thyron_app, thyron_worker', t);
    EXECUTE format('GRANT SELECT ON content.%I TO thyron_app, thyron_worker', t);
  END LOOP;
END
$$;
-- The worker's queue functions read across tenants outside any tenant context (as 0019/0020 do for publishing).
CREATE POLICY queue_read ON content.media_jobs FOR SELECT TO thyron_owner USING (security.worker_session());
CREATE POLICY queue_lock ON content.media_jobs FOR UPDATE TO thyron_owner USING (status IN ('queued', 'running') AND security.worker_session()) WITH CHECK (false);
REVOKE INSERT, UPDATE ON content.media_assets FROM thyron_app, thyron_worker;
GRANT INSERT (id, tenant_id, workspace_id, asset_id, storage_key, media_type, content_sha256, ai_generated, disclosure_label, title, alt_text, tags,
              rights_holder, licence, rights_expires_at, mime_type, size_bytes, storage_backend, contains_personal_data) ON content.media_assets TO thyron_app;
GRANT UPDATE (title, alt_text, tags, rights_holder, licence, rights_expires_at, contains_personal_data, status, retired_reason) ON content.media_assets TO thyron_app;
GRANT UPDATE (status, width, height, duration_ms, rejection_reason) ON content.media_assets TO thyron_worker;
GRANT INSERT (tenant_id, workspace_id, media_id, target, mime_type, width, height, size_bytes, storage_key, content_sha256) ON content.media_renditions TO thyron_worker;
GRANT INSERT (id, tenant_id, workspace_id, media_id, language, kind, cue_count, size_bytes, storage_key, content_sha256) ON content.media_captions TO thyron_app;
GRANT INSERT (id, tenant_id, workspace_id, kind, name, scenario, content_type, language, title, document, body, supersedes_id) ON content.templates TO thyron_app;
GRANT UPDATE (status, retired_reason) ON content.templates TO thyron_app;
GRANT INSERT (id, tenant_id, workspace_id, name, rules) ON content.style_guides TO thyron_app;
GRANT INSERT (id, tenant_id, workspace_id, version_id, style_guide_id, result, error_count, warning_count) ON content.style_checks TO thyron_app;

RESET ROLE;
