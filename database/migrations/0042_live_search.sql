-- THYRON database migration 0042: live intelligence and server-side search
-- (milestone M21 workstream A, D-43; review items 126 and 146; spec 19 §3.2).
--
--   * intelligence.live.changed: an outbox event announced by the database
--     itself whenever an alert, an observation, an incident (or an action in
--     its log) or a case is created or changed in a tenant's context. Its
--     payload carries identifiers and a change type only, never content.
--     The outbox relay delivers it like any other event (at least once, in
--     order per aggregate, shared by every API replica);
--   * intelligence.live_changes: what the relay's live subscriber made of
--     those events, one row per event (written through
--     intelligence.record_live_change, which also wakes every API replica
--     with NOTIFY thyron_live and prunes rows older than a day). The
--     streaming endpoint reads it in the reader's own context, so row-level
--     security limits it to the reader's tenant and workspace, and then
--     checks each object against the table it lives in, as the list
--     endpoints do; the reader refetches through the normal endpoint;
--   * intelligence.search_documents: one full-text document per alert,
--     observation, incident, case, content item and source, kept by
--     triggers. Each is built with the text search configuration of the
--     record's own language or, without one, the national environment's
--     language (intelligence.ts_config_for; `simple`, which has no stemming
--     and no stop words, when PostgreSQL has no configuration for it). No
--     language is assumed. Every document also carries its words unstemmed,
--     so a query matches across languages. Observations holding personal
--     data are never indexed (minimisation: they are read only through the
--     audited drill-down). Search results are checked against the source
--     table under forced row-level security (need-to-know for cases);
--   * indexes for the date filters (`from`, `to`) of the list endpoints.
SET ROLE thyron_owner;

-- ---------------------------------------------------------------- live changes
CREATE TABLE intelligence.live_changes (
    seq          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    tenant_id    uuid NOT NULL,
    workspace_id uuid NOT NULL,
    event_id     uuid NOT NULL UNIQUE,
    kind         text NOT NULL CHECK (kind IN ('alert', 'observation', 'incident', 'case')),
    change       text NOT NULL CHECK (change IN ('created', 'updated', 'action_logged')),
    object_id    uuid NOT NULL,
    created_at   timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (workspace_id, tenant_id) REFERENCES organisation.workspaces(id, tenant_id)
);
CREATE INDEX live_changes_recent ON intelligence.live_changes (tenant_id, seq);

-- Announces a change of a live record as an outbox event of its tenant. Only
-- changes made in a tenant's context are announced (the worker's cross-tenant
-- retention round changes nothing anyone watches).
CREATE OR REPLACE FUNCTION intelligence.announce_live_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE kind text; obj uuid; chg text;
BEGIN
  IF security.current_tenant_id() IS NULL OR NEW.tenant_id IS DISTINCT FROM security.current_tenant_id() THEN
    RETURN NULL;
  END IF;
  chg := CASE WHEN TG_OP = 'INSERT' THEN 'created' ELSE 'updated' END;
  CASE TG_TABLE_NAME
    WHEN 'alerts' THEN kind := 'alert'; obj := NEW.id;
    WHEN 'observations' THEN kind := 'observation'; obj := NEW.id;
    WHEN 'incidents' THEN kind := 'incident'; obj := NEW.id;
    WHEN 'incident_actions' THEN kind := 'incident'; obj := NEW.incident_id; chg := 'action_logged';
    WHEN 'cases' THEN kind := 'case'; obj := NEW.id;
    ELSE RETURN NULL;
  END CASE;
  INSERT INTO events.outbox (tenant_id, workspace_id, event_type, aggregate_type, aggregate_id, actor_type, actor_id, payload)
  VALUES (NEW.tenant_id, NEW.workspace_id, 'intelligence.live.changed', kind, obj, 'system', NULL,
          jsonb_build_object('kind', kind, 'change', chg, 'object_id', obj));
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION intelligence.announce_live_change() FROM PUBLIC;
CREATE TRIGGER alerts_live AFTER INSERT OR UPDATE ON intelligence.alerts FOR EACH ROW EXECUTE FUNCTION intelligence.announce_live_change();
CREATE TRIGGER observations_live AFTER INSERT ON intelligence.observations FOR EACH ROW EXECUTE FUNCTION intelligence.announce_live_change();
CREATE TRIGGER incidents_live AFTER INSERT OR UPDATE ON intelligence.incidents FOR EACH ROW EXECUTE FUNCTION intelligence.announce_live_change();
CREATE TRIGGER incident_actions_live AFTER INSERT ON intelligence.incident_actions FOR EACH ROW EXECUTE FUNCTION intelligence.announce_live_change();
CREATE TRIGGER cases_live AFTER INSERT OR UPDATE ON intelligence.cases FOR EACH ROW EXECUTE FUNCTION intelligence.announce_live_change();

-- The relay's live subscriber records one delivered event (idempotent per
-- event), in the event's tenant context, wakes the API replicas and prunes
-- what no reader can still be waiting for.
CREATE OR REPLACE FUNCTION intelligence.record_live_change(p_event uuid, p_workspace uuid, p_kind text, p_change text, p_object uuid) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE tn uuid := security.current_tenant_id(); s bigint;
BEGIN
  IF tn IS NULL THEN
    RAISE EXCEPTION 'a live change is recorded in its tenant''s context' USING ERRCODE = 'insufficient_privilege';
  END IF;
  INSERT INTO intelligence.live_changes (tenant_id, workspace_id, event_id, kind, change, object_id)
  VALUES (tn, p_workspace, p_event, p_kind, p_change, p_object)
  ON CONFLICT (event_id) DO NOTHING RETURNING seq INTO s;
  IF s IS NOT NULL THEN
    PERFORM pg_notify('thyron_live', tn::text);
    IF s % 100 = 0 THEN
      DELETE FROM intelligence.live_changes WHERE tenant_id = tn AND created_at < now() - interval '1 day';
    END IF;
  END IF;
  RETURN s;
END
$$;
REVOKE ALL ON FUNCTION intelligence.record_live_change(uuid, uuid, text, text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION intelligence.record_live_change(uuid, uuid, text, text, uuid) TO thyron_worker;

-- ---------------------------------------------------------------- search
-- The text search configuration for a BCP 47 language tag: the
-- configuration PostgreSQL ships for its primary language, or `simple`
-- (no stemming, no stop words) for any other language and for none.
CREATE OR REPLACE FUNCTION intelligence.ts_config_for(p_language text) RETURNS text
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT COALESCE((SELECT c.cfgname::text FROM pg_catalog.pg_ts_config c WHERE c.cfgname = (
    CASE lower(split_part(COALESCE(p_language, ''), '-', 1))
      WHEN 'ar' THEN 'arabic' WHEN 'hy' THEN 'armenian' WHEN 'eu' THEN 'basque' WHEN 'ca' THEN 'catalan' WHEN 'da' THEN 'danish'
      WHEN 'nl' THEN 'dutch' WHEN 'en' THEN 'english' WHEN 'fi' THEN 'finnish' WHEN 'fr' THEN 'french' WHEN 'de' THEN 'german'
      WHEN 'el' THEN 'greek' WHEN 'hi' THEN 'hindi' WHEN 'hu' THEN 'hungarian' WHEN 'id' THEN 'indonesian' WHEN 'ga' THEN 'irish'
      WHEN 'it' THEN 'italian' WHEN 'lt' THEN 'lithuanian' WHEN 'ne' THEN 'nepali' WHEN 'no' THEN 'norwegian' WHEN 'nb' THEN 'norwegian'
      WHEN 'nn' THEN 'norwegian' WHEN 'pt' THEN 'portuguese' WHEN 'ro' THEN 'romanian' WHEN 'ru' THEN 'russian' WHEN 'sr' THEN 'serbian'
      WHEN 'es' THEN 'spanish' WHEN 'sv' THEN 'swedish' WHEN 'ta' THEN 'tamil' WHEN 'tr' THEN 'turkish' WHEN 'yi' THEN 'yiddish'
      ELSE NULL END)), 'simple')
$$;
GRANT EXECUTE ON FUNCTION intelligence.ts_config_for(text) TO thyron_app, thyron_worker;

-- The language of the current tenant's national environment, or NULL.
CREATE OR REPLACE FUNCTION intelligence.environment_language() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT e.default_language FROM organisation.tenants t JOIN national.environments e ON e.id = t.national_environment_id
   WHERE t.id = security.current_tenant_id()
$$;
REVOKE ALL ON FUNCTION intelligence.environment_language() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION intelligence.environment_language() TO thyron_app, thyron_worker;

-- A document: the title weighted above the body, in the record's language,
-- and every word unstemmed (`simple`) so that a query in another language
-- still finds its exact words.
CREATE OR REPLACE FUNCTION intelligence.search_vector(p_config text, p_title text, p_body text) RETURNS tsvector
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT setweight(to_tsvector(p_config::regconfig, COALESCE(p_title, '')), 'A')
      || setweight(to_tsvector(p_config::regconfig, left(COALESCE(p_body, ''), 100000)), 'B')
      || setweight(to_tsvector('simple', COALESCE(p_title, '') || ' ' || left(COALESCE(p_body, ''), 100000)), 'D')
$$;
GRANT EXECUTE ON FUNCTION intelligence.search_vector(text, text, text) TO thyron_app, thyron_worker;

CREATE TABLE intelligence.search_documents (
    tenant_id    uuid NOT NULL,
    workspace_id uuid NOT NULL,
    kind         text NOT NULL CHECK (kind IN ('alert', 'observation', 'incident', 'case', 'content', 'source')),
    object_id    uuid NOT NULL,
    title        text NOT NULL CHECK (length(title) <= 600),
    language     text,
    config       text NOT NULL,
    document     tsvector NOT NULL,
    occurred_at  timestamptz NOT NULL,
    updated_at   timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (kind, object_id),
    FOREIGN KEY (workspace_id, tenant_id) REFERENCES organisation.workspaces(id, tenant_id)
);
CREATE INDEX search_documents_text ON intelligence.search_documents USING gin (document);
CREATE INDEX search_documents_scope ON intelligence.search_documents (tenant_id, workspace_id, occurred_at DESC);

CREATE OR REPLACE FUNCTION intelligence.put_search_document(p_tenant uuid, p_workspace uuid, p_kind text, p_object uuid, p_title text, p_body text,
    p_language text, p_occurred timestamptz) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE lang text; cfg text; was_tenant text := current_setting('app.tenant_id', true); was_scope text := current_setting('app.scope', true);
BEGIN
  -- The document belongs to the row just written, by whoever may write it: in that row's tenant (also for
  -- the superuser's fixtures and the worker's rounds without a context), restored afterwards.
  PERFORM set_config('app.tenant_id', p_tenant::text, true), set_config('app.scope', 'tenant', true);
  lang := COALESCE(NULLIF(p_language, ''), intelligence.environment_language());
  cfg := intelligence.ts_config_for(lang);
  INSERT INTO intelligence.search_documents AS d (tenant_id, workspace_id, kind, object_id, title, language, config, document, occurred_at)
  VALUES (p_tenant, p_workspace, p_kind, p_object, left(COALESCE(p_title, ''), 600), lang, cfg, intelligence.search_vector(cfg, p_title, p_body), p_occurred)
  ON CONFLICT (kind, object_id) DO UPDATE SET title = EXCLUDED.title, language = EXCLUDED.language, config = EXCLUDED.config,
    document = EXCLUDED.document, updated_at = now();
  PERFORM set_config('app.tenant_id', COALESCE(was_tenant, ''), true), set_config('app.scope', COALESCE(was_scope, ''), true);
END
$$;
REVOKE ALL ON FUNCTION intelligence.put_search_document(uuid, uuid, text, uuid, text, text, text, timestamptz) FROM PUBLIC;

CREATE OR REPLACE FUNCTION intelligence.drop_search_document(p_tenant uuid, p_kind text, p_object uuid) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE was_tenant text := current_setting('app.tenant_id', true); was_scope text := current_setting('app.scope', true);
BEGIN
  PERFORM set_config('app.tenant_id', p_tenant::text, true), set_config('app.scope', 'tenant', true);
  DELETE FROM intelligence.search_documents WHERE kind = p_kind AND object_id = p_object AND tenant_id = p_tenant;
  PERFORM set_config('app.tenant_id', COALESCE(was_tenant, ''), true), set_config('app.scope', COALESCE(was_scope, ''), true);
END
$$;
REVOKE ALL ON FUNCTION intelligence.drop_search_document(uuid, text, uuid) FROM PUBLIC;

-- Keeps the documents in step with their records.
CREATE OR REPLACE FUNCTION intelligence.index_for_search() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM intelligence.drop_search_document(OLD.tenant_id, CASE TG_TABLE_NAME WHEN 'alerts' THEN 'alert' WHEN 'observations' THEN 'observation'
      WHEN 'incidents' THEN 'incident' WHEN 'cases' THEN 'case' WHEN 'sources' THEN 'source' ELSE '' END, OLD.id);
    RETURN NULL;
  END IF;
  CASE TG_TABLE_NAME
    WHEN 'alerts' THEN
      PERFORM intelligence.put_search_document(NEW.tenant_id, NEW.workspace_id, 'alert', NEW.id, NEW.title, NEW.rule_code, NULL, NEW.created_at);
    WHEN 'observations' THEN
      IF NEW.contains_personal_data OR NEW.anonymised_at IS NOT NULL OR NEW.summary IS NULL THEN
        PERFORM intelligence.drop_search_document(NEW.tenant_id, 'observation', NEW.id);
      ELSE
        PERFORM intelligence.put_search_document(NEW.tenant_id, NEW.workspace_id, 'observation', NEW.id, left(NEW.summary, 200), NEW.summary,
                                                 NEW.language, NEW.observed_at);
      END IF;
    WHEN 'incidents' THEN
      PERFORM intelligence.put_search_document(NEW.tenant_id, NEW.workspace_id, 'incident', NEW.id, NEW.incident_number || ' · ' || NEW.title, NULL, NULL,
                                               NEW.declared_at);
    WHEN 'cases' THEN
      PERFORM intelligence.put_search_document(NEW.tenant_id, NEW.workspace_id, 'case', NEW.id, NEW.case_number || ' · ' || NEW.title, NULL, NULL, NEW.opened_at);
    WHEN 'sources' THEN
      PERFORM intelligence.put_search_document(NEW.tenant_id, NEW.workspace_id, 'source', NEW.id, NEW.name, NEW.source_type, NULL, NEW.created_at);
    WHEN 'versions' THEN
      PERFORM intelligence.put_search_document(NEW.tenant_id, NEW.workspace_id, 'content', NEW.asset_id, COALESCE(NEW.title, ''), NEW.body, NEW.language,
                                               NEW.created_at);
    ELSE NULL;
  END CASE;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION intelligence.index_for_search() FROM PUBLIC;
CREATE TRIGGER alerts_search AFTER INSERT OR DELETE ON intelligence.alerts FOR EACH ROW EXECUTE FUNCTION intelligence.index_for_search();
CREATE TRIGGER observations_search AFTER INSERT OR UPDATE OR DELETE ON intelligence.observations FOR EACH ROW EXECUTE FUNCTION intelligence.index_for_search();
CREATE TRIGGER incidents_search AFTER INSERT OR UPDATE OF title ON intelligence.incidents FOR EACH ROW EXECUTE FUNCTION intelligence.index_for_search();
CREATE TRIGGER cases_search AFTER INSERT OR UPDATE OF title ON intelligence.cases FOR EACH ROW EXECUTE FUNCTION intelligence.index_for_search();
CREATE TRIGGER sources_search AFTER INSERT OR UPDATE OF name ON intelligence.sources FOR EACH ROW EXECUTE FUNCTION intelligence.index_for_search();
CREATE TRIGGER versions_search AFTER INSERT ON content.versions FOR EACH ROW EXECUTE FUNCTION intelligence.index_for_search();

-- What already exists is indexed once, in each record's tenant.
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT DISTINCT tenant_id FROM (SELECT tenant_id FROM intelligence.alerts UNION SELECT tenant_id FROM intelligence.observations
             UNION SELECT tenant_id FROM intelligence.incidents UNION SELECT tenant_id FROM intelligence.cases UNION SELECT tenant_id FROM intelligence.sources
             UNION SELECT tenant_id FROM content.versions) x LOOP
    PERFORM set_config('app.tenant_id', r.tenant_id::text, true), set_config('app.scope', 'tenant', true);
    PERFORM intelligence.put_search_document(a.tenant_id, a.workspace_id, 'alert', a.id, a.title, a.rule_code, NULL, a.created_at)
       FROM intelligence.alerts a WHERE a.tenant_id = r.tenant_id;
    PERFORM intelligence.put_search_document(o.tenant_id, o.workspace_id, 'observation', o.id, left(o.summary, 200), o.summary, o.language, o.observed_at)
       FROM intelligence.observations o WHERE o.tenant_id = r.tenant_id AND NOT o.contains_personal_data AND o.anonymised_at IS NULL AND o.summary IS NOT NULL;
    PERFORM intelligence.put_search_document(i.tenant_id, i.workspace_id, 'incident', i.id, i.incident_number || ' · ' || i.title, NULL, NULL, i.declared_at)
       FROM intelligence.incidents i WHERE i.tenant_id = r.tenant_id;
    PERFORM intelligence.put_search_document(s.tenant_id, s.workspace_id, 'source', s.id, s.name, s.source_type, NULL, s.created_at)
       FROM intelligence.sources s WHERE s.tenant_id = r.tenant_id;
    PERFORM intelligence.put_search_document(v.tenant_id, v.workspace_id, 'content', v.asset_id, COALESCE(v.title, ''), v.body, v.language, v.created_at)
       FROM (SELECT DISTINCT ON (asset_id) * FROM content.versions WHERE tenant_id = r.tenant_id ORDER BY asset_id, version_number DESC) v;
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true), set_config('app.scope', '', true);
END
$$;

-- ---------------------------------------------------------------- isolation and privileges
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['live_changes', 'search_documents'] LOOP
    EXECUTE format('ALTER TABLE intelligence.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE intelligence.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON intelligence.%I TO thyron_app, thyron_worker, thyron_owner
      USING (tenant_id = security.current_tenant_id() AND (security.tenant_scope() OR workspace_id = security.current_workspace_id()))
      WITH CHECK (tenant_id = security.current_tenant_id() AND (security.tenant_scope() OR workspace_id = security.current_workspace_id()))', t);
    EXECUTE format('REVOKE ALL ON intelligence.%I FROM PUBLIC, thyron_app, thyron_worker', t);
    EXECUTE format('GRANT SELECT ON intelligence.%I TO thyron_app, thyron_worker', t);
  END LOOP;
END
$$;
-- The retention round deletes observations outside any tenant context: their documents go with them.
CREATE POLICY maintenance ON intelligence.search_documents FOR ALL TO thyron_owner
  USING (security.worker_session() AND current_setting('thyron.intel_maintenance', true) = 'on') WITH CHECK (security.worker_session());

-- ---------------------------------------------------------------- date filters
CREATE INDEX alerts_workspace_created ON intelligence.alerts (workspace_id, created_at);
CREATE INDEX observations_workspace_observed ON intelligence.observations (workspace_id, observed_at);
CREATE INDEX incidents_workspace_declared ON intelligence.incidents (workspace_id, declared_at);
CREATE INDEX cases_workspace_opened ON intelligence.cases (workspace_id, opened_at);

RESET ROLE;

-- Derived data, rebuilt from the records themselves: not exported (the records are).
ALTER TABLE compliance.export_exclusions DISABLE TRIGGER USER;
INSERT INTO compliance.export_exclusions (table_name, column_name, reason) VALUES
  ('intelligence.live_changes', NULL, 'Identifiers of recent changes for open screens, pruned after a day; the records are exported themselves'),
  ('intelligence.search_documents', NULL, 'The full-text index of records that are exported themselves');
ALTER TABLE compliance.export_exclusions ENABLE TRIGGER USER;
