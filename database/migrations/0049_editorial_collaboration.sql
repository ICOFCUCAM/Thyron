-- THYRON database migration 0049 (M21 workstream C; review items 152-154,
-- 161, 163): real-time co-editing, comments and suggestions, claims linked
-- to sources, and language variants reviewed together.
--
--   * Co-editing (ADR in services/core-api/src/content/collab.ts): the
--     working draft of an item is a CRDT document (Yjs). Each client sends
--     its changes as Yjs updates, appended here in order
--     (content.draft_updates) and merged by every replica and client, in any
--     order, to the same state; the API compacts them into a snapshot
--     (content.drafts). Nothing is held in a replica's memory, so any number
--     of API replicas serve the same draft, through any HTTP proxy. Presence
--     (content.draft_presence) is a heartbeat per person, shown while fresh.
--     A working draft is never what is reviewed: saving it writes a new,
--     immutable version, and approvals bind to that version's hash (M7).
--   * Comments and suggestions (content.comments) anchored to text of a
--     version or of the working draft (block, offsets and the quoted text).
--     A review is asked for only when none is open on the item.
--   * Claims: a claim mark in a version's document must be linked to at
--     least one source of that version (content.claim_sources) before the
--     version is submitted, and every source must be verified before it is
--     approved (M7).
--   * Language variants (content.variant_groups, content.variants): items
--     carrying one message in the tenant's configured languages, at most one
--     item per language. They are reviewed together: at the end of the
--     transaction that asks for a review of one, none of the others may be
--     left a draft.
SET ROLE thyron_owner;

-- ---------------------------------------------------------------- co-editing
CREATE TABLE content.drafts (
    asset_id     uuid PRIMARY KEY,
    tenant_id    uuid NOT NULL,
    workspace_id uuid NOT NULL,
    state        bytea NOT NULL CHECK (octet_length(state) <= 8388608),
    state_seq    bigint NOT NULL DEFAULT 0 CHECK (state_seq >= 0),
    updated_at   timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (asset_id, tenant_id) REFERENCES content.assets(id, tenant_id)
);

CREATE TABLE content.draft_updates (
    seq          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    tenant_id    uuid NOT NULL,
    workspace_id uuid NOT NULL,
    asset_id     uuid NOT NULL,
    update_data  bytea NOT NULL CHECK (octet_length(update_data) BETWEEN 1 AND 262144),
    client_id    text NOT NULL CHECK (client_id ~ '^[A-Za-z0-9_-]{8,64}$'),
    author_id    uuid REFERENCES identity.users(id),
    created_at   timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (asset_id, tenant_id) REFERENCES content.assets(id, tenant_id)
);
CREATE INDEX draft_updates_asset ON content.draft_updates (asset_id, seq);

CREATE OR REPLACE FUNCTION content.check_draft_update() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid; a record;
BEGIN
  SELECT workspace_id, status INTO a FROM content.assets WHERE id = NEW.asset_id AND tenant_id = NEW.tenant_id;
  IF a.workspace_id IS DISTINCT FROM NEW.workspace_id THEN
    RAISE EXCEPTION 'a draft belongs to its item''s workspace' USING ERRCODE = 'check_violation';
  END IF;
  IF a.status IN ('withdrawn', 'archived') THEN
    RAISE EXCEPTION 'a % item is not edited', a.status USING ERRCODE = 'check_violation', HINT = 'content.not_editable';
  END IF;
  IF current_user = 'thyron_worker' THEN
    RAISE EXCEPTION 'people edit drafts' USING ERRCODE = 'insufficient_privilege', HINT = 'content.not_permitted';
  END IF;
  IF current_user = 'thyron_app' THEN
    IF actor IS NULL OR NOT content.actor_writes(NEW.tenant_id, NEW.workspace_id) THEN
      RAISE EXCEPTION 'your role cannot edit content in this workspace' USING ERRCODE = 'insufficient_privilege', HINT = 'content.not_permitted';
    END IF;
    NEW.author_id := actor;
  END IF;
  NEW.created_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER draft_updates_rules BEFORE INSERT ON content.draft_updates
  FOR EACH ROW EXECUTE FUNCTION content.check_draft_update();

CREATE OR REPLACE FUNCTION content.drafts_by_functions() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF current_user IN ('thyron_app', 'thyron_worker') AND COALESCE(current_setting('thyron.draft_compaction', true), '') = '' THEN
    RAISE EXCEPTION 'a draft changes only by appending updates' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END
$$;
CREATE TRIGGER draft_updates_append_only BEFORE UPDATE OR DELETE ON content.draft_updates
  FOR EACH ROW EXECUTE FUNCTION content.drafts_by_functions();
CREATE TRIGGER drafts_by_compaction BEFORE INSERT OR UPDATE OR DELETE ON content.drafts
  FOR EACH ROW EXECUTE FUNCTION content.drafts_by_functions();

-- Folds the updates up to p_upto into the snapshot p_state (the merge of the
-- old snapshot and those updates, computed by the API with the same CRDT).
-- Only a person who may edit the item compacts it; later updates are kept.
CREATE OR REPLACE FUNCTION content.compact_draft(p_asset uuid, p_upto bigint, p_state bytea) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE a record; cur bigint;
BEGIN
  SELECT id, tenant_id, workspace_id INTO a FROM content.assets
   WHERE id = p_asset AND tenant_id = security.current_tenant_id()
     AND (security.tenant_scope() OR workspace_id = security.current_workspace_id());
  IF a.id IS NULL THEN
    RAISE EXCEPTION 'no such content item' USING ERRCODE = 'no_data_found';
  END IF;
  IF NOT content.actor_writes(a.tenant_id, a.workspace_id) THEN
    RAISE EXCEPTION 'your role cannot edit content in this workspace' USING ERRCODE = 'insufficient_privilege', HINT = 'content.not_permitted';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('draft:' || p_asset::text, 0));
  SELECT state_seq INTO cur FROM content.drafts WHERE asset_id = p_asset;
  IF cur IS NOT NULL AND cur >= p_upto THEN
    RETURN cur;   -- someone compacted further already
  END IF;
  PERFORM set_config('thyron.draft_compaction', 'on', true);
  INSERT INTO content.drafts (asset_id, tenant_id, workspace_id, state, state_seq, updated_at)
  VALUES (p_asset, a.tenant_id, a.workspace_id, p_state, p_upto, now())
  ON CONFLICT (asset_id) DO UPDATE SET state = EXCLUDED.state, state_seq = EXCLUDED.state_seq, updated_at = now();
  DELETE FROM content.draft_updates WHERE asset_id = p_asset AND seq <= p_upto;
  PERFORM set_config('thyron.draft_compaction', '', true);
  RETURN p_upto;
END
$$;
REVOKE ALL ON FUNCTION content.compact_draft(uuid, bigint, bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION content.compact_draft(uuid, bigint, bytea) TO thyron_app;

CREATE TABLE content.draft_presence (
    asset_id     uuid NOT NULL,
    user_id      uuid NOT NULL REFERENCES identity.users(id),
    tenant_id    uuid NOT NULL,
    workspace_id uuid NOT NULL,
    client_id    text NOT NULL CHECK (client_id ~ '^[A-Za-z0-9_-]{8,64}$'),
    -- Where the person is: a block id and offsets, never text.
    cursor       jsonb CHECK (cursor IS NULL OR (jsonb_typeof(cursor) = 'object' AND length(cursor::text) <= 300)),
    seen_at      timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (asset_id, user_id, client_id),
    FOREIGN KEY (asset_id, tenant_id) REFERENCES content.assets(id, tenant_id)
);

CREATE OR REPLACE FUNCTION content.check_presence() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid;
BEGIN
  IF current_user = 'thyron_app' THEN
    IF actor IS NULL OR NEW.user_id <> actor THEN
      RAISE EXCEPTION 'presence is one''s own' USING ERRCODE = 'insufficient_privilege', HINT = 'content.not_permitted';
    END IF;
    IF NOT identity.actor_holds_role(NEW.tenant_id, NEW.workspace_id,
         ARRAY['content_creator', 'editorial_manager', 'client_admin', 'tenant_owner', 'publishing_operator', 'auditor']) THEN
      RAISE EXCEPTION 'your role cannot open content in this workspace' USING ERRCODE = 'insufficient_privilege', HINT = 'content.not_permitted';
    END IF;
  ELSIF current_user = 'thyron_worker' THEN
    RAISE EXCEPTION 'presence is people''s' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM content.assets a WHERE a.id = NEW.asset_id AND a.workspace_id = NEW.workspace_id) THEN
    RAISE EXCEPTION 'presence belongs to the item''s workspace' USING ERRCODE = 'check_violation';
  END IF;
  NEW.seen_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER draft_presence_rules BEFORE INSERT OR UPDATE ON content.draft_presence
  FOR EACH ROW EXECUTE FUNCTION content.check_presence();

-- ---------------------------------------------------------------- comments and suggestions
CREATE TABLE content.comments (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL,
    workspace_id    uuid NOT NULL,
    asset_id        uuid NOT NULL,
    version_id      uuid,
    parent_id       uuid,
    kind            text NOT NULL CHECK (kind IN ('comment', 'suggestion')),
    -- {block_id, start, end, quote}: where in the text, and the text it was about.
    anchor          jsonb CHECK (anchor IS NULL OR (jsonb_typeof(anchor) = 'object' AND length(anchor::text) <= 2000
                                 AND anchor ? 'block_id' AND jsonb_typeof(anchor->'start') = 'number' AND jsonb_typeof(anchor->'end') = 'number'
                                 AND (anchor->>'start')::int >= 0 AND (anchor->>'end')::int >= (anchor->>'start')::int)),
    body            text NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 4000),
    suggested_text  text CHECK (suggested_text IS NULL OR length(suggested_text) <= 20000),
    status          text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved', 'accepted', 'rejected')),
    created_by      uuid REFERENCES identity.users(id),
    created_at      timestamptz NOT NULL DEFAULT now(),
    resolved_by     uuid REFERENCES identity.users(id),
    resolved_at     timestamptz,
    resolution_note text CHECK (resolution_note IS NULL OR length(resolution_note) <= 2000),
    UNIQUE (id, tenant_id),
    FOREIGN KEY (asset_id, tenant_id) REFERENCES content.assets(id, tenant_id),
    FOREIGN KEY (version_id, tenant_id) REFERENCES content.versions(id, tenant_id),
    FOREIGN KEY (parent_id, tenant_id) REFERENCES content.comments(id, tenant_id),
    -- A suggestion proposes replacement text for an anchored range; a reply is a plain comment, without an anchor.
    CHECK (kind <> 'suggestion' OR (suggested_text IS NOT NULL AND anchor IS NOT NULL AND parent_id IS NULL)),
    CHECK (parent_id IS NULL OR (kind = 'comment' AND anchor IS NULL)),
    CHECK ((status = 'open') = (resolved_at IS NULL)),
    -- A suggestion is accepted or rejected; a comment is resolved.
    CHECK (status = 'open' OR (kind = 'suggestion') = (status IN ('accepted', 'rejected')))
);
CREATE INDEX comments_asset ON content.comments (asset_id, status, created_at);

CREATE OR REPLACE FUNCTION content.check_comment() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid; p record;
BEGIN
  IF current_user = 'thyron_worker' THEN
    RAISE EXCEPTION 'comments are people''s' USING ERRCODE = 'insufficient_privilege', HINT = 'content.not_permitted';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NOT EXISTS (SELECT 1 FROM content.assets a WHERE a.id = NEW.asset_id AND a.workspace_id = NEW.workspace_id AND a.tenant_id = NEW.tenant_id) THEN
      RAISE EXCEPTION 'a comment belongs to its item''s workspace' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.version_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM content.versions v WHERE v.id = NEW.version_id AND v.asset_id = NEW.asset_id) THEN
      RAISE EXCEPTION 'a comment is on a version of its item' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.parent_id IS NOT NULL THEN
      SELECT asset_id, parent_id INTO p FROM content.comments WHERE id = NEW.parent_id;
      IF p.asset_id IS DISTINCT FROM NEW.asset_id OR p.parent_id IS NOT NULL THEN
        RAISE EXCEPTION 'a reply answers a comment of the same item (one level)' USING ERRCODE = 'check_violation';
      END IF;
    END IF;
    IF current_user = 'thyron_app' THEN
      -- Reviewers comment too: the content roles and the editorial manager.
      IF actor IS NULL OR NOT content.actor_writes(NEW.tenant_id, NEW.workspace_id) THEN
        RAISE EXCEPTION 'your role cannot comment in this workspace' USING ERRCODE = 'insufficient_privilege', HINT = 'content.not_permitted';
      END IF;
      NEW.created_by := actor;
    END IF;
    NEW.status := 'open';
    NEW.resolved_by := NULL; NEW.resolved_at := NULL; NEW.resolution_note := NULL;
    NEW.created_at := now();
    RETURN NEW;
  END IF;
  IF NEW.tenant_id <> OLD.tenant_id OR NEW.workspace_id <> OLD.workspace_id OR NEW.asset_id <> OLD.asset_id
     OR NEW.version_id IS DISTINCT FROM OLD.version_id OR NEW.parent_id IS DISTINCT FROM OLD.parent_id OR NEW.kind <> OLD.kind
     OR NEW.anchor IS DISTINCT FROM OLD.anchor OR NEW.body <> OLD.body OR NEW.suggested_text IS DISTINCT FROM OLD.suggested_text
     OR NEW.created_by IS DISTINCT FROM OLD.created_by OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'a comment never changes: reply to it' USING ERRCODE = 'check_violation', HINT = 'content.immutable';
  END IF;
  IF NEW.status <> OLD.status THEN
    IF OLD.status <> 'open' THEN
      RAISE EXCEPTION 'this comment is already %', OLD.status USING ERRCODE = 'check_violation', HINT = 'content.comment_closed';
    END IF;
    IF current_user = 'thyron_app' AND (actor IS NULL OR NOT content.actor_writes(OLD.tenant_id, OLD.workspace_id)) THEN
      RAISE EXCEPTION 'your role cannot resolve comments in this workspace' USING ERRCODE = 'insufficient_privilege', HINT = 'content.not_permitted';
    END IF;
    NEW.resolved_by := actor;
    NEW.resolved_at := now();
  ELSIF NEW.resolution_note IS DISTINCT FROM OLD.resolution_note OR NEW.resolved_by IS DISTINCT FROM OLD.resolved_by THEN
    RAISE EXCEPTION 'a resolution never changes' USING ERRCODE = 'check_violation', HINT = 'content.immutable';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER comments_rules BEFORE INSERT OR UPDATE ON content.comments
  FOR EACH ROW EXECUTE FUNCTION content.check_comment();
CREATE TRIGGER comments_no_delete BEFORE DELETE ON content.comments
  FOR EACH ROW EXECUTE FUNCTION security.forbid_change();

-- ---------------------------------------------------------------- claims and their sources
-- The claim ids a version's document marks.
CREATE OR REPLACE FUNCTION content.version_claims(p_document jsonb) RETURNS text[]
LANGUAGE sql IMMUTABLE AS $$
  SELECT COALESCE(array_agg(DISTINCT c #>> '{}' ORDER BY c #>> '{}'), '{}')
    FROM jsonb_path_query(COALESCE(p_document, '{}'::jsonb), 'strict $.**.marks[*] ? (@.type == "claim").claim_id') AS c
$$;

CREATE TABLE content.claim_sources (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id    uuid NOT NULL,
    workspace_id uuid NOT NULL,
    version_id   uuid NOT NULL,
    claim_id     text NOT NULL CHECK (claim_id ~ '^[A-Za-z0-9_-]{4,64}$'),
    source_id    uuid NOT NULL REFERENCES content.sources(id),
    linked_by    uuid REFERENCES identity.users(id),
    created_at   timestamptz NOT NULL DEFAULT now(),
    UNIQUE (version_id, claim_id, source_id),
    FOREIGN KEY (version_id, tenant_id) REFERENCES content.versions(id, tenant_id)
);

CREATE OR REPLACE FUNCTION content.check_claim_source() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid; v record; vid uuid;
BEGIN
  vid := CASE WHEN TG_OP = 'DELETE' THEN OLD.version_id ELSE NEW.version_id END;
  SELECT x.workspace_id, x.document, a.status INTO v FROM content.versions x JOIN content.assets a ON a.id = x.asset_id WHERE x.id = vid;
  IF TG_OP = 'DELETE' THEN
    IF v.status <> 'draft' THEN
      RAISE EXCEPTION 'a claim''s sources are changed only while the item is a draft' USING ERRCODE = 'check_violation', HINT = 'content.not_draft';
    END IF;
    IF current_user = 'thyron_app' AND (actor IS NULL OR NOT content.actor_writes(OLD.tenant_id, OLD.workspace_id)) THEN
      RAISE EXCEPTION 'your role cannot change claims in this workspace' USING ERRCODE = 'insufficient_privilege', HINT = 'content.not_permitted';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'a link between a claim and a source never changes' USING ERRCODE = 'check_violation', HINT = 'content.immutable';
  END IF;
  IF v.workspace_id IS DISTINCT FROM NEW.workspace_id THEN
    RAISE EXCEPTION 'a claim belongs to its version''s workspace' USING ERRCODE = 'check_violation';
  END IF;
  IF v.status <> 'draft' THEN
    RAISE EXCEPTION 'a claim''s sources are changed only while the item is a draft' USING ERRCODE = 'check_violation', HINT = 'content.not_draft';
  END IF;
  IF NOT (NEW.claim_id = ANY (content.version_claims(v.document))) THEN
    RAISE EXCEPTION 'the version marks no claim %', NEW.claim_id USING ERRCODE = 'check_violation', HINT = 'content.claim_not_found';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM content.sources s WHERE s.id = NEW.source_id AND s.version_id = NEW.version_id) THEN
    RAISE EXCEPTION 'a claim is linked to a source of the same version' USING ERRCODE = 'check_violation', HINT = 'content.source_not_found';
  END IF;
  IF current_user = 'thyron_app' THEN
    IF actor IS NULL OR NOT content.actor_writes(NEW.tenant_id, NEW.workspace_id) THEN
      RAISE EXCEPTION 'your role cannot link claims in this workspace' USING ERRCODE = 'insufficient_privilege', HINT = 'content.not_permitted';
    END IF;
    NEW.linked_by := actor;
  ELSIF current_user = 'thyron_worker' THEN
    RAISE EXCEPTION 'people link claims to sources' USING ERRCODE = 'insufficient_privilege', HINT = 'content.not_permitted';
  END IF;
  NEW.created_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER claim_sources_rules BEFORE INSERT OR UPDATE OR DELETE ON content.claim_sources
  FOR EACH ROW EXECUTE FUNCTION content.check_claim_source();

-- The claims of a version with no source linked.
CREATE OR REPLACE FUNCTION content.unsourced_claims(p_version uuid) RETURNS text[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT COALESCE(array_agg(c ORDER BY c), '{}') FROM unnest(content.version_claims((SELECT document FROM content.versions WHERE id = p_version
      AND (tenant_id = security.current_tenant_id() OR COALESCE(current_setting('app.tenant_id', true), '') = '')))) c
   WHERE NOT EXISTS (SELECT 1 FROM content.claim_sources cs WHERE cs.version_id = p_version AND cs.claim_id = c)
$$;
REVOKE ALL ON FUNCTION content.unsourced_claims(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION content.unsourced_claims(uuid) TO thyron_app;

-- ---------------------------------------------------------------- language variants
CREATE TABLE content.variant_groups (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id    uuid NOT NULL,
    workspace_id uuid NOT NULL,
    name         text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200),
    created_by   uuid REFERENCES identity.users(id),
    created_at   timestamptz NOT NULL DEFAULT now(),
    UNIQUE (id, tenant_id),
    FOREIGN KEY (workspace_id, tenant_id) REFERENCES organisation.workspaces(id, tenant_id)
);

CREATE TABLE content.variants (
    tenant_id    uuid NOT NULL,
    workspace_id uuid NOT NULL,
    group_id     uuid NOT NULL,
    asset_id     uuid NOT NULL UNIQUE,
    language     text NOT NULL CHECK (language ~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$'),
    added_by     uuid REFERENCES identity.users(id),
    created_at   timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (group_id, language),
    FOREIGN KEY (group_id, tenant_id) REFERENCES content.variant_groups(id, tenant_id),
    FOREIGN KEY (asset_id, tenant_id) REFERENCES content.assets(id, tenant_id)
);

CREATE OR REPLACE FUNCTION content.check_variant() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid;
BEGIN
  IF current_user = 'thyron_worker' THEN
    RAISE EXCEPTION 'people link variants' USING ERRCODE = 'insufficient_privilege', HINT = 'content.not_permitted';
  END IF;
  IF current_user = 'thyron_app' AND (actor IS NULL OR NOT content.actor_writes(NEW.tenant_id, NEW.workspace_id)) THEN
    RAISE EXCEPTION 'your role cannot link variants in this workspace' USING ERRCODE = 'insufficient_privilege', HINT = 'content.not_permitted';
  END IF;
  IF TG_TABLE_NAME = 'variant_groups' THEN
    NEW.created_by := COALESCE(actor, NEW.created_by);
    NEW.created_at := now();
    RETURN NEW;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM content.variant_groups g WHERE g.id = NEW.group_id AND g.workspace_id = NEW.workspace_id)
     OR NOT EXISTS (SELECT 1 FROM content.assets a WHERE a.id = NEW.asset_id AND a.workspace_id = NEW.workspace_id) THEN
    RAISE EXCEPTION 'a variant and its group are in the same workspace' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT content.language_permitted(NEW.tenant_id, NEW.language) THEN
    RAISE EXCEPTION 'a variant is in one of the tenant''s configured languages' USING ERRCODE = 'check_violation', HINT = 'content.language_not_configured';
  END IF;
  IF (SELECT status FROM content.assets WHERE id = NEW.asset_id) <> 'draft' THEN
    RAISE EXCEPTION 'an item joins a group of variants while it is a draft' USING ERRCODE = 'check_violation', HINT = 'content.not_draft';
  END IF;
  NEW.added_by := COALESCE(actor, NEW.added_by);
  NEW.created_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER variant_groups_rules BEFORE INSERT ON content.variant_groups
  FOR EACH ROW EXECUTE FUNCTION content.check_variant();
CREATE TRIGGER variants_rules BEFORE INSERT ON content.variants
  FOR EACH ROW EXECUTE FUNCTION content.check_variant();
CREATE TRIGGER variant_groups_immutable BEFORE UPDATE OR DELETE ON content.variant_groups
  FOR EACH ROW EXECUTE FUNCTION security.forbid_change();
CREATE TRIGGER variants_immutable BEFORE UPDATE OR DELETE ON content.variants
  FOR EACH ROW EXECUTE FUNCTION security.forbid_change();

-- ---------------------------------------------------------------- what a review and an approval also need (M21)
-- Runs after 0018's review_requests_rules (trigger names fire in order).
CREATE OR REPLACE FUNCTION editorial.check_review_studio() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE open_n integer; missing text[]; v record;
BEGIN
  SELECT * INTO v FROM content.versions WHERE id = NEW.version_id;
  SELECT count(*) INTO open_n FROM content.comments c WHERE c.asset_id = v.asset_id AND c.status = 'open' AND c.parent_id IS NULL;
  IF open_n > 0 THEN
    RAISE EXCEPTION '% open comment(s) or suggestion(s) must be resolved before a review is asked for', open_n
      USING ERRCODE = 'check_violation', HINT = 'editorial.comments_open';
  END IF;
  missing := content.unsourced_claims(NEW.version_id);
  IF cardinality(missing) > 0 THEN
    RAISE EXCEPTION 'every claim is linked to a source before review (unsourced: %)', array_to_string(missing, ', ')
      USING ERRCODE = 'check_violation', HINT = 'editorial.claims_unsourced';
  END IF;
  IF EXISTS (SELECT 1 FROM content.version_media vm WHERE vm.version_id = NEW.version_id AND NOT content.media_usable(vm.media_id)) THEN
    RAISE EXCEPTION 'a medium of the version is retired or its rights have expired' USING ERRCODE = 'check_violation', HINT = 'media.rights_expired';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER review_requests_studio BEFORE INSERT ON editorial.review_requests
  FOR EACH ROW EXECUTE FUNCTION editorial.check_review_studio();

-- Reviewed together: once the transaction ends, no variant of the group is left a draft.
CREATE OR REPLACE FUNCTION editorial.check_variants_together() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE g uuid; left_out text;
BEGIN
  SELECT group_id INTO g FROM content.variants WHERE asset_id = NEW.asset_id;
  IF g IS NULL THEN
    RETURN NULL;
  END IF;
  SELECT string_agg(x.language, ', ' ORDER BY x.language) INTO left_out FROM content.variants x JOIN content.assets a ON a.id = x.asset_id
   WHERE x.group_id = g AND a.status = 'draft';
  IF left_out IS NOT NULL THEN
    RAISE EXCEPTION 'language variants are reviewed together: submit the % variant(s) too', left_out
      USING ERRCODE = 'check_violation', HINT = 'editorial.variants_not_together';
  END IF;
  RETURN NULL;
END
$$;
CREATE CONSTRAINT TRIGGER review_requests_variants AFTER INSERT ON editorial.review_requests
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION editorial.check_variants_together();

-- Runs after 0005/0018's approvals_check (names fire in order).
CREATE OR REPLACE FUNCTION editorial.check_approval_studio() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE missing text[];
BEGIN
  IF NEW.decision <> 'approved' THEN
    RETURN NEW;
  END IF;
  missing := content.unsourced_claims(NEW.version_id);
  IF cardinality(missing) > 0 THEN
    RAISE EXCEPTION 'every claim is linked to a source before approval (unsourced: %)', array_to_string(missing, ', ')
      USING ERRCODE = 'check_violation', HINT = 'editorial.claims_unsourced';
  END IF;
  IF EXISTS (SELECT 1 FROM content.version_media vm WHERE vm.version_id = NEW.version_id AND NOT content.media_usable(vm.media_id)) THEN
    RAISE EXCEPTION 'a medium of the version is retired or its rights have expired' USING ERRCODE = 'check_violation', HINT = 'media.rights_expired';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER approvals_studio BEFORE INSERT ON editorial.approvals
  FOR EACH ROW EXECUTE FUNCTION editorial.check_approval_studio();

-- ---------------------------------------------------------------- isolation and privileges
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['drafts', 'draft_updates', 'draft_presence', 'comments', 'claim_sources', 'variant_groups', 'variants'] LOOP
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
GRANT INSERT (tenant_id, workspace_id, asset_id, update_data, client_id) ON content.draft_updates TO thyron_app;
GRANT INSERT (asset_id, user_id, tenant_id, workspace_id, client_id, cursor), UPDATE (cursor, seen_at) ON content.draft_presence TO thyron_app;
GRANT INSERT (id, tenant_id, workspace_id, asset_id, version_id, parent_id, kind, anchor, body, suggested_text) ON content.comments TO thyron_app;
GRANT UPDATE (status, resolution_note) ON content.comments TO thyron_app;
GRANT INSERT (id, tenant_id, workspace_id, version_id, claim_id, source_id), DELETE ON content.claim_sources TO thyron_app;
GRANT INSERT (id, tenant_id, workspace_id, name) ON content.variant_groups TO thyron_app;
GRANT INSERT (tenant_id, workspace_id, group_id, asset_id, language) ON content.variants TO thyron_app;

RESET ROLE;
