-- THYRON database migration 0028: evidence on object-locked storage and
-- verified deletion after exit (milestone M14; ADR-0033, ADR-0035;
-- specification 19 §6, 22 §4, §7, §9; NFR-PO-04).
--
--   * Stored objects. Every object the API writes to the write-once store
--     (evidence originals, data export files) is recorded with its hash,
--     size, store, object version, retention (object lock, compliance mode)
--     and legal hold, as the store reported them after the write. Evidence
--     items record the object version they were registered from, and the
--     registration custody event names it, so the version is in the hashed
--     custody chain.
--   * Deletion after exit. Once the customer has confirmed receipt of its
--     exit export and the 30-day clock has ended (or a later date the
--     contract sets), THYRON staff schedule the deletion of the customer's
--     live data. It is refused while any legal hold is in force (the holds
--     are named). The workers' login executes it in bounded batches per
--     table, the tables found from the schema as for the export: every
--     tenant table is deleted unless compliance.deletion_rules retains it
--     with its reason (statutory commercial and billing records, the audit
--     chain, the tombstone of the customer, the exit record and this
--     process) or anonymises it (people who belong to no other customer).
--     Row counts before and after are recorded per table; no retained row
--     may point at a deleted one. Objects under object lock cannot be
--     deleted before their retention ends: each is listed with its state
--     (retained until its date, awaiting the bucket's lifecycle, under an
--     object legal hold, or absent). Cryptographic erasure of a per-tenant
--     data key is a step a person performs with the key service; staff
--     record what was done and its evidence, the database never claims it.
--     Staff then issue the deletion certificate: canonical JSON the database
--     checks against what it recorded, and stores with its SHA-256. The
--     customer's owners (by the hash of their sign-in subject, captured
--     before their records were anonymised) read it for as long as the
--     tombstone remains.
SET ROLE thyron_owner;

-- ================================================================ stored objects
ALTER TABLE intelligence.evidence_items
  ADD COLUMN storage_version_id text CHECK (storage_version_id ~ '^[A-Za-z0-9._:+/=-]+$' AND length(storage_version_id) <= 1024);

CREATE TABLE compliance.stored_objects (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id      uuid NOT NULL REFERENCES organisation.tenants(id),
    ref            text NOT NULL CHECK (ref ~ '^worm://evidence/[0-9a-f-]{36}/[0-9a-f]{64}$'),
    sha256         char(64) NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
    size_bytes     bigint NOT NULL CHECK (size_bytes >= 0),
    purpose        text NOT NULL CHECK (purpose IN ('evidence', 'export')),
    backend        text NOT NULL CHECK (backend IN ('fs', 's3')),
    version_id     text CHECK (version_id ~ '^[A-Za-z0-9._:+/=-]+$' AND length(version_id) <= 1024),
    retention_mode text CHECK (retention_mode IN ('COMPLIANCE', 'GOVERNANCE')),
    retain_until   timestamptz,
    legal_hold     boolean NOT NULL DEFAULT false,
    stored_at      timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, ref),
    CHECK (ref = 'worm://evidence/' || tenant_id || '/' || sha256),
    CHECK ((retention_mode IS NULL) = (retain_until IS NULL)),
    CHECK (backend <> 's3' OR (version_id IS NOT NULL AND retention_mode = 'COMPLIANCE'))
);
CREATE TRIGGER stored_objects_append_only BEFORE UPDATE OR DELETE ON compliance.stored_objects
  FOR EACH ROW EXECUTE FUNCTION security.forbid_change();
ALTER TABLE compliance.stored_objects ENABLE ROW LEVEL SECURITY;
ALTER TABLE compliance.stored_objects FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON compliance.stored_objects FOR ALL TO thyron_app, thyron_worker, thyron_owner
  USING (tenant_id = security.current_tenant_id()) WITH CHECK (tenant_id = security.current_tenant_id());
REVOKE ALL ON compliance.stored_objects FROM thyron_app, thyron_worker;
GRANT SELECT, INSERT ON compliance.stored_objects TO thyron_app, thyron_worker;

-- Whether a legal hold in force covers a case (by the case, its workspace or
-- its evidence): its new evidence objects are then written under an object
-- legal hold as well. In the caller's tenant, whoever may see the holds.
CREATE OR REPLACE FUNCTION compliance.case_under_hold(p_case uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM compliance.legal_holds h JOIN intelligence.cases c ON c.tenant_id = h.tenant_id AND c.id = p_case
     WHERE h.tenant_id = security.current_tenant_id() AND h.released_at IS NULL
       AND (h.scope ->> 'case_id' = c.id::text OR h.scope ->> 'workspace_id' = c.workspace_id::text
            OR EXISTS (SELECT 1 FROM intelligence.evidence_items e WHERE e.tenant_id = h.tenant_id AND e.case_id = c.id
                         AND h.scope -> 'evidence_ids' ? e.id::text)))
$$;
REVOKE ALL ON FUNCTION compliance.case_under_hold(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION compliance.case_under_hold(uuid) TO thyron_app;

-- Registration names the object version it was registered from (in the hashed custody chain).
CREATE OR REPLACE FUNCTION intelligence.record_registration() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('thyron.evidence_registration', NEW.id::text, true);
  INSERT INTO intelligence.custody_events (tenant_id, workspace_id, evidence_id, action, actor_id, observed_sha256, reason, seq, prev_hash, row_hash)
  VALUES (NEW.tenant_id, NEW.workspace_id, NEW.id, 'registered', COALESCE(NEW.registered_by, NEW.acquired_by), NEW.sha256,
          'Registered as ' || NEW.evidence_number || ' (' || NEW.acquisition_method || ')'
            || CASE WHEN NEW.storage_version_id IS NOT NULL THEN '; object version ' || NEW.storage_version_id ELSE '' END, 0, '', '');
  PERFORM set_config('thyron.evidence_registration', '', true);
  RETURN NULL;
END
$$;

-- ================================================================ what deletion keeps
-- Every tenant table is deleted after exit unless it is listed here:
-- 'retain' keeps all of the tenant's rows, 'anonymise' keeps them without
-- what identifies a person, 'partial' keeps only the rows matching
-- keep_where (a condition on the row, alias t). Specification 22 §9: live
-- data is deleted except legal holds and statutory records; §4 for the
-- periods.
CREATE TABLE compliance.deletion_rules (
    table_name  text PRIMARY KEY CHECK (table_name ~ '^[a-z_]+\.[a-z][a-z0-9_]*$'),
    disposition text NOT NULL CHECK (disposition IN ('retain', 'anonymise', 'partial')),
    keep_where  text CHECK (keep_where IS NULL OR length(keep_where) BETWEEN 5 AND 500),
    reason      text NOT NULL CHECK (length(reason) BETWEEN 10 AND 500),
    CHECK ((disposition = 'partial') = (keep_where IS NOT NULL))
);
INSERT INTO compliance.deletion_rules (table_name, disposition, keep_where, reason) VALUES
  ('organisation.tenants', 'retain', NULL,
   'The customer''s tombstone: the party to the retained commercial records and to this deletion certificate'),
  ('identity.users', 'anonymise', NULL,
   'People who belong to no other customer: name, e-mail and sign-in identity removed; the record stays as the pseudonymous id the audit chain names (22 §4)'),
  ('compliance.audit_events', 'retain', NULL,
   'Audit events are kept for their retention period (22 §4: 7 years, then the partition is dropped after a chain checkpoint); their actors are pseudonymous once people are anonymised'),
  ('compliance.audit_chain_heads', 'retain', NULL, 'The head of the retained audit chain, so that its completeness stays verifiable'),
  ('compliance.compliance_cases', 'partial', 't.case_type = ''exit''',
   'The exit compliance case only: the record of the termination that the retained export record names'),
  ('commercial.data_export_requests', 'retain', NULL,
   'The record of the exit export whose confirmed receipt started the deletion clock (NFR-PO-04)'),
  ('compliance.tenant_deletions', 'retain', NULL, 'This deletion process and its certificate'),
  ('compliance.tenant_deletion_tables', 'retain', NULL, 'The tables and row counts the deletion certificate lists'),
  ('compliance.tenant_deletion_objects', 'retain', NULL, 'The stored objects and their retention the deletion certificate lists'),
  ('billing.invoices', 'retain', NULL, 'Commercial and billing records: 10 years after the contract ends, per tax law (22 §4); THYRON''s own records'),
  ('billing.payments', 'retain', NULL, 'Commercial and billing records: 10 years after the contract ends, per tax law (22 §4); THYRON''s own records'),
  ('commercial.contracts', 'retain', NULL, 'Commercial records: 10 years after the contract ends (22 §4); THYRON''s own records'),
  ('commercial.contract_amendments', 'retain', NULL, 'Commercial records: 10 years after the contract ends (22 §4); THYRON''s own records'),
  ('commercial.contract_documents', 'retain', NULL, 'Commercial records: 10 years after the contract ends (22 §4); THYRON''s own records'),
  ('commercial.contract_milestones', 'retain', NULL, 'Commercial records: 10 years after the contract ends (22 §4); THYRON''s own records'),
  ('commercial.licences', 'retain', NULL, 'Commercial records: 10 years after the contract ends (22 §4); THYRON''s own records'),
  ('commercial.licence_entitlements', 'retain', NULL, 'Commercial records: what the licence covered, 10 years after the contract ends (22 §4)'),
  ('commercial.maintenance_periods', 'retain', NULL, 'Commercial records: 10 years after the contract ends (22 §4); THYRON''s own records'),
  ('commercial.sla_commitments', 'retain', NULL, 'Commercial records: 10 years after the contract ends (22 §4); THYRON''s own records'),
  ('commercial.usage_limits', 'retain', NULL, 'Commercial records: 10 years after the contract ends (22 §4); THYRON''s own records'),
  ('commercial.usage_records', 'retain', NULL, 'Usage metadata kept as billing evidence (22 §4: AI usage metadata 7 years; commercial records 10 years)'),
  ('commercial.platform_addon_approvals', 'retain', NULL, 'Commercial records: the approval of a charged add-on, 10 years after the contract ends (22 §4)'),
  ('commercial.deployment_registrations', 'retain', NULL, 'Where the customer''s data was kept and processed (C-009): a commercial and legal record, never deleted'),
  ('commercial.deployment_registration_changes', 'retain', NULL, 'The append-only history of the deployment registration: a commercial and legal record');
CREATE TRIGGER deletion_rules_fixed BEFORE INSERT OR UPDATE OR DELETE ON compliance.deletion_rules
  FOR EACH ROW EXECUTE FUNCTION security.forbid_change();
ALTER TABLE compliance.deletion_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE compliance.deletion_rules FORCE ROW LEVEL SECURITY;
CREATE POLICY catalogue_read ON compliance.deletion_rules FOR SELECT TO thyron_owner, thyron_worker, thyron_platform_admin USING (true);
REVOKE ALL ON compliance.deletion_rules FROM PUBLIC;
INSERT INTO compliance.export_exclusions (table_name, column_name, reason) VALUES
  ('compliance.deletion_rules', NULL, 'The platform''s catalogue of what deletion after exit keeps; not customer data');
GRANT SELECT ON compliance.deletion_rules TO thyron_worker, thyron_platform_admin;

-- ================================================================ the deletion process
CREATE TABLE compliance.tenant_deletions (
    id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id          uuid NOT NULL UNIQUE REFERENCES organisation.tenants(id),
    export_id          uuid NOT NULL,
    export_manifest_sha256 char(64) NOT NULL CHECK (export_manifest_sha256 ~ '^[0-9a-f]{64}$'),
    export_confirmed_at timestamptz NOT NULL,
    status             text NOT NULL CHECK (status IN ('scheduled', 'blocked', 'executing', 'executed', 'completed')),
    deletion_due_at    timestamptz NOT NULL,
    execute_after      timestamptz NOT NULL,
    contract_reference text CHECK (length(contract_reference) BETWEEN 2 AND 200),
    schedule_reason    text NOT NULL CHECK (length(schedule_reason) BETWEEN 5 AND 500),
    scheduled_by       uuid NOT NULL REFERENCES global.platform_operators(id),
    scheduled_at       timestamptz NOT NULL DEFAULT now(),
    blocked_at         timestamptz,
    blocking_holds     jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(blocking_holds) = 'array'),
    started_at         timestamptz,
    executed_at        timestamptz,
    executed_by        text CHECK (executed_by ~ '^[a-z][a-z0-9-]{2,60}$'),
    batch_xid          bigint,
    reader_subjects    text[] NOT NULL DEFAULT '{}' CHECK (reader_subjects <@ ARRAY[]::text[] OR array_to_string(reader_subjects, ',') ~ '^[0-9a-f]{64}(,[0-9a-f]{64})*$'),
    holds_at_execution jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(holds_at_execution) = 'array'),
    key_outcome        text NOT NULL DEFAULT 'pending' CHECK (key_outcome IN ('pending', 'scheduled_for_destruction', 'destroyed', 'not_applicable')),
    key_id             text CHECK (length(key_id) BETWEEN 1 AND 2048),
    key_destroy_at     timestamptz,
    key_evidence       text CHECK (length(key_evidence) BETWEEN 5 AND 2000),
    key_recorded_by    uuid REFERENCES global.platform_operators(id),
    key_recorded_at    timestamptz,
    certificate        jsonb CHECK (certificate IS NULL OR jsonb_typeof(certificate) = 'object'),
    certificate_sha256 char(64) CHECK (certificate_sha256 ~ '^[0-9a-f]{64}$'),
    completed_by       uuid REFERENCES global.platform_operators(id),
    completed_at       timestamptz,
    UNIQUE (id, tenant_id),
    FOREIGN KEY (export_id, tenant_id) REFERENCES commercial.data_export_requests(id, tenant_id),
    CHECK (execute_after >= deletion_due_at),
    CHECK (execute_after = deletion_due_at OR contract_reference IS NOT NULL),
    CHECK ((status = 'blocked') = (blocked_at IS NOT NULL)),
    CHECK (status NOT IN ('executing', 'executed', 'completed') OR started_at IS NOT NULL),
    CHECK ((status IN ('executed', 'completed')) = (executed_at IS NOT NULL)),
    CHECK ((status = 'completed') = (certificate IS NOT NULL AND certificate_sha256 IS NOT NULL AND completed_at IS NOT NULL)),
    CHECK ((key_outcome = 'pending') = (key_recorded_at IS NULL)),
    CHECK (key_outcome <> 'scheduled_for_destruction' OR (key_id IS NOT NULL AND key_destroy_at IS NOT NULL AND key_evidence IS NOT NULL)),
    CHECK (key_outcome <> 'destroyed' OR (key_id IS NOT NULL AND key_evidence IS NOT NULL))
);

CREATE TABLE compliance.tenant_deletion_tables (
    deletion_id     uuid NOT NULL,
    tenant_id       uuid NOT NULL,
    table_name      text NOT NULL CHECK (table_name ~ '^[a-z_]+\.[a-z][a-z0-9_]*$'),
    disposition     text NOT NULL CHECK (disposition IN ('delete', 'retain', 'anonymise', 'partial')),
    reason          text NOT NULL,
    ord             integer NOT NULL,
    rows_before     bigint NOT NULL CHECK (rows_before >= 0),
    deleted_rows    bigint NOT NULL DEFAULT 0 CHECK (deleted_rows >= 0),
    anonymised_rows bigint NOT NULL DEFAULT 0 CHECK (anonymised_rows >= 0),
    rows_after      bigint CHECK (rows_after >= 0),
    done            boolean NOT NULL DEFAULT false,
    PRIMARY KEY (deletion_id, table_name),
    FOREIGN KEY (deletion_id, tenant_id) REFERENCES compliance.tenant_deletions(id, tenant_id)
);

CREATE TABLE compliance.tenant_deletion_objects (
    deletion_id  uuid NOT NULL,
    tenant_id    uuid NOT NULL,
    ref          text NOT NULL CHECK (ref ~ '^worm://evidence/[0-9a-f-]{36}/[0-9a-f]{64}$'),
    sha256       char(64) NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
    purpose      text NOT NULL CHECK (purpose IN ('evidence', 'export')),
    evidence_id  uuid,
    version_id   text CHECK (version_id ~ '^[A-Za-z0-9._:+/=-]+$' AND length(version_id) <= 1024),
    state        text CHECK (state IN ('absent', 'retained_under_object_lock', 'awaiting_lifecycle_expiry', 'object_legal_hold')),
    size_bytes   bigint CHECK (size_bytes >= 0),
    retain_until timestamptz,
    checked_at   timestamptz,
    PRIMARY KEY (deletion_id, ref),
    FOREIGN KEY (deletion_id, tenant_id) REFERENCES compliance.tenant_deletions(id, tenant_id),
    CHECK ((state IS NULL) = (checked_at IS NULL)),
    CHECK (state <> 'retained_under_object_lock' OR retain_until IS NOT NULL)
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['compliance.tenant_deletions', 'compliance.tenant_deletion_tables', 'compliance.tenant_deletion_objects'] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', t);
    -- The process is written only by the functions below (definers of thyron_owner), in the tenant's context.
    EXECUTE format('CREATE POLICY tenant_isolation ON %s FOR ALL TO thyron_owner USING (tenant_id = security.current_tenant_id()) WITH CHECK (tenant_id = security.current_tenant_id())', t);
    -- The customer's own copy (a data export reads it; the application reads its tenant's rows only).
    EXECUTE format('CREATE POLICY tenant_read ON %s FOR SELECT TO thyron_app USING (tenant_id = security.current_tenant_id())', t);
    -- THYRON staff inspect the process: names, counts, hashes and dates, never content.
    EXECUTE format('CREATE POLICY staff_read ON %s FOR SELECT TO thyron_platform_admin USING (true)', t);
    EXECUTE format('REVOKE ALL ON %s FROM PUBLIC, thyron_app, thyron_worker', t);
    EXECUTE format('GRANT SELECT ON %s TO thyron_app, thyron_platform_admin', t);
  END LOOP;
END $$;
-- The certificate text is the customer's: staff read it through the issuing function's result and the certificate route.
REVOKE SELECT ON compliance.tenant_deletions FROM thyron_app;
GRANT SELECT (id, tenant_id, export_id, export_manifest_sha256, export_confirmed_at, status, deletion_due_at, execute_after, scheduled_at, blocked_at, started_at, executed_at, key_outcome,
              certificate_sha256, completed_at) ON compliance.tenant_deletions TO thyron_app;
REVOKE SELECT ON compliance.tenant_deletions FROM thyron_platform_admin;
GRANT SELECT (id, tenant_id, export_id, export_manifest_sha256, export_confirmed_at, status, deletion_due_at, execute_after, contract_reference, schedule_reason, scheduled_by, scheduled_at,
              blocked_at, blocking_holds, started_at, executed_at, executed_by, holds_at_execution, key_outcome, key_id, key_destroy_at, key_evidence,
              key_recorded_by, key_recorded_at, certificate, certificate_sha256, completed_by, completed_at) ON compliance.tenant_deletions TO thyron_platform_admin;

-- Nothing of the process is ever deleted; a completed process never changes.
CREATE OR REPLACE FUNCTION compliance.guard_tenant_deletion() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'a deletion process is never deleted' USING ERRCODE = 'insufficient_privilege', HINT = 'compliance.immutable';
  END IF;
  IF TG_OP = 'UPDATE' AND TG_TABLE_NAME = 'tenant_deletions' THEN
    IF OLD.status = 'completed' THEN
      RAISE EXCEPTION 'a completed deletion and its certificate never change' USING ERRCODE = 'check_violation', HINT = 'compliance.immutable';
    END IF;
    IF NEW.tenant_id <> OLD.tenant_id OR NEW.export_id <> OLD.export_id OR NEW.export_manifest_sha256 <> OLD.export_manifest_sha256 OR NEW.deletion_due_at <> OLD.deletion_due_at
       OR NEW.scheduled_by <> OLD.scheduled_by OR NEW.scheduled_at <> OLD.scheduled_at OR NEW.schedule_reason <> OLD.schedule_reason THEN
      RAISE EXCEPTION 'a deletion''s schedule never changes' USING ERRCODE = 'check_violation', HINT = 'compliance.immutable';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER tenant_deletions_guard BEFORE UPDATE OR DELETE ON compliance.tenant_deletions
  FOR EACH ROW EXECUTE FUNCTION compliance.guard_tenant_deletion();
CREATE TRIGGER tenant_deletion_tables_guard BEFORE DELETE ON compliance.tenant_deletion_tables
  FOR EACH ROW EXECUTE FUNCTION compliance.guard_tenant_deletion();
CREATE TRIGGER tenant_deletion_objects_guard BEFORE DELETE ON compliance.tenant_deletion_objects
  FOR EACH ROW EXECUTE FUNCTION compliance.guard_tenant_deletion();

-- ---------------------------------------------------------------- helpers
-- Sets (or clears, with NULL) the tenant context of a definer function;
-- the acting identity (app.actor_id) is kept. Its callers run outside any
-- tenant context (staff, the worker), which clearing restores.
CREATE OR REPLACE FUNCTION compliance.deletion_context(p_tenant uuid) RETURNS void
LANGUAGE sql VOLATILE AS $$
  SELECT set_config('app.tenant_id', COALESCE(p_tenant::text, ''), true), set_config('app.scope', CASE WHEN p_tenant IS NULL THEN '' ELSE 'tenant' END, true),
         set_config('app.workspace_id', '', true)
$$;
REVOKE ALL ON FUNCTION compliance.deletion_context(uuid) FROM PUBLIC;

-- The legal holds of a tenant in force now (read in the tenant's context, whoever calls).
CREATE OR REPLACE FUNCTION compliance.holds_in_force(p_tenant uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE was_tenant text := current_setting('app.tenant_id', true); was_scope text := current_setting('app.scope', true); out jsonb;
BEGIN
  PERFORM set_config('app.tenant_id', p_tenant::text, true), set_config('app.scope', 'tenant', true);
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id', h.id, 'placed_at', h.placed_at, 'scope', (SELECT jsonb_agg(k ORDER BY k) FROM jsonb_object_keys(h.scope) k))
                            ORDER BY h.placed_at, h.id), '[]') INTO out
    FROM compliance.legal_holds h WHERE h.tenant_id = p_tenant AND h.released_at IS NULL;
  PERFORM set_config('app.tenant_id', COALESCE(was_tenant, ''), true), set_config('app.scope', COALESCE(was_scope, ''), true);
  RETURN out;
END
$$;
REVOKE ALL ON FUNCTION compliance.holds_in_force(uuid) FROM PUBLIC;

-- The tenant tables, found from the schema as for the export (0023), with
-- what deletion does to each, in the order they are deleted: a table before
-- the tables it refers to, so that no remaining row points at a deleted one.
CREATE OR REPLACE FUNCTION compliance.deletion_tables()
RETURNS TABLE (table_name text, disposition text, keep_where text, reason text, ord integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE rels oid[]; heights integer[]; children oid[]; parents oid[]; changed boolean; rounds integer := 0; i integer; ci integer; pi integer;
BEGIN
  rels := ARRAY(SELECT c.oid FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                 WHERE c.relkind = 'r' AND n.nspname = ANY (compliance.export_schemas())
                   AND (EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped)
                        OR n.nspname || '.' || c.relname IN ('organisation.tenants', 'identity.users', 'compliance.audit_chain_heads'))
                 ORDER BY c.oid);
  heights := array_fill(0, ARRAY[cardinality(rels)]);
  SELECT array_agg(k.conrelid ORDER BY k.oid), array_agg(k.confrelid ORDER BY k.oid) INTO children, parents FROM pg_constraint k
   WHERE k.contype = 'f' AND k.conrelid <> k.confrelid AND k.conrelid = ANY (rels) AND k.confrelid = ANY (rels);
  -- Height: 0 for a table no other refers to, else one more than the highest table referring to it (a cycle stops after 100 rounds).
  LOOP
    changed := false; rounds := rounds + 1;
    FOR i IN 1 .. COALESCE(cardinality(children), 0) LOOP
      ci := array_position(rels, children[i]); pi := array_position(rels, parents[i]);
      IF heights[pi] < heights[ci] + 1 THEN heights[pi] := heights[ci] + 1; changed := true; END IF;
    END LOOP;
    EXIT WHEN NOT changed OR rounds > 100;
  END LOOP;
  RETURN QUERY
  SELECT o.name, COALESCE(r.disposition, 'delete'), r.keep_where,
         COALESCE(r.reason, 'Live data of the customer, deleted after exit (22 §9)'),
         (row_number() OVER (ORDER BY o.height, o.name))::integer
    FROM (SELECT (n.nspname || '.' || c.relname) AS name, heights[array_position(rels, c.oid)] AS height
            FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.oid = ANY (rels)) o
    LEFT JOIN compliance.deletion_rules r ON r.table_name = o.name
   ORDER BY o.height, o.name;
END
$$;
REVOKE ALL ON FUNCTION compliance.deletion_tables() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION compliance.deletion_tables() TO thyron_worker, thyron_platform_admin;

-- The SQL selecting a tenant's rows of a table, alias t.
CREATE OR REPLACE FUNCTION compliance.deletion_source(p_table text) RETURNS text
LANGUAGE sql IMMUTABLE AS $$
  SELECT format('%s t WHERE ', format('%I.%I', split_part(p_table, '.', 1), split_part(p_table, '.', 2)))
      || CASE p_table WHEN 'organisation.tenants' THEN 't.id = $1'
                      WHEN 'compliance.audit_chain_heads' THEN 't.chain_id = $1'
                      WHEN 'identity.users' THEN 't.id IN (SELECT m.user_id FROM identity.memberships m WHERE m.tenant_id = $1)'
                      ELSE 't.tenant_id = $1' END
$$;

-- The deletion running in this transaction for its tenant, or an error.
-- Only the workers' login, outside any tenant context, runs deletions.
CREATE OR REPLACE FUNCTION compliance.running_deletion(p_deletion uuid, p_tenant uuid) RETURNS compliance.tenant_deletions
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE d compliance.tenant_deletions;
BEGIN
  PERFORM compliance.deletion_context(p_tenant);
  SELECT * INTO d FROM compliance.tenant_deletions WHERE id = p_deletion FOR UPDATE;
  IF d.id IS NULL OR d.status <> 'executing' THEN
    RAISE EXCEPTION 'no such deletion in progress' USING ERRCODE = 'check_violation', HINT = 'compliance.deletion_invalid';
  END IF;
  IF compliance.holds_in_force(d.tenant_id) <> '[]'::jsonb THEN
    RAISE EXCEPTION 'a legal hold was placed while the deletion ran; it stops until the hold is released'
      USING ERRCODE = 'check_violation', HINT = 'compliance.legal_hold_in_force';
  END IF;
  UPDATE compliance.tenant_deletions SET batch_xid = txid_current() WHERE id = d.id;
  RETURN d;
END
$$;
REVOKE ALL ON FUNCTION compliance.running_deletion(uuid, uuid) FROM PUBLIC;

-- Stops a running deletion when a legal hold has been placed since it
-- started: it is blocked, with the holds, until they are released, and then
-- resumes where it stopped. Returns the holds (empty: nothing to stop).
CREATE OR REPLACE FUNCTION compliance.block_tenant_deletion(p_deletion uuid, p_tenant uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE holds jsonb;
BEGIN
  IF NOT security.worker_session() THEN
    RAISE EXCEPTION 'deletions are run by the worker' USING ERRCODE = 'insufficient_privilege', HINT = 'compliance.not_permitted';
  END IF;
  holds := compliance.holds_in_force(p_tenant);
  IF holds <> '[]'::jsonb THEN
    PERFORM compliance.deletion_context(p_tenant);
    UPDATE compliance.tenant_deletions x SET status = 'blocked', blocked_at = now(), blocking_holds = holds, batch_xid = NULL
     WHERE x.id = p_deletion AND x.status = 'executing';
    PERFORM compliance.deletion_context(NULL);
  END IF;
  RETURN holds;
END
$$;
REVOKE ALL ON FUNCTION compliance.block_tenant_deletion(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION compliance.block_tenant_deletion(uuid, uuid) TO thyron_worker;

-- The worker announces a deletion's steps as platform events (no tenant):
-- the customer's outbox is itself deleted, and stays empty.
CREATE POLICY tenant_deletion_announcements ON events.outbox FOR INSERT TO thyron_owner
  WITH CHECK (tenant_id IS NULL AND event_type LIKE 'compliance.tenant\_deletion.%' AND aggregate_type = 'tenant_deletion');
CREATE OR REPLACE FUNCTION compliance.announce_tenant_deletion(p_deletion uuid, p_tenant uuid, p_event text, p_payload jsonb, p_worker text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NOT security.worker_session() THEN
    RAISE EXCEPTION 'deletions are run by the worker' USING ERRCODE = 'insufficient_privilege', HINT = 'compliance.not_permitted';
  END IF;
  IF p_event NOT IN ('compliance.tenant_deletion.blocked', 'compliance.tenant_deletion.started', 'compliance.tenant_deletion.executed') THEN
    RAISE EXCEPTION 'not an event of the deletion worker' USING ERRCODE = 'check_violation', HINT = 'compliance.deletion_invalid';
  END IF;
  PERFORM compliance.deletion_context(p_tenant);
  IF NOT EXISTS (SELECT 1 FROM compliance.tenant_deletions x WHERE x.id = p_deletion) THEN
    PERFORM compliance.deletion_context(NULL);
    RAISE EXCEPTION 'no such deletion' USING ERRCODE = 'check_violation', HINT = 'compliance.deletion_invalid';
  END IF;
  PERFORM compliance.deletion_context(NULL);
  INSERT INTO events.outbox (tenant_id, event_type, aggregate_type, aggregate_id, actor_type, actor_id, payload)
  VALUES (NULL, p_event, 'tenant_deletion', p_deletion, 'service', p_worker,
          jsonb_build_object('deletion_id', p_deletion, 'tenant_id', p_tenant) || COALESCE(p_payload, '{}'::jsonb));
END
$$;
REVOKE ALL ON FUNCTION compliance.announce_tenant_deletion(uuid, uuid, text, jsonb, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION compliance.announce_tenant_deletion(uuid, uuid, text, jsonb, text) TO thyron_worker;

-- True inside a deletion step of this transaction for the tenant (row-level security of the anonymisation).
CREATE OR REPLACE FUNCTION compliance.deleting_tenant() RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT d.tenant_id FROM compliance.tenant_deletions d
   WHERE d.tenant_id = security.current_tenant_id() AND d.status = 'executing' AND d.batch_xid = txid_current()
$$;
REVOKE ALL ON FUNCTION compliance.deleting_tenant() FROM PUBLIC;
-- During a deletion step, the owner sees every membership, to tell who belongs to another customer.
CREATE POLICY tenant_deletion_lookup ON identity.memberships FOR SELECT TO thyron_owner USING (compliance.deleting_tenant() IS NOT NULL);
CREATE POLICY tenant_deletion_anonymise ON identity.users FOR UPDATE TO thyron_owner
  USING (compliance.deleting_tenant() IS NOT NULL AND EXISTS (SELECT 1 FROM identity.memberships m WHERE m.user_id = users.id AND m.tenant_id = compliance.deleting_tenant()))
  WITH CHECK (compliance.deleting_tenant() IS NOT NULL);

-- ---------------------------------------------------------------- staff: schedule
-- THYRON super administrators schedule the deletion of a terminated
-- customer whose exit export was delivered and confirmed. It runs when the
-- 30-day clock ends, or later with the contract that says so; never while a
-- legal hold is in force. Returns the deletion's id.
CREATE OR REPLACE FUNCTION compliance.schedule_tenant_deletion(p_tenant uuid, p_export uuid, p_execute_after timestamptz, p_contract_reference text, p_reason text)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid; t record; x record; holds jsonb; id uuid; due timestamptz; at timestamptz;
BEGIN
  IF NOT global.actor_is_operator('platform_super_admin') THEN
    RAISE EXCEPTION 'only a THYRON super administrator schedules a customer''s deletion' USING ERRCODE = 'insufficient_privilege', HINT = 'global.not_permitted';
  END IF;
  SELECT tn.id, tn.status INTO t FROM organisation.tenants tn WHERE tn.id = p_tenant;
  IF t.id IS NULL THEN
    RAISE EXCEPTION 'no such customer' USING ERRCODE = 'check_violation', HINT = 'compliance.deletion_invalid';
  END IF;
  IF t.status <> 'terminated' THEN
    RAISE EXCEPTION 'only a terminated customer''s data is deleted (the customer is %)', t.status USING ERRCODE = 'check_violation', HINT = 'compliance.tenant_not_terminated';
  END IF;
  PERFORM compliance.deletion_context(p_tenant);
  SELECT r.id, r.termination_related, r.status, r.confirmed_at, r.deletion_due_at, r.manifest_sha256 INTO x FROM commercial.data_export_requests r WHERE r.id = p_export AND r.tenant_id = p_tenant;
  IF x.id IS NULL OR NOT x.termination_related OR x.confirmed_at IS NULL OR x.deletion_due_at IS NULL THEN
    PERFORM compliance.deletion_context(NULL);
    RAISE EXCEPTION 'the deletion follows the customer''s exit export, delivered and confirmed by its owner' USING ERRCODE = 'check_violation', HINT = 'compliance.export_not_confirmed';
  END IF;
  holds := compliance.holds_in_force(p_tenant);
  IF holds <> '[]'::jsonb THEN
    PERFORM compliance.deletion_context(NULL);
    RAISE EXCEPTION 'legal holds are in force: %', (SELECT string_agg(h ->> 'id', ', ') FROM jsonb_array_elements(holds) h)
      USING ERRCODE = 'check_violation', HINT = 'compliance.legal_hold_in_force', DETAIL = holds::text;
  END IF;
  due := x.deletion_due_at;
  at := COALESCE(p_execute_after, due);
  IF at < due THEN
    PERFORM compliance.deletion_context(NULL);
    RAISE EXCEPTION 'the deletion runs when the 30-day clock ends (%), not before', due USING ERRCODE = 'check_violation', HINT = 'compliance.deletion_too_early';
  END IF;
  IF at > due AND NULLIF(btrim(p_contract_reference), '') IS NULL THEN
    PERFORM compliance.deletion_context(NULL);
    RAISE EXCEPTION 'a deletion later than the 30-day clock names the contract that sets it' USING ERRCODE = 'check_violation', HINT = 'compliance.contract_reference_required';
  END IF;
  IF EXISTS (SELECT 1 FROM compliance.tenant_deletions d WHERE d.tenant_id = p_tenant) THEN
    PERFORM compliance.deletion_context(NULL);
    RAISE EXCEPTION 'the customer''s deletion is already scheduled' USING ERRCODE = 'check_violation', HINT = 'compliance.deletion_scheduled';
  END IF;
  INSERT INTO compliance.tenant_deletions (tenant_id, export_id, export_manifest_sha256, export_confirmed_at, status, deletion_due_at, execute_after,
                                           contract_reference, schedule_reason, scheduled_by)
  VALUES (p_tenant, p_export, x.manifest_sha256, x.confirmed_at, 'scheduled', due, at, NULLIF(btrim(p_contract_reference), ''), btrim(p_reason), actor) RETURNING tenant_deletions.id INTO id;
  PERFORM compliance.deletion_context(NULL);
  RETURN id;
END
$$;

-- ---------------------------------------------------------------- worker: claim and start
-- Takes the oldest due deletion. If a legal hold is in force it is marked
-- blocked, with the holds, and nothing is deleted (it is tried again at the
-- next round). Otherwise it starts: the owners who may read the
-- certificate, the holds released so far, every table with its rule and
-- row count, and every stored object are recorded, people who belong to
-- no other customer are anonymised, and the deletion is executing.
-- Returns the deletion and what happened ('blocked', 'started' or
-- 'resumed', for one left executing by a stopped worker).
CREATE OR REPLACE FUNCTION compliance.next_tenant_deletion(p_worker text)
RETURNS TABLE (deletion_id uuid, tenant_id uuid, outcome text, blocking_holds jsonb)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE d compliance.tenant_deletions; holds jsonb; t record; n bigint; anonymised bigint;
BEGIN
  IF NOT security.worker_session() THEN
    RAISE EXCEPTION 'deletions are run by the worker, outside any tenant context' USING ERRCODE = 'insufficient_privilege', HINT = 'compliance.not_permitted';
  END IF;
  IF p_worker !~ '^[a-z][a-z0-9-]{2,60}$' THEN
    RAISE EXCEPTION 'the worker names itself' USING ERRCODE = 'check_violation', HINT = 'compliance.deletion_invalid';
  END IF;
  -- Each tenant's rows are visible only in its own context: look tenant by tenant.
  FOR t IN SELECT tn.id FROM organisation.tenants tn WHERE tn.status = 'terminated' ORDER BY tn.id LOOP
    PERFORM compliance.deletion_context(t.id);
    -- Due, or running, or blocked by holds since released (a blocked deletion is not taken while its holds remain).
    SELECT * INTO d FROM compliance.tenant_deletions x
     WHERE x.tenant_id = t.id AND (x.status = 'executing' OR (x.status = 'scheduled' AND x.execute_after <= now())
                                   OR (x.status = 'blocked' AND compliance.holds_in_force(t.id) = '[]'::jsonb))
     FOR UPDATE SKIP LOCKED;
    EXIT WHEN d.id IS NOT NULL;
  END LOOP;
  IF d.id IS NULL THEN PERFORM compliance.deletion_context(NULL); RETURN; END IF;
  IF d.status = 'executing' OR (d.status = 'blocked' AND d.started_at IS NOT NULL) THEN
    -- Left running by a stopped worker, or stopped by a hold placed while it ran and since released.
    IF d.status = 'blocked' THEN
      UPDATE compliance.tenant_deletions x SET status = 'executing', blocked_at = NULL, blocking_holds = '[]', executed_by = p_worker,
             holds_at_execution = (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', h.id, 'placed_at', h.placed_at, 'released_at', h.released_at,
                                     'scope', (SELECT jsonb_agg(k ORDER BY k) FROM jsonb_object_keys(h.scope) k)) ORDER BY h.placed_at, h.id), '[]')
                                     FROM compliance.legal_holds h WHERE h.tenant_id = d.tenant_id)
       WHERE x.id = d.id;
    END IF;
    PERFORM compliance.deletion_context(NULL);
    RETURN QUERY SELECT d.id, d.tenant_id, 'resumed'::text, '[]'::jsonb;
    RETURN;
  END IF;

  holds := compliance.holds_in_force(d.tenant_id);
  IF holds <> '[]'::jsonb THEN
    UPDATE compliance.tenant_deletions x SET status = 'blocked', blocked_at = now(), blocking_holds = holds WHERE x.id = d.id;
    PERFORM compliance.deletion_context(NULL);
    RETURN QUERY SELECT d.id, d.tenant_id, 'blocked'::text, holds;
    RETURN;
  END IF;

  UPDATE compliance.tenant_deletions x SET status = 'executing', blocked_at = NULL, blocking_holds = '[]', started_at = now(), executed_by = p_worker,
         batch_xid = txid_current(),
         reader_subjects = ARRAY(SELECT DISTINCT encode(sha256(convert_to(u.external_identity_id, 'UTF8')), 'hex')
                                   FROM identity.memberships m JOIN identity.users u ON u.id = m.user_id
                                  WHERE m.tenant_id = d.tenant_id AND m.role_code = 'tenant_owner' AND m.workspace_id IS NULL AND m.status <> 'revoked'
                                    AND u.external_identity_id NOT LIKE 'erased:%' ORDER BY 1),
         holds_at_execution = (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', h.id, 'placed_at', h.placed_at, 'released_at', h.released_at,
                                 'scope', (SELECT jsonb_agg(k ORDER BY k) FROM jsonb_object_keys(h.scope) k)) ORDER BY h.placed_at, h.id), '[]')
                                 FROM compliance.legal_holds h WHERE h.tenant_id = d.tenant_id)
   WHERE x.id = d.id;

  FOR t IN SELECT * FROM compliance.deletion_tables() LOOP
    EXECUTE 'SELECT count(*) FROM ' || compliance.deletion_source(t.table_name) INTO n USING d.tenant_id;
    INSERT INTO compliance.tenant_deletion_tables (deletion_id, tenant_id, table_name, disposition, reason, ord, rows_before, done)
    VALUES (d.id, d.tenant_id, t.table_name, t.disposition, t.reason, t.ord, n, t.disposition IN ('retain', 'anonymise'));
  END LOOP;

  -- Every object the store holds for the tenant: recorded writes, evidence originals and export files.
  INSERT INTO compliance.tenant_deletion_objects (deletion_id, tenant_id, ref, sha256, purpose, evidence_id, version_id)
  SELECT DISTINCT ON (o.ref) d.id, d.tenant_id, o.ref, substr(o.ref, 54), o.purpose, o.evidence_id, o.version_id FROM (
    SELECT s.ref, s.purpose, NULL::uuid AS evidence_id, s.version_id, 2 AS pref FROM compliance.stored_objects s WHERE s.tenant_id = d.tenant_id
    UNION ALL
    SELECT e.storage_ref, 'evidence', e.id, e.storage_version_id, 1 FROM intelligence.evidence_items e WHERE e.tenant_id = d.tenant_id
    UNION ALL
    SELECT r.manifest_ref, 'export', NULL, NULL, 3 FROM commercial.data_export_requests r WHERE r.tenant_id = d.tenant_id AND r.manifest_ref IS NOT NULL
    UNION ALL
    SELECT f ->> 'ref', 'export', NULL, NULL, 3 FROM commercial.data_export_requests r,
           jsonb_array_elements(COALESCE(r.manifest -> 'tables', '[]') || COALESCE(r.manifest -> 'files', '[]')) f
     WHERE r.tenant_id = d.tenant_id AND f ->> 'ref' IS NOT NULL
  ) o WHERE o.ref ~ ('^worm://evidence/' || d.tenant_id || '/[0-9a-f]{64}$')
  ORDER BY o.ref, o.pref;

  -- People who belong to no other customer lose what identifies them (22 §4).
  PERFORM set_config('session_replication_role', 'replica', true);
  UPDATE identity.users u SET external_identity_id = 'erased:' || u.id, email = 'erased-' || u.id || '@erased.invalid', display_name = NULL,
         mfa_enrolled = false, status = 'deactivated'
   WHERE u.id IN (SELECT m.user_id FROM identity.memberships m WHERE m.tenant_id = d.tenant_id)
     AND NOT EXISTS (SELECT 1 FROM identity.memberships o WHERE o.user_id = u.id AND o.tenant_id <> d.tenant_id)
     AND u.external_identity_id NOT LIKE 'erased:%';
  GET DIAGNOSTICS anonymised = ROW_COUNT;
  PERFORM set_config('session_replication_role', 'origin', true);
  UPDATE compliance.tenant_deletion_tables x SET anonymised_rows = anonymised WHERE x.deletion_id = d.id AND x.table_name = 'identity.users';

  PERFORM compliance.deletion_context(NULL);
  RETURN QUERY SELECT d.id, d.tenant_id, 'started'::text, '[]'::jsonb;
END
$$;

-- The objects of a running deletion still to be checked in the store.
CREATE OR REPLACE FUNCTION compliance.deletion_objects_to_check(p_deletion uuid, p_tenant uuid)
RETURNS TABLE (ref text, sha256 text, purpose text, version_id text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE d compliance.tenant_deletions;
BEGIN
  IF NOT security.worker_session() THEN
    RAISE EXCEPTION 'deletions are run by the worker' USING ERRCODE = 'insufficient_privilege', HINT = 'compliance.not_permitted';
  END IF;
  d := compliance.running_deletion(p_deletion, p_tenant);
  RETURN QUERY SELECT o.ref, o.sha256::text, o.purpose, o.version_id FROM compliance.tenant_deletion_objects o
                WHERE o.deletion_id = d.id AND o.checked_at IS NULL ORDER BY o.ref;
  PERFORM compliance.deletion_context(NULL);
END
$$;

-- Records what the store holds for one object: absent, or its version,
-- size, retention and legal hold. Its state follows: under object lock
-- until a future date, under an object legal hold, or with its retention
-- ended and awaiting the bucket's lifecycle expiry (a file store keeps no
-- lock: its objects await deletion by the operator).
CREATE OR REPLACE FUNCTION compliance.record_deletion_object(p_deletion uuid, p_tenant uuid, p_ref text, p_present boolean, p_version_id text,
  p_size bigint, p_retain_until timestamptz, p_legal_hold boolean) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE d compliance.tenant_deletions; st text;
BEGIN
  IF NOT security.worker_session() THEN
    RAISE EXCEPTION 'deletions are run by the worker' USING ERRCODE = 'insufficient_privilege', HINT = 'compliance.not_permitted';
  END IF;
  d := compliance.running_deletion(p_deletion, p_tenant);
  st := CASE WHEN NOT p_present THEN 'absent'
             WHEN p_legal_hold THEN 'object_legal_hold'
             WHEN p_retain_until IS NOT NULL AND p_retain_until > now() THEN 'retained_under_object_lock'
             ELSE 'awaiting_lifecycle_expiry' END;
  UPDATE compliance.tenant_deletion_objects o SET state = st, checked_at = now(),
         version_id = CASE WHEN p_present THEN COALESCE(p_version_id, o.version_id) ELSE o.version_id END,
         size_bytes = CASE WHEN p_present THEN p_size END, retain_until = CASE WHEN p_present THEN p_retain_until END
   WHERE o.deletion_id = d.id AND o.ref = p_ref;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'the object is not one of the deletion''s' USING ERRCODE = 'check_violation', HINT = 'compliance.deletion_invalid';
  END IF;
  PERFORM compliance.deletion_context(NULL);
  RETURN st;
END
$$;

-- ---------------------------------------------------------------- worker: batches
-- Deletes at most p_limit of the tenant's rows of the next table still to
-- delete, in the order of compliance.deletion_tables(). The database's own
-- refusals of deletion (append-only tables, the last owner, custody) are
-- for the platform in use; for the deletion of a whole customer they are
-- set aside for this statement only (session_replication_role), and the
-- completeness of what remains is checked at the end instead. Returns the
-- table and the rows deleted; no row when every table is done.
CREATE OR REPLACE FUNCTION compliance.delete_tenant_batch(p_deletion uuid, p_tenant uuid, p_limit integer)
RETURNS TABLE (table_name text, deleted bigint, table_done boolean)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE d compliance.tenant_deletions; t record; n bigint; lim integer := LEAST(GREATEST(COALESCE(p_limit, 1000), 1), 10000); keep text;
BEGIN
  IF NOT security.worker_session() THEN
    RAISE EXCEPTION 'deletions are run by the worker' USING ERRCODE = 'insufficient_privilege', HINT = 'compliance.not_permitted';
  END IF;
  d := compliance.running_deletion(p_deletion, p_tenant);
  SELECT x.* INTO t FROM compliance.tenant_deletion_tables x WHERE x.deletion_id = d.id AND NOT x.done ORDER BY x.ord LIMIT 1;
  IF t.table_name IS NULL THEN PERFORM compliance.deletion_context(NULL); RETURN; END IF;
  keep := CASE WHEN t.disposition = 'partial' THEN (SELECT ' AND NOT (' || r.keep_where || ')' FROM compliance.deletion_rules r WHERE r.table_name = t.table_name) ELSE '' END;
  PERFORM set_config('session_replication_role', 'replica', true);
  EXECUTE format('WITH gone AS (DELETE FROM %1$s x WHERE x.ctid IN (SELECT t.ctid FROM %2$s%3$s LIMIT $2) RETURNING 1) SELECT count(*) FROM gone',
                 format('%I.%I', split_part(t.table_name, '.', 1), split_part(t.table_name, '.', 2)), compliance.deletion_source(t.table_name), keep)
    INTO n USING d.tenant_id, lim;
  PERFORM set_config('session_replication_role', 'origin', true);
  UPDATE compliance.tenant_deletion_tables x SET deleted_rows = x.deleted_rows + n, done = n < lim
   WHERE x.deletion_id = d.id AND x.table_name = t.table_name;
  PERFORM compliance.deletion_context(NULL);
  RETURN QUERY SELECT t.table_name, n, n < lim;
END
$$;

-- ---------------------------------------------------------------- worker: finish
-- Ends the execution once every table is done and every object checked:
-- counts each table again, checks that deleted tables are empty, partial
-- ones hold only what their rule keeps and retained ones lost nothing,
-- and that no remaining row of the tenant refers to a row that is gone.
CREATE OR REPLACE FUNCTION compliance.finish_tenant_deletion(p_deletion uuid, p_tenant uuid) RETURNS timestamptz
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE d compliance.tenant_deletions; t record; n bigint; kept bigint; k record; orphans bigint; cond text; at timestamptz := now();
BEGIN
  IF NOT security.worker_session() THEN
    RAISE EXCEPTION 'deletions are run by the worker' USING ERRCODE = 'insufficient_privilege', HINT = 'compliance.not_permitted';
  END IF;
  d := compliance.running_deletion(p_deletion, p_tenant);
  IF EXISTS (SELECT 1 FROM compliance.tenant_deletion_tables x WHERE x.deletion_id = d.id AND NOT x.done) THEN
    RAISE EXCEPTION 'tables remain to be deleted' USING ERRCODE = 'check_violation', HINT = 'compliance.deletion_incomplete';
  END IF;
  IF EXISTS (SELECT 1 FROM compliance.tenant_deletion_objects o WHERE o.deletion_id = d.id AND o.checked_at IS NULL) THEN
    RAISE EXCEPTION 'stored objects remain to be checked' USING ERRCODE = 'check_violation', HINT = 'compliance.deletion_incomplete';
  END IF;
  -- A table created since the deletion started is not covered: refuse.
  IF EXISTS (SELECT 1 FROM compliance.deletion_tables() x WHERE NOT EXISTS (
               SELECT 1 FROM compliance.tenant_deletion_tables y WHERE y.deletion_id = d.id AND y.table_name = x.table_name)) THEN
    RAISE EXCEPTION 'a tenant table was added while the deletion ran' USING ERRCODE = 'check_violation', HINT = 'compliance.deletion_incomplete';
  END IF;
  FOR t IN SELECT x.*, r.keep_where FROM compliance.tenant_deletion_tables x LEFT JOIN compliance.deletion_rules r ON r.table_name = x.table_name
            WHERE x.deletion_id = d.id ORDER BY x.ord LOOP
    IF t.table_name = 'identity.users' THEN
      -- The people of the customer still identifiable: those who also belong to another customer.
      n := t.rows_before - t.anonymised_rows;
    ELSE
      EXECUTE 'SELECT count(*) FROM ' || compliance.deletion_source(t.table_name) INTO n USING d.tenant_id;
    END IF;
    IF t.disposition = 'delete' AND n <> 0 THEN
      RAISE EXCEPTION 'table % still holds % rows of the customer', t.table_name, n USING ERRCODE = 'check_violation', HINT = 'compliance.deletion_incomplete';
    END IF;
    IF t.disposition = 'partial' THEN
      EXECUTE 'SELECT count(*) FROM ' || compliance.deletion_source(t.table_name) || ' AND NOT (' || t.keep_where || ')' INTO kept USING d.tenant_id;
      IF kept <> 0 THEN
        RAISE EXCEPTION 'table % still holds % rows its rule does not keep', t.table_name, kept USING ERRCODE = 'check_violation', HINT = 'compliance.deletion_incomplete';
      END IF;
    END IF;
    IF t.disposition = 'retain' AND n < t.rows_before THEN
      RAISE EXCEPTION 'retained table % lost rows', t.table_name USING ERRCODE = 'check_violation', HINT = 'compliance.deletion_incomplete';
    END IF;
    UPDATE compliance.tenant_deletion_tables x SET rows_after = n WHERE x.deletion_id = d.id AND x.table_name = t.table_name;
  END LOOP;
  -- No remaining row refers to one that is gone (the references the batches did not check).
  FOR k IN SELECT c.conrelid::regclass::text AS child, c.confrelid::regclass::text AS parent,
                  ARRAY(SELECT a.attname::text FROM unnest(c.conkey) WITH ORDINALITY u(n, i) JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = u.n ORDER BY u.i) AS cols,
                  ARRAY(SELECT a.attname::text FROM unnest(c.confkey) WITH ORDINALITY u(n, i) JOIN pg_attribute a ON a.attrelid = c.confrelid AND a.attnum = u.n ORDER BY u.i) AS pcols
             FROM pg_constraint c
            WHERE c.contype = 'f'
              AND c.confrelid IN (SELECT x.table_name::regclass FROM compliance.tenant_deletion_tables x WHERE x.deletion_id = d.id AND x.disposition IN ('delete', 'partial'))
              AND c.conrelid IN (SELECT x.table_name::regclass FROM compliance.tenant_deletion_tables x WHERE x.deletion_id = d.id AND x.disposition <> 'delete') LOOP
    cond := (SELECT string_agg(format('c.%I IS NOT NULL', col), ' AND ') FROM unnest(k.cols) col)
         || ' AND NOT EXISTS (SELECT 1 FROM ' || k.parent || ' p WHERE '
         || (SELECT string_agg(format('p.%I = c.%I', k.pcols[i], k.cols[i]), ' AND ') FROM generate_subscripts(k.cols, 1) i) || ')';
    EXECUTE format('SELECT count(*) FROM %s c WHERE ', k.child)
         || CASE WHEN EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = k.child::regclass AND a.attname = 'tenant_id' AND NOT a.attisdropped)
                 THEN 'c.tenant_id = $1 AND ' ELSE '' END || cond INTO orphans USING d.tenant_id;
    IF orphans > 0 THEN
      RAISE EXCEPTION '% retained rows of % refer to deleted rows of %', orphans, k.child, k.parent USING ERRCODE = 'check_violation', HINT = 'compliance.deletion_incomplete';
    END IF;
  END LOOP;
  UPDATE compliance.tenant_deletions x SET status = 'executed', executed_at = at, batch_xid = NULL WHERE x.id = d.id;
  PERFORM compliance.deletion_context(NULL);
  RETURN at;
END
$$;

-- The customer of a deletion (each tenant's rows are visible only in its own context).
CREATE OR REPLACE FUNCTION compliance.deletion_tenant(p_deletion uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE t record; found uuid;
BEGIN
  FOR t IN SELECT tn.id FROM organisation.tenants tn WHERE tn.status = 'terminated' ORDER BY tn.id LOOP
    PERFORM compliance.deletion_context(t.id);
    SELECT x.tenant_id INTO found FROM compliance.tenant_deletions x WHERE x.id = p_deletion;
    EXIT WHEN found IS NOT NULL;
  END LOOP;
  PERFORM compliance.deletion_context(NULL);
  RETURN found;
END
$$;
REVOKE ALL ON FUNCTION compliance.deletion_tenant(uuid) FROM PUBLIC;

-- ---------------------------------------------------------------- staff: key destruction and certificate
-- Records the cryptographic-erasure step (22 §7, §9): what the person who
-- performed it with the key service did, with its evidence (for example the
-- key service's deletion request and the date the key is destroyed), or
-- that the deployment holds no data key of the customer's own. The
-- database records it; it cannot verify it.
CREATE OR REPLACE FUNCTION compliance.record_key_destruction(p_deletion uuid, p_outcome text, p_key_id text, p_destroy_at timestamptz, p_evidence text)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid; d record;
BEGIN
  IF NOT global.actor_is_operator('platform_super_admin') THEN
    RAISE EXCEPTION 'only a THYRON super administrator records the key step' USING ERRCODE = 'insufficient_privilege', HINT = 'global.not_permitted';
  END IF;
  PERFORM compliance.deletion_context(compliance.deletion_tenant(p_deletion));
  SELECT x.id, x.tenant_id, x.status FROM compliance.tenant_deletions x WHERE x.id = p_deletion INTO d;
  PERFORM compliance.deletion_context(NULL);
  IF d.id IS NULL THEN RAISE EXCEPTION 'no such deletion' USING ERRCODE = 'check_violation', HINT = 'compliance.deletion_invalid'; END IF;
  IF d.status NOT IN ('executing', 'executed') THEN
    RAISE EXCEPTION 'the key step is recorded once the deletion has run and before its certificate (the deletion is %)', d.status
      USING ERRCODE = 'check_violation', HINT = 'compliance.deletion_not_executed';
  END IF;
  IF p_outcome NOT IN ('scheduled_for_destruction', 'destroyed', 'not_applicable') OR NULLIF(btrim(p_evidence), '') IS NULL
     OR (p_outcome <> 'not_applicable' AND NULLIF(btrim(p_key_id), '') IS NULL)
     OR (p_outcome = 'scheduled_for_destruction' AND (p_destroy_at IS NULL OR p_destroy_at <= now())) THEN
    RAISE EXCEPTION 'the key step names its outcome, the key (unless there is none), its evidence and, when scheduled, the future date of destruction'
      USING ERRCODE = 'check_violation', HINT = 'compliance.key_step_invalid';
  END IF;
  PERFORM compliance.deletion_context(d.tenant_id);
  UPDATE compliance.tenant_deletions x SET key_outcome = p_outcome, key_id = NULLIF(btrim(p_key_id), ''), key_destroy_at = p_destroy_at,
         key_evidence = btrim(p_evidence), key_recorded_by = actor, key_recorded_at = now()
   WHERE x.id = d.id;
  PERFORM compliance.deletion_context(NULL);
END
$$;

-- Issues the certificate: the canonical JSON text the API built, checked
-- against what the database recorded (every table with its rule and
-- counts, every object with its state, the key step), stored with its
-- SHA-256. Returns the hash.
CREATE OR REPLACE FUNCTION compliance.issue_deletion_certificate(p_deletion uuid, p_text text) RETURNS char(64)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid; d compliance.tenant_deletions; c jsonb; h char(64); t record; o record; e jsonb; tid uuid;
BEGIN
  IF NOT global.actor_is_operator('platform_super_admin') THEN
    RAISE EXCEPTION 'only a THYRON super administrator issues a deletion certificate' USING ERRCODE = 'insufficient_privilege', HINT = 'global.not_permitted';
  END IF;
  tid := compliance.deletion_tenant(p_deletion);
  IF tid IS NULL THEN RAISE EXCEPTION 'no such deletion' USING ERRCODE = 'check_violation', HINT = 'compliance.deletion_invalid'; END IF;
  PERFORM compliance.deletion_context(tid);
  SELECT * INTO d FROM compliance.tenant_deletions x WHERE x.id = p_deletion FOR UPDATE;
  IF d.status <> 'executed' THEN
    RAISE EXCEPTION 'a certificate is issued once the deletion has run (the deletion is %)', d.status USING ERRCODE = 'check_violation', HINT = 'compliance.deletion_not_executed';
  END IF;
  IF d.key_outcome = 'pending' THEN
    RAISE EXCEPTION 'record the key step first (destroyed, scheduled for destruction, or not applicable)' USING ERRCODE = 'check_violation', HINT = 'compliance.key_step_required';
  END IF;
  BEGIN
    c := p_text::jsonb;
  EXCEPTION WHEN others THEN
    RAISE EXCEPTION 'the certificate is not JSON' USING ERRCODE = 'check_violation', HINT = 'compliance.certificate_invalid';
  END;
  IF jsonb_typeof(c) <> 'object' OR c ->> 'format' IS DISTINCT FROM 'thyron.deletion-certificate/1' OR c ->> 'deletion_id' IS DISTINCT FROM d.id::text
     OR c ->> 'tenant_id' IS DISTINCT FROM d.tenant_id::text OR c #>> '{export,export_id}' IS DISTINCT FROM d.export_id::text
     OR c #>> '{export,manifest_sha256}' IS DISTINCT FROM d.export_manifest_sha256::text
     OR jsonb_typeof(c -> 'tables') <> 'array' OR jsonb_typeof(c -> 'objects') <> 'array'
     OR c #>> '{key_destruction,outcome}' IS DISTINCT FROM d.key_outcome OR c ->> 'issued_by' IS DISTINCT FROM actor::text THEN
    RAISE EXCEPTION 'the certificate does not describe this deletion' USING ERRCODE = 'check_violation', HINT = 'compliance.certificate_invalid';
  END IF;
  IF jsonb_array_length(c -> 'tables') <> (SELECT count(*) FROM compliance.tenant_deletion_tables x WHERE x.deletion_id = d.id)
     OR jsonb_array_length(c -> 'objects') <> (SELECT count(*) FROM compliance.tenant_deletion_objects x WHERE x.deletion_id = d.id) THEN
    RAISE EXCEPTION 'the certificate does not list every table and object once' USING ERRCODE = 'check_violation', HINT = 'compliance.certificate_invalid';
  END IF;
  FOR t IN SELECT * FROM compliance.tenant_deletion_tables x WHERE x.deletion_id = d.id LOOP
    SELECT v INTO e FROM jsonb_array_elements(c -> 'tables') v WHERE v ->> 'table' = t.table_name;
    IF e IS NULL OR e ->> 'disposition' IS DISTINCT FROM t.disposition OR (e ->> 'rows_before')::bigint IS DISTINCT FROM t.rows_before
       OR (e ->> 'rows_after')::bigint IS DISTINCT FROM t.rows_after OR (e ->> 'deleted_rows')::bigint IS DISTINCT FROM t.deleted_rows
       OR (e ->> 'anonymised_rows')::bigint IS DISTINCT FROM t.anonymised_rows THEN
      RAISE EXCEPTION 'the certificate''s entry for % does not match the deletion', t.table_name USING ERRCODE = 'check_violation', HINT = 'compliance.certificate_invalid';
    END IF;
  END LOOP;
  FOR o IN SELECT * FROM compliance.tenant_deletion_objects x WHERE x.deletion_id = d.id LOOP
    SELECT v INTO e FROM jsonb_array_elements(c -> 'objects') v WHERE v ->> 'ref' = o.ref;
    IF e IS NULL OR e ->> 'state' IS DISTINCT FROM o.state OR e ->> 'sha256' IS DISTINCT FROM o.sha256::text
       OR e ->> 'version_id' IS DISTINCT FROM o.version_id
       OR (e ->> 'retain_until') IS DISTINCT FROM (to_char(o.retain_until AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) THEN
      RAISE EXCEPTION 'the certificate''s entry for an object does not match the deletion' USING ERRCODE = 'check_violation', HINT = 'compliance.certificate_invalid';
    END IF;
  END LOOP;
  h := encode(sha256(convert_to(p_text, 'UTF8')), 'hex');
  UPDATE compliance.tenant_deletions x SET status = 'completed', certificate = c, certificate_sha256 = h, completed_by = actor, completed_at = now() WHERE x.id = d.id;
  PERFORM compliance.deletion_context(NULL);
  RETURN h;
END
$$;

-- The certificates the signed-in person may read: they owned the customer
-- when its deletion started (the hash of their sign-in subject, kept when
-- their records were anonymised), and the tombstone remains.
CREATE OR REPLACE FUNCTION compliance.deletion_certificates_for(p_subject text)
RETURNS TABLE (deletion_id uuid, tenant_id uuid, certificate jsonb, certificate_sha256 text, completed_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE h text := encode(sha256(convert_to(COALESCE(p_subject, ''), 'UTF8')), 'hex'); t record;
  was_tenant text := current_setting('app.tenant_id', true); was_scope text := current_setting('app.scope', true);
BEGIN
  IF NULLIF(p_subject, '') IS NULL THEN RETURN; END IF;
  FOR t IN SELECT tn.id FROM organisation.tenants tn WHERE tn.status = 'terminated' ORDER BY tn.id LOOP
    PERFORM set_config('app.tenant_id', t.id::text, true), set_config('app.scope', 'tenant', true);
    RETURN QUERY SELECT d.id, d.tenant_id, d.certificate, d.certificate_sha256::text, d.completed_at FROM compliance.tenant_deletions d
                  WHERE d.tenant_id = t.id AND d.status = 'completed' AND h = ANY (d.reader_subjects);
  END LOOP;
  PERFORM set_config('app.tenant_id', COALESCE(was_tenant, ''), true), set_config('app.scope', COALESCE(was_scope, ''), true);
END
$$;

REVOKE ALL ON FUNCTION compliance.schedule_tenant_deletion(uuid, uuid, timestamptz, text, text), compliance.next_tenant_deletion(text),
  compliance.deletion_objects_to_check(uuid, uuid), compliance.record_deletion_object(uuid, uuid, text, boolean, text, bigint, timestamptz, boolean),
  compliance.delete_tenant_batch(uuid, uuid, integer), compliance.finish_tenant_deletion(uuid, uuid),
  compliance.record_key_destruction(uuid, text, text, timestamptz, text), compliance.issue_deletion_certificate(uuid, text),
  compliance.deletion_certificates_for(text), compliance.deletion_source(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION compliance.schedule_tenant_deletion(uuid, uuid, timestamptz, text, text), compliance.record_key_destruction(uuid, text, text, timestamptz, text),
  compliance.issue_deletion_certificate(uuid, text), compliance.holds_in_force(uuid) TO thyron_platform_admin;
GRANT EXECUTE ON FUNCTION compliance.next_tenant_deletion(text), compliance.deletion_objects_to_check(uuid, uuid),
  compliance.record_deletion_object(uuid, uuid, text, boolean, text, bigint, timestamptz, boolean), compliance.delete_tenant_batch(uuid, uuid, integer),
  compliance.finish_tenant_deletion(uuid, uuid) TO thyron_worker;
GRANT EXECUTE ON FUNCTION compliance.deletion_certificates_for(text) TO thyron_app;

RESET ROLE;
-- The deletion batches set aside the triggers of the tables they empty
-- (session_replication_role, for their own statements only); only the
-- owner of the functions above may.
GRANT SET ON PARAMETER session_replication_role TO thyron_owner;
