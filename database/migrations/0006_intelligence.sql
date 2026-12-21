-- THYRON database migration 0006: intelligence and operations modules
-- (public-sector intelligence, threat detection, crime intelligence, media
-- monitoring, evidence, incident management). Specification 19.
-- Safeguards enforced here, not only in application code:
--   * collection that targets individuals needs an active legal authorisation
--     covering its purpose and period (specification 09; source E section 15);
--   * consequential findings stay pending_review until a second person reviews;
--   * evidence is immutable and its custody log is append-only and hash-chained;
--   * case material is visible only to people granted access to that case.
SET ROLE thyron_owner;

-- ------------------------------------------------------------- legal basis
CREATE TABLE intelligence.legal_authorisations (
    id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id          uuid NOT NULL,
    workspace_id       uuid NOT NULL,
    reference          text NOT NULL,
    legal_basis        text NOT NULL,
    issuing_authority  text NOT NULL,
    purpose            text NOT NULL,
    permitted_modules  text[] NOT NULL CHECK (cardinality(permitted_modules) > 0),
    permits_individuals boolean NOT NULL DEFAULT false,
    subject_scope      text NOT NULL,
    valid_from         date NOT NULL,
    valid_until        date NOT NULL,
    status             text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'expired', 'revoked')),
    recorded_by        uuid NOT NULL,
    verified_by        uuid,
    document_ref       text NOT NULL,
    created_at         timestamptz NOT NULL DEFAULT now(),
    UNIQUE (id, tenant_id),
    UNIQUE (tenant_id, reference),
    CHECK (valid_until >= valid_from),
    -- An authorisation is recorded by one person and verified by another.
    CHECK (status <> 'active' OR (verified_by IS NOT NULL AND verified_by <> recorded_by)),
    FOREIGN KEY (workspace_id, tenant_id) REFERENCES organisation.workspaces(id, tenant_id)
);

-- ------------------------------------------------------------- sources
CREATE TABLE intelligence.sources (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id     uuid NOT NULL,
    workspace_id  uuid NOT NULL,
    source_type   text NOT NULL CHECK (source_type IN (
                    'public_web', 'news_media', 'official_platform_api', 'public_social_post',
                    'licensed_feed', 'partner_feed', 'internal_report', 'citizen_submission')),
    name          text NOT NULL,
    access_terms  text NOT NULL,   -- the licence or terms under which it may be used
    reliability   char(1) CHECK (reliability IN ('A', 'B', 'C', 'D', 'E', 'F')),  -- admiralty scale
    status        text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'retired')),
    created_at    timestamptz NOT NULL DEFAULT now(),
    UNIQUE (id, tenant_id),
    FOREIGN KEY (workspace_id, tenant_id) REFERENCES organisation.workspaces(id, tenant_id)
);

-- ------------------------------------------------------------- collection
CREATE TABLE intelligence.collection_tasks (
    id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id           uuid NOT NULL,
    workspace_id        uuid NOT NULL,
    module_code         text NOT NULL REFERENCES global.service_modules(code),
    purpose             text NOT NULL,
    query_definition    jsonb NOT NULL,
    targets_individuals boolean NOT NULL DEFAULT false,
    authorisation_id    uuid,
    starts_at           timestamptz NOT NULL DEFAULT now(),
    ends_at             timestamptz NOT NULL,
    status              text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'paused', 'ended', 'stopped')),
    created_by          uuid NOT NULL,
    created_at          timestamptz NOT NULL DEFAULT now(),
    UNIQUE (id, tenant_id),
    CHECK (ends_at > starts_at),
    CHECK (NOT targets_individuals OR authorisation_id IS NOT NULL),
    FOREIGN KEY (workspace_id, tenant_id)     REFERENCES organisation.workspaces(id, tenant_id),
    FOREIGN KEY (authorisation_id, tenant_id) REFERENCES intelligence.legal_authorisations(id, tenant_id)
);

CREATE OR REPLACE FUNCTION intelligence.check_collection_task() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE a record; needs_auth boolean;
BEGIN
  IF NEW.status <> 'active' THEN
    RETURN NEW;
  END IF;
  IF NOT security.module_enabled(NEW.module_code) THEN
    RAISE EXCEPTION 'module % is not licensed for this tenant or workspace', NEW.module_code
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT requires_legal_authorisation INTO needs_auth FROM global.service_modules WHERE code = NEW.module_code;
  IF NEW.targets_individuals OR needs_auth THEN
    SELECT * INTO a FROM intelligence.legal_authorisations WHERE id = NEW.authorisation_id;
    IF a.id IS NULL OR a.status <> 'active' THEN
      RAISE EXCEPTION 'collection requires an active legal authorisation' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NOT NEW.module_code = ANY (a.permitted_modules) THEN
      RAISE EXCEPTION 'legal authorisation % does not cover module %', a.reference, NEW.module_code
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.targets_individuals AND NOT a.permits_individuals THEN
      RAISE EXCEPTION 'legal authorisation % does not permit collection on individuals', a.reference
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.starts_at::date < a.valid_from OR NEW.ends_at::date > a.valid_until THEN
      RAISE EXCEPTION 'collection period falls outside legal authorisation %', a.reference
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER collection_tasks_check BEFORE INSERT OR UPDATE ON intelligence.collection_tasks
  FOR EACH ROW EXECUTE FUNCTION intelligence.check_collection_task();

-- Observations are what collection returns: public items, reports, signals.
CREATE TABLE intelligence.observations (
    id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id          uuid NOT NULL,
    workspace_id       uuid NOT NULL,
    collection_task_id uuid,
    source_id          uuid NOT NULL,
    observed_at        timestamptz NOT NULL,
    language           text,              -- BCP 47
    content_ref        text NOT NULL,     -- object-storage reference
    content_sha256     char(64) NOT NULL,
    summary            text,
    credibility        smallint CHECK (credibility BETWEEN 1 AND 6),
    contains_personal_data boolean NOT NULL DEFAULT false,
    retention_until    date NOT NULL,
    created_at         timestamptz NOT NULL DEFAULT now(),
    UNIQUE (id, tenant_id),
    FOREIGN KEY (workspace_id, tenant_id)       REFERENCES organisation.workspaces(id, tenant_id),
    FOREIGN KEY (collection_task_id, tenant_id) REFERENCES intelligence.collection_tasks(id, tenant_id),
    FOREIGN KEY (source_id, tenant_id)          REFERENCES intelligence.sources(id, tenant_id)
);

CREATE TABLE intelligence.threat_indicators (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id      uuid NOT NULL,
    workspace_id   uuid NOT NULL,
    indicator_type text NOT NULL CHECK (indicator_type IN (
                     'disinformation_narrative', 'impersonation', 'coordinated_inauthentic_behaviour',
                     'phishing_domain', 'malicious_url', 'threat_to_staff', 'threat_to_facility',
                     'public_safety', 'cyber', 'other')),
    value          text NOT NULL,
    confidence     smallint NOT NULL CHECK (confidence BETWEEN 0 AND 100),
    first_seen     timestamptz NOT NULL DEFAULT now(),
    last_seen      timestamptz NOT NULL DEFAULT now(),
    status         text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'expired', 'false_positive')),
    UNIQUE (id, tenant_id),
    UNIQUE (tenant_id, workspace_id, indicator_type, value),
    FOREIGN KEY (workspace_id, tenant_id) REFERENCES organisation.workspaces(id, tenant_id)
);

CREATE TABLE intelligence.alerts (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id      uuid NOT NULL,
    workspace_id   uuid NOT NULL,
    module_code    text NOT NULL REFERENCES global.service_modules(code),
    severity       text NOT NULL CHECK (severity IN ('info', 'low', 'medium', 'high', 'critical')),
    title          text NOT NULL,
    observation_id uuid,
    indicator_id   uuid,
    generated_by   text NOT NULL CHECK (generated_by IN ('rule', 'ai_agent', 'analyst')),
    status         text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'acknowledged', 'escalated', 'dismissed', 'closed')),
    assigned_to    uuid,
    created_at     timestamptz NOT NULL DEFAULT now(),
    UNIQUE (id, tenant_id),
    FOREIGN KEY (workspace_id, tenant_id)   REFERENCES organisation.workspaces(id, tenant_id),
    FOREIGN KEY (observation_id, tenant_id) REFERENCES intelligence.observations(id, tenant_id),
    FOREIGN KEY (indicator_id, tenant_id)   REFERENCES intelligence.threat_indicators(id, tenant_id)
);

-- ------------------------------------------------------------- cases
CREATE TABLE intelligence.cases (
    id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id          uuid NOT NULL,
    workspace_id       uuid NOT NULL,
    case_number        text NOT NULL,
    case_type          text NOT NULL CHECK (case_type IN (
                         'threat_assessment', 'disinformation', 'crime_intelligence',
                         'public_safety', 'compliance', 'other')),
    title              text NOT NULL,
    classification     text NOT NULL DEFAULT 'restricted' CHECK (classification IN ('internal', 'restricted', 'confidential', 'secret')),
    authorisation_id   uuid,
    lead_investigator  uuid NOT NULL REFERENCES identity.users(id),
    status             text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'suspended', 'closed', 'archived')),
    opened_at          timestamptz NOT NULL DEFAULT now(),
    closed_at          timestamptz,
    UNIQUE (id, tenant_id),
    UNIQUE (tenant_id, case_number),
    CHECK (case_type <> 'crime_intelligence' OR authorisation_id IS NOT NULL),
    CHECK ((status IN ('closed', 'archived')) = (closed_at IS NOT NULL)),
    FOREIGN KEY (workspace_id, tenant_id)     REFERENCES organisation.workspaces(id, tenant_id),
    FOREIGN KEY (authorisation_id, tenant_id) REFERENCES intelligence.legal_authorisations(id, tenant_id)
);

CREATE TABLE intelligence.case_access_grants (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id    uuid NOT NULL,
    workspace_id uuid NOT NULL,
    case_id      uuid NOT NULL,
    user_id      uuid NOT NULL REFERENCES identity.users(id),
    access_level text NOT NULL CHECK (access_level IN ('read', 'contribute', 'manage')),
    granted_by   uuid NOT NULL,
    granted_at   timestamptz NOT NULL DEFAULT now(),
    expires_at   timestamptz,
    revoked_at   timestamptz,
    UNIQUE (case_id, user_id),
    FOREIGN KEY (case_id, tenant_id) REFERENCES intelligence.cases(id, tenant_id)
);

-- True when the current actor leads the case or holds an unexpired,
-- unrevoked grant. SECURITY DEFINER so that the check itself can read the
-- grants table; it still filters by the current tenant.
CREATE OR REPLACE FUNCTION security.has_case_access(p_case_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM intelligence.cases c
     WHERE c.id = p_case_id
       AND c.tenant_id = security.current_tenant_id()
       AND c.lead_investigator = security.current_actor_id()
  ) OR EXISTS (
    SELECT 1 FROM intelligence.case_access_grants g
     WHERE g.case_id = p_case_id
       AND g.tenant_id = security.current_tenant_id()
       AND g.user_id = security.current_actor_id()
       AND g.revoked_at IS NULL
       AND (g.expires_at IS NULL OR g.expires_at > now())
  )
$$;
REVOKE ALL ON FUNCTION security.has_case_access(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION security.has_case_access(uuid) TO thyron_app, thyron_worker, thyron_auditor;

-- ------------------------------------------------------------- findings
CREATE TABLE intelligence.findings (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id      uuid NOT NULL,
    workspace_id   uuid NOT NULL,
    case_id        uuid NOT NULL,
    statement      text NOT NULL,
    confidence     text NOT NULL CHECK (confidence IN ('low', 'moderate', 'high')),
    consequential  boolean NOT NULL DEFAULT true,
    ai_assisted    boolean NOT NULL DEFAULT false,
    status         text NOT NULL DEFAULT 'pending_review' CHECK (status IN ('draft', 'pending_review', 'released', 'withdrawn')),
    created_by     uuid NOT NULL,
    reviewed_by    uuid,
    reviewed_at    timestamptz,
    created_at     timestamptz NOT NULL DEFAULT now(),
    UNIQUE (id, tenant_id),
    -- A consequential finding is released only after review by a second person.
    CHECK (status <> 'released' OR NOT consequential
           OR (reviewed_by IS NOT NULL AND reviewed_by <> created_by AND reviewed_at IS NOT NULL)),
    FOREIGN KEY (case_id, tenant_id) REFERENCES intelligence.cases(id, tenant_id)
);

-- ------------------------------------------------------------- evidence
CREATE TABLE intelligence.evidence_items (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id        uuid NOT NULL,
    workspace_id     uuid NOT NULL,
    case_id          uuid NOT NULL,
    evidence_number  text NOT NULL,
    description      text NOT NULL,
    source_id        uuid,
    observation_id   uuid,
    storage_ref      text NOT NULL,       -- write-once object storage
    sha256           char(64) NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
    size_bytes       bigint NOT NULL CHECK (size_bytes >= 0),
    acquired_at      timestamptz NOT NULL,
    acquired_by      uuid NOT NULL,
    acquisition_method text NOT NULL,
    created_at       timestamptz NOT NULL DEFAULT now(),
    UNIQUE (id, tenant_id),
    UNIQUE (tenant_id, evidence_number),
    FOREIGN KEY (case_id, tenant_id)        REFERENCES intelligence.cases(id, tenant_id),
    FOREIGN KEY (source_id, tenant_id)      REFERENCES intelligence.sources(id, tenant_id),
    FOREIGN KEY (observation_id, tenant_id) REFERENCES intelligence.observations(id, tenant_id)
);
CREATE TRIGGER evidence_items_immutable BEFORE UPDATE OR DELETE ON intelligence.evidence_items
  FOR EACH ROW EXECUTE FUNCTION security.forbid_change();

-- Chain of custody: every handling of an evidence item is one row. Each row
-- carries the hash of the previous row for the same item, so a removed or
-- edited row breaks the chain (verified by intelligence.verify_custody_chain).
CREATE TABLE intelligence.custody_events (
    id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    tenant_id     uuid NOT NULL,
    workspace_id  uuid NOT NULL,
    evidence_id   uuid NOT NULL,
    seq           integer NOT NULL,
    action        text NOT NULL CHECK (action IN (
                    'acquired', 'registered', 'accessed', 'copied', 'transferred',
                    'analysed', 'exported', 'sealed', 'returned', 'disposed')),
    actor_id      uuid NOT NULL,
    from_custodian uuid,
    to_custodian  uuid,
    observed_sha256 char(64) NOT NULL,
    reason        text NOT NULL,
    occurred_at   timestamptz NOT NULL DEFAULT now(),
    prev_hash     char(64) NOT NULL,
    row_hash      char(64) NOT NULL,
    UNIQUE (evidence_id, seq),
    FOREIGN KEY (evidence_id, tenant_id) REFERENCES intelligence.evidence_items(id, tenant_id)
);

CREATE OR REPLACE FUNCTION intelligence.custody_row_hash(e intelligence.custody_events) RETURNS char(64)
LANGUAGE sql IMMUTABLE AS $$
  SELECT encode(public.digest(concat_ws('|',
    e.tenant_id, e.evidence_id, e.seq, e.action, e.actor_id, e.from_custodian, e.to_custodian,
    e.observed_sha256, e.reason, to_char(e.occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US'),
    e.prev_hash), 'sha256'), 'hex')
$$;

CREATE OR REPLACE FUNCTION intelligence.chain_custody_event() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE last record; item_hash char(64);
BEGIN
  -- Serialise appends for one item.
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.evidence_id::text, 0));
  SELECT seq, row_hash INTO last FROM intelligence.custody_events
   WHERE evidence_id = NEW.evidence_id ORDER BY seq DESC LIMIT 1;
  SELECT sha256 INTO item_hash FROM intelligence.evidence_items WHERE id = NEW.evidence_id;
  IF NEW.observed_sha256 <> item_hash THEN
    RAISE EXCEPTION 'evidence % hash mismatch: integrity failure must be raised as an incident', NEW.evidence_id
      USING ERRCODE = 'data_exception';
  END IF;
  NEW.seq       := COALESCE(last.seq, 0) + 1;
  NEW.prev_hash := COALESCE(last.row_hash, repeat('0', 64));
  NEW.occurred_at := COALESCE(NEW.occurred_at, now());
  NEW.row_hash  := intelligence.custody_row_hash(NEW);
  RETURN NEW;
END
$$;
CREATE TRIGGER custody_events_chain BEFORE INSERT ON intelligence.custody_events
  FOR EACH ROW EXECUTE FUNCTION intelligence.chain_custody_event();
CREATE TRIGGER custody_events_append_only BEFORE UPDATE OR DELETE ON intelligence.custody_events
  FOR EACH ROW EXECUTE FUNCTION security.forbid_change();

-- Returns the first broken sequence number for an item, or NULL when intact.
CREATE OR REPLACE FUNCTION intelligence.verify_custody_chain(p_evidence_id uuid) RETURNS integer
LANGUAGE plpgsql STABLE AS $$
DECLARE r intelligence.custody_events; expected_prev char(64) := repeat('0', 64); expected_seq integer := 1;
BEGIN
  FOR r IN SELECT * FROM intelligence.custody_events WHERE evidence_id = p_evidence_id ORDER BY seq LOOP
    IF r.seq <> expected_seq OR r.prev_hash <> expected_prev OR r.row_hash <> intelligence.custody_row_hash(r) THEN
      RETURN expected_seq;
    END IF;
    expected_prev := r.row_hash;
    expected_seq := expected_seq + 1;
  END LOOP;
  RETURN NULL;
END
$$;

-- ------------------------------------------------------------- incidents
CREATE TABLE intelligence.incidents (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id     uuid NOT NULL,
    workspace_id  uuid NOT NULL,
    incident_number text NOT NULL,
    title         text NOT NULL,
    severity      text NOT NULL CHECK (severity IN ('SEV1', 'SEV2', 'SEV3', 'SEV4')),
    category      text NOT NULL CHECK (category IN (
                    'public_safety', 'disinformation', 'account_compromise', 'unauthorised_publication',
                    'data_breach', 'service_outage', 'threat_to_staff', 'other')),
    case_id       uuid,
    commander_id  uuid NOT NULL REFERENCES identity.users(id),
    status        text NOT NULL DEFAULT 'declared' CHECK (status IN ('declared', 'responding', 'stabilised', 'resolved', 'closed')),
    declared_at   timestamptz NOT NULL DEFAULT now(),
    resolved_at   timestamptz,
    review_due    date,
    UNIQUE (id, tenant_id),
    UNIQUE (tenant_id, incident_number),
    CHECK (status NOT IN ('resolved', 'closed') OR resolved_at IS NOT NULL),
    -- SEV1 and SEV2 incidents need a post-incident review date before closure.
    CHECK (status <> 'closed' OR severity NOT IN ('SEV1', 'SEV2') OR review_due IS NOT NULL),
    FOREIGN KEY (workspace_id, tenant_id) REFERENCES organisation.workspaces(id, tenant_id),
    FOREIGN KEY (case_id, tenant_id)      REFERENCES intelligence.cases(id, tenant_id)
);

CREATE TABLE intelligence.incident_actions (
    id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    tenant_id    uuid NOT NULL,
    workspace_id uuid NOT NULL,
    incident_id  uuid NOT NULL,
    action_type  text NOT NULL CHECK (action_type IN (
                   'declared', 'severity_changed', 'assigned', 'containment', 'communication',
                   'escalation', 'decision', 'resolved', 'closed', 'note')),
    description  text NOT NULL,
    actor_id     uuid NOT NULL,
    occurred_at  timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (incident_id, tenant_id) REFERENCES intelligence.incidents(id, tenant_id)
);
CREATE TRIGGER incident_actions_append_only BEFORE UPDATE OR DELETE ON intelligence.incident_actions
  FOR EACH ROW EXECUTE FUNCTION security.forbid_change();

RESET ROLE;
