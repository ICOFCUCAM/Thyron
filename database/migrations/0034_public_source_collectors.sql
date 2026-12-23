-- THYRON database migration 0034: public-information collectors (milestone
-- M17, workstream B; specification 19 §2 step 4, §10 and §14; 21 THR-083;
-- 22 §3). Until now the monitoring worker could record what a collector
-- found (record_observation, migration 0020), but nothing fetched public
-- information. This migration adds what the collectors need, and nothing is
-- collected until people have decided it may be:
--
--   * national.public_sources: each national environment's registry of the
--     public sources that may be collected automatically, with the legal
--     basis, the terms of use and their review, the collection method
--     (feed, web page, a platform's official public-data API), the hosts the
--     collector may reach, the rate limits, the language and the reliability
--     and credibility baselines. A national administrator (or a THYRON super
--     administrator) drafts an entry; a THYRON super administrator who did
--     not draft it approves it, and only if the terms permit automated
--     collection. Once reviewed, what was reviewed never changes (a change is
--     a new entry); limits can only be made stricter. Drafts are invisible to
--     customers. No entry exists by default: sources are data.
--   * intelligence.sources gains the link to a registry entry and a
--     collection switch. The switch starts off on every source; the
--     workspace's administrators turn it on, only for an active source linked
--     to an approved entry of the tenant's own national environment.
--   * intelligence.collector_state and intelligence.collection_runs: when
--     each source is next due (rate limit and back-off), its HTTP validators,
--     and an append-only record of every run (outcome, refusal reason, sizes
--     and item counts), written only through the worker's functions.
--   * intelligence.claim_due_sources: the worker's queue across tenants (a
--     worker session without tenant context, as for reports): enabled
--     sources of active tenants whose entry is approved and whose workspace
--     has an active collection task, each claimed once until it is due again.
--   * intelligence.collecting_tasks, intelligence.record_collected_item and
--     intelligence.record_collection_run: in the source's tenant context,
--     the tasks a source serves, a de-duplicated observation (one per task
--     and content hash; ALR-09 still applies) and the run record.
--   * compliance.stored_objects and tenant_deletion_objects accept the
--     purpose 'collected' for collected content in the evidence store.
SET ROLE thyron_owner;

-- ---------------------------------------------------------------- the national registry
CREATE TABLE national.public_sources (
    id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    environment_id         uuid NOT NULL REFERENCES national.environments(id),
    code                   text NOT NULL CHECK (code ~ '^[a-z0-9][a-z0-9_.-]{1,62}$'),
    name                   text NOT NULL CHECK (length(name) BETWEEN 2 AND 200),
    publisher              text NOT NULL CHECK (length(publisher) BETWEEN 2 AND 200),
    source_type            text NOT NULL CHECK (source_type IN (
                             'public_web', 'news_media', 'official_platform_api', 'public_social_post', 'licensed_feed', 'partner_feed')),
    collector_type         text NOT NULL CHECK (collector_type IN ('feed', 'web_page', 'platform_api')),
    endpoint_url           text NOT NULL CHECK (endpoint_url ~ '^https?://[a-z0-9.-]+(:[0-9]{1,5})?(/[^[:space:]]*)?$' AND length(endpoint_url) <= 2000),
    allowed_hosts          text[] NOT NULL CHECK (cardinality(allowed_hosts) BETWEEN 1 AND 10),
    platform_code          text REFERENCES global.platforms(code),
    legal_basis            text NOT NULL CHECK (length(legal_basis) BETWEEN 5 AND 1000),
    terms_reference        text NOT NULL CHECK (length(terms_reference) BETWEEN 5 AND 1000),
    terms_permit_automated boolean NOT NULL,
    terms_reviewed_on      date NOT NULL,
    language               text CHECK (language ~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$'),
    reliability            char(1) NOT NULL CHECK (reliability IN ('A', 'B', 'C', 'D', 'E', 'F')),
    credibility_baseline   smallint NOT NULL CHECK (credibility_baseline BETWEEN 1 AND 6),
    min_interval_seconds   integer NOT NULL CHECK (min_interval_seconds BETWEEN 60 AND 604800),
    max_requests_per_hour  integer NOT NULL CHECK (max_requests_per_hour BETWEEN 1 AND 120),
    max_bytes              integer CHECK (max_bytes BETWEEN 1024 AND 52428800),
    status                 text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'suspended', 'withdrawn')),
    status_reason          text CHECK (length(status_reason) BETWEEN 5 AND 1000),
    created_by             uuid REFERENCES global.platform_operators(id),
    approved_by            uuid REFERENCES global.platform_operators(id),
    approved_at            timestamptz,
    created_at             timestamptz NOT NULL DEFAULT now(),
    updated_at             timestamptz NOT NULL DEFAULT now(),
    UNIQUE (environment_id, code),
    CHECK ((collector_type = 'platform_api') = (source_type = 'official_platform_api')),
    CHECK ((collector_type = 'platform_api') = (platform_code IS NOT NULL))
);
COMMENT ON TABLE national.public_sources IS
  'Public sources a national environment allows to be collected automatically, with legal basis and terms review (migration 0034). No entry exists by default.';

CREATE OR REPLACE FUNCTION national.endpoint_host(p_url text) RETURNS text
LANGUAGE sql IMMUTABLE AS $$
  SELECT lower(substring(p_url FROM '^https?://([a-z0-9.-]+)'))
$$;

CREATE OR REPLACE FUNCTION national.check_public_source() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid; h text; staff boolean := current_user IN ('thyron_platform_admin', 'thyron_national_admin');
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'registry entries are withdrawn, never deleted' USING ERRCODE = 'insufficient_privilege', HINT = 'national.immutable';
  END IF;
  NEW.allowed_hosts := ARRAY(SELECT DISTINCT lower(x) FROM unnest(NEW.allowed_hosts) x ORDER BY 1);
  FOREACH h IN ARRAY NEW.allowed_hosts LOOP
    IF h !~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$' OR length(h) > 253 THEN
      RAISE EXCEPTION 'allowed host % is not a host name', h USING ERRCODE = 'check_violation', HINT = 'national.public_source_invalid';
    END IF;
  END LOOP;
  IF NOT national.endpoint_host(NEW.endpoint_url) = ANY (NEW.allowed_hosts) THEN
    RAISE EXCEPTION 'the endpoint''s host is not one of the allowed hosts' USING ERRCODE = 'check_violation', HINT = 'national.public_source_invalid';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF staff THEN
      IF NEW.status <> 'draft' THEN
        RAISE EXCEPTION 'a registry entry starts as a draft' USING ERRCODE = 'check_violation', HINT = 'national.public_source_invalid';
      END IF;
      NEW.created_by := actor;
      IF NEW.created_by IS NULL THEN
        RAISE EXCEPTION 'a registry entry needs its author' USING ERRCODE = 'insufficient_privilege';
      END IF;
      NEW.approved_by := NULL; NEW.approved_at := NULL; NEW.created_at := now();
    END IF;
    NEW.updated_at := now();
    RETURN NEW;
  END IF;

  IF ROW(NEW.environment_id, NEW.code, NEW.created_by, NEW.created_at) IS DISTINCT FROM ROW(OLD.environment_id, OLD.code, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION 'a registry entry''s identity never changes' USING ERRCODE = 'check_violation', HINT = 'national.immutable';
  END IF;
  IF OLD.status = 'withdrawn' THEN
    RAISE EXCEPTION 'a withdrawn registry entry is final' USING ERRCODE = 'check_violation', HINT = 'national.public_source_final';
  END IF;
  -- What was reviewed never changes once the entry has left draft: a change is a new entry.
  IF OLD.status <> 'draft' THEN
    IF ROW(NEW.name, NEW.publisher, NEW.source_type, NEW.collector_type, NEW.endpoint_url, NEW.allowed_hosts, NEW.platform_code, NEW.legal_basis,
           NEW.terms_reference, NEW.terms_permit_automated, NEW.terms_reviewed_on, NEW.language, NEW.reliability, NEW.credibility_baseline)
       IS DISTINCT FROM
       ROW(OLD.name, OLD.publisher, OLD.source_type, OLD.collector_type, OLD.endpoint_url, OLD.allowed_hosts, OLD.platform_code, OLD.legal_basis,
           OLD.terms_reference, OLD.terms_permit_automated, OLD.terms_reviewed_on, OLD.language, OLD.reliability, OLD.credibility_baseline) THEN
      RAISE EXCEPTION 'a reviewed registry entry cannot be edited; register a new entry' USING ERRCODE = 'check_violation', HINT = 'national.immutable';
    END IF;
    -- Limits can only be made stricter.
    IF NEW.min_interval_seconds < OLD.min_interval_seconds OR NEW.max_requests_per_hour > OLD.max_requests_per_hour
       OR COALESCE(NEW.max_bytes, 2147483647) > COALESCE(OLD.max_bytes, 2147483647) THEN
      RAISE EXCEPTION 'the limits of a reviewed entry can only be made stricter' USING ERRCODE = 'check_violation', HINT = 'national.limits_relaxed';
    END IF;
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF NOT ((OLD.status = 'draft' AND NEW.status IN ('approved', 'withdrawn'))
         OR (OLD.status = 'approved' AND NEW.status IN ('suspended', 'withdrawn'))
         OR (OLD.status = 'suspended' AND NEW.status IN ('approved', 'withdrawn'))) THEN
      RAISE EXCEPTION 'a registry entry cannot go from % to %', OLD.status, NEW.status USING ERRCODE = 'check_violation', HINT = 'national.invalid_transition';
    END IF;
    IF NEW.status = 'approved' THEN
      IF current_user IN ('thyron_national_admin', 'thyron_app', 'thyron_worker') THEN
        RAISE EXCEPTION 'only THYRON platform administration approves automated collection' USING ERRCODE = 'insufficient_privilege', HINT = 'national.not_permitted';
      END IF;
      IF NOT NEW.terms_permit_automated THEN
        RAISE EXCEPTION 'the source''s terms do not permit automated collection' USING ERRCODE = 'check_violation', HINT = 'national.terms_forbid_collection';
      END IF;
      IF OLD.status = 'draft' THEN
        NEW.approved_by := actor; NEW.approved_at := now();
        IF NEW.approved_by IS NULL OR NEW.approved_by = NEW.created_by THEN
          RAISE EXCEPTION 'a registry entry is approved by someone other than its author' USING ERRCODE = 'check_violation', HINT = 'national.second_person_required';
        END IF;
      END IF;
      NEW.status_reason := NULL;
    ELSIF NEW.status_reason IS NULL OR NEW.status_reason IS NOT DISTINCT FROM OLD.status_reason THEN
      RAISE EXCEPTION 'suspending or withdrawing an entry gives its reason' USING ERRCODE = 'check_violation', HINT = 'national.reason_required';
    END IF;
  ELSE
    IF staff AND (NEW.approved_by IS DISTINCT FROM OLD.approved_by OR NEW.approved_at IS DISTINCT FROM OLD.approved_at) THEN
      RAISE EXCEPTION 'the approval is recorded by the database' USING ERRCODE = 'check_violation', HINT = 'national.immutable';
    END IF;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER public_sources_rules BEFORE INSERT OR UPDATE OR DELETE ON national.public_sources
  FOR EACH ROW EXECUTE FUNCTION national.check_public_source();

-- A suspended or withdrawn entry stops collection at once: every workspace
-- source linked to it has its switch turned off.
CREATE OR REPLACE FUNCTION national.follow_public_source() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NEW.status IN ('suspended', 'withdrawn') AND OLD.status = 'approved' THEN
    PERFORM set_config('thyron.collector_follow', 'on', true);
    UPDATE intelligence.sources SET collection_enabled = false WHERE public_source_id = NEW.id AND collection_enabled;
    PERFORM set_config('thyron.collector_follow', '', true);
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER public_sources_follow AFTER UPDATE ON national.public_sources
  FOR EACH ROW EXECUTE FUNCTION national.follow_public_source();

ALTER TABLE national.public_sources ENABLE ROW LEVEL SECURITY;
ALTER TABLE national.public_sources FORCE ROW LEVEL SECURITY;
-- Customers and workers see reviewed entries only, never drafts.
CREATE POLICY catalogue_read ON national.public_sources FOR SELECT TO thyron_app, thyron_worker USING (status <> 'draft');
CREATE POLICY owner_all ON national.public_sources FOR ALL TO thyron_owner USING (true) WITH CHECK (true);
CREATE POLICY platform_admin_all ON national.public_sources FOR ALL TO thyron_platform_admin USING (true) WITH CHECK (true);
CREATE POLICY own_environment ON national.public_sources FOR ALL TO thyron_national_admin
  USING (environment_id = security.current_environment_id()) WITH CHECK (environment_id = security.current_environment_id());
REVOKE ALL ON national.public_sources FROM PUBLIC;
GRANT SELECT ON national.public_sources TO thyron_app, thyron_worker, thyron_national_admin, thyron_platform_admin;
GRANT INSERT (id, environment_id, code, name, publisher, source_type, collector_type, endpoint_url, allowed_hosts, platform_code, legal_basis,
              terms_reference, terms_permit_automated, terms_reviewed_on, language, reliability, credibility_baseline, min_interval_seconds,
              max_requests_per_hour, max_bytes),
      UPDATE (name, publisher, source_type, collector_type, endpoint_url, allowed_hosts, platform_code, legal_basis, terms_reference,
              terms_permit_automated, terms_reviewed_on, language, reliability, credibility_baseline, min_interval_seconds, max_requests_per_hour,
              max_bytes, status, status_reason)
  ON national.public_sources TO thyron_national_admin, thyron_platform_admin;

-- ---------------------------------------------------------------- workspace sources
ALTER TABLE intelligence.sources
  ADD COLUMN public_source_id      uuid REFERENCES national.public_sources(id),
  ADD COLUMN collection_enabled    boolean NOT NULL DEFAULT false,
  ADD COLUMN collection_enabled_by uuid REFERENCES identity.users(id),
  ADD COLUMN collection_enabled_at timestamptz,
  ADD CONSTRAINT sources_collection_linked CHECK (NOT collection_enabled OR public_source_id IS NOT NULL);
CREATE INDEX sources_public_source ON intelligence.sources (public_source_id) WHERE public_source_id IS NOT NULL;

-- Runs after sources_authority (0020), which checks the administrator.
CREATE OR REPLACE FUNCTION intelligence.check_source_collector() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid; p record; env uuid;
BEGIN
  -- The registry entry was suspended or withdrawn (national.follow_public_source, as the owner): only the switch goes off.
  IF current_user = 'thyron_owner' AND COALESCE(current_setting('thyron.collector_follow', true), '') = 'on' AND TG_OP = 'UPDATE' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' AND current_user = 'thyron_app' AND NEW.collection_enabled THEN
    RAISE EXCEPTION 'a source is registered with collection off; turn it on separately' USING ERRCODE = 'check_violation', HINT = 'intelligence.collection_off_at_registration';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.public_source_id IS NOT NULL AND NEW.public_source_id IS DISTINCT FROM OLD.public_source_id THEN
    RAISE EXCEPTION 'a source''s registry entry never changes; register a new source' USING ERRCODE = 'check_violation', HINT = 'intelligence.immutable';
  END IF;
  IF NEW.status <> 'active' THEN
    NEW.collection_enabled := false;
  END IF;
  IF NEW.public_source_id IS NOT NULL AND (TG_OP = 'INSERT' OR OLD.public_source_id IS NULL OR (NEW.collection_enabled AND NOT OLD.collection_enabled)) THEN
    SELECT * INTO p FROM national.public_sources WHERE id = NEW.public_source_id;
    SELECT national_environment_id INTO env FROM organisation.tenants WHERE id = NEW.tenant_id;
    IF p.id IS NULL OR p.status <> 'approved' OR p.environment_id IS DISTINCT FROM env THEN
      RAISE EXCEPTION 'the registry entry is not an approved public source of the tenant''s national environment'
        USING ERRCODE = 'check_violation', HINT = 'intelligence.public_source_not_approved';
    END IF;
    IF p.source_type <> NEW.source_type THEN
      RAISE EXCEPTION 'the source''s type differs from the registry entry''s (%)', p.source_type USING ERRCODE = 'check_violation', HINT = 'intelligence.source_invalid';
    END IF;
  END IF;
  IF NEW.collection_enabled AND (TG_OP = 'INSERT' OR NOT OLD.collection_enabled) THEN
    NEW.collection_enabled_by := actor; NEW.collection_enabled_at := now();
  ELSIF TG_OP = 'UPDATE' AND current_user = 'thyron_app'
        AND (NEW.collection_enabled_by IS DISTINCT FROM OLD.collection_enabled_by OR NEW.collection_enabled_at IS DISTINCT FROM OLD.collection_enabled_at) THEN
    NEW.collection_enabled_by := OLD.collection_enabled_by; NEW.collection_enabled_at := OLD.collection_enabled_at;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER sources_collector BEFORE INSERT OR UPDATE ON intelligence.sources
  FOR EACH ROW EXECUTE FUNCTION intelligence.check_source_collector();
GRANT UPDATE (public_source_id, collection_enabled) ON intelligence.sources TO thyron_app;

-- The 0020 rules for sources, unchanged except that the registry's follow-up
-- (a definer function, so the table owner, never a customer session) may
-- turn collection off in any workspace.
CREATE OR REPLACE FUNCTION intelligence.check_source() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'sources are retired, never deleted' USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.immutable';
  END IF;
  IF current_user = 'thyron_owner' AND COALESCE(current_setting('thyron.collector_follow', true), '') = 'on' AND TG_OP = 'UPDATE' THEN
    NEW.updated_at := now();
    RETURN NEW;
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
-- The registry's follow-up runs as the table owner across tenants.
CREATE POLICY collector_follow ON intelligence.sources FOR ALL TO thyron_owner
  USING (COALESCE(current_setting('thyron.collector_follow', true), '') = 'on')
  WITH CHECK (COALESCE(current_setting('thyron.collector_follow', true), '') = 'on');

-- ---------------------------------------------------------------- state and runs
CREATE TABLE intelligence.collector_state (
    source_id            uuid PRIMARY KEY,
    tenant_id            uuid NOT NULL,
    workspace_id         uuid NOT NULL,
    next_due_at          timestamptz NOT NULL DEFAULT now(),
    claimed_at           timestamptz,
    last_run_at          timestamptz,
    last_success_at      timestamptz,
    last_outcome         text CHECK (last_outcome IN ('collected', 'not_modified', 'refused', 'failed')),
    last_reason_code     text CHECK (last_reason_code ~ '^[a-z][a-z_]{2,40}$'),
    consecutive_failures integer NOT NULL DEFAULT 0 CHECK (consecutive_failures >= 0),
    etag                 text CHECK (length(etag) <= 500),
    last_modified        text CHECK (length(last_modified) <= 100),
    FOREIGN KEY (source_id, tenant_id) REFERENCES intelligence.sources(id, tenant_id),
    FOREIGN KEY (workspace_id, tenant_id) REFERENCES organisation.workspaces(id, tenant_id)
);
CREATE INDEX collector_state_due ON intelligence.collector_state (next_due_at);

CREATE TABLE intelligence.collection_runs (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id        uuid NOT NULL,
    workspace_id     uuid NOT NULL,
    source_id        uuid NOT NULL,
    public_source_id uuid NOT NULL REFERENCES national.public_sources(id),
    collector_type   text NOT NULL CHECK (collector_type IN ('feed', 'web_page', 'platform_api')),
    started_at       timestamptz NOT NULL,
    finished_at      timestamptz NOT NULL DEFAULT now(),
    outcome          text NOT NULL CHECK (outcome IN ('collected', 'not_modified', 'refused', 'failed')),
    reason_code      text CHECK (reason_code ~ '^[a-z][a-z_]{2,40}$'),
    http_status      smallint CHECK (http_status BETWEEN 100 AND 599),
    bytes            integer NOT NULL DEFAULT 0 CHECK (bytes >= 0),
    requests         smallint NOT NULL DEFAULT 0 CHECK (requests >= 0),
    items_seen       integer NOT NULL DEFAULT 0 CHECK (items_seen >= 0),
    items_new        integer NOT NULL DEFAULT 0 CHECK (items_new >= 0),
    items_duplicate  integer NOT NULL DEFAULT 0 CHECK (items_duplicate >= 0),
    items_unmatched  integer NOT NULL DEFAULT 0 CHECK (items_unmatched >= 0),
    alerts_raised    integer NOT NULL DEFAULT 0 CHECK (alerts_raised >= 0),
    detail           text CHECK (length(detail) <= 500),
    UNIQUE (id, tenant_id),
    CHECK ((outcome IN ('refused', 'failed')) = (reason_code IS NOT NULL)),
    CHECK (finished_at >= started_at),
    FOREIGN KEY (source_id, tenant_id) REFERENCES intelligence.sources(id, tenant_id),
    FOREIGN KEY (workspace_id, tenant_id) REFERENCES organisation.workspaces(id, tenant_id)
);
CREATE INDEX collection_runs_source_time ON intelligence.collection_runs (source_id, started_at DESC);
CREATE TRIGGER collection_runs_append_only BEFORE UPDATE OR DELETE ON intelligence.collection_runs
  FOR EACH ROW EXECUTE FUNCTION security.forbid_change();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['collector_state', 'collection_runs'] LOOP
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
CREATE INDEX observations_task_hash ON intelligence.observations (collection_task_id, content_sha256);

-- ---------------------------------------------------------------- the worker's functions
-- A worker session (no tenant context) claiming due sources across tenants.
CREATE OR REPLACE FUNCTION security.collector_claim() RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT COALESCE(current_setting('thyron.collector_claim', true), '') = 'on' AND security.worker_session()
$$;
REVOKE ALL ON FUNCTION security.collector_claim() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION security.collector_claim() TO thyron_owner;
CREATE POLICY collector_claim ON intelligence.sources FOR SELECT TO thyron_owner USING (security.collector_claim());
CREATE POLICY collector_claim ON intelligence.collection_tasks FOR SELECT TO thyron_owner USING (security.collector_claim());
CREATE POLICY collector_claim ON intelligence.collector_state FOR ALL TO thyron_owner USING (security.collector_claim()) WITH CHECK (security.collector_claim());
CREATE POLICY collector_claim ON organisation.tenants FOR SELECT TO thyron_owner USING (security.collector_claim());

CREATE OR REPLACE FUNCTION intelligence.claim_due_sources(p_limit integer)
RETURNS TABLE (source_id uuid, tenant_id uuid, workspace_id uuid, public_source_id uuid, country_code text, collector_type text, endpoint_url text,
               allowed_hosts text[], platform_code text, language text, reliability text, credibility_baseline smallint, min_interval_seconds integer,
               max_requests_per_hour integer, max_bytes integer, etag text, last_modified text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NOT security.worker_session() THEN
    RAISE EXCEPTION 'sources are claimed in a worker session without tenant context' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM set_config('thyron.collector_claim', 'on', true);
  RETURN QUERY
  WITH due AS (
    SELECT s.id AS sid, s.tenant_id AS tid, s.workspace_id AS wid, p.id AS pid, c.iso_code::text AS cc, p.collector_type AS ct, p.endpoint_url AS url,
           p.allowed_hosts AS hosts, p.platform_code AS pc, p.language AS lang, p.reliability::text AS rel, p.credibility_baseline AS cred,
           p.min_interval_seconds AS mi, p.max_requests_per_hour AS mr, p.max_bytes AS mb, st.etag AS et, st.last_modified AS lm, st.next_due_at AS due_at
      FROM intelligence.sources s
      JOIN national.public_sources p ON p.id = s.public_source_id AND p.status = 'approved'
      JOIN organisation.tenants tn ON tn.id = s.tenant_id AND tn.status = 'active' AND tn.national_environment_id = p.environment_id
      JOIN national.environments e ON e.id = p.environment_id AND e.status = 'active'
      JOIN global.countries c ON c.id = e.country_id
      LEFT JOIN intelligence.collector_state st ON st.source_id = s.id
     WHERE s.collection_enabled AND s.status = 'active'
       AND (st.next_due_at IS NULL OR st.next_due_at <= now())
       AND EXISTS (SELECT 1 FROM intelligence.collection_tasks t
                    WHERE t.workspace_id = s.workspace_id AND t.tenant_id = s.tenant_id AND t.status = 'active' AND now() BETWEEN t.starts_at AND t.ends_at)
     ORDER BY st.next_due_at NULLS FIRST, s.id
     LIMIT GREATEST(1, LEAST(p_limit, 100))
  ), claimed AS (
    INSERT INTO intelligence.collector_state AS cs (source_id, tenant_id, workspace_id, next_due_at, claimed_at)
    SELECT d.sid, d.tid, d.wid, now() + make_interval(secs => d.mi), now() FROM due d
    ON CONFLICT ON CONSTRAINT collector_state_pkey DO UPDATE SET next_due_at = EXCLUDED.next_due_at, claimed_at = EXCLUDED.claimed_at
     WHERE cs.next_due_at <= now()
    RETURNING cs.source_id
  )
  SELECT d.sid, d.tid, d.wid, d.pid, d.cc, d.ct, d.url, d.hosts, d.pc, d.lang, d.rel, d.cred, d.mi, d.mr, d.mb, d.et, d.lm
    FROM due d JOIN claimed k ON k.source_id = d.sid;
  PERFORM set_config('thyron.collector_claim', '', true);
END
$$;
REVOKE ALL ON FUNCTION intelligence.claim_due_sources(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION intelligence.claim_due_sources(integer) TO thyron_worker;

-- In the source's tenant and workspace context: the active tasks it serves,
-- in their period, whose module is licensed for the workspace.
CREATE OR REPLACE FUNCTION intelligence.collecting_tasks(p_source uuid)
RETURNS TABLE (task_id uuid, module_code text, query_definition jsonb, targets_individuals boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT t.id, t.module_code, t.query_definition, t.targets_individuals
    FROM intelligence.sources s JOIN intelligence.collection_tasks t ON t.workspace_id = s.workspace_id AND t.tenant_id = s.tenant_id
   WHERE s.id = p_source AND s.collection_enabled AND s.status = 'active'
     AND s.tenant_id = security.current_tenant_id() AND s.workspace_id = security.current_workspace_id()
     AND t.status = 'active' AND now() BETWEEN t.starts_at AND t.ends_at
     AND t.module_code <> 'own_mention_monitoring'
     AND security.module_enabled_in(t.module_code, t.workspace_id)
   ORDER BY t.created_at
$$;
REVOKE ALL ON FUNCTION intelligence.collecting_tasks(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION intelligence.collecting_tasks(uuid) TO thyron_worker;

-- One observation per task and content hash: a repeat is reported as a
-- duplicate and records nothing. Otherwise record_observation (0020) does
-- the checks, the retention date and ALR-09.
CREATE OR REPLACE FUNCTION intelligence.record_collected_item(p_task uuid, p_source uuid, p_observed_at timestamptz, p_language text,
    p_content_ref text, p_sha256 text, p_summary text, p_credibility smallint, p_personal boolean)
RETURNS TABLE (observation_id uuid, alert_id uuid, duplicate boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE r record;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM intelligence.sources s WHERE s.id = p_source AND s.collection_enabled) THEN
    RAISE EXCEPTION 'collection is not enabled for the source' USING ERRCODE = 'check_violation', HINT = 'intelligence.source_invalid';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_task::text || ':' || p_sha256, 34));
  IF EXISTS (SELECT 1 FROM intelligence.observations o WHERE o.collection_task_id = p_task AND o.content_sha256 = p_sha256) THEN
    RETURN QUERY SELECT NULL::uuid, NULL::uuid, true;
    RETURN;
  END IF;
  SELECT * INTO r FROM intelligence.record_observation(p_task, p_source, p_observed_at, p_language, p_content_ref, p_sha256, p_summary, p_credibility, p_personal);
  RETURN QUERY SELECT r.observation_id, r.alert_id, false;
END
$$;
REVOKE ALL ON FUNCTION intelligence.record_collected_item(uuid, uuid, timestamptz, text, text, text, text, smallint, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION intelligence.record_collected_item(uuid, uuid, timestamptz, text, text, text, text, smallint, boolean) TO thyron_worker;

-- Records a run and moves the source's state on: the next due time is the
-- minimum interval after a success, and doubles with each consecutive
-- failure or refusal (at most 64 times the interval, and at most a week).
CREATE OR REPLACE FUNCTION intelligence.record_collection_run(p_source uuid, p_started_at timestamptz, p_outcome text, p_reason text,
    p_http_status integer, p_bytes integer, p_requests integer, p_seen integer, p_new integer, p_duplicate integer, p_unmatched integer,
    p_alerts integer, p_detail text, p_etag text, p_last_modified text)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE s record; p record; run uuid; fails integer; ok boolean := p_outcome IN ('collected', 'not_modified');
BEGIN
  SELECT * INTO s FROM intelligence.sources WHERE id = p_source;
  IF s.id IS NULL OR s.public_source_id IS NULL THEN
    RAISE EXCEPTION 'no such collected source in this tenant' USING ERRCODE = 'check_violation', HINT = 'intelligence.source_invalid';
  END IF;
  SELECT * INTO p FROM national.public_sources WHERE id = s.public_source_id;
  INSERT INTO intelligence.collection_runs (tenant_id, workspace_id, source_id, public_source_id, collector_type, started_at, outcome, reason_code,
                                            http_status, bytes, requests, items_seen, items_new, items_duplicate, items_unmatched, alerts_raised, detail)
  VALUES (s.tenant_id, s.workspace_id, s.id, s.public_source_id, p.collector_type, LEAST(p_started_at, now()), p_outcome, p_reason, p_http_status,
          COALESCE(p_bytes, 0), LEAST(COALESCE(p_requests, 0), 32767), COALESCE(p_seen, 0), COALESCE(p_new, 0), COALESCE(p_duplicate, 0),
          COALESCE(p_unmatched, 0), COALESCE(p_alerts, 0), left(p_detail, 500))
  RETURNING id INTO run;
  SELECT CASE WHEN ok THEN 0 ELSE COALESCE((SELECT consecutive_failures FROM intelligence.collector_state WHERE source_id = s.id), 0) + 1 END INTO fails;
  INSERT INTO intelligence.collector_state AS cs (source_id, tenant_id, workspace_id, next_due_at, last_run_at, last_success_at, last_outcome,
                                                  last_reason_code, consecutive_failures, etag, last_modified)
  VALUES (s.id, s.tenant_id, s.workspace_id,
          now() + LEAST(make_interval(secs => p.min_interval_seconds) * power(2, LEAST(fails, 6)), interval '7 days'),
          now(), CASE WHEN ok THEN now() END, p_outcome, p_reason, fails,
          CASE WHEN ok THEN left(p_etag, 500) END, CASE WHEN ok THEN left(p_last_modified, 100) END)
  ON CONFLICT ON CONSTRAINT collector_state_pkey DO UPDATE SET
    next_due_at = EXCLUDED.next_due_at, last_run_at = EXCLUDED.last_run_at,
    last_success_at = COALESCE(EXCLUDED.last_success_at, cs.last_success_at), last_outcome = EXCLUDED.last_outcome,
    last_reason_code = EXCLUDED.last_reason_code, consecutive_failures = EXCLUDED.consecutive_failures,
    etag = CASE WHEN ok THEN COALESCE(EXCLUDED.etag, cs.etag) ELSE cs.etag END,
    last_modified = CASE WHEN ok THEN COALESCE(EXCLUDED.last_modified, cs.last_modified) ELSE cs.last_modified END;
  RETURN run;
END
$$;
REVOKE ALL ON FUNCTION intelligence.record_collection_run(uuid, timestamptz, text, text, integer, integer, integer, integer, integer, integer, integer,
  integer, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION intelligence.record_collection_run(uuid, timestamptz, text, text, integer, integer, integer, integer, integer, integer, integer,
  integer, text, text, text) TO thyron_worker;

-- ---------------------------------------------------------------- stored objects
ALTER TABLE compliance.stored_objects DROP CONSTRAINT stored_objects_purpose_check,
  ADD CONSTRAINT stored_objects_purpose_check CHECK (purpose IN ('evidence', 'export', 'collected'));
ALTER TABLE compliance.tenant_deletion_objects DROP CONSTRAINT tenant_deletion_objects_purpose_check,
  ADD CONSTRAINT tenant_deletion_objects_purpose_check CHECK (purpose IN ('evidence', 'export', 'collected'));

RESET ROLE;
