-- THYRON database migration 0007: analytics, compliance, the tamper-evident
-- audit log and the transactional outbox.
SET ROLE thyron_owner;

-- ------------------------------------------------------------- analytics
-- Aggregates only. No table here may hold individual-level persuasion or
-- voter profiles (NFR-PR-02; source E section 15).
CREATE TABLE analytics.snapshots (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id     uuid NOT NULL,
    workspace_id  uuid NOT NULL,
    snapshot_type text NOT NULL CHECK (snapshot_type IN ('publishing', 'audience', 'engagement', 'monitoring', 'sentiment', 'operations')),
    period_start  timestamptz NOT NULL,
    period_end    timestamptz NOT NULL,
    data          jsonb NOT NULL,
    created_at    timestamptz NOT NULL DEFAULT now(),
    CHECK (period_end > period_start),
    FOREIGN KEY (workspace_id, tenant_id) REFERENCES organisation.workspaces(id, tenant_id)
);

CREATE TABLE analytics.metrics (
    id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    tenant_id    uuid NOT NULL,
    workspace_id uuid NOT NULL,
    metric_code  text NOT NULL,
    dimension    jsonb NOT NULL DEFAULT '{}',
    value        numeric NOT NULL,
    measured_at  timestamptz NOT NULL,
    FOREIGN KEY (workspace_id, tenant_id) REFERENCES organisation.workspaces(id, tenant_id)
);
CREATE INDEX metrics_lookup ON analytics.metrics (tenant_id, workspace_id, metric_code, measured_at DESC);

CREATE TABLE analytics.reports (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id    uuid NOT NULL,
    workspace_id uuid NOT NULL,
    report_type  text NOT NULL,
    title        text NOT NULL,
    storage_ref  text,
    status       text NOT NULL DEFAULT 'requested' CHECK (status IN ('requested', 'generating', 'ready', 'failed')),
    requested_by uuid NOT NULL,
    created_at   timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (workspace_id, tenant_id) REFERENCES organisation.workspaces(id, tenant_id)
);

-- ------------------------------------------------------------- audit log
-- One hash chain per tenant (platform events use the nil UUID). Each row
-- stores the hash of the previous row in its chain; the head table records
-- the latest hash so appends are serialised per chain and truncation of the
-- tail is detectable.
CREATE TABLE compliance.audit_chain_heads (
    chain_id  uuid PRIMARY KEY,
    last_seq  bigint NOT NULL,
    last_hash char(64) NOT NULL
);

CREATE TABLE compliance.audit_events (
    id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    tenant_id    uuid,                     -- NULL for platform-level events
    workspace_id uuid,
    chain_id     uuid NOT NULL,
    seq          bigint NOT NULL,
    actor_type   text NOT NULL CHECK (actor_type IN ('user', 'service', 'ai_agent', 'system')),
    actor_id     uuid,
    action       text NOT NULL,            -- for example content.version.approved
    object_type  text NOT NULL,
    object_id    uuid,
    outcome      text NOT NULL CHECK (outcome IN ('success', 'denied', 'failure')),
    reason       text,
    request_id   text,
    ip_address   inet,
    details      jsonb NOT NULL DEFAULT '{}',
    occurred_at  timestamptz NOT NULL DEFAULT now(),
    prev_hash    char(64) NOT NULL,
    row_hash     char(64) NOT NULL,
    UNIQUE (chain_id, seq)
);
CREATE INDEX audit_events_tenant_time ON compliance.audit_events (tenant_id, occurred_at DESC);
CREATE INDEX audit_events_object ON compliance.audit_events (object_type, object_id);

CREATE OR REPLACE FUNCTION compliance.audit_row_hash(e compliance.audit_events) RETURNS char(64)
LANGUAGE sql IMMUTABLE AS $$
  SELECT encode(public.digest(concat_ws('|',
    e.chain_id, e.seq, e.tenant_id, e.workspace_id, e.actor_type, e.actor_id, e.action,
    e.object_type, e.object_id, e.outcome, e.reason, e.request_id, e.ip_address,
    e.details::text, to_char(e.occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US'),
    e.prev_hash), 'sha256'), 'hex')
$$;

-- SECURITY DEFINER: callers may insert audit rows but may not read or write
-- the chain heads; the function maintains them. Runs as thyron_owner.
CREATE OR REPLACE FUNCTION compliance.chain_audit_event() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE h record;
BEGIN
  IF NEW.tenant_id IS DISTINCT FROM security.current_tenant_id() AND NEW.tenant_id IS NOT NULL THEN
    RAISE EXCEPTION 'audit event tenant does not match the session tenant' USING ERRCODE = 'insufficient_privilege';
  END IF;
  NEW.chain_id := COALESCE(NEW.tenant_id, '00000000-0000-0000-0000-000000000000'::uuid);
  INSERT INTO compliance.audit_chain_heads AS ch (chain_id, last_seq, last_hash)
       VALUES (NEW.chain_id, 0, repeat('0', 64))
  ON CONFLICT (chain_id) DO NOTHING;
  SELECT last_seq, last_hash INTO h FROM compliance.audit_chain_heads
   WHERE chain_id = NEW.chain_id FOR UPDATE;
  NEW.seq         := h.last_seq + 1;
  NEW.prev_hash   := h.last_hash;
  NEW.occurred_at := COALESCE(NEW.occurred_at, now());
  NEW.row_hash    := compliance.audit_row_hash(NEW);
  UPDATE compliance.audit_chain_heads SET last_seq = NEW.seq, last_hash = NEW.row_hash
   WHERE chain_id = NEW.chain_id;
  RETURN NEW;
END
$$;
CREATE TRIGGER audit_events_chain BEFORE INSERT ON compliance.audit_events
  FOR EACH ROW EXECUTE FUNCTION compliance.chain_audit_event();
CREATE TRIGGER audit_events_append_only BEFORE UPDATE OR DELETE ON compliance.audit_events
  FOR EACH ROW EXECUTE FUNCTION security.forbid_change();
-- TRUNCATE bypasses row triggers, so refuse it separately.
CREATE TRIGGER audit_events_no_truncate BEFORE TRUNCATE ON compliance.audit_events
  FOR EACH STATEMENT EXECUTE FUNCTION security.forbid_change();

-- Verifies one chain end to end, including that its last row matches the
-- head. Returns NULL when intact, otherwise the first bad sequence number
-- (or -1 when rows are missing from the tail).
CREATE OR REPLACE FUNCTION compliance.verify_audit_chain(p_chain_id uuid) RETURNS bigint
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE r compliance.audit_events; expected_prev char(64) := repeat('0', 64); expected_seq bigint := 1; h record;
BEGIN
  FOR r IN SELECT * FROM compliance.audit_events WHERE chain_id = p_chain_id ORDER BY seq LOOP
    IF r.seq <> expected_seq OR r.prev_hash <> expected_prev OR r.row_hash <> compliance.audit_row_hash(r) THEN
      RETURN expected_seq;
    END IF;
    expected_prev := r.row_hash;
    expected_seq  := expected_seq + 1;
  END LOOP;
  SELECT last_seq, last_hash INTO h FROM compliance.audit_chain_heads WHERE chain_id = p_chain_id;
  IF h.last_seq IS NOT NULL AND (h.last_seq <> expected_seq - 1 OR h.last_hash <> expected_prev) THEN
    RETURN -1;
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION compliance.verify_audit_chain(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION compliance.verify_audit_chain(uuid) TO thyron_auditor, thyron_worker;

-- ------------------------------------------------------------- compliance
CREATE TABLE compliance.compliance_cases (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id     uuid NOT NULL,
    workspace_id  uuid,
    case_type     text NOT NULL CHECK (case_type IN (
                    'content_review', 'policy_breach', 'misuse_report', 'platform_notice',
                    'legal_request', 'dsr', 'exit', 'audit_finding', 'other')),
    subject_ref   text NOT NULL,
    description   text NOT NULL,
    status        text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'investigating', 'action_required', 'closed')),
    owner_id      uuid NOT NULL,
    due_at        timestamptz,
    opened_at     timestamptz NOT NULL DEFAULT now(),
    closed_at     timestamptz,
    UNIQUE (id, tenant_id),
    CHECK ((status = 'closed') = (closed_at IS NOT NULL)),
    FOREIGN KEY (workspace_id, tenant_id) REFERENCES organisation.workspaces(id, tenant_id)
);

-- Every automated policy decision (allow / block / escalate) that the policy
-- engine makes about content, publishing or collection.
CREATE TABLE compliance.policy_decisions (
    id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    tenant_id    uuid NOT NULL,
    workspace_id uuid,
    policy_code  text NOT NULL,
    policy_version text NOT NULL,
    subject_type text NOT NULL,
    subject_id   uuid NOT NULL,
    decision     text NOT NULL CHECK (decision IN ('allow', 'block', 'escalate')),
    reasons      text[] NOT NULL DEFAULT '{}',
    decided_at   timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER policy_decisions_append_only BEFORE UPDATE OR DELETE ON compliance.policy_decisions
  FOR EACH ROW EXECUTE FUNCTION security.forbid_change();

CREATE TABLE compliance.retention_policies (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id      uuid NOT NULL,
    data_class     text NOT NULL,
    retention_days integer NOT NULL CHECK (retention_days > 0),
    action         text NOT NULL DEFAULT 'delete' CHECK (action IN ('delete', 'anonymise', 'archive')),
    legal_basis    text NOT NULL,
    approved_by    uuid NOT NULL,
    effective_from date NOT NULL,
    UNIQUE (tenant_id, data_class, effective_from)
);

CREATE TABLE compliance.legal_holds (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id   uuid NOT NULL,
    scope       jsonb NOT NULL,          -- object types and ids, or a case
    reason      text NOT NULL,
    placed_by   uuid NOT NULL,
    placed_at   timestamptz NOT NULL DEFAULT now(),
    released_by uuid,
    released_at timestamptz,
    CHECK ((released_at IS NULL) = (released_by IS NULL))
);

CREATE TABLE compliance.data_subject_requests (
    id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id          uuid NOT NULL,
    compliance_case_id uuid NOT NULL,
    request_type       text NOT NULL CHECK (request_type IN ('access', 'rectification', 'erasure', 'restriction', 'portability', 'objection')),
    received_at        timestamptz NOT NULL DEFAULT now(),
    due_at             timestamptz NOT NULL,
    identity_verified  boolean NOT NULL DEFAULT false,
    status             text NOT NULL DEFAULT 'received' CHECK (status IN ('received', 'verifying', 'in_progress', 'completed', 'refused', 'extended')),
    response_ref       text,
    completed_at       timestamptz,
    -- NFR-PR-03: due within 30 days unless formally extended.
    CHECK (status = 'extended' OR due_at <= received_at + interval '30 days'),
    FOREIGN KEY (compliance_case_id, tenant_id) REFERENCES compliance.compliance_cases(id, tenant_id)
);

-- ------------------------------------------------------------- outbox
-- Transactional outbox (source F section 4): services write the event in the
-- same transaction as the state change; the relay publishes to NATS
-- JetStream and marks it published. The envelope matches
-- packages/contracts/events/event-envelope.schema.json.
CREATE TABLE events.outbox (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id      uuid,
    workspace_id   uuid,
    event_type     text NOT NULL CHECK (event_type ~ '^[a-z]+(\.[a-z_]+)+$'),
    event_version  smallint NOT NULL DEFAULT 1,
    aggregate_type text NOT NULL,
    aggregate_id   uuid NOT NULL,
    correlation_id text,
    actor_type     text NOT NULL DEFAULT 'system' CHECK (actor_type IN ('user', 'service', 'ai_agent', 'system')),
    actor_id       text,                  -- user id, service name or AI agent code (specification 05 section 4.2)
    payload        jsonb NOT NULL,
    occurred_at    timestamptz NOT NULL DEFAULT now(),
    published_at   timestamptz,
    attempts       integer NOT NULL DEFAULT 0,
    last_error     text
);
CREATE INDEX outbox_unpublished ON events.outbox (occurred_at) WHERE published_at IS NULL;

-- Idempotent consumers record what they have processed (NFR-RL-04).
CREATE TABLE events.processed_events (
    consumer     text NOT NULL,
    event_id     uuid NOT NULL,
    processed_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (consumer, event_id)
);

RESET ROLE;
