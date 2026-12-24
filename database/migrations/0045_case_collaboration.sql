-- THYRON database migration 0045: case templates, checklists and
-- collaboration (milestone M21, workstream B; review items 136, 141–143;
-- specification 19 §4). Everything here is case material: need-to-know by
-- the case's own access (migration 0021), never visible to anyone without
-- access to the case, and never deleted.
--
--   * Case templates per case type: a template is drafted by a case
--     investigator or a workspace administrator, with its checklist items,
--     and activated once; an active template never changes (a change is a
--     new version that supersedes it) and is retired, never deleted.
--   * A case opened from a template gets the template's checklist, copied
--     with the template's version. Contributors complete items (done, or not
--     applicable with a reason) and may reopen them with a reason; each
--     change is recorded in an append-only history. A case with an open
--     required item cannot be closed.
--   * Notes with threads (one level of replies), mentions and attachments.
--     A note is never edited or deleted; its author or a manager of the case
--     retracts it with a reason and the text stays. Only people with access
--     to the case can be mentioned (a mention never discloses the case), and
--     a mention notifies them through the notifications service.
--   * Tasks within a case with an assignee (who must have access to the case)
--     and a due date, every change kept in an append-only history; the
--     assignee is notified.
--   * Structured analytic techniques stored with the case: analyses of
--     competing hypotheses and key assumptions checks, each save an
--     immutable, hashed version; a final analysis takes no further version.
SET ROLE thyron_owner;

-- ---------------------------------------------------------------- access of another person
-- The access another person has to a case of the current tenant (lead,
-- manage, contribute, read or NULL). Used to check mentions, assignees and
-- notification recipients; it never reveals more than whether they may see it.
CREATE OR REPLACE FUNCTION security.user_case_access(p_case uuid, p_user uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT CASE
    WHEN p_user IS NULL THEN NULL
    WHEN EXISTS (SELECT 1 FROM intelligence.cases c WHERE c.id = p_case AND c.tenant_id = security.current_tenant_id()
                   AND c.lead_investigator = p_user) THEN 'lead'
    ELSE (SELECT g.access_level FROM intelligence.case_access_grants g
           WHERE g.case_id = p_case AND g.tenant_id = security.current_tenant_id() AND g.user_id = p_user
             AND g.revoked_at IS NULL AND (g.expires_at IS NULL OR g.expires_at > now()) LIMIT 1)
  END
  -- A person whose membership has ended has no access, whatever their grant says.
  || CASE WHEN EXISTS (SELECT 1 FROM identity.memberships m WHERE m.tenant_id = security.current_tenant_id() AND m.user_id = p_user
                         AND m.status = 'active' AND (m.expires_at IS NULL OR m.expires_at > now())) THEN '' ELSE NULL END
$$;
REVOKE ALL ON FUNCTION security.user_case_access(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION security.user_case_access(uuid, uuid) TO thyron_app, thyron_worker, thyron_owner;

-- Tenant isolation and need-to-know for the case tables created below.
CREATE OR REPLACE FUNCTION pg_temp.case_table(p_table text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', p_table);
  EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', p_table);
  EXECUTE format('CREATE POLICY tenant_isolation ON %s AS PERMISSIVE FOR ALL TO thyron_app, thyron_worker, thyron_owner
    USING (tenant_id = security.current_tenant_id() AND (security.tenant_scope() OR workspace_id = security.current_workspace_id()))
    WITH CHECK (tenant_id = security.current_tenant_id() AND (security.tenant_scope() OR workspace_id = security.current_workspace_id()))', p_table);
  EXECUTE format('CREATE POLICY case_need_to_know ON %s AS RESTRICTIVE FOR ALL TO thyron_app, thyron_worker
    USING (security.has_case_access(case_id)) WITH CHECK (security.has_case_access(case_id))', p_table);
  EXECUTE format('REVOKE ALL ON %s FROM PUBLIC, thyron_app, thyron_worker', p_table);
  EXECUTE format('GRANT SELECT ON %s TO thyron_app, thyron_worker', p_table);
END $$;

-- ---------------------------------------------------------------- templates
CREATE TABLE intelligence.case_templates (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id     uuid NOT NULL,
    workspace_id  uuid NOT NULL,
    case_type     text NOT NULL CHECK (case_type IN ('threat_assessment', 'disinformation', 'crime_intelligence', 'public_safety', 'compliance', 'other')),
    name          text NOT NULL CHECK (length(name) BETWEEN 3 AND 200),
    description   text CHECK (length(description) <= 2000),
    version       integer NOT NULL DEFAULT 1 CHECK (version >= 1),
    supersedes    uuid,
    status        text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'retired')),
    created_by    uuid NOT NULL REFERENCES identity.users(id),
    created_at    timestamptz NOT NULL DEFAULT now(),
    activated_by  uuid REFERENCES identity.users(id),
    activated_at  timestamptz,
    retired_at    timestamptz,
    updated_at    timestamptz NOT NULL DEFAULT now(),
    UNIQUE (id, tenant_id),
    UNIQUE (workspace_id, case_type, name, version),
    CHECK ((status = 'draft') = (activated_at IS NULL)),
    FOREIGN KEY (workspace_id, tenant_id) REFERENCES organisation.workspaces(id, tenant_id),
    FOREIGN KEY (supersedes, tenant_id) REFERENCES intelligence.case_templates(id, tenant_id)
);
CREATE UNIQUE INDEX case_templates_one_active ON intelligence.case_templates (workspace_id, case_type, name) WHERE status = 'active';

CREATE TABLE intelligence.case_template_items (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id    uuid NOT NULL,
    workspace_id uuid NOT NULL,
    template_id  uuid NOT NULL,
    position     integer NOT NULL CHECK (position BETWEEN 1 AND 200),
    item_key     text NOT NULL CHECK (item_key ~ '^[a-z][a-z0-9_]{1,60}$'),
    label        text NOT NULL CHECK (length(label) BETWEEN 3 AND 500),
    guidance     text CHECK (length(guidance) <= 2000),
    required     boolean NOT NULL DEFAULT true,
    UNIQUE (template_id, item_key),
    UNIQUE (template_id, position),
    FOREIGN KEY (template_id, tenant_id) REFERENCES intelligence.case_templates(id, tenant_id)
);

-- Who keeps templates: a case investigator (case.write) or a workspace administrator.
CREATE OR REPLACE FUNCTION intelligence.keeps_templates(p_tenant uuid, p_workspace uuid) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT identity.actor_has_permission(p_tenant, p_workspace, 'case.write') OR identity.actor_manages_workspace(p_tenant, p_workspace)
$$;
GRANT EXECUTE ON FUNCTION intelligence.keeps_templates(uuid, uuid) TO thyron_app, thyron_owner;

CREATE OR REPLACE FUNCTION intelligence.check_case_template() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid; prev record;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'templates are retired, never deleted' USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.immutable';
  END IF;
  IF current_user = 'thyron_app' AND (actor IS NULL OR NOT intelligence.keeps_templates(NEW.tenant_id, NEW.workspace_id)) THEN
    RAISE EXCEPTION 'only a case investigator or a workspace administrator keeps case templates'
      USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.not_permitted';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF current_user = 'thyron_app' THEN
      NEW.created_by := actor; NEW.created_at := now(); NEW.status := 'draft'; NEW.activated_by := NULL; NEW.activated_at := NULL; NEW.retired_at := NULL;
    END IF;
    IF NEW.supersedes IS NOT NULL THEN
      SELECT * INTO prev FROM intelligence.case_templates WHERE id = NEW.supersedes;
      IF prev.id IS NULL OR prev.workspace_id <> NEW.workspace_id OR prev.case_type <> NEW.case_type OR prev.status = 'draft' THEN
        RAISE EXCEPTION 'a new version supersedes an activated template of the same workspace and case type'
          USING ERRCODE = 'check_violation', HINT = 'intelligence.template_invalid';
      END IF;
      NEW.name := prev.name;
      NEW.version := (SELECT max(version) + 1 FROM intelligence.case_templates WHERE workspace_id = prev.workspace_id AND case_type = prev.case_type AND name = prev.name);
    ELSE
      NEW.version := 1;
    END IF;
    NEW.updated_at := now();
    RETURN NEW;
  END IF;
  IF ROW(NEW.tenant_id, NEW.workspace_id, NEW.case_type, NEW.version, NEW.supersedes, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM ROW(OLD.tenant_id, OLD.workspace_id, OLD.case_type, OLD.version, OLD.supersedes, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION 'a template''s identity never changes' USING ERRCODE = 'check_violation', HINT = 'intelligence.immutable';
  END IF;
  IF OLD.status <> 'draft' AND ROW(NEW.name, NEW.description) IS DISTINCT FROM ROW(OLD.name, OLD.description) THEN
    RAISE EXCEPTION 'an activated template is never edited; draft a new version' USING ERRCODE = 'check_violation', HINT = 'intelligence.immutable';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF OLD.status = 'draft' AND NEW.status = 'active' THEN
      IF NOT EXISTS (SELECT 1 FROM intelligence.case_template_items i WHERE i.template_id = OLD.id) THEN
        RAISE EXCEPTION 'a template needs at least one checklist item' USING ERRCODE = 'check_violation', HINT = 'intelligence.template_empty';
      END IF;
      NEW.activated_by := COALESCE(actor, NEW.activated_by); NEW.activated_at := now();
      -- The version it supersedes is retired once this one is active.
      IF OLD.supersedes IS NOT NULL THEN
        UPDATE intelligence.case_templates SET status = 'retired' WHERE id = OLD.supersedes AND status = 'active';
      END IF;
    ELSIF OLD.status = 'active' AND NEW.status = 'retired' THEN
      NEW.retired_at := now();
    ELSIF OLD.status = 'draft' AND NEW.status = 'retired' THEN
      NEW.retired_at := now(); NEW.activated_at := now(); NEW.activated_by := NULL;
    ELSE
      RAISE EXCEPTION 'a template goes from draft to active, and to retired' USING ERRCODE = 'check_violation', HINT = 'intelligence.invalid_transition';
    END IF;
  ELSIF ROW(NEW.activated_by, NEW.activated_at, NEW.retired_at) IS DISTINCT FROM ROW(OLD.activated_by, OLD.activated_at, OLD.retired_at) THEN
    RAISE EXCEPTION 'activation and retirement are recorded by the database' USING ERRCODE = 'check_violation', HINT = 'intelligence.immutable';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER case_templates_authority BEFORE INSERT OR UPDATE OR DELETE ON intelligence.case_templates
  FOR EACH ROW EXECUTE FUNCTION intelligence.check_case_template();

CREATE OR REPLACE FUNCTION intelligence.check_case_template_item() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid; t record; r intelligence.case_template_items;
BEGIN
  r := CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  SELECT * INTO t FROM intelligence.case_templates WHERE id = r.template_id;
  IF t.id IS NULL OR t.status <> 'draft' THEN
    RAISE EXCEPTION 'checklist items change only while their template is a draft' USING ERRCODE = 'check_violation', HINT = 'intelligence.immutable';
  END IF;
  IF current_user = 'thyron_app' AND (actor IS NULL OR NOT intelligence.keeps_templates(t.tenant_id, t.workspace_id)) THEN
    RAISE EXCEPTION 'only a case investigator or a workspace administrator keeps case templates'
      USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.not_permitted';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  IF TG_OP = 'UPDATE' AND NEW.template_id <> OLD.template_id THEN
    RAISE EXCEPTION 'an item stays in its template' USING ERRCODE = 'check_violation', HINT = 'intelligence.immutable';
  END IF;
  NEW.tenant_id := t.tenant_id; NEW.workspace_id := t.workspace_id;
  RETURN NEW;
END
$$;
CREATE TRIGGER case_template_items_authority BEFORE INSERT OR UPDATE OR DELETE ON intelligence.case_template_items
  FOR EACH ROW EXECUTE FUNCTION intelligence.check_case_template_item();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['intelligence.case_templates', 'intelligence.case_template_items'] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %s AS PERMISSIVE FOR ALL TO thyron_app, thyron_worker, thyron_owner
      USING (tenant_id = security.current_tenant_id() AND (security.tenant_scope() OR workspace_id = security.current_workspace_id()))
      WITH CHECK (tenant_id = security.current_tenant_id() AND (security.tenant_scope() OR workspace_id = security.current_workspace_id()))', t);
    EXECUTE format('REVOKE ALL ON %s FROM PUBLIC, thyron_app, thyron_worker', t);
    EXECUTE format('GRANT SELECT ON %s TO thyron_app, thyron_worker', t);
  END LOOP;
END $$;
GRANT INSERT (id, tenant_id, workspace_id, case_type, name, description, supersedes, created_by), UPDATE (name, description, status)
  ON intelligence.case_templates TO thyron_app;
GRANT INSERT (id, tenant_id, workspace_id, template_id, position, item_key, label, guidance, required),
      UPDATE (position, item_key, label, guidance, required), DELETE ON intelligence.case_template_items TO thyron_app;

-- ---------------------------------------------------------------- the case's checklist
ALTER TABLE intelligence.cases
  ADD COLUMN template_id uuid,
  ADD CONSTRAINT cases_template_fk FOREIGN KEY (template_id, tenant_id) REFERENCES intelligence.case_templates(id, tenant_id);

CREATE TABLE intelligence.case_checklist_items (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id        uuid NOT NULL,
    workspace_id     uuid NOT NULL,
    case_id          uuid NOT NULL,
    template_id      uuid,
    template_version integer,
    position         integer NOT NULL CHECK (position BETWEEN 1 AND 1000),
    item_key         text NOT NULL CHECK (item_key ~ '^[a-z][a-z0-9_]{1,60}$'),
    label            text NOT NULL CHECK (length(label) BETWEEN 3 AND 500),
    guidance         text CHECK (length(guidance) <= 2000),
    required         boolean NOT NULL DEFAULT true,
    status           text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'not_applicable')),
    note             text CHECK (length(note) BETWEEN 1 AND 2000),
    completed_by     uuid REFERENCES identity.users(id),
    completed_at     timestamptz,
    added_by         uuid REFERENCES identity.users(id),
    created_at       timestamptz NOT NULL DEFAULT now(),
    updated_at       timestamptz NOT NULL DEFAULT now(),
    UNIQUE (id, tenant_id),
    UNIQUE (case_id, item_key),
    CHECK ((status = 'open') = (completed_at IS NULL)),
    CHECK ((template_id IS NULL) = (template_version IS NULL)),
    FOREIGN KEY (case_id, tenant_id) REFERENCES intelligence.cases(id, tenant_id),
    FOREIGN KEY (template_id, tenant_id) REFERENCES intelligence.case_templates(id, tenant_id)
);

-- Every change of an item, append-only.
CREATE TABLE intelligence.case_checklist_history (
    id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    tenant_id    uuid NOT NULL,
    workspace_id uuid NOT NULL,
    case_id      uuid NOT NULL,
    item_id      uuid NOT NULL,
    from_status  text CHECK (from_status IN ('open', 'done', 'not_applicable')),
    to_status    text NOT NULL CHECK (to_status IN ('open', 'done', 'not_applicable')),
    note         text CHECK (length(note) <= 2000),
    actor_id     uuid,
    occurred_at  timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (item_id, tenant_id) REFERENCES intelligence.case_checklist_items(id, tenant_id),
    FOREIGN KEY (case_id, tenant_id) REFERENCES intelligence.cases(id, tenant_id)
);
CREATE INDEX case_checklist_history_item ON intelligence.case_checklist_history (item_id, id);
CREATE TRIGGER case_checklist_history_append_only BEFORE UPDATE OR DELETE ON intelligence.case_checklist_history
  FOR EACH ROW EXECUTE FUNCTION security.forbid_change();

-- A case opened from a template: an active template of its workspace and type, fixed for good.
CREATE OR REPLACE FUNCTION intelligence.check_case_template_use() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE t record;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.template_id IS DISTINCT FROM OLD.template_id THEN
      RAISE EXCEPTION 'a case''s template never changes' USING ERRCODE = 'check_violation', HINT = 'intelligence.immutable';
    END IF;
    -- A case with an open required item is not closed (item 136).
    IF NEW.status = 'closed' AND OLD.status <> 'closed' AND EXISTS (
         SELECT 1 FROM intelligence.case_checklist_items i WHERE i.case_id = NEW.id AND i.required AND i.status = 'open') THEN
      RAISE EXCEPTION 'the case''s checklist has open required items' USING ERRCODE = 'check_violation', HINT = 'intelligence.checklist_incomplete';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.template_id IS NOT NULL THEN
    SELECT * INTO t FROM intelligence.case_templates WHERE id = NEW.template_id;
    IF t.id IS NULL OR t.status <> 'active' OR t.workspace_id <> NEW.workspace_id OR t.case_type <> NEW.case_type THEN
      RAISE EXCEPTION 'the template is not an active template of this workspace and case type'
        USING ERRCODE = 'check_violation', HINT = 'intelligence.template_invalid';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER cases_template BEFORE INSERT OR UPDATE ON intelligence.cases
  FOR EACH ROW EXECUTE FUNCTION intelligence.check_case_template_use();

-- The template's items become the case's checklist, in the opening transaction.
CREATE OR REPLACE FUNCTION intelligence.seed_case_checklist() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE t record;
BEGIN
  IF NEW.template_id IS NULL THEN RETURN NULL; END IF;
  SELECT * INTO t FROM intelligence.case_templates WHERE id = NEW.template_id;
  PERFORM set_config('thyron.checklist_seed', NEW.id::text, true);
  INSERT INTO intelligence.case_checklist_items (tenant_id, workspace_id, case_id, template_id, template_version, position, item_key, label, guidance, required, added_by)
  SELECT NEW.tenant_id, NEW.workspace_id, NEW.id, t.id, t.version, i.position, i.item_key, i.label, i.guidance, i.required, NEW.lead_investigator
    FROM intelligence.case_template_items i WHERE i.template_id = t.id ORDER BY i.position;
  PERFORM set_config('thyron.checklist_seed', '', true);
  RETURN NULL;
END
$$;
CREATE TRIGGER cases_checklist_seed AFTER INSERT ON intelligence.cases
  FOR EACH ROW EXECUTE FUNCTION intelligence.seed_case_checklist();

CREATE OR REPLACE FUNCTION intelligence.check_checklist_item() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid; c record;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'checklist items are never deleted; mark them not applicable' USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.immutable';
  END IF;
  SELECT * INTO c FROM intelligence.cases WHERE id = NEW.case_id;
  IF TG_OP = 'INSERT' THEN
    IF c.id IS NULL OR c.workspace_id <> NEW.workspace_id THEN
      RAISE EXCEPTION 'a checklist item belongs to a case of its workspace' USING ERRCODE = 'check_violation', HINT = 'intelligence.case_not_open';
    END IF;
    IF COALESCE(current_setting('thyron.checklist_seed', true), '') = NEW.case_id::text THEN
      NEW.status := 'open'; NEW.completed_by := NULL; NEW.completed_at := NULL; NEW.note := NULL;
      RETURN NEW;
    END IF;
    -- An item added by hand: by a contributor, to an open case, not from a template.
    IF current_user = 'thyron_app' AND (actor IS NULL OR NOT security.case_access_at_least(NEW.case_id, 'contribute')) THEN
      RAISE EXCEPTION 'only a contributor to the case adds checklist items' USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.not_permitted';
    END IF;
    IF c.status <> 'open' THEN
      RAISE EXCEPTION 'items are added to an open case' USING ERRCODE = 'check_violation', HINT = 'intelligence.case_not_open';
    END IF;
    NEW.template_id := NULL; NEW.template_version := NULL; NEW.added_by := actor; NEW.created_at := now();
    NEW.status := 'open'; NEW.completed_by := NULL; NEW.completed_at := NULL; NEW.note := NULL;
    NEW.position := COALESCE((SELECT max(position) FROM intelligence.case_checklist_items WHERE case_id = NEW.case_id), 0) + 1;
    RETURN NEW;
  END IF;
  IF ROW(NEW.tenant_id, NEW.workspace_id, NEW.case_id, NEW.template_id, NEW.template_version, NEW.position, NEW.item_key, NEW.label, NEW.guidance,
         NEW.required, NEW.added_by, NEW.created_at)
     IS DISTINCT FROM ROW(OLD.tenant_id, OLD.workspace_id, OLD.case_id, OLD.template_id, OLD.template_version, OLD.position, OLD.item_key, OLD.label,
         OLD.guidance, OLD.required, OLD.added_by, OLD.created_at) THEN
    RAISE EXCEPTION 'only a checklist item''s status changes' USING ERRCODE = 'check_violation', HINT = 'intelligence.immutable';
  END IF;
  IF current_user = 'thyron_app' AND (actor IS NULL OR NOT security.case_access_at_least(NEW.case_id, 'contribute')) THEN
    RAISE EXCEPTION 'only a contributor to the case completes checklist items' USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.not_permitted';
  END IF;
  IF c.status <> 'open' THEN
    RAISE EXCEPTION 'the checklist changes only while the case is open' USING ERRCODE = 'check_violation', HINT = 'intelligence.case_not_open';
  END IF;
  IF NEW.status = OLD.status THEN
    RAISE EXCEPTION 'nothing to change' USING ERRCODE = 'check_violation', HINT = 'intelligence.invalid_transition';
  END IF;
  IF NEW.status IN ('not_applicable', 'open') AND (NEW.note IS NULL OR NEW.note IS NOT DISTINCT FROM OLD.note) THEN
    RAISE EXCEPTION 'marking an item not applicable or reopening it needs a reason' USING ERRCODE = 'check_violation', HINT = 'intelligence.reason_required';
  END IF;
  IF NEW.status = 'open' THEN
    NEW.completed_by := NULL; NEW.completed_at := NULL;
  ELSE
    NEW.completed_by := actor; NEW.completed_at := now();
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER case_checklist_items_authority BEFORE INSERT OR UPDATE OR DELETE ON intelligence.case_checklist_items
  FOR EACH ROW EXECUTE FUNCTION intelligence.check_checklist_item();

-- A definer function, so the application writes history only through the item itself.
CREATE OR REPLACE FUNCTION intelligence.record_checklist_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  INSERT INTO intelligence.case_checklist_history (tenant_id, workspace_id, case_id, item_id, from_status, to_status, note, actor_id)
  VALUES (NEW.tenant_id, NEW.workspace_id, NEW.case_id, NEW.id, CASE WHEN TG_OP = 'UPDATE' THEN OLD.status END, NEW.status,
          CASE WHEN TG_OP = 'UPDATE' THEN NEW.note END, COALESCE(NULLIF(current_setting('app.actor_id', true), '')::uuid, NEW.added_by));
  RETURN NULL;
END
$$;
CREATE TRIGGER case_checklist_items_history AFTER INSERT OR UPDATE ON intelligence.case_checklist_items
  FOR EACH ROW EXECUTE FUNCTION intelligence.record_checklist_change();

DO $$ BEGIN PERFORM pg_temp.case_table('intelligence.case_checklist_items'); END $$;
DO $$ BEGIN PERFORM pg_temp.case_table('intelligence.case_checklist_history'); END $$;
GRANT INSERT (id, tenant_id, workspace_id, case_id, item_key, label, guidance, required, position), UPDATE (status, note)
  ON intelligence.case_checklist_items TO thyron_app;

-- ---------------------------------------------------------------- notes
CREATE TABLE intelligence.case_notes (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id      uuid NOT NULL,
    workspace_id   uuid NOT NULL,
    case_id        uuid NOT NULL,
    parent_id      uuid,
    body           text NOT NULL CHECK (length(body) BETWEEN 1 AND 20000),
    author_id      uuid NOT NULL REFERENCES identity.users(id),
    -- An AI suggestion an analyst accepted into the case (migration 0047 checks it).
    ai_task_id     uuid,
    created_at     timestamptz NOT NULL DEFAULT now(),
    retracted_by   uuid REFERENCES identity.users(id),
    retracted_at   timestamptz,
    retract_reason text CHECK (length(retract_reason) BETWEEN 5 AND 2000),
    UNIQUE (id, tenant_id),
    CHECK ((retracted_at IS NULL) = (retract_reason IS NULL)),
    FOREIGN KEY (case_id, tenant_id) REFERENCES intelligence.cases(id, tenant_id),
    FOREIGN KEY (parent_id, tenant_id) REFERENCES intelligence.case_notes(id, tenant_id)
);
CREATE INDEX case_notes_case ON intelligence.case_notes (case_id, created_at);

CREATE TABLE intelligence.case_note_mentions (
    tenant_id    uuid NOT NULL,
    workspace_id uuid NOT NULL,
    case_id      uuid NOT NULL,
    note_id      uuid NOT NULL,
    user_id      uuid NOT NULL REFERENCES identity.users(id),
    created_at   timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (note_id, user_id),
    FOREIGN KEY (note_id, tenant_id) REFERENCES intelligence.case_notes(id, tenant_id),
    FOREIGN KEY (case_id, tenant_id) REFERENCES intelligence.cases(id, tenant_id)
);

-- Attachments are stored write-once in the evidence store (worm://evidence/<tenant>/<sha256>),
-- kept like evidence, but they are not evidence until a custodian registers them.
CREATE TABLE intelligence.case_note_attachments (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id    uuid NOT NULL,
    workspace_id uuid NOT NULL,
    case_id      uuid NOT NULL,
    note_id      uuid NOT NULL,
    file_name    text NOT NULL CHECK (length(file_name) BETWEEN 1 AND 255 AND file_name !~ '[/\\[:cntrl:]]'),
    media_type   text NOT NULL CHECK (media_type ~ '^[a-z]+/[a-z0-9.+-]{1,100}$'),
    storage_ref  text NOT NULL CHECK (storage_ref ~ '^worm://evidence/[0-9a-f-]{36}/[0-9a-f]{64}$'),
    sha256       char(64) NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
    size_bytes   bigint NOT NULL CHECK (size_bytes > 0),
    created_at   timestamptz NOT NULL DEFAULT now(),
    UNIQUE (id, tenant_id),
    CHECK (right(storage_ref, 64) = sha256 AND substr(storage_ref, 17, 36) = tenant_id::text),
    FOREIGN KEY (note_id, tenant_id) REFERENCES intelligence.case_notes(id, tenant_id),
    FOREIGN KEY (case_id, tenant_id) REFERENCES intelligence.cases(id, tenant_id)
);

CREATE OR REPLACE FUNCTION intelligence.check_case_note() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid; c record; parent record;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'notes are retracted, never deleted' USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.immutable';
  END IF;
  SELECT * INTO c FROM intelligence.cases WHERE id = NEW.case_id;
  IF TG_OP = 'INSERT' THEN
    IF current_user = 'thyron_app' THEN
      IF actor IS NULL OR NOT security.case_access_at_least(NEW.case_id, 'contribute') THEN
        RAISE EXCEPTION 'only a contributor to the case writes notes' USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.not_permitted';
      END IF;
      NEW.author_id := actor; NEW.created_at := now(); NEW.retracted_by := NULL; NEW.retracted_at := NULL; NEW.retract_reason := NULL;
    END IF;
    IF c.id IS NULL OR c.workspace_id <> NEW.workspace_id OR c.status NOT IN ('open', 'suspended') THEN
      RAISE EXCEPTION 'notes are written in an open or suspended case of their workspace' USING ERRCODE = 'check_violation', HINT = 'intelligence.case_not_open';
    END IF;
    IF NEW.parent_id IS NOT NULL THEN
      SELECT * INTO parent FROM intelligence.case_notes WHERE id = NEW.parent_id;
      IF parent.id IS NULL OR parent.case_id <> NEW.case_id OR parent.parent_id IS NOT NULL THEN
        RAISE EXCEPTION 'a reply answers a note that starts a thread in the same case' USING ERRCODE = 'check_violation', HINT = 'intelligence.note_invalid';
      END IF;
    END IF;
    RETURN NEW;
  END IF;
  IF ROW(NEW.tenant_id, NEW.workspace_id, NEW.case_id, NEW.parent_id, NEW.body, NEW.author_id, NEW.ai_task_id, NEW.created_at)
     IS DISTINCT FROM ROW(OLD.tenant_id, OLD.workspace_id, OLD.case_id, OLD.parent_id, OLD.body, OLD.author_id, OLD.ai_task_id, OLD.created_at) THEN
    RAISE EXCEPTION 'a note is never edited; retract it and write another' USING ERRCODE = 'check_violation', HINT = 'intelligence.immutable';
  END IF;
  IF OLD.retracted_at IS NOT NULL THEN
    RAISE EXCEPTION 'the note is already retracted' USING ERRCODE = 'check_violation', HINT = 'intelligence.note_retracted';
  END IF;
  IF NEW.retract_reason IS NULL THEN
    RAISE EXCEPTION 'a note is only retracted, with a reason' USING ERRCODE = 'check_violation', HINT = 'intelligence.reason_required';
  END IF;
  IF current_user = 'thyron_app' AND (actor IS NULL OR NOT (actor = OLD.author_id OR security.case_access_at_least(OLD.case_id, 'manage'))) THEN
    RAISE EXCEPTION 'only the author or a manager of the case retracts a note' USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.not_permitted';
  END IF;
  NEW.retracted_by := actor; NEW.retracted_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER case_notes_authority BEFORE INSERT OR UPDATE OR DELETE ON intelligence.case_notes
  FOR EACH ROW EXECUTE FUNCTION intelligence.check_case_note();

-- Mentions and attachments are added by the note's author, with the note.
CREATE OR REPLACE FUNCTION intelligence.check_note_part() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid; n record;
BEGIN
  SELECT * INTO n FROM intelligence.case_notes WHERE id = NEW.note_id;
  IF n.id IS NULL THEN
    RAISE EXCEPTION 'no such note' USING ERRCODE = 'check_violation', HINT = 'intelligence.note_invalid';
  END IF;
  NEW.tenant_id := n.tenant_id; NEW.workspace_id := n.workspace_id; NEW.case_id := n.case_id; NEW.created_at := now();
  IF current_user = 'thyron_app' AND (actor IS NULL OR actor <> n.author_id OR n.created_at < now() - interval '10 minutes' OR n.retracted_at IS NOT NULL) THEN
    RAISE EXCEPTION 'mentions and attachments are added by the note''s author when writing it' USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.not_permitted';
  END IF;
  IF TG_TABLE_NAME = 'case_note_mentions' THEN
    IF NEW.user_id = n.author_id THEN
      RAISE EXCEPTION 'nobody mentions themselves' USING ERRCODE = 'check_violation', HINT = 'intelligence.mention_invalid';
    END IF;
    -- Need-to-know: a mention never tells anyone about a case they cannot see.
    IF security.user_case_access(n.case_id, NEW.user_id) IS NULL THEN
      RAISE EXCEPTION 'only people with access to the case can be mentioned' USING ERRCODE = 'check_violation', HINT = 'intelligence.mention_no_access';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER case_note_mentions_authority BEFORE INSERT ON intelligence.case_note_mentions
  FOR EACH ROW EXECUTE FUNCTION intelligence.check_note_part();
CREATE TRIGGER case_note_attachments_authority BEFORE INSERT ON intelligence.case_note_attachments
  FOR EACH ROW EXECUTE FUNCTION intelligence.check_note_part();
CREATE TRIGGER case_note_mentions_append_only BEFORE UPDATE OR DELETE ON intelligence.case_note_mentions
  FOR EACH ROW EXECUTE FUNCTION security.forbid_change();
CREATE TRIGGER case_note_attachments_append_only BEFORE UPDATE OR DELETE ON intelligence.case_note_attachments
  FOR EACH ROW EXECUTE FUNCTION security.forbid_change();

DO $$ BEGIN PERFORM pg_temp.case_table('intelligence.case_notes'); END $$;
DO $$ BEGIN PERFORM pg_temp.case_table('intelligence.case_note_mentions'); END $$;
DO $$ BEGIN PERFORM pg_temp.case_table('intelligence.case_note_attachments'); END $$;
GRANT INSERT (id, tenant_id, workspace_id, case_id, parent_id, body, author_id, ai_task_id), UPDATE (retract_reason) ON intelligence.case_notes TO thyron_app;
GRANT INSERT (tenant_id, workspace_id, case_id, note_id, user_id) ON intelligence.case_note_mentions TO thyron_app;
GRANT INSERT (id, tenant_id, workspace_id, case_id, note_id, file_name, media_type, storage_ref, sha256, size_bytes) ON intelligence.case_note_attachments TO thyron_app;

-- ---------------------------------------------------------------- tasks
CREATE TABLE intelligence.case_tasks (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id     uuid NOT NULL,
    workspace_id  uuid NOT NULL,
    case_id       uuid NOT NULL,
    title         text NOT NULL CHECK (length(title) BETWEEN 3 AND 300),
    description   text CHECK (length(description) <= 4000),
    assignee_id   uuid REFERENCES identity.users(id),
    due_on        date,
    priority      text NOT NULL DEFAULT 'normal' CHECK (priority IN ('low', 'normal', 'high')),
    status        text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'done', 'cancelled')),
    status_reason text CHECK (length(status_reason) BETWEEN 5 AND 2000),
    created_by    uuid NOT NULL REFERENCES identity.users(id),
    created_at    timestamptz NOT NULL DEFAULT now(),
    completed_by  uuid REFERENCES identity.users(id),
    completed_at  timestamptz,
    updated_at    timestamptz NOT NULL DEFAULT now(),
    UNIQUE (id, tenant_id),
    CHECK ((status IN ('done', 'cancelled')) = (completed_at IS NOT NULL)),
    FOREIGN KEY (case_id, tenant_id) REFERENCES intelligence.cases(id, tenant_id)
);
CREATE INDEX case_tasks_case ON intelligence.case_tasks (case_id, status, due_on);
CREATE INDEX case_tasks_assignee ON intelligence.case_tasks (tenant_id, assignee_id, status) WHERE assignee_id IS NOT NULL;

CREATE TABLE intelligence.case_task_history (
    id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    tenant_id    uuid NOT NULL,
    workspace_id uuid NOT NULL,
    case_id      uuid NOT NULL,
    task_id      uuid NOT NULL,
    change       text NOT NULL CHECK (change IN ('created', 'assigned', 'due_changed', 'status_changed', 'edited')),
    from_value   text CHECK (length(from_value) <= 300),
    to_value     text CHECK (length(to_value) <= 300),
    reason       text CHECK (length(reason) <= 2000),
    actor_id     uuid,
    occurred_at  timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (task_id, tenant_id) REFERENCES intelligence.case_tasks(id, tenant_id),
    FOREIGN KEY (case_id, tenant_id) REFERENCES intelligence.cases(id, tenant_id)
);
CREATE INDEX case_task_history_task ON intelligence.case_task_history (task_id, id);
CREATE TRIGGER case_task_history_append_only BEFORE UPDATE OR DELETE ON intelligence.case_task_history
  FOR EACH ROW EXECUTE FUNCTION security.forbid_change();

CREATE OR REPLACE FUNCTION intelligence.check_case_task() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid; c record;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'tasks are cancelled, never deleted' USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.immutable';
  END IF;
  SELECT * INTO c FROM intelligence.cases WHERE id = NEW.case_id;
  IF NEW.assignee_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.assignee_id IS DISTINCT FROM OLD.assignee_id)
     AND security.user_case_access(NEW.case_id, NEW.assignee_id) IS NULL THEN
    RAISE EXCEPTION 'a task is assigned only to someone with access to the case' USING ERRCODE = 'check_violation', HINT = 'intelligence.assignee_no_access';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF current_user = 'thyron_app' THEN
      IF actor IS NULL OR NOT security.case_access_at_least(NEW.case_id, 'contribute') THEN
        RAISE EXCEPTION 'only a contributor to the case creates tasks' USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.not_permitted';
      END IF;
      NEW.created_by := actor; NEW.created_at := now();
    END IF;
    IF c.id IS NULL OR c.workspace_id <> NEW.workspace_id OR c.status <> 'open' THEN
      RAISE EXCEPTION 'tasks are created in an open case of their workspace' USING ERRCODE = 'check_violation', HINT = 'intelligence.case_not_open';
    END IF;
    NEW.status := 'open'; NEW.status_reason := NULL; NEW.completed_by := NULL; NEW.completed_at := NULL; NEW.updated_at := now();
    RETURN NEW;
  END IF;
  IF ROW(NEW.tenant_id, NEW.workspace_id, NEW.case_id, NEW.created_by, NEW.created_at) IS DISTINCT FROM ROW(OLD.tenant_id, OLD.workspace_id, OLD.case_id, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION 'a task stays in its case' USING ERRCODE = 'check_violation', HINT = 'intelligence.immutable';
  END IF;
  -- Contributors change tasks; the assignee may move their own task's status.
  IF current_user = 'thyron_app' AND (actor IS NULL OR NOT (security.case_access_at_least(OLD.case_id, 'contribute')
       OR (actor = OLD.assignee_id AND security.user_case_access(OLD.case_id, actor) IS NOT NULL
           AND ROW(NEW.title, NEW.description, NEW.assignee_id, NEW.due_on, NEW.priority) IS NOT DISTINCT FROM ROW(OLD.title, OLD.description, OLD.assignee_id, OLD.due_on, OLD.priority)))) THEN
    RAISE EXCEPTION 'only a contributor to the case, or the assignee for its status, changes a task' USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.not_permitted';
  END IF;
  IF c.status <> 'open' THEN
    RAISE EXCEPTION 'tasks change only while the case is open' USING ERRCODE = 'check_violation', HINT = 'intelligence.case_not_open';
  END IF;
  IF OLD.status IN ('done', 'cancelled') AND ROW(NEW.title, NEW.description, NEW.assignee_id, NEW.due_on, NEW.priority) IS DISTINCT FROM ROW(OLD.title, OLD.description, OLD.assignee_id, OLD.due_on, OLD.priority) THEN
    RAISE EXCEPTION 'a finished task is reopened before it is changed' USING ERRCODE = 'check_violation', HINT = 'intelligence.task_finished';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF NOT ((OLD.status = 'open' AND NEW.status IN ('in_progress', 'done', 'cancelled'))
         OR (OLD.status = 'in_progress' AND NEW.status IN ('open', 'done', 'cancelled'))
         OR (OLD.status IN ('done', 'cancelled') AND NEW.status = 'open')) THEN
      RAISE EXCEPTION 'a task cannot go from % to %', OLD.status, NEW.status USING ERRCODE = 'check_violation', HINT = 'intelligence.invalid_transition';
    END IF;
    IF (NEW.status = 'cancelled' OR OLD.status IN ('done', 'cancelled')) AND (NEW.status_reason IS NULL OR NEW.status_reason IS NOT DISTINCT FROM OLD.status_reason) THEN
      RAISE EXCEPTION 'cancelling or reopening a task needs a reason' USING ERRCODE = 'check_violation', HINT = 'intelligence.reason_required';
    END IF;
    IF NEW.status IN ('done', 'cancelled') THEN NEW.completed_by := actor; NEW.completed_at := now();
    ELSE NEW.completed_by := NULL; NEW.completed_at := NULL; END IF;
  ELSIF ROW(NEW.completed_by, NEW.completed_at) IS DISTINCT FROM ROW(OLD.completed_by, OLD.completed_at) THEN
    RAISE EXCEPTION 'completion is recorded by the database' USING ERRCODE = 'check_violation', HINT = 'intelligence.immutable';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER case_tasks_authority BEFORE INSERT OR UPDATE OR DELETE ON intelligence.case_tasks
  FOR EACH ROW EXECUTE FUNCTION intelligence.check_case_task();

CREATE OR REPLACE FUNCTION intelligence.record_task_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE actor uuid := COALESCE(NULLIF(current_setting('app.actor_id', true), '')::uuid, NEW.created_by);
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO intelligence.case_task_history (tenant_id, workspace_id, case_id, task_id, change, to_value, actor_id)
    VALUES (NEW.tenant_id, NEW.workspace_id, NEW.case_id, NEW.id, 'created', NEW.title, actor);
    IF NEW.assignee_id IS NOT NULL THEN
      INSERT INTO intelligence.case_task_history (tenant_id, workspace_id, case_id, task_id, change, to_value, actor_id)
      VALUES (NEW.tenant_id, NEW.workspace_id, NEW.case_id, NEW.id, 'assigned', NEW.assignee_id::text, actor);
    END IF;
    RETURN NULL;
  END IF;
  IF NEW.assignee_id IS DISTINCT FROM OLD.assignee_id THEN
    INSERT INTO intelligence.case_task_history (tenant_id, workspace_id, case_id, task_id, change, from_value, to_value, actor_id)
    VALUES (NEW.tenant_id, NEW.workspace_id, NEW.case_id, NEW.id, 'assigned', OLD.assignee_id::text, NEW.assignee_id::text, actor);
  END IF;
  IF NEW.due_on IS DISTINCT FROM OLD.due_on THEN
    INSERT INTO intelligence.case_task_history (tenant_id, workspace_id, case_id, task_id, change, from_value, to_value, actor_id)
    VALUES (NEW.tenant_id, NEW.workspace_id, NEW.case_id, NEW.id, 'due_changed', OLD.due_on::text, NEW.due_on::text, actor);
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    INSERT INTO intelligence.case_task_history (tenant_id, workspace_id, case_id, task_id, change, from_value, to_value, reason, actor_id)
    VALUES (NEW.tenant_id, NEW.workspace_id, NEW.case_id, NEW.id, 'status_changed', OLD.status, NEW.status, NEW.status_reason, actor);
  END IF;
  IF ROW(NEW.title, NEW.description, NEW.priority) IS DISTINCT FROM ROW(OLD.title, OLD.description, OLD.priority) THEN
    INSERT INTO intelligence.case_task_history (tenant_id, workspace_id, case_id, task_id, change, from_value, to_value, actor_id)
    VALUES (NEW.tenant_id, NEW.workspace_id, NEW.case_id, NEW.id, 'edited', left(OLD.title, 300), left(NEW.title, 300), actor);
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER case_tasks_history AFTER INSERT OR UPDATE ON intelligence.case_tasks
  FOR EACH ROW EXECUTE FUNCTION intelligence.record_task_change();

DO $$ BEGIN PERFORM pg_temp.case_table('intelligence.case_tasks'); END $$;
DO $$ BEGIN PERFORM pg_temp.case_table('intelligence.case_task_history'); END $$;
-- The assignee may read and move their own tasks only while they keep access to the case (need-to-know above still applies).
GRANT INSERT (id, tenant_id, workspace_id, case_id, title, description, assignee_id, due_on, priority, created_by),
      UPDATE (title, description, assignee_id, due_on, priority, status, status_reason) ON intelligence.case_tasks TO thyron_app;

-- ---------------------------------------------------------------- structured analytic techniques
CREATE TABLE intelligence.case_analyses (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL,
    workspace_id    uuid NOT NULL,
    case_id         uuid NOT NULL,
    technique       text NOT NULL CHECK (technique IN ('competing_hypotheses', 'key_assumptions')),
    title           text NOT NULL CHECK (length(title) BETWEEN 3 AND 300),
    current_version integer NOT NULL DEFAULT 0 CHECK (current_version >= 0),
    status          text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'final')),
    created_by      uuid NOT NULL REFERENCES identity.users(id),
    created_at      timestamptz NOT NULL DEFAULT now(),
    finalised_by    uuid REFERENCES identity.users(id),
    finalised_at    timestamptz,
    updated_at      timestamptz NOT NULL DEFAULT now(),
    UNIQUE (id, tenant_id),
    CHECK ((status = 'final') = (finalised_at IS NOT NULL)),
    FOREIGN KEY (case_id, tenant_id) REFERENCES intelligence.cases(id, tenant_id)
);

CREATE TABLE intelligence.case_analysis_versions (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id      uuid NOT NULL,
    workspace_id   uuid NOT NULL,
    case_id        uuid NOT NULL,
    analysis_id    uuid NOT NULL,
    version        integer NOT NULL CHECK (version >= 1),
    content        jsonb NOT NULL CHECK (jsonb_typeof(content) = 'object' AND pg_column_size(content) <= 262144),
    content_sha256 char(64) NOT NULL,
    -- What the server computed from the content (for hypotheses: inconsistency scores); never typed in.
    computed       jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(computed) = 'object'),
    note           text CHECK (length(note) <= 2000),
    created_by     uuid NOT NULL REFERENCES identity.users(id),
    created_at     timestamptz NOT NULL DEFAULT now(),
    UNIQUE (analysis_id, version),
    FOREIGN KEY (analysis_id, tenant_id) REFERENCES intelligence.case_analyses(id, tenant_id),
    FOREIGN KEY (case_id, tenant_id) REFERENCES intelligence.cases(id, tenant_id)
);
CREATE TRIGGER case_analysis_versions_append_only BEFORE UPDATE OR DELETE ON intelligence.case_analysis_versions
  FOR EACH ROW EXECUTE FUNCTION security.forbid_change();

-- The shape each technique keeps (the API validates the rest).
CREATE OR REPLACE FUNCTION intelligence.analysis_shape_ok(p_technique text, c jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE p_technique
    WHEN 'competing_hypotheses' THEN jsonb_typeof(c->'hypotheses') = 'array' AND jsonb_array_length(c->'hypotheses') BETWEEN 2 AND 12
      AND jsonb_typeof(c->'evidence') = 'array' AND jsonb_array_length(c->'evidence') <= 100 AND jsonb_typeof(c->'matrix') = 'object'
    WHEN 'key_assumptions' THEN jsonb_typeof(c->'assumptions') = 'array' AND jsonb_array_length(c->'assumptions') BETWEEN 1 AND 50
    ELSE false END
$$;

CREATE OR REPLACE FUNCTION intelligence.check_case_analysis() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid; c record;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'analyses are kept with the case, never deleted' USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.immutable';
  END IF;
  SELECT * INTO c FROM intelligence.cases WHERE id = NEW.case_id;
  IF TG_OP = 'INSERT' THEN
    IF current_user = 'thyron_app' THEN
      IF actor IS NULL OR NOT security.case_access_at_least(NEW.case_id, 'contribute') THEN
        RAISE EXCEPTION 'only a contributor to the case starts an analysis' USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.not_permitted';
      END IF;
      NEW.created_by := actor; NEW.created_at := now();
    END IF;
    IF c.id IS NULL OR c.workspace_id <> NEW.workspace_id OR c.status <> 'open' THEN
      RAISE EXCEPTION 'analyses are started in an open case of their workspace' USING ERRCODE = 'check_violation', HINT = 'intelligence.case_not_open';
    END IF;
    NEW.current_version := 0; NEW.status := 'draft'; NEW.finalised_by := NULL; NEW.finalised_at := NULL; NEW.updated_at := now();
    RETURN NEW;
  END IF;
  IF ROW(NEW.tenant_id, NEW.workspace_id, NEW.case_id, NEW.technique, NEW.created_by, NEW.created_at) IS DISTINCT FROM
     ROW(OLD.tenant_id, OLD.workspace_id, OLD.case_id, OLD.technique, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION 'an analysis''s case and technique never change' USING ERRCODE = 'check_violation', HINT = 'intelligence.immutable';
  END IF;
  IF OLD.status = 'final' THEN
    RAISE EXCEPTION 'a final analysis is kept as it is' USING ERRCODE = 'check_violation', HINT = 'intelligence.analysis_final';
  END IF;
  -- Versions are counted by the version trigger only (as the owner, through bump_analysis_version).
  IF NEW.current_version <> OLD.current_version THEN
    IF current_user = 'thyron_owner' AND COALESCE(current_setting('thyron.analysis_version', true), '') = OLD.id::text THEN
      NEW.updated_at := now();
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'versions are numbered by the database' USING ERRCODE = 'check_violation', HINT = 'intelligence.immutable';
  END IF;
  IF ROW(NEW.finalised_by, NEW.finalised_at) IS DISTINCT FROM ROW(OLD.finalised_by, OLD.finalised_at) AND NEW.status = OLD.status THEN
    RAISE EXCEPTION 'finalisation is recorded by the database' USING ERRCODE = 'check_violation', HINT = 'intelligence.immutable';
  END IF;
  IF current_user = 'thyron_app' AND (actor IS NULL OR NOT security.case_access_at_least(OLD.case_id, 'contribute')) THEN
    RAISE EXCEPTION 'only a contributor to the case changes an analysis' USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.not_permitted';
  END IF;
  IF NEW.status = 'final' THEN
    IF OLD.current_version = 0 THEN
      RAISE EXCEPTION 'an analysis needs a saved version before it is final' USING ERRCODE = 'check_violation', HINT = 'intelligence.analysis_empty';
    END IF;
    NEW.finalised_by := actor; NEW.finalised_at := now();
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER case_analyses_authority BEFORE INSERT OR UPDATE OR DELETE ON intelligence.case_analyses
  FOR EACH ROW EXECUTE FUNCTION intelligence.check_case_analysis();

CREATE OR REPLACE FUNCTION intelligence.check_analysis_version() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid; a record; c record;
BEGIN
  SELECT * INTO a FROM intelligence.case_analyses WHERE id = NEW.analysis_id FOR UPDATE;
  IF a.id IS NULL THEN RAISE EXCEPTION 'no such analysis' USING ERRCODE = 'check_violation', HINT = 'intelligence.analysis_invalid'; END IF;
  SELECT * INTO c FROM intelligence.cases WHERE id = a.case_id;
  IF current_user = 'thyron_app' THEN
    IF actor IS NULL OR NOT security.case_access_at_least(a.case_id, 'contribute') THEN
      RAISE EXCEPTION 'only a contributor to the case saves an analysis' USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.not_permitted';
    END IF;
    NEW.created_by := actor;
  END IF;
  IF a.status = 'final' OR c.status <> 'open' THEN
    RAISE EXCEPTION 'a final analysis, or one in a case that is not open, takes no new version' USING ERRCODE = 'check_violation', HINT = 'intelligence.analysis_final';
  END IF;
  IF NOT intelligence.analysis_shape_ok(a.technique, NEW.content) THEN
    RAISE EXCEPTION 'the content does not have the shape of a % analysis', a.technique USING ERRCODE = 'check_violation', HINT = 'intelligence.analysis_invalid';
  END IF;
  NEW.tenant_id := a.tenant_id; NEW.workspace_id := a.workspace_id; NEW.case_id := a.case_id; NEW.created_at := now();
  NEW.version := a.current_version + 1;
  NEW.content_sha256 := encode(public.digest(NEW.content::text, 'sha256'), 'hex');
  RETURN NEW;
END
$$;
CREATE TRIGGER case_analysis_versions_authority BEFORE INSERT ON intelligence.case_analysis_versions
  FOR EACH ROW EXECUTE FUNCTION intelligence.check_analysis_version();

-- The analysis's version count, moved only here (a definer trigger function nobody can call).
CREATE OR REPLACE FUNCTION intelligence.count_analysis_version() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  PERFORM set_config('thyron.analysis_version', NEW.analysis_id::text, true);
  UPDATE intelligence.case_analyses SET current_version = NEW.version WHERE id = NEW.analysis_id AND current_version = NEW.version - 1;
  PERFORM set_config('thyron.analysis_version', '', true);
  RETURN NULL;
END
$$;
CREATE TRIGGER case_analysis_versions_count AFTER INSERT ON intelligence.case_analysis_versions
  FOR EACH ROW EXECUTE FUNCTION intelligence.count_analysis_version();

DO $$ BEGIN PERFORM pg_temp.case_table('intelligence.case_analyses'); END $$;
DO $$ BEGIN PERFORM pg_temp.case_table('intelligence.case_analysis_versions'); END $$;
GRANT INSERT (id, tenant_id, workspace_id, case_id, technique, title, created_by), UPDATE (title, status) ON intelligence.case_analyses TO thyron_app;
GRANT INSERT (id, tenant_id, workspace_id, case_id, analysis_id, version, content, content_sha256, computed, note, created_by) ON intelligence.case_analysis_versions TO thyron_app;

-- ---------------------------------------------------------------- notifications
-- A mention notifies the people mentioned; an assignment notifies the
-- assignee. Both are resolved from the records, and only people who still
-- have access to the case are notified (need-to-know at sending time).
ALTER TABLE notifications.rules DROP CONSTRAINT rules_recipients_check;
ALTER TABLE notifications.rules ADD CONSTRAINT rules_recipients_check CHECK (recipients IN ('job_requester', 'workspace_deciders', 'review_requester',
  'incident_responders', 'authorisation_officers', 'commercial_contacts', 'tenant_owners', 'compliance_officers', 'alert_on_call', 'note_mentions', 'task_assignee'));
RESET ROLE;
INSERT INTO notifications.rules (event_type, kind, severity, recipients, match, exclude, mandatory, email_default) VALUES
  ('intelligence.case_note.mentioned', 'case.mentioned',     'info', 'note_mentions', '{}', NULL, false, false),
  ('intelligence.case_task.assigned',  'case.task_assigned', 'info', 'task_assignee', '{}', NULL, false, false);
SET ROLE thyron_owner;

CREATE OR REPLACE FUNCTION notifications.recipients(p_rule text, p_tenant uuid, p_workspace uuid, p_payload jsonb, p_actor text)
RETURNS TABLE (user_id uuid)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE pid uuid;
BEGIN
  IF p_rule = 'job_requester' THEN
    RETURN QUERY SELECT j.created_by FROM publishing.jobs j WHERE j.id = (p_payload ->> 'job_id')::uuid AND j.tenant_id = p_tenant;
  ELSIF p_rule = 'workspace_deciders' THEN
    RETURN QUERY SELECT DISTINCT m.user_id FROM identity.memberships m JOIN identity.roles r ON r.code = m.role_code
      WHERE m.tenant_id = p_tenant AND m.status = 'active' AND (m.expires_at IS NULL OR m.expires_at > now())
        AND (m.workspace_id IS NULL OR m.workspace_id = p_workspace)
        AND ('approval.decide' = ANY (r.permissions) OR 'approval.*' = ANY (r.permissions))
        AND m.user_id::text IS DISTINCT FROM (p_payload ->> 'requested_by');
  ELSIF p_rule = 'review_requester' THEN
    RETURN QUERY SELECT q.requested_by FROM editorial.approvals a JOIN editorial.review_requests q ON q.id = a.review_request_id
      WHERE a.id = (p_payload ->> 'approval_id')::uuid AND a.tenant_id = p_tenant;
  ELSIF p_rule = 'incident_responders' THEN
    pid := (p_payload ->> 'incident_id')::uuid;
    RETURN QUERY SELECT DISTINCT x.u FROM (
      SELECT i.commander_id AS u FROM intelligence.incidents i WHERE i.id = pid AND i.tenant_id = p_tenant
      UNION
      SELECT m.user_id FROM identity.memberships m WHERE m.tenant_id = p_tenant AND m.status = 'active'
         AND (m.expires_at IS NULL OR m.expires_at > now())
         AND ((m.role_code = 'incident_coordinator' AND (m.workspace_id IS NULL OR m.workspace_id = p_workspace))
              OR m.role_code IN ('tenant_owner', 'compliance_officer'))) x WHERE x.u IS NOT NULL;
  ELSIF p_rule = 'authorisation_officers' THEN
    pid := (p_payload ->> 'authorisation_id')::uuid;
    RETURN QUERY SELECT DISTINCT x.u FROM (
      SELECT a.recorded_by AS u FROM intelligence.legal_authorisations a WHERE a.id = pid AND a.tenant_id = p_tenant
      UNION SELECT a.verified_by FROM intelligence.legal_authorisations a WHERE a.id = pid AND a.tenant_id = p_tenant
      UNION SELECT m.user_id FROM identity.memberships m WHERE m.tenant_id = p_tenant AND m.status = 'active'
         AND (m.expires_at IS NULL OR m.expires_at > now()) AND m.role_code = 'authorisation_officer') x
      WHERE x.u IS NOT NULL
        AND EXISTS (SELECT 1 FROM identity.memberships m WHERE m.tenant_id = p_tenant AND m.user_id = x.u AND m.status = 'active');
  ELSIF p_rule IN ('commercial_contacts', 'tenant_owners', 'compliance_officers') THEN
    RETURN QUERY SELECT DISTINCT m.user_id FROM identity.memberships m
      WHERE m.tenant_id = p_tenant AND m.status = 'active' AND (m.expires_at IS NULL OR m.expires_at > now())
        AND m.role_code = ANY (CASE p_rule WHEN 'commercial_contacts' THEN ARRAY['tenant_owner', 'contract_manager', 'licence_admin']
                                           WHEN 'tenant_owners' THEN ARRAY['tenant_owner']
                                           ELSE ARRAY['tenant_owner', 'compliance_officer'] END);
  ELSIF p_rule = 'alert_on_call' THEN
    -- Kept from 0044 (M21 A): this redefinition carries every earlier rule.
    RETURN QUERY SELECT DISTINCT e.user_id FROM intelligence.alert_escalations e
      WHERE e.tenant_id = p_tenant AND e.alert_id = (p_payload ->> 'alert_id')::uuid AND e.step_no = (p_payload ->> 'step_no')::smallint
        AND e.user_id IS NOT NULL
        AND EXISTS (SELECT 1 FROM identity.memberships m WHERE m.tenant_id = p_tenant AND m.user_id = e.user_id AND m.status = 'active'
                      AND (m.expires_at IS NULL OR m.expires_at > now()));
  ELSIF p_rule = 'note_mentions' THEN
    pid := (p_payload ->> 'note_id')::uuid;
    RETURN QUERY SELECT x.user_id FROM intelligence.case_note_mentions x
      WHERE x.note_id = pid AND x.tenant_id = p_tenant AND security.user_case_access(x.case_id, x.user_id) IS NOT NULL;
  ELSIF p_rule = 'task_assignee' THEN
    pid := (p_payload ->> 'task_id')::uuid;
    RETURN QUERY SELECT t.assignee_id FROM intelligence.case_tasks t
      WHERE t.id = pid AND t.tenant_id = p_tenant AND t.assignee_id IS NOT NULL
        AND t.assignee_id::text IS DISTINCT FROM p_actor AND security.user_case_access(t.case_id, t.assignee_id) IS NOT NULL;
  END IF;
END
$$;
REVOKE ALL ON FUNCTION notifications.recipients(text, uuid, uuid, jsonb, text) FROM PUBLIC;

CREATE OR REPLACE FUNCTION notifications.safe_params(p jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE AS $$
  SELECT COALESCE(jsonb_object_agg(k, v), '{}') FROM jsonb_each(p) AS e(k, v)
   WHERE k IN ('job_id', 'account_id', 'version_id', 'asset_id', 'approval_id', 'review_request_id', 'incident_id', 'authorisation_id',
               'reference', 'valid_until', 'days_remaining', 'threshold_days', 'severity', 'previous_severity', 'category', 'outcome',
               'error_code', 'attempt_no', 'licence_id', 'due_at', 'grant_id', 'scopes', 'expires_at', 'decision', 'alert_id', 'step_no',
               'case_id', 'note_id', 'task_id', 'due_on')
     AND jsonb_typeof(v) IN ('string', 'number', 'boolean', 'array') AND pg_column_size(v) <= 512
$$;

RESET ROLE;
