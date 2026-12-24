-- THYRON database migration 0043: enrichment of observations (milestone M21
-- workstream A, D-43; review items 127-132; specification 19 §3.2).
--
-- Every new observation is queued for the enrichment worker
-- (intelligence.enrichment_queue). The worker reads it in its tenant's
-- context and records, each in a table of its own:
--   * entities (people, organisations, places) found in it, through the AI
--     provider chain where the deployment has one in a region the country
--     allows, or by deterministic rules otherwise. A person is always
--     flagged as personal data and kept as a name only; people are visible
--     only to the roles that may read personal data (analysts and case
--     investigators, through the audited drill-down). Places name their
--     country (ISO 3166-1) and, where it matches, a jurisdiction of the
--     national environment, so that the map can show observations by place;
--   * a fingerprint (64-bit SimHash of its words) for near-duplicate
--     detection, which is always allowed, and the words that explain it;
--   * its narrative cluster: observations grouped into stories, each
--     explained by the terms and sources they share and reviewed by
--     analysts, who confirm, rename, merge, split or reject a cluster, every
--     change kept in intelligence.cluster_changes and the audit chain;
--   * coordination signals: several sources publishing the same narrative
--     together. OFF by default: recorded only while the tenant has switched
--     it on and the approved intelligence-law profile in force in its
--     country says `{"capabilities": {"coordinated_activity_detection":
--     "permitted"}}` (owner decision open, D-43). Never about private
--     individuals: never from personal data or person-level collection;
--   * machine translations, asked for by people. OFF by default: allowed
--     where the national environment's configuration says
--     `{"intelligence": {"machine_translation": "enabled"}}`, or where the
--     tenant switched it on and the environment does not say `prohibited`
--     (the translation provider is an open owner decision, D-43). The
--     original is kept; a translation is always marked as machine-made;
--   * watchlist hits: watchlists of topics, terms and official accounts. A
--     private individual is added only by a case investigator under an
--     active legal authorisation of the workspace that permits collection
--     on individuals, and matches only that authorisation's own collection.
-- Sources get a credibility score over time with its reasons, computed by
-- the worker, and an analyst's override recorded with a reason.
-- Everything derived from an observation follows its retention: deleted with
-- it, and removed when it is anonymised.
SET ROLE thyron_owner;

-- ---------------------------------------------------------------- feature switches
CREATE TABLE intelligence.feature_settings (
    id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    tenant_id  uuid NOT NULL REFERENCES organisation.tenants(id),
    feature    text NOT NULL CHECK (feature IN ('coordinated_activity', 'machine_translation')),
    enabled    boolean NOT NULL,
    reason     text NOT NULL CHECK (length(reason) BETWEEN 5 AND 1000),
    changed_by uuid NOT NULL REFERENCES identity.users(id),
    changed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX feature_settings_current ON intelligence.feature_settings (tenant_id, feature, id DESC);
CREATE TRIGGER feature_settings_append_only BEFORE UPDATE OR DELETE ON intelligence.feature_settings
  FOR EACH ROW EXECUTE FUNCTION security.forbid_change();

-- Whether the approved intelligence-law profile in force in the current
-- tenant's country permits a capability (rules.capabilities.<name> = "permitted").
CREATE OR REPLACE FUNCTION intelligence.country_permits(p_capability text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  -- Each national jurisdiction's latest approved version in force decides; one that permits it is enough.
  SELECT EXISTS (
    SELECT 1 FROM organisation.tenants t
      JOIN national.jurisdictions j ON j.environment_id = t.national_environment_id AND j.level = 'national'
      JOIN LATERAL (SELECT p.rules FROM national.jurisdiction_profiles p
                     WHERE p.jurisdiction_id = j.id AND p.profile_type = 'intelligence_law' AND p.review_status = 'approved'
                       AND p.effective_from <= current_date AND (p.effective_until IS NULL OR p.effective_until >= current_date)
                     ORDER BY p.version DESC LIMIT 1) cur ON true
     WHERE t.id = security.current_tenant_id() AND cur.rules -> 'capabilities' ->> p_capability = 'permitted')
$$;
REVOKE ALL ON FUNCTION intelligence.country_permits(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION intelligence.country_permits(text) TO thyron_app, thyron_worker;

-- A feature's state for the current tenant: whether it is on, and why.
CREATE OR REPLACE FUNCTION intelligence.feature_state(p_feature text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE tn uuid := security.current_tenant_id(); cur record; env text; permitted boolean; on_ boolean;
BEGIN
  IF tn IS NULL OR p_feature NOT IN ('coordinated_activity', 'machine_translation') THEN RETURN NULL; END IF;
  SELECT f.enabled, f.reason, f.changed_by, f.changed_at INTO cur FROM intelligence.feature_settings f
   WHERE f.tenant_id = tn AND f.feature = p_feature ORDER BY f.id DESC LIMIT 1;
  IF p_feature = 'coordinated_activity' THEN
    permitted := intelligence.country_permits('coordinated_activity_detection');
    on_ := permitted AND COALESCE(cur.enabled, false);
    RETURN jsonb_build_object('feature', p_feature, 'enabled', on_, 'tenant_enabled', COALESCE(cur.enabled, false), 'country_permits', permitted,
      'environment', NULL, 'changed_by', cur.changed_by, 'changed_at', cur.changed_at, 'reason', cur.reason);
  END IF;
  SELECT e.configuration -> 'intelligence' ->> 'machine_translation' INTO env
    FROM organisation.tenants t JOIN national.environments e ON e.id = t.national_environment_id WHERE t.id = tn;
  env := CASE WHEN env IN ('enabled', 'prohibited') THEN env ELSE NULL END;
  on_ := env = 'enabled' OR (COALESCE(cur.enabled, false) AND env IS DISTINCT FROM 'prohibited');
  RETURN jsonb_build_object('feature', p_feature, 'enabled', COALESCE(on_, false), 'tenant_enabled', COALESCE(cur.enabled, false), 'country_permits', NULL,
    'environment', env, 'changed_by', cur.changed_by, 'changed_at', cur.changed_at, 'reason', cur.reason);
END
$$;
REVOKE ALL ON FUNCTION intelligence.feature_state(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION intelligence.feature_state(text) TO thyron_app, thyron_worker;

CREATE OR REPLACE FUNCTION intelligence.feature_enabled(p_feature text) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT COALESCE((intelligence.feature_state(p_feature) ->> 'enabled')::boolean, false)
$$;
GRANT EXECUTE ON FUNCTION intelligence.feature_enabled(text) TO thyron_app, thyron_worker;

-- A tenant owner switches a feature on or off, with a reason. Coordinated-
-- activity detection is switched on only where the country's rules permit it.
CREATE OR REPLACE FUNCTION intelligence.set_feature(p_feature text, p_enabled boolean, p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE tn uuid := security.current_tenant_id(); actor uuid := security.current_actor_id();
BEGIN
  IF tn IS NULL OR actor IS NULL OR NOT identity.actor_is_tenant_owner(tn) THEN
    RAISE EXCEPTION 'only a tenant owner switches an intelligence feature' USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.not_permitted';
  END IF;
  IF p_feature NOT IN ('coordinated_activity', 'machine_translation') THEN
    RAISE EXCEPTION 'unknown feature' USING ERRCODE = 'check_violation', HINT = 'intelligence.feature_unknown';
  END IF;
  IF p_reason IS NULL OR length(btrim(p_reason)) NOT BETWEEN 5 AND 1000 THEN
    RAISE EXCEPTION 'a reason of 5 to 1000 characters is required' USING ERRCODE = 'check_violation', HINT = 'intelligence.reason_required';
  END IF;
  IF p_enabled AND p_feature = 'coordinated_activity' AND NOT intelligence.country_permits('coordinated_activity_detection') THEN
    RAISE EXCEPTION 'the country''s legal pack does not permit coordinated-activity detection' USING ERRCODE = 'insufficient_privilege',
      HINT = 'intelligence.not_permitted_in_country';
  END IF;
  IF p_enabled AND p_feature = 'machine_translation' AND (intelligence.feature_state(p_feature) ->> 'environment') = 'prohibited' THEN
    RAISE EXCEPTION 'the national environment does not allow machine translation' USING ERRCODE = 'insufficient_privilege',
      HINT = 'intelligence.not_permitted_in_country';
  END IF;
  INSERT INTO intelligence.feature_settings (tenant_id, feature, enabled, reason, changed_by) VALUES (tn, p_feature, p_enabled, btrim(p_reason), actor);
  RETURN intelligence.feature_state(p_feature);
END
$$;
REVOKE ALL ON FUNCTION intelligence.set_feature(text, boolean, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION intelligence.set_feature(text, boolean, text) TO thyron_app;

-- ---------------------------------------------------------------- the queue
CREATE TABLE intelligence.enrichment_queue (
    observation_id  uuid PRIMARY KEY,
    tenant_id       uuid NOT NULL,
    workspace_id    uuid NOT NULL,
    enqueued_at     timestamptz NOT NULL DEFAULT now(),
    attempts        integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 100),
    next_attempt_at timestamptz NOT NULL DEFAULT now(),
    last_error      text CHECK (last_error IS NULL OR length(last_error) <= 500),
    done_at         timestamptz,
    FOREIGN KEY (observation_id, tenant_id) REFERENCES intelligence.observations(id, tenant_id) ON DELETE CASCADE,
    FOREIGN KEY (workspace_id, tenant_id) REFERENCES organisation.workspaces(id, tenant_id)
);
CREATE INDEX enrichment_queue_due ON intelligence.enrichment_queue (next_attempt_at) WHERE done_at IS NULL;

-- Runs fn's statements in a row's tenant (whoever wrote the row may write what derives from it), then restores the context.
CREATE OR REPLACE FUNCTION intelligence.enqueue_enrichment() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE was_tenant text := current_setting('app.tenant_id', true); was_scope text := current_setting('app.scope', true);
BEGIN
  PERFORM set_config('app.tenant_id', NEW.tenant_id::text, true), set_config('app.scope', 'tenant', true);
  INSERT INTO intelligence.enrichment_queue (observation_id, tenant_id, workspace_id) VALUES (NEW.id, NEW.tenant_id, NEW.workspace_id)
  ON CONFLICT DO NOTHING;
  PERFORM set_config('app.tenant_id', COALESCE(was_tenant, ''), true), set_config('app.scope', COALESCE(was_scope, ''), true);
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION intelligence.enqueue_enrichment() FROM PUBLIC;
CREATE TRIGGER observations_enrichment AFTER INSERT ON intelligence.observations FOR EACH ROW EXECUTE FUNCTION intelligence.enqueue_enrichment();

-- The worker claims due items across tenants (a lease of ten minutes; at most 5 attempts).
CREATE POLICY enrichment_claim ON intelligence.enrichment_queue FOR ALL TO thyron_owner
  USING (security.worker_session() AND current_setting('thyron.enrichment_claim', true) = 'on')
  WITH CHECK (security.worker_session() AND current_setting('thyron.enrichment_claim', true) = 'on');
CREATE OR REPLACE FUNCTION intelligence.claim_enrichment(p_limit integer)
RETURNS TABLE (observation_id uuid, tenant_id uuid, workspace_id uuid, attempts integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NOT security.worker_session() THEN
    RAISE EXCEPTION 'enrichment is claimed by the worker, outside any tenant context' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM set_config('thyron.enrichment_claim', 'on', true);
  RETURN QUERY
  WITH due AS (
    SELECT q.observation_id FROM intelligence.enrichment_queue q
     WHERE q.done_at IS NULL AND q.next_attempt_at <= now() AND q.attempts < 5
     ORDER BY q.next_attempt_at LIMIT GREATEST(1, LEAST(p_limit, 200)) FOR UPDATE SKIP LOCKED)
  UPDATE intelligence.enrichment_queue q SET attempts = q.attempts + 1, next_attempt_at = now() + interval '10 minutes'
    FROM due WHERE q.observation_id = due.observation_id
  RETURNING q.observation_id, q.tenant_id, q.workspace_id, q.attempts;
  PERFORM set_config('thyron.enrichment_claim', '', true);
END
$$;
REVOKE ALL ON FUNCTION intelligence.claim_enrichment(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION intelligence.claim_enrichment(integer) TO thyron_worker;

-- Items given up on (5 attempts) and the oldest item waiting: for THY-MON-51.
CREATE OR REPLACE FUNCTION intelligence.enrichment_health(OUT pending bigint, OUT failed bigint, OUT oldest_pending_seconds double precision)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NOT security.worker_session() THEN
    RAISE EXCEPTION 'the queue''s health is read by the worker' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM set_config('thyron.enrichment_claim', 'on', true);
  SELECT count(*) FILTER (WHERE q.attempts < 5), count(*) FILTER (WHERE q.attempts >= 5),
         COALESCE(EXTRACT(EPOCH FROM now() - min(q.enqueued_at) FILTER (WHERE q.attempts < 5)), 0)
    INTO pending, failed, oldest_pending_seconds FROM intelligence.enrichment_queue q WHERE q.done_at IS NULL;
  PERFORM set_config('thyron.enrichment_claim', '', true);
END
$$;
REVOKE ALL ON FUNCTION intelligence.enrichment_health() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION intelligence.enrichment_health() TO thyron_worker;

-- ---------------------------------------------------------------- entities
CREATE TABLE intelligence.observation_entities (
    id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id         uuid NOT NULL,
    workspace_id      uuid NOT NULL,
    observation_id    uuid NOT NULL,
    entity_type       text NOT NULL CHECK (entity_type IN ('person', 'organisation', 'place')),
    value             text NOT NULL CHECK (length(value) BETWEEN 1 AND 200 AND value = btrim(value)),
    country_code      char(2) CHECK (country_code ~ '^[A-Z]{2}$'),
    jurisdiction_code text CHECK (jurisdiction_code IS NULL OR length(jurisdiction_code) BETWEEN 1 AND 32),
    personal_data     boolean NOT NULL,
    method            text NOT NULL CHECK (method IN ('ai', 'rules')),
    created_at        timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT entities_person_is_personal CHECK (entity_type <> 'person' OR personal_data),
    CONSTRAINT entities_place_only_located CHECK (entity_type = 'place' OR (country_code IS NULL AND jurisdiction_code IS NULL)),
    UNIQUE (observation_id, entity_type, value),
    FOREIGN KEY (observation_id, tenant_id) REFERENCES intelligence.observations(id, tenant_id) ON DELETE CASCADE,
    FOREIGN KEY (workspace_id, tenant_id) REFERENCES organisation.workspaces(id, tenant_id)
);
CREATE INDEX observation_entities_places ON intelligence.observation_entities (workspace_id, country_code) WHERE entity_type = 'place';

-- The gazetteer for places: the countries THYRON knows and the current
-- tenant's national jurisdictions, matched as whole words in the text.
CREATE OR REPLACE FUNCTION intelligence.place_gazetteer() RETURNS TABLE (name text, country_code text, jurisdiction_code text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT c.name, c.iso_code::text, NULL::text FROM global.countries c WHERE c.status <> 'withdrawn'
  UNION ALL
  SELECT j.name, (SELECT gc.iso_code::text FROM national.environments e JOIN global.countries gc ON gc.id = e.country_id WHERE e.id = j.environment_id),
         j.code
    FROM organisation.tenants t JOIN national.jurisdictions j ON j.environment_id = t.national_environment_id
   WHERE t.id = security.current_tenant_id() AND j.level <> 'supranational'
$$;
REVOKE ALL ON FUNCTION intelligence.place_gazetteer() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION intelligence.place_gazetteer() TO thyron_worker, thyron_app;

-- ---------------------------------------------------------------- fingerprints and clusters
CREATE TABLE intelligence.observation_fingerprints (
    observation_id uuid PRIMARY KEY,
    tenant_id      uuid NOT NULL,
    workspace_id   uuid NOT NULL,
    source_id      uuid NOT NULL,
    observed_at    timestamptz NOT NULL,
    simhash        bigint NOT NULL,
    -- The observation's most telling words, for the clusters' explanations; none for personal data.
    terms          text[] NOT NULL DEFAULT '{}' CHECK (cardinality(terms) <= 40),
    duplicate_of   uuid,
    distance       smallint CHECK (distance BETWEEN 0 AND 64),
    created_at     timestamptz NOT NULL DEFAULT now(),
    CHECK ((duplicate_of IS NULL) = (distance IS NULL)),
    FOREIGN KEY (observation_id, tenant_id) REFERENCES intelligence.observations(id, tenant_id) ON DELETE CASCADE,
    FOREIGN KEY (workspace_id, tenant_id) REFERENCES organisation.workspaces(id, tenant_id)
);
CREATE INDEX observation_fingerprints_recent ON intelligence.observation_fingerprints (workspace_id, observed_at DESC);
CREATE INDEX observation_fingerprints_duplicates ON intelligence.observation_fingerprints (duplicate_of) WHERE duplicate_of IS NOT NULL;

CREATE TABLE intelligence.narrative_clusters (
    id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id         uuid NOT NULL,
    workspace_id      uuid NOT NULL,
    label             text NOT NULL CHECK (length(label) BETWEEN 1 AND 200),
    status            text NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed', 'confirmed', 'rejected', 'merged')),
    shared_terms      text[] NOT NULL DEFAULT '{}' CHECK (cardinality(shared_terms) <= 20),
    observation_count integer NOT NULL DEFAULT 0 CHECK (observation_count >= 0),
    source_count      integer NOT NULL DEFAULT 0 CHECK (source_count >= 0),
    first_seen        timestamptz NOT NULL,
    last_seen         timestamptz NOT NULL,
    merged_into       uuid,
    created_by        text NOT NULL DEFAULT 'worker' CHECK (created_by IN ('worker', 'analyst')),
    reviewed_by       uuid REFERENCES identity.users(id),
    reviewed_at       timestamptz,
    created_at        timestamptz NOT NULL DEFAULT now(),
    updated_at        timestamptz NOT NULL DEFAULT now(),
    UNIQUE (id, tenant_id),
    CHECK ((status = 'merged') = (merged_into IS NOT NULL)),
    FOREIGN KEY (merged_into, tenant_id) REFERENCES intelligence.narrative_clusters(id, tenant_id),
    FOREIGN KEY (workspace_id, tenant_id) REFERENCES organisation.workspaces(id, tenant_id)
);
CREATE INDEX narrative_clusters_board ON intelligence.narrative_clusters (workspace_id, status, last_seen DESC);

CREATE TABLE intelligence.cluster_members (
    observation_id uuid PRIMARY KEY,
    tenant_id      uuid NOT NULL,
    workspace_id   uuid NOT NULL,
    cluster_id     uuid NOT NULL,
    similarity     numeric(4,3) NOT NULL CHECK (similarity BETWEEN 0 AND 1),
    added_by       text NOT NULL DEFAULT 'worker' CHECK (added_by IN ('worker', 'analyst')),
    created_at     timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (observation_id, tenant_id) REFERENCES intelligence.observations(id, tenant_id) ON DELETE CASCADE,
    FOREIGN KEY (cluster_id, tenant_id) REFERENCES intelligence.narrative_clusters(id, tenant_id),
    FOREIGN KEY (workspace_id, tenant_id) REFERENCES organisation.workspaces(id, tenant_id)
);
CREATE INDEX cluster_members_cluster ON intelligence.cluster_members (cluster_id);

CREATE TABLE intelligence.cluster_changes (
    id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    tenant_id    uuid NOT NULL,
    workspace_id uuid NOT NULL,
    cluster_id   uuid NOT NULL,
    change       text NOT NULL CHECK (change IN ('created', 'observation_added', 'confirmed', 'renamed', 'merged', 'split', 'rejected')),
    detail       jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(detail) = 'object' AND pg_column_size(detail) <= 8192),
    reason       text CHECK (reason IS NULL OR length(reason) BETWEEN 5 AND 2000),
    actor_id     uuid REFERENCES identity.users(id),
    created_at   timestamptz NOT NULL DEFAULT now(),
    CHECK (actor_id IS NOT NULL OR change IN ('created', 'observation_added')),
    FOREIGN KEY (cluster_id, tenant_id) REFERENCES intelligence.narrative_clusters(id, tenant_id),
    FOREIGN KEY (workspace_id, tenant_id) REFERENCES organisation.workspaces(id, tenant_id)
);
CREATE INDEX cluster_changes_cluster ON intelligence.cluster_changes (cluster_id, id);
CREATE TRIGGER cluster_changes_append_only BEFORE UPDATE OR DELETE ON intelligence.cluster_changes
  FOR EACH ROW EXECUTE FUNCTION security.forbid_change();

-- People's changes to clusters: by the workspace's analysts and case investigators, recorded as themselves.
CREATE OR REPLACE FUNCTION intelligence.check_cluster_review() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE actor uuid := security.current_actor_id();
BEGIN
  IF TG_OP = 'DELETE' THEN
    -- Members go with their observation (retention, anonymisation); people never delete.
    IF current_user = 'thyron_app' OR TG_TABLE_NAME <> 'cluster_members' THEN
      RAISE EXCEPTION 'narrative records are never deleted' USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.immutable';
    END IF;
    RETURN OLD;
  END IF;
  IF current_user = 'thyron_app' THEN
    IF actor IS NULL OR NOT identity.actor_holds_role(NEW.tenant_id, NEW.workspace_id, ARRAY['analyst', 'case_investigator']) THEN
      RAISE EXCEPTION 'only the workspace''s analysts and case investigators review narratives' USING ERRCODE = 'insufficient_privilege',
        HINT = 'intelligence.not_permitted';
    END IF;
    IF TG_TABLE_NAME = 'narrative_clusters' THEN
      IF TG_OP = 'UPDATE' AND OLD.status = 'merged' THEN
        RAISE EXCEPTION 'a merged cluster is final' USING ERRCODE = 'check_violation', HINT = 'intelligence.invalid_transition';
      END IF;
      IF TG_OP = 'INSERT' THEN NEW.created_by := 'analyst'; END IF;
      NEW.reviewed_by := actor; NEW.reviewed_at := now(); NEW.updated_at := now();
    ELSIF TG_TABLE_NAME = 'cluster_members' THEN
      IF TG_OP = 'INSERT' THEN
        RAISE EXCEPTION 'the worker places observations in clusters; people move them' USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.not_permitted';
      END IF;
      IF NEW.observation_id <> OLD.observation_id OR NEW.tenant_id <> OLD.tenant_id OR NEW.workspace_id <> OLD.workspace_id THEN
        RAISE EXCEPTION 'only the cluster of a member changes' USING ERRCODE = 'check_violation', HINT = 'intelligence.immutable';
      END IF;
      IF NOT EXISTS (SELECT 1 FROM intelligence.narrative_clusters c WHERE c.id = NEW.cluster_id AND c.workspace_id = NEW.workspace_id AND c.status <> 'merged') THEN
        RAISE EXCEPTION 'an observation moves to an open cluster of its workspace' USING ERRCODE = 'check_violation', HINT = 'intelligence.cluster_invalid';
      END IF;
      NEW.added_by := 'analyst';
    ELSIF TG_TABLE_NAME = 'cluster_changes' THEN
      NEW.actor_id := actor;
    END IF;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER narrative_clusters_review BEFORE INSERT OR UPDATE OR DELETE ON intelligence.narrative_clusters
  FOR EACH ROW EXECUTE FUNCTION intelligence.check_cluster_review();
CREATE TRIGGER cluster_members_review BEFORE INSERT OR UPDATE OR DELETE ON intelligence.cluster_members
  FOR EACH ROW EXECUTE FUNCTION intelligence.check_cluster_review();
CREATE TRIGGER cluster_changes_review BEFORE INSERT ON intelligence.cluster_changes
  FOR EACH ROW EXECUTE FUNCTION intelligence.check_cluster_review();

-- Recounts a cluster from its members (after the worker or a person moved some).
CREATE OR REPLACE FUNCTION intelligence.recount_cluster(p_cluster uuid) RETURNS void
LANGUAGE sql SET search_path = pg_catalog, pg_temp AS $$
  UPDATE intelligence.narrative_clusters c SET
    observation_count = x.n, source_count = x.s, first_seen = COALESCE(x.f, c.first_seen), last_seen = COALESCE(x.l, c.last_seen), updated_at = now()
  FROM (SELECT count(*)::int AS n, count(DISTINCT f.source_id)::int AS s, min(f.observed_at) AS f, max(f.observed_at) AS l
          FROM intelligence.cluster_members m JOIN intelligence.observation_fingerprints f ON f.observation_id = m.observation_id
         WHERE m.cluster_id = p_cluster) x
  WHERE c.id = p_cluster
$$;
GRANT EXECUTE ON FUNCTION intelligence.recount_cluster(uuid) TO thyron_app, thyron_worker;

-- ---------------------------------------------------------------- coordination signals (off by default)
CREATE TABLE intelligence.coordination_signals (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL,
    workspace_id    uuid NOT NULL,
    cluster_id      uuid,
    signal_type     text NOT NULL CHECK (signal_type IN ('same_text', 'same_narrative')),
    source_ids      uuid[] NOT NULL CHECK (cardinality(source_ids) BETWEEN 2 AND 200),
    observation_ids uuid[] NOT NULL CHECK (cardinality(observation_ids) BETWEEN 2 AND 1000),
    window_start    timestamptz NOT NULL,
    window_end      timestamptz NOT NULL,
    explanation     jsonb NOT NULL CHECK (jsonb_typeof(explanation) = 'object' AND pg_column_size(explanation) <= 8192),
    status          text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'reviewed', 'dismissed')),
    review_note     text CHECK (review_note IS NULL OR length(review_note) BETWEEN 5 AND 2000),
    reviewed_by     uuid REFERENCES identity.users(id),
    reviewed_at     timestamptz,
    created_at      timestamptz NOT NULL DEFAULT now(),
    CHECK (window_end >= window_start),
    FOREIGN KEY (cluster_id, tenant_id) REFERENCES intelligence.narrative_clusters(id, tenant_id),
    FOREIGN KEY (workspace_id, tenant_id) REFERENCES organisation.workspaces(id, tenant_id)
);
CREATE INDEX coordination_signals_board ON intelligence.coordination_signals (workspace_id, status, created_at DESC);

CREATE OR REPLACE FUNCTION intelligence.check_coordination_signal() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE actor uuid := security.current_actor_id();
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'signals are dismissed, never deleted' USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.immutable';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NOT intelligence.feature_enabled('coordinated_activity') THEN
      RAISE EXCEPTION 'coordinated-activity detection is not switched on for this customer in its country' USING ERRCODE = 'insufficient_privilege',
        HINT = 'intelligence.feature_off';
    END IF;
    -- About narratives and sources acting together, never about private individuals.
    IF EXISTS (SELECT 1 FROM intelligence.observations o LEFT JOIN intelligence.collection_tasks t ON t.id = o.collection_task_id
                WHERE o.id = ANY (NEW.observation_ids) AND (o.contains_personal_data OR COALESCE(t.targets_individuals, false)))
       OR (SELECT count(*) FROM intelligence.observations o WHERE o.id = ANY (NEW.observation_ids) AND o.workspace_id = NEW.workspace_id)
          <> cardinality(NEW.observation_ids) THEN
      RAISE EXCEPTION 'a coordination signal is built only from topic-level observations of its workspace without personal data'
        USING ERRCODE = 'check_violation', HINT = 'intelligence.signal_invalid';
    END IF;
    NEW.status := 'open'; NEW.reviewed_by := NULL; NEW.reviewed_at := NULL; NEW.review_note := NULL;
    RETURN NEW;
  END IF;
  IF (NEW.tenant_id, NEW.workspace_id, NEW.cluster_id, NEW.signal_type, NEW.source_ids, NEW.observation_ids, NEW.window_start, NEW.window_end, NEW.explanation,
      NEW.created_at) IS DISTINCT FROM (OLD.tenant_id, OLD.workspace_id, OLD.cluster_id, OLD.signal_type, OLD.source_ids, OLD.observation_ids,
      OLD.window_start, OLD.window_end, OLD.explanation, OLD.created_at) THEN
    RAISE EXCEPTION 'a signal never changes; only its review does' USING ERRCODE = 'check_violation', HINT = 'intelligence.immutable';
  END IF;
  IF current_user = 'thyron_app' AND (actor IS NULL OR NOT identity.actor_holds_role(NEW.tenant_id, NEW.workspace_id, ARRAY['analyst'])) THEN
    RAISE EXCEPTION 'only the workspace''s analysts review signals' USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.not_permitted';
  END IF;
  IF OLD.status <> 'open' OR NEW.status = 'open' THEN
    RAISE EXCEPTION 'an open signal is reviewed or dismissed, once' USING ERRCODE = 'check_violation', HINT = 'intelligence.invalid_transition';
  END IF;
  IF NEW.status = 'dismissed' AND NEW.review_note IS NULL THEN
    RAISE EXCEPTION 'dismissing a signal needs a note' USING ERRCODE = 'check_violation', HINT = 'intelligence.reason_required';
  END IF;
  NEW.reviewed_by := actor; NEW.reviewed_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER coordination_signals_rules BEFORE INSERT OR UPDATE OR DELETE ON intelligence.coordination_signals
  FOR EACH ROW EXECUTE FUNCTION intelligence.check_coordination_signal();

-- ---------------------------------------------------------------- translations (off by default)
CREATE TABLE intelligence.observation_translations (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL,
    workspace_id    uuid NOT NULL,
    observation_id  uuid NOT NULL,
    target_language text NOT NULL CHECK (target_language ~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$'),
    status          text NOT NULL DEFAULT 'requested' CHECK (status IN ('requested', 'done', 'failed')),
    text            text CHECK (text IS NULL OR length(text) BETWEEN 1 AND 20000),
    -- Always true: a translation is the machine's, shown as such, beside the original.
    machine         boolean NOT NULL DEFAULT true CHECK (machine),
    provider        text,
    model           text,
    region          text,
    failure         text CHECK (failure IS NULL OR length(failure) <= 500),
    requested_by    uuid NOT NULL REFERENCES identity.users(id),
    requested_at    timestamptz NOT NULL DEFAULT now(),
    completed_at    timestamptz,
    UNIQUE (observation_id, target_language),
    CHECK ((status = 'done') = (text IS NOT NULL AND provider IS NOT NULL AND region IS NOT NULL)),
    FOREIGN KEY (observation_id, tenant_id) REFERENCES intelligence.observations(id, tenant_id) ON DELETE CASCADE,
    FOREIGN KEY (workspace_id, tenant_id) REFERENCES organisation.workspaces(id, tenant_id)
);
CREATE INDEX observation_translations_due ON intelligence.observation_translations (requested_at) WHERE status = 'requested';

CREATE OR REPLACE FUNCTION intelligence.check_translation() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE actor uuid := security.current_actor_id();
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF current_user = 'thyron_app' THEN
      RAISE EXCEPTION 'translations go with their observation' USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.immutable';
    END IF;
    RETURN OLD;   -- with its observation (retention, anonymisation)
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF current_user <> 'thyron_app' OR actor IS NULL OR NOT identity.actor_holds_role(NEW.tenant_id, NEW.workspace_id, ARRAY['analyst', 'case_investigator']) THEN
      RAISE EXCEPTION 'a translation is asked for by an analyst or a case investigator' USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.not_permitted';
    END IF;
    IF NOT intelligence.feature_enabled('machine_translation') THEN
      RAISE EXCEPTION 'machine translation is not switched on for this customer' USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.feature_off';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM intelligence.observations o WHERE o.id = NEW.observation_id AND o.workspace_id = NEW.workspace_id
                     AND o.anonymised_at IS NULL AND o.summary IS NOT NULL) THEN
      RAISE EXCEPTION 'only an observation with text is translated' USING ERRCODE = 'check_violation', HINT = 'intelligence.observation_invalid';
    END IF;
    -- Personal data is never sent to an AI provider (minimisation).
    IF EXISTS (SELECT 1 FROM intelligence.observations o WHERE o.id = NEW.observation_id AND o.contains_personal_data) THEN
      RAISE EXCEPTION 'an observation holding personal data is not sent for translation' USING ERRCODE = 'check_violation', HINT = 'intelligence.observation_invalid';
    END IF;
    NEW.requested_by := actor; NEW.status := 'requested'; NEW.text := NULL; NEW.provider := NULL; NEW.model := NULL; NEW.region := NULL;
    NEW.completed_at := NULL; NEW.failure := NULL; NEW.machine := true; NEW.requested_at := now();
    RETURN NEW;
  END IF;
  IF current_user = 'thyron_app' THEN
    RAISE EXCEPTION 'the worker writes translations' USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.not_permitted';
  END IF;
  IF OLD.status <> 'requested' THEN
    RAISE EXCEPTION 'a translation is written once' USING ERRCODE = 'check_violation', HINT = 'intelligence.immutable';
  END IF;
  NEW.completed_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER observation_translations_rules BEFORE INSERT OR UPDATE OR DELETE ON intelligence.observation_translations
  FOR EACH ROW EXECUTE FUNCTION intelligence.check_translation();

-- The tenants with work for the enrichment rounds (translations asked for, sources to score), for the worker,
-- which then works in each tenant's own context.
CREATE POLICY enrichment_rounds ON intelligence.observation_translations FOR SELECT TO thyron_owner
  USING (security.worker_session() AND current_setting('thyron.enrichment_claim', true) = 'on');
CREATE OR REPLACE FUNCTION intelligence.enrichment_tenants() RETURNS TABLE (tenant_id uuid, translations bigint)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NOT security.worker_session() THEN
    RAISE EXCEPTION 'the enrichment rounds are the worker''s' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM set_config('thyron.enrichment_claim', 'on', true);
  RETURN QUERY
    SELECT t.id, (SELECT count(*) FROM intelligence.observation_translations x WHERE x.tenant_id = t.id AND x.status = 'requested')
      FROM organisation.tenants t WHERE t.status = 'active';
  PERFORM set_config('thyron.enrichment_claim', '', true);
END
$$;
REVOKE ALL ON FUNCTION intelligence.enrichment_tenants() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION intelligence.enrichment_tenants() TO thyron_worker;

-- ---------------------------------------------------------------- source credibility
CREATE TABLE intelligence.source_credibility (
    id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    tenant_id    uuid NOT NULL,
    workspace_id uuid NOT NULL,
    source_id    uuid NOT NULL,
    method       text NOT NULL CHECK (method IN ('computed', 'override', 'override_cleared')),
    score        smallint CHECK (score BETWEEN 0 AND 100),
    reasons      jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(reasons) = 'array' AND pg_column_size(reasons) <= 8192),
    reason       text CHECK (reason IS NULL OR length(reason) BETWEEN 5 AND 2000),
    actor_id     uuid REFERENCES identity.users(id),
    created_at   timestamptz NOT NULL DEFAULT now(),
    CHECK ((method = 'override_cleared') = (score IS NULL)),
    CHECK (method = 'computed' OR (reason IS NOT NULL AND actor_id IS NOT NULL)),
    FOREIGN KEY (source_id, tenant_id) REFERENCES intelligence.sources(id, tenant_id),
    FOREIGN KEY (workspace_id, tenant_id) REFERENCES organisation.workspaces(id, tenant_id)
);
CREATE INDEX source_credibility_history ON intelligence.source_credibility (source_id, id DESC);
CREATE TRIGGER source_credibility_append_only BEFORE UPDATE OR DELETE ON intelligence.source_credibility
  FOR EACH ROW EXECUTE FUNCTION security.forbid_change();

CREATE OR REPLACE FUNCTION intelligence.check_credibility() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE actor uuid := security.current_actor_id();
BEGIN
  IF NOT EXISTS (SELECT 1 FROM intelligence.sources s WHERE s.id = NEW.source_id AND s.workspace_id = NEW.workspace_id) THEN
    RAISE EXCEPTION 'a score is for a source of its workspace' USING ERRCODE = 'check_violation', HINT = 'intelligence.source_invalid';
  END IF;
  IF current_user = 'thyron_app' THEN
    IF NEW.method = 'computed' OR actor IS NULL OR NOT identity.actor_holds_role(NEW.tenant_id, NEW.workspace_id, ARRAY['analyst']) THEN
      RAISE EXCEPTION 'an analyst overrides a score, with a reason; the worker computes it' USING ERRCODE = 'insufficient_privilege',
        HINT = 'intelligence.not_permitted';
    END IF;
    NEW.actor_id := actor;
  ELSIF NEW.method <> 'computed' THEN
    RAISE EXCEPTION 'the worker only computes scores' USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.not_permitted';
  END IF;
  NEW.created_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER source_credibility_rules BEFORE INSERT ON intelligence.source_credibility
  FOR EACH ROW EXECUTE FUNCTION intelligence.check_credibility();

-- The score in force: the latest override unless cleared since, else the latest computed score.
CREATE OR REPLACE FUNCTION intelligence.current_credibility(p_source uuid)
RETURNS TABLE (score smallint, method text, reasons jsonb, reason text, actor_id uuid, scored_at timestamptz, computed_score smallint)
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  WITH o AS (SELECT * FROM intelligence.source_credibility WHERE source_id = p_source AND method <> 'computed' ORDER BY id DESC LIMIT 1),
       c AS (SELECT * FROM intelligence.source_credibility WHERE source_id = p_source AND method = 'computed' ORDER BY id DESC LIMIT 1)
  SELECT CASE WHEN o.method = 'override' THEN o.score ELSE c.score END,
         CASE WHEN o.method = 'override' THEN 'override' WHEN c.id IS NOT NULL THEN 'computed' END,
         COALESCE(c.reasons, '[]'), CASE WHEN o.method = 'override' THEN o.reason END, CASE WHEN o.method = 'override' THEN o.actor_id END,
         CASE WHEN o.method = 'override' THEN o.created_at ELSE c.created_at END, c.score
    FROM (SELECT 1) one LEFT JOIN o ON true LEFT JOIN c ON true
$$;
GRANT EXECUTE ON FUNCTION intelligence.current_credibility(uuid) TO thyron_app, thyron_worker;

-- ---------------------------------------------------------------- watchlists
CREATE TABLE intelligence.watchlists (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id      uuid NOT NULL,
    workspace_id   uuid NOT NULL,
    name           text NOT NULL CHECK (length(name) BETWEEN 3 AND 200),
    description    text CHECK (description IS NULL OR length(description) BETWEEN 1 AND 2000),
    -- An alert of this severity on each new match; none when NULL.
    alert_severity text CHECK (alert_severity IN ('info', 'low', 'medium', 'high', 'critical')),
    status         text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'retired')),
    created_by     uuid NOT NULL REFERENCES identity.users(id),
    created_at     timestamptz NOT NULL DEFAULT now(),
    retired_by     uuid REFERENCES identity.users(id),
    retired_at     timestamptz,
    retire_reason  text CHECK (retire_reason IS NULL OR length(retire_reason) BETWEEN 5 AND 2000),
    UNIQUE (id, tenant_id),
    CHECK ((status = 'retired') = (retired_at IS NOT NULL)),
    FOREIGN KEY (workspace_id, tenant_id) REFERENCES organisation.workspaces(id, tenant_id)
);

CREATE TABLE intelligence.watchlist_entries (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id        uuid NOT NULL,
    workspace_id     uuid NOT NULL,
    watchlist_id     uuid NOT NULL,
    entry_type       text NOT NULL CHECK (entry_type IN ('topic', 'term', 'official_account', 'individual')),
    value            text NOT NULL CHECK (length(value) BETWEEN 1 AND 200 AND value = btrim(value)),
    source_id        uuid,
    authorisation_id uuid,
    added_by         uuid NOT NULL REFERENCES identity.users(id),
    created_at       timestamptz NOT NULL DEFAULT now(),
    removed_by       uuid REFERENCES identity.users(id),
    removed_at       timestamptz,
    UNIQUE (id, tenant_id),
    CHECK ((entry_type = 'individual') = (authorisation_id IS NOT NULL)),
    CHECK (entry_type = 'official_account' OR source_id IS NULL),
    FOREIGN KEY (watchlist_id, tenant_id) REFERENCES intelligence.watchlists(id, tenant_id),
    FOREIGN KEY (source_id, tenant_id) REFERENCES intelligence.sources(id, tenant_id),
    FOREIGN KEY (authorisation_id, tenant_id) REFERENCES intelligence.legal_authorisations(id, tenant_id),
    FOREIGN KEY (workspace_id, tenant_id) REFERENCES organisation.workspaces(id, tenant_id)
);
CREATE UNIQUE INDEX watchlist_entries_once ON intelligence.watchlist_entries (watchlist_id, entry_type, lower(value)) WHERE removed_at IS NULL;

CREATE TABLE intelligence.watchlist_hits (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id      uuid NOT NULL,
    workspace_id   uuid NOT NULL,
    watchlist_id   uuid NOT NULL,
    entry_id       uuid NOT NULL,
    observation_id uuid NOT NULL,
    alert_id       uuid,
    created_at     timestamptz NOT NULL DEFAULT now(),
    UNIQUE (entry_id, observation_id),
    FOREIGN KEY (watchlist_id, tenant_id) REFERENCES intelligence.watchlists(id, tenant_id),
    FOREIGN KEY (entry_id, tenant_id) REFERENCES intelligence.watchlist_entries(id, tenant_id),
    FOREIGN KEY (observation_id, tenant_id) REFERENCES intelligence.observations(id, tenant_id) ON DELETE CASCADE,
    FOREIGN KEY (alert_id, tenant_id) REFERENCES intelligence.alerts(id, tenant_id),
    FOREIGN KEY (workspace_id, tenant_id) REFERENCES organisation.workspaces(id, tenant_id)
);
CREATE INDEX watchlist_hits_list ON intelligence.watchlist_hits (watchlist_id, created_at DESC);

CREATE OR REPLACE FUNCTION intelligence.check_watchlist_change() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE actor uuid := security.current_actor_id(); a record; w record;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'watchlists and their entries are retired or removed, never deleted' USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.immutable';
  END IF;
  IF current_user <> 'thyron_app' THEN RETURN NEW; END IF;
  IF actor IS NULL OR NOT identity.actor_holds_role(NEW.tenant_id, NEW.workspace_id, ARRAY['analyst', 'case_investigator']) THEN
    RAISE EXCEPTION 'only the workspace''s analysts and case investigators keep watchlists' USING ERRCODE = 'insufficient_privilege',
      HINT = 'intelligence.not_permitted';
  END IF;
  IF TG_TABLE_NAME = 'watchlists' THEN
    IF TG_OP = 'INSERT' THEN
      NEW.created_by := actor; NEW.status := 'active'; NEW.retired_by := NULL; NEW.retired_at := NULL; NEW.retire_reason := NULL; NEW.created_at := now();
      RETURN NEW;
    END IF;
    IF OLD.status = 'retired' THEN
      RAISE EXCEPTION 'a retired watchlist is final' USING ERRCODE = 'check_violation', HINT = 'intelligence.invalid_transition';
    END IF;
    IF (NEW.tenant_id, NEW.workspace_id, NEW.created_by, NEW.created_at) IS DISTINCT FROM (OLD.tenant_id, OLD.workspace_id, OLD.created_by, OLD.created_at) THEN
      RAISE EXCEPTION 'a watchlist keeps who made it' USING ERRCODE = 'check_violation', HINT = 'intelligence.immutable';
    END IF;
    IF NEW.status = 'retired' THEN
      IF NEW.retire_reason IS NULL THEN
        RAISE EXCEPTION 'retiring a watchlist gives a reason' USING ERRCODE = 'check_violation', HINT = 'intelligence.reason_required';
      END IF;
      NEW.retired_by := actor; NEW.retired_at := now();
    END IF;
    RETURN NEW;
  END IF;
  -- Entries.
  SELECT * INTO w FROM intelligence.watchlists x WHERE x.id = NEW.watchlist_id;
  IF w.id IS NULL OR w.workspace_id <> NEW.workspace_id OR w.status <> 'active' THEN
    RAISE EXCEPTION 'an entry belongs to an active watchlist of its workspace' USING ERRCODE = 'check_violation', HINT = 'intelligence.watchlist_invalid';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF OLD.removed_at IS NOT NULL OR NEW.removed_at IS NULL
       OR (NEW.tenant_id, NEW.workspace_id, NEW.watchlist_id, NEW.entry_type, NEW.value, NEW.source_id, NEW.authorisation_id, NEW.added_by, NEW.created_at)
          IS DISTINCT FROM (OLD.tenant_id, OLD.workspace_id, OLD.watchlist_id, OLD.entry_type, OLD.value, OLD.source_id, OLD.authorisation_id,
                            OLD.added_by, OLD.created_at) THEN
      RAISE EXCEPTION 'an entry is only removed, once' USING ERRCODE = 'check_violation', HINT = 'intelligence.immutable';
    END IF;
    IF OLD.entry_type = 'individual' AND NOT identity.actor_holds_role(NEW.tenant_id, NEW.workspace_id, ARRAY['case_investigator']) THEN
      RAISE EXCEPTION 'a case investigator removes an individual' USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.not_permitted';
    END IF;
    NEW.removed_by := actor; NEW.removed_at := now();
    RETURN NEW;
  END IF;
  NEW.added_by := actor; NEW.created_at := now(); NEW.removed_by := NULL; NEW.removed_at := NULL;
  IF NEW.entry_type = 'official_account' AND NEW.source_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM intelligence.sources s WHERE s.id = NEW.source_id AND s.workspace_id = NEW.workspace_id) THEN
    RAISE EXCEPTION 'an official account names a source of the workspace' USING ERRCODE = 'check_violation', HINT = 'intelligence.source_invalid';
  END IF;
  IF NEW.entry_type = 'individual' THEN
    -- The existing mechanism for people: a case investigator, under an active legal authorisation of
    -- this workspace that permits collection on individuals (migration 0020).
    IF NOT identity.actor_holds_role(NEW.tenant_id, NEW.workspace_id, ARRAY['case_investigator']) THEN
      RAISE EXCEPTION 'only a case investigator adds a private individual' USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.not_permitted';
    END IF;
    SELECT * INTO a FROM intelligence.legal_authorisations x WHERE x.id = NEW.authorisation_id;
    IF a.id IS NULL OR a.workspace_id <> NEW.workspace_id OR a.status <> 'active' OR NOT a.permits_individuals OR a.valid_until < current_date THEN
      RAISE EXCEPTION 'a private individual is watched only under an active legal authorisation that permits it'
        USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.authorisation_required';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER watchlists_rules BEFORE INSERT OR UPDATE OR DELETE ON intelligence.watchlists
  FOR EACH ROW EXECUTE FUNCTION intelligence.check_watchlist_change();
CREATE TRIGGER watchlist_entries_rules BEFORE INSERT OR UPDATE OR DELETE ON intelligence.watchlist_entries
  FOR EACH ROW EXECUTE FUNCTION intelligence.check_watchlist_change();

-- ---------------------------------------------------------------- following retention
-- An anonymised observation keeps nothing derived from its content.
CREATE OR REPLACE FUNCTION intelligence.forget_derived() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE was_tenant text := current_setting('app.tenant_id', true); was_scope text := current_setting('app.scope', true); c uuid;
BEGIN
  IF NEW.anonymised_at IS NULL OR OLD.anonymised_at IS NOT NULL THEN RETURN NULL; END IF;
  PERFORM set_config('app.tenant_id', NEW.tenant_id::text, true), set_config('app.scope', 'tenant', true);
  DELETE FROM intelligence.observation_entities WHERE observation_id = NEW.id;
  DELETE FROM intelligence.observation_translations WHERE observation_id = NEW.id;
  DELETE FROM intelligence.watchlist_hits WHERE observation_id = NEW.id;
  DELETE FROM intelligence.cluster_members WHERE observation_id = NEW.id RETURNING cluster_id INTO c;
  UPDATE intelligence.observation_fingerprints SET terms = '{}' WHERE observation_id = NEW.id;
  IF c IS NOT NULL THEN PERFORM intelligence.recount_cluster(c); END IF;
  PERFORM set_config('app.tenant_id', COALESCE(was_tenant, ''), true), set_config('app.scope', COALESCE(was_scope, ''), true);
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION intelligence.forget_derived() FROM PUBLIC;
CREATE TRIGGER observations_forget_derived AFTER UPDATE OF anonymised_at ON intelligence.observations
  FOR EACH ROW EXECUTE FUNCTION intelligence.forget_derived();

-- ---------------------------------------------------------------- isolation and privileges
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['enrichment_queue', 'observation_entities', 'observation_fingerprints', 'narrative_clusters', 'cluster_members',
                           'cluster_changes', 'coordination_signals', 'observation_translations', 'source_credibility', 'watchlists',
                           'watchlist_entries', 'watchlist_hits'] LOOP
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
ALTER TABLE intelligence.feature_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE intelligence.feature_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON intelligence.feature_settings TO thyron_app, thyron_worker, thyron_owner
  USING (tenant_id = security.current_tenant_id()) WITH CHECK (tenant_id = security.current_tenant_id());
REVOKE ALL ON intelligence.feature_settings FROM PUBLIC, thyron_app, thyron_worker;
GRANT SELECT ON intelligence.feature_settings TO thyron_app, thyron_worker;

-- People: visible only to the roles that may read personal data (the audited drill-down's).
CREATE POLICY personal_data_roles ON intelligence.observation_entities AS RESTRICTIVE FOR SELECT TO thyron_app
  USING (NOT personal_data OR identity.actor_holds_role(tenant_id, workspace_id, ARRAY['analyst', 'case_investigator']));

-- What the worker writes.
GRANT UPDATE (attempts, next_attempt_at, last_error, done_at) ON intelligence.enrichment_queue TO thyron_worker;
GRANT INSERT ON intelligence.observation_entities, intelligence.observation_fingerprints, intelligence.watchlist_hits TO thyron_worker;
GRANT INSERT, UPDATE ON intelligence.narrative_clusters, intelligence.cluster_members TO thyron_worker;
GRANT INSERT ON intelligence.cluster_changes, intelligence.coordination_signals, intelligence.source_credibility TO thyron_worker;
GRANT UPDATE (status, text, provider, model, region, failure) ON intelligence.observation_translations TO thyron_worker;
-- What people write (each checked by its trigger).
GRANT INSERT (id, tenant_id, workspace_id, label, status, shared_terms, first_seen, last_seen) ON intelligence.narrative_clusters TO thyron_app;
GRANT UPDATE (label, status, merged_into) ON intelligence.narrative_clusters TO thyron_app;
GRANT UPDATE (cluster_id) ON intelligence.cluster_members TO thyron_app;
GRANT INSERT (tenant_id, workspace_id, cluster_id, change, detail, reason) ON intelligence.cluster_changes TO thyron_app;
GRANT UPDATE (status, review_note) ON intelligence.coordination_signals TO thyron_app;
GRANT INSERT (tenant_id, workspace_id, observation_id, target_language) ON intelligence.observation_translations TO thyron_app;
GRANT INSERT (tenant_id, workspace_id, source_id, method, score, reason) ON intelligence.source_credibility TO thyron_app;
GRANT INSERT (id, tenant_id, workspace_id, name, description, alert_severity) ON intelligence.watchlists TO thyron_app;
GRANT UPDATE (name, description, alert_severity, status, retire_reason) ON intelligence.watchlists TO thyron_app;
GRANT INSERT (tenant_id, workspace_id, watchlist_id, entry_type, value, source_id, authorisation_id) ON intelligence.watchlist_entries TO thyron_app;
GRANT UPDATE (removed_at) ON intelligence.watchlist_entries TO thyron_app;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA intelligence TO thyron_app, thyron_worker;

RESET ROLE;

-- The queue is bookkeeping; the derived records are customer data and are exported.
ALTER TABLE compliance.export_exclusions DISABLE TRIGGER USER;
INSERT INTO compliance.export_exclusions (table_name, column_name, reason) VALUES
  ('intelligence.enrichment_queue', NULL, 'The enrichment worker''s queue of observations to process; the observations and what was derived from them are exported');
ALTER TABLE compliance.export_exclusions ENABLE TRIGGER USER;
