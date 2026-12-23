-- THYRON database migration 0035: the contract lifecycle (milestone M18,
-- workstream E1; specification 11 §4.2, §9.1, §9.4, §10.3, §16, §17;
-- acceptance C-003, C-006, C-008, C-011; gap audit 2026-12-23 commercial.md
-- P1 items 1, 2, 5, 7, 8 and P3 item 21).
--
-- Until now the commercial schema of migration 0004 had tables that nothing
-- could reach (amendments, documents, maintenance periods, milestones, SLA
-- commitments, renewal alerts) and the approval authority of §16 was a label
-- the commercial administrator typed in, with `approved_by` as free text.
-- This migration makes the contract lifecycle a set of enforced rules:
--
--   * §16 as data. global.approval_authorities says which capacities
--     (commercial, legal, executive, security, board) each authority needs;
--     global.approval_rules maps the facts of a contract (edition), a licence
--     (perpetual national, exclusive, transferable, sovereign), an IP
--     schedule (assignment) and a subcontract (major or not) to the
--     authority it needs. Both are catalogues: they change only by migration.
--   * Named approvals. global.approver_capacities records which THYRON
--     commercial administrators may approve in which capacity, granted by a
--     super administrator (never self-granted). commercial.contract_approvals
--     holds each approval (or refusal): who (the signed-in staff member, never
--     typed in), in which capacity, with the decision reference (a board
--     minute, a delegation) and a digest of exactly what was approved. The
--     person who recorded the contract, amendment, IP schedule or subcontract
--     never approves it (two-person rule). Changing the draft or its
--     documents after an approval makes the approval stale.
--   * Contract documents (§9.1). The 14 document types, recorded as
--     append-only versions with their SHA-256; the documents a contract needs
--     before signature, by contract type and edition, are data
--     (global.contract_document_requirements). After signature a document is
--     recorded only under an amendment.
--   * Signing. A commercial administrator signs a contract only when its
--     required documents are recorded, its IP schedules approved and the
--     approvals its authority needs are recorded on the current terms. The
--     database then writes approved_by from the approvals; staff can no
--     longer type it.
--   * Amendments (C-008). Structured changes to the contract (end date,
--     value, renewal notice) and to its licences' terms, approved like the
--     contract, applied on their effective date (never before) by
--     commercial.apply_due_amendments, which keeps the values replaced.
--   * Maintenance periods (§4.2, C-003). For perpetual licences only, under a
--     recorded Maintenance and Support Agreement, never overlapping. Without
--     a current period the licence stays valid but updates and support are
--     withheld: commercial.maintenance_standing and
--     commercial.release_entitlement say which releases the licence is
--     entitled to (released while maintenance was current).
--   * Milestones (§9.4). Payment percentages of a contract never exceed 100%.
--     Acceptance is recorded only by the customer's tenant owner or contract
--     manager (commercial.accept_milestone: the acceptor is the signed-in
--     member, never text) or by THYRON commercial staff with evidence (a
--     reference and the SHA-256 of the signed acceptance). Payment gating
--     stays the trigger of migration 0004.
--   * SLA commitments, linked to the platform's service level objectives
--     (global.service_level_objectives, from infra/monitoring/slos/slos.yaml).
--   * IP schedules (§10.3) and subcontracts (§13, §16), each approved under
--     the matrix.
--   * Renewal alerts (C-011). The contract states its renewal notice windows;
--     commercial.run_lifecycle_check, run on the control plane with a login of
--     its own (thyron_commercial_lifecycle), writes commercial.renewal_alerts
--     for subscriptions and maintenance periods at each window, closes them as
--     renewed or lapsed, sets maintenance periods lapsed or renewed and
--     applies due amendments; commercial.lifecycle_snapshot gives the
--     thyron_licence_* metrics of infra/monitoring/rules/commercial.yaml.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'thyron_commercial_lifecycle') THEN
    CREATE ROLE thyron_commercial_lifecycle NOLOGIN;   -- the control plane's scheduled contract-lifecycle check
  END IF;
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO thyron_commercial_lifecycle', current_database());
END
$$;
SET ROLE thyron_owner;

-- ================================================================ catalogues (§16, §9.1, SLOs)
CREATE TABLE global.approval_capacities (
    code        text PRIMARY KEY CHECK (code ~ '^[a-z][a-z_]{1,40}$'),
    description text NOT NULL
);
INSERT INTO global.approval_capacities (code, description) VALUES
  ('commercial', 'Commercial (contract) management'),
  ('legal',      'Legal'),
  ('executive',  'Executive management'),
  ('security',   'Security'),
  ('board',      'The board (recorded with the board resolution or minute)');

CREATE TABLE global.approval_authorities (
    code                  text PRIMARY KEY CHECK (code ~ '^[a-z][a-z_]{1,40}$'),
    description           text NOT NULL,
    required_capacities   text[] NOT NULL CHECK (cardinality(required_capacities) BETWEEN 1 AND 5),
    -- board_or_delegated: the board, or an executive acting under a recorded delegation.
    delegable_to_executive boolean NOT NULL DEFAULT false
);
INSERT INTO global.approval_authorities (code, description, required_capacities, delegable_to_executive) VALUES
  ('commercial_management',    'Commercial management',                     '{commercial}',                  false),
  ('commercial_and_legal',     'Commercial and legal approval',             '{commercial,legal}',            false),
  ('executive_and_legal',      'Executive and legal approval',              '{executive,legal}',             false),
  ('board_or_delegated',       'Board or delegated executive authority',    '{board}',                       true),
  ('board',                    'Board approval',                            '{board}',                       false),
  ('executive_legal_security', 'Executive, legal and security approval',    '{executive,legal,security}',    false),
  ('contract_and_security',    'Contract and security approval',            '{commercial,security}',         false);

-- The approval matrix of specification 11 §16. A rule applies when every key
-- of its condition matches the subject's facts (a list: one of its values).
-- Facts: contract {edition, contract_type}; licence {licence_model, edition,
-- exclusive, transferable}; ip_schedule {ownership}; subcontract {major}.
CREATE TABLE global.approval_rules (
    code       text PRIMARY KEY CHECK (code ~ '^[a-z][a-z0-9_]{1,60}$'),
    decision   text NOT NULL,
    subject    text NOT NULL CHECK (subject IN ('contract', 'licence', 'ip_schedule', 'subcontract')),
    condition  jsonb NOT NULL CHECK (jsonb_typeof(condition) = 'object'),
    authority  text NOT NULL REFERENCES global.approval_authorities(code),
    source     text NOT NULL
);
INSERT INTO global.approval_rules (code, decision, subject, condition, authority, source) VALUES
  ('standard_agency_contract',     'Standard agency contract',          'contract',    '{"edition": "agency"}',        'commercial_management',    'spec 11 §16'),
  ('standard_enterprise_contract', 'Standard enterprise contract',      'contract',    '{"edition": "enterprise"}',    'commercial_and_legal',     'spec 11 §16'),
  ('institutional_government_contract', 'Institutional government contract', 'contract', '{"edition": "institutional"}', 'executive_and_legal',    'spec 11 §16'),
  ('national_contract',            'National contract',                 'contract',    '{"edition": "national"}',      'board_or_delegated',       'spec 11 §16'),
  ('sovereign_contract',           'Sovereign deployment',              'contract',    '{"edition": "sovereign"}',     'executive_legal_security', 'spec 11 §16'),
  ('perpetual_national_licence',   'Perpetual national licence',        'licence',     '{"licence_model": "perpetual", "edition": ["national", "sovereign"]}', 'board', 'spec 11 §16'),
  ('exclusive_licence',            'Exclusive licence',                 'licence',     '{"exclusive": true}',          'board',                    'spec 11 §16'),
  ('transferable_licence',         'Transferable licence (no salesperson grants transferable rights)', 'licence', '{"transferable": true}', 'board', 'spec 11 §16 (closing paragraph); migration 0004'),
  ('sovereign_licence',            'Sovereign deployment',              'licence',     '{"edition": "sovereign"}',     'executive_legal_security', 'spec 11 §16'),
  ('ip_assignment',                'IP assignment',                     'ip_schedule', '{"ownership": "assigned_to_customer"}', 'board',           'spec 11 §16, §10.3'),
  ('ip_customer_licence',          'Customer-specific deliverable licensed for internal use', 'ip_schedule', '{"ownership": "customer_licensed_internal_use"}', 'commercial_and_legal', 'editor (§10.3)'),
  ('ip_retained',                  'Reusable platform improvement retained by THYRON', 'ip_schedule', '{"ownership": "thyron_retained"}', 'commercial_management', 'editor (§10.3)'),
  ('major_subcontracting',         'Major subcontracting',              'subcontract', '{"major": true}',              'contract_and_security',    'spec 11 §16'),
  ('minor_subcontracting',         'Other subcontracting',              'subcontract', '{"major": false}',             'commercial_management',    'editor (§13 subcontractor controls)');

-- The §9.1 documents a contract needs, as data: before signature
-- (required_for = signature), by contract type, optionally narrowed to an
-- edition; and before a maintenance period is recorded (required_for =
-- maintenance). A row with a NULL contract_type applies to every type.
CREATE TABLE global.contract_document_requirements (
    id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    required_for   text NOT NULL CHECK (required_for IN ('signature', 'maintenance')),
    contract_type  text CHECK (contract_type IN ('master_services', 'programme', 'agency_partner', 'enterprise', 'pilot')),
    edition        text CHECK (edition IN ('institutional', 'enterprise', 'agency', 'national', 'sovereign')),
    document_type  text NOT NULL,
    source         text NOT NULL,
    UNIQUE NULLS NOT DISTINCT (required_for, contract_type, edition, document_type)
);
INSERT INTO global.contract_document_requirements (required_for, contract_type, edition, document_type, source)
SELECT 'signature', t.ct, NULL, d, 'editor (spec 11 §9.1; owner review)'
  FROM (VALUES
    ('programme', ARRAY['master_services_agreement', 'software_licence_agreement', 'statement_of_work', 'implementation_acceptance_schedule',
                        'data_processing_agreement', 'security_data_residency_schedule', 'service_level_agreement', 'maintenance_support_agreement',
                        'infrastructure_hosting_schedule', 'training_knowledge_transfer_schedule', 'change_control_procedure',
                        'business_continuity_dr_schedule', 'audit_compliance_schedule', 'exit_transition_schedule']),
    ('master_services', ARRAY['master_services_agreement', 'software_licence_agreement', 'data_processing_agreement', 'security_data_residency_schedule',
                              'service_level_agreement', 'exit_transition_schedule']),
    ('enterprise', ARRAY['master_services_agreement', 'software_licence_agreement', 'data_processing_agreement', 'security_data_residency_schedule',
                         'service_level_agreement', 'exit_transition_schedule']),
    ('agency_partner', ARRAY['master_services_agreement', 'software_licence_agreement', 'data_processing_agreement', 'exit_transition_schedule']),
    ('pilot', ARRAY['software_licence_agreement', 'statement_of_work', 'implementation_acceptance_schedule', 'data_processing_agreement',
                    'exit_transition_schedule'])) t(ct, docs), unnest(t.docs) d;
-- Whatever the contract type, national and sovereign customers need the
-- residency, continuity and audit schedules; sovereign ones the hosting one too.
INSERT INTO global.contract_document_requirements (required_for, contract_type, edition, document_type, source)
SELECT 'signature', NULL, e.ed, d, 'editor (spec 11 §9.1, §3.3, §5.5; owner review)'
  FROM (VALUES
    ('national',  ARRAY['security_data_residency_schedule', 'business_continuity_dr_schedule', 'audit_compliance_schedule']),
    ('sovereign', ARRAY['security_data_residency_schedule', 'business_continuity_dr_schedule', 'audit_compliance_schedule', 'infrastructure_hosting_schedule'])) e(ed, docs),
       unnest(e.docs) d;
INSERT INTO global.contract_document_requirements (required_for, contract_type, edition, document_type, source)
VALUES ('maintenance', NULL, NULL, 'maintenance_support_agreement', 'spec 11 §4.2, §9.1 item 8');

-- The platform's service level objectives (infra/monitoring/slos/slos.yaml;
-- services/core-api/test/unit/contract-lifecycle.test.ts keeps them equal).
CREATE TABLE global.service_level_objectives (
    code        text PRIMARY KEY CHECK (code ~ '^[a-z][a-z0-9-]{1,60}$'),
    objective   numeric NOT NULL CHECK (objective > 0 AND objective <= 1),
    window_days integer NOT NULL CHECK (window_days > 0)
);
INSERT INTO global.service_level_objectives (code, objective, window_days) VALUES
  ('api-availability', 0.999, 30), ('api-latency-interactive-read', 0.95, 30), ('api-latency-interactive-write', 0.95, 30),
  ('api-latency-search', 0.95, 30), ('api-latency-analytics', 0.95, 30), ('api-latency-async-submission', 0.95, 30),
  ('api-latency-authentication', 0.95, 30), ('publishing-start-delay', 0.95, 30), ('ai-task-queue-latency', 0.95, 30),
  ('event-delivery', 0.95, 30), ('recovery-point', 1, 30), ('audit-chain-integrity', 1, 30), ('data-export-timeliness', 1, 30);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['approval_capacities', 'approval_authorities', 'approval_rules', 'contract_document_requirements', 'service_level_objectives'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON global.%I FOR EACH ROW EXECUTE FUNCTION security.forbid_change()', t || '_fixed', t);
    EXECUTE format('REVOKE ALL ON global.%I FROM PUBLIC, thyron_app, thyron_worker', t);
    EXECUTE format('GRANT SELECT ON global.%I TO thyron_commercial_admin, thyron_platform_admin', t);
  END LOOP;
END
$$;

-- ================================================================ approvers (§16: named staff, a capacity each)
CREATE TABLE global.approver_capacities (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    operator_id   uuid NOT NULL REFERENCES global.platform_operators(id),
    capacity      text NOT NULL REFERENCES global.approval_capacities(code),
    title         text NOT NULL CHECK (length(btrim(title)) BETWEEN 2 AND 200),   -- the person's position, e.g. "General Counsel"
    status        text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
    granted_by    uuid NOT NULL REFERENCES global.platform_operators(id),
    granted_at    timestamptz NOT NULL DEFAULT now(),
    grant_reason  text NOT NULL CHECK (length(btrim(grant_reason)) BETWEEN 5 AND 500),
    revoked_by    uuid REFERENCES global.platform_operators(id),
    revoked_at    timestamptz,
    revoke_reason text,
    CHECK (granted_by <> operator_id),
    CHECK ((status = 'revoked') = (revoked_at IS NOT NULL AND revoked_by IS NOT NULL AND revoke_reason IS NOT NULL))
);
CREATE UNIQUE INDEX approver_capacities_one_active ON global.approver_capacities (operator_id, capacity) WHERE status = 'active';
COMMENT ON TABLE global.approver_capacities IS
  'Which THYRON commercial administrators may approve contracts in which capacity (specification 11 §16; migration 0035). Granted and revoked by a super administrator; never self-granted.';

-- Whether an operator is an active human commercial administrator (whoever asks; no other detail).
CREATE OR REPLACE FUNCTION global.operator_is_commercial_admin(p_operator uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM global.platform_operators WHERE id = p_operator AND kind = 'human' AND role_code = 'commercial_admin' AND status = 'active')
$$;
REVOKE ALL ON FUNCTION global.operator_is_commercial_admin(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION global.operator_is_commercial_admin(uuid) TO thyron_platform_admin, thyron_commercial_admin;

CREATE OR REPLACE FUNCTION global.check_approver_capacity() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'approver capacities are revoked, never deleted' USING ERRCODE = 'insufficient_privilege', HINT = 'commercial.immutable';
  END IF;
  IF current_user = 'thyron_platform_admin' THEN
    IF NOT global.actor_is_operator('platform_super_admin') THEN
      RAISE EXCEPTION 'only an active THYRON super administrator grants or revokes approver capacities' USING ERRCODE = 'insufficient_privilege', HINT = 'commercial.not_permitted';
    END IF;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF current_user = 'thyron_platform_admin' THEN NEW.granted_by := actor; END IF;
    NEW.status := 'active'; NEW.granted_at := now(); NEW.revoked_by := NULL; NEW.revoked_at := NULL; NEW.revoke_reason := NULL;
    IF NOT global.operator_is_commercial_admin(NEW.operator_id) THEN
      RAISE EXCEPTION 'approvals are recorded by THYRON commercial administrators: the approver must be an active one'
        USING ERRCODE = 'check_violation', HINT = 'commercial.approver_invalid';
    END IF;
    IF NEW.granted_by = NEW.operator_id THEN
      RAISE EXCEPTION 'nobody grants themselves an approver capacity' USING ERRCODE = 'check_violation', HINT = 'commercial.self_grant';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.operator_id <> OLD.operator_id OR NEW.capacity <> OLD.capacity OR NEW.title <> OLD.title OR NEW.granted_by <> OLD.granted_by
     OR NEW.granted_at <> OLD.granted_at OR NEW.grant_reason <> OLD.grant_reason THEN
    RAISE EXCEPTION 'a grant never changes: revoke it and grant again' USING ERRCODE = 'check_violation', HINT = 'commercial.immutable';
  END IF;
  IF OLD.status = 'revoked' THEN
    RAISE EXCEPTION 'a revoked capacity stays revoked' USING ERRCODE = 'check_violation', HINT = 'commercial.immutable';
  END IF;
  IF NEW.status = 'revoked' THEN
    IF current_user = 'thyron_platform_admin' THEN NEW.revoked_by := actor; END IF;
    NEW.revoked_at := now();
    IF COALESCE(length(btrim(NEW.revoke_reason)), 0) < 5 THEN
      RAISE EXCEPTION 'a revocation gives its reason' USING ERRCODE = 'check_violation', HINT = 'commercial.reason_required';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER approver_capacities_rules BEFORE INSERT OR UPDATE OR DELETE ON global.approver_capacities
  FOR EACH ROW EXECUTE FUNCTION global.check_approver_capacity();
ALTER TABLE global.approver_capacities ENABLE ROW LEVEL SECURITY;
ALTER TABLE global.approver_capacities FORCE ROW LEVEL SECURITY;
REVOKE ALL ON global.approver_capacities FROM PUBLIC, thyron_app, thyron_worker;
CREATE POLICY owner_all ON global.approver_capacities FOR ALL TO thyron_owner USING (true) WITH CHECK (true);
CREATE POLICY platform_admin_all ON global.approver_capacities FOR ALL TO thyron_platform_admin USING (true) WITH CHECK (true);
CREATE POLICY commercial_admin_read ON global.approver_capacities FOR SELECT TO thyron_commercial_admin USING (true);
GRANT SELECT, INSERT (operator_id, capacity, title, grant_reason), UPDATE (status, revoke_reason) ON global.approver_capacities TO thyron_platform_admin;
GRANT SELECT ON global.approver_capacities TO thyron_commercial_admin;
-- Staff names for the approval records (no other operator detail).
GRANT SELECT (id, display_name, role_code, status, kind) ON global.platform_operators TO thyron_commercial_admin;

-- ================================================================ contracts: edition, creator, renewal notice
ALTER TABLE commercial.contracts
  ADD COLUMN edition text CHECK (edition IN ('institutional', 'enterprise', 'agency', 'national', 'sovereign')),
  ADD COLUMN created_by uuid,
  ADD COLUMN renewal_notice_days integer[] NOT NULL DEFAULT '{90,30}'
    CHECK (cardinality(renewal_notice_days) BETWEEN 1 AND 5 AND 1 <= ALL (renewal_notice_days) AND 365 >= ALL (renewal_notice_days));
COMMENT ON COLUMN commercial.contracts.edition IS 'The edition the contract is for (the customer''s, by default); its §16 approval authority follows from it (global.approval_rules).';
COMMENT ON COLUMN commercial.contracts.created_by IS 'The THYRON commercial administrator who recorded the contract: never one of its approvers (two-person rule).';
COMMENT ON COLUMN commercial.contracts.renewal_notice_days IS 'The contracted renewal notice windows, days before a subscription or maintenance period ends (90 and 30 proposed, ADR-0037; changed by amendment once signed).';
COMMENT ON COLUMN commercial.contracts.approved_by IS 'Written by the database from the recorded approvals when a commercial administrator signs (migration 0035); not typed by staff.';
RESET ROLE;
-- Backfill as the migration's superuser (row-level security would hide the rows from the owner).
UPDATE commercial.contracts c SET edition = t.edition FROM organisation.tenants t WHERE t.id = c.tenant_id AND c.edition IS NULL;
SET ROLE thyron_owner;
ALTER TABLE commercial.contracts ALTER COLUMN edition SET NOT NULL;
ALTER TABLE commercial.licences ADD COLUMN renews_licence_id uuid REFERENCES commercial.licences(id);
COMMENT ON COLUMN commercial.licences.renews_licence_id IS 'The licence this one renews (renewal chain): closes the old licence''s renewal alerts as renewed.';

-- ================================================================ helpers: rules, digests, approvals
CREATE OR REPLACE FUNCTION commercial.facts_match(p_condition jsonb, p_facts jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$
  SELECT NOT EXISTS (
    SELECT 1 FROM jsonb_each(p_condition) c(k, v)
     WHERE NOT COALESCE(CASE WHEN jsonb_typeof(c.v) = 'array' THEN c.v @> jsonb_build_array(p_facts -> c.k) ELSE (p_facts -> c.k) = c.v END, false))
$$;

-- The authorities a subject needs under the matrix.
CREATE OR REPLACE FUNCTION commercial.required_authorities(p_subject text, p_facts jsonb)
RETURNS TABLE (rule_code text, decision text, authority text)
LANGUAGE sql STABLE AS $$
  SELECT r.code, r.decision, r.authority FROM global.approval_rules r
   WHERE r.subject = p_subject AND commercial.facts_match(r.condition, p_facts) ORDER BY r.code
$$;

CREATE OR REPLACE FUNCTION commercial.sha256_hex(p text) RETURNS text
LANGUAGE sql IMMUTABLE AS $$ SELECT encode(sha256(convert_to(COALESCE(p, ''), 'UTF8')), 'hex') $$;

CREATE TABLE commercial.contract_approvals (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    seq              bigint GENERATED ALWAYS AS IDENTITY UNIQUE,   -- the order decisions were recorded in (the latest counts)
    tenant_id        uuid NOT NULL,
    contract_id      uuid NOT NULL,
    subject          text NOT NULL DEFAULT 'contract' CHECK (subject IN ('contract', 'amendment', 'ip_schedule', 'subcontract')),
    subject_id       uuid,
    capacity         text NOT NULL REFERENCES global.approval_capacities(code),
    decision         text NOT NULL CHECK (decision IN ('approved', 'refused')),
    delegated        boolean NOT NULL DEFAULT false,
    decision_reference text CHECK (decision_reference IS NULL OR length(btrim(decision_reference)) BETWEEN 3 AND 200),
    approver_id      uuid NOT NULL REFERENCES global.platform_operators(id),
    approver_name    text NOT NULL,
    approver_title   text NOT NULL,
    terms_digest     char(64) NOT NULL CHECK (terms_digest ~ '^[0-9a-f]{64}$'),
    note             text CHECK (note IS NULL OR length(note) <= 2000),
    decided_at       timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (contract_id, tenant_id) REFERENCES commercial.contracts(id, tenant_id),
    CHECK ((subject = 'contract') = (subject_id IS NULL)),
    CHECK (NOT delegated OR (capacity = 'executive' AND decision_reference IS NOT NULL)),
    CHECK (capacity <> 'board' OR decision_reference IS NOT NULL)
);
CREATE INDEX contract_approvals_subject ON commercial.contract_approvals (contract_id, subject, subject_id, capacity, seq DESC);
COMMENT ON TABLE commercial.contract_approvals IS
  'Named approvals of contracts, amendments, IP schedules and subcontracts (specification 11 §16; migration 0035). Append-only; the latest decision per capacity counts, on the digest of what was approved.';

-- What a contract's approvers approve: its terms and its latest documents.
CREATE OR REPLACE FUNCTION commercial.contract_digest(p_contract uuid) RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT commercial.sha256_hex(concat_ws('|', c.contract_type, c.edition, c.approval_authority, c.reference, c.currency, c.total_contract_value_minor::text,
           c.term_start::text, c.term_end::text, array_to_string(c.renewal_notice_days, ','),
           (SELECT string_agg(d.document_type || ':' || d.content_sha256, ',' ORDER BY d.document_type)
              FROM (SELECT DISTINCT ON (x.document_type) x.document_type, x.content_sha256 FROM commercial.contract_documents x
                     WHERE x.contract_id = c.id ORDER BY x.document_type, x.version DESC) d)))
    FROM commercial.contracts c WHERE c.id = p_contract
$$;

-- The authorities a contract needs: the matrix for its edition, and the one recorded on it.
CREATE OR REPLACE FUNCTION commercial.contract_authorities(p_contract uuid) RETURNS text[]
LANGUAGE sql STABLE AS $$
  SELECT ARRAY(SELECT DISTINCT a FROM (
    SELECT r.authority AS a FROM commercial.contracts c, commercial.required_authorities('contract', jsonb_build_object('edition', c.edition, 'contract_type', c.contract_type)) r
     WHERE c.id = p_contract
    UNION ALL SELECT c.approval_authority FROM commercial.contracts c WHERE c.id = p_contract) x ORDER BY a)
$$;

-- The capacities still missing for a subject: the latest decision per
-- capacity must be an approval, on this digest (when given).
CREATE OR REPLACE FUNCTION commercial.unmet_approvals(p_contract uuid, p_subject text, p_subject_id uuid, p_authorities text[], p_digest text)
RETURNS TABLE (authority text, capacity text)
LANGUAGE sql STABLE AS $$
  SELECT a.code, cap
    FROM global.approval_authorities a CROSS JOIN LATERAL unnest(a.required_capacities) cap
   WHERE a.code = ANY (p_authorities)
     AND NOT EXISTS (
       SELECT 1 FROM (
         SELECT DISTINCT ON (x.capacity, x.delegated) x.capacity, x.delegated, x.decision FROM commercial.contract_approvals x
          WHERE x.contract_id = p_contract AND x.subject = p_subject AND x.subject_id IS NOT DISTINCT FROM p_subject_id
            AND (p_digest IS NULL OR x.terms_digest = p_digest)
          ORDER BY x.capacity, x.delegated, x.seq DESC) l
        WHERE l.decision = 'approved'
          AND ((l.capacity = cap AND NOT l.delegated)
               OR (cap = 'board' AND a.delegable_to_executive AND l.capacity = 'executive' AND l.delegated)))
   ORDER BY a.code, cap
$$;

-- A short, factual record of who approved, for approved_by columns.
CREATE OR REPLACE FUNCTION commercial.approval_summary(p_contract uuid, p_subject text, p_subject_id uuid, p_digest text) RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT string_agg(format('%s: %s (%s)%s', l.capacity, l.approver_name, l.approver_title,
                           CASE WHEN l.decision_reference IS NOT NULL THEN ', ' || l.decision_reference ELSE '' END), '; ' ORDER BY l.capacity)
    FROM (SELECT DISTINCT ON (x.capacity, x.delegated) x.* FROM commercial.contract_approvals x
           WHERE x.contract_id = p_contract AND x.subject = p_subject AND x.subject_id IS NOT DISTINCT FROM p_subject_id
             AND (p_digest IS NULL OR x.terms_digest = p_digest)
           ORDER BY x.capacity, x.delegated, x.seq DESC) l
   WHERE l.decision = 'approved'
$$;

CREATE OR REPLACE FUNCTION global.operator_name(p_operator uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT display_name FROM global.platform_operators WHERE id = p_operator
$$;
REVOKE ALL ON FUNCTION global.operator_name(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION global.operator_name(uuid) TO thyron_commercial_admin, thyron_platform_admin;

-- ================================================================ contract documents (§9.1)
ALTER TABLE commercial.contract_documents
  ADD COLUMN title text CHECK (title IS NULL OR length(btrim(title)) BETWEEN 2 AND 200),
  ADD COLUMN recorded_by uuid,
  ADD COLUMN amendment_id uuid,
  ADD COLUMN note text CHECK (note IS NULL OR length(note) <= 2000),
  ADD CONSTRAINT storage_key_valid CHECK (length(storage_key) BETWEEN 3 AND 500 AND storage_key !~ '\s');
COMMENT ON TABLE commercial.contract_documents IS
  'The contract documents of specification 11 §9.1, as append-only versions with their SHA-256 and where they are kept. After signature, a version is recorded only under an amendment (migration 0035).';

-- ================================================================ amendments (C-008)
ALTER TABLE commercial.contract_amendments
  ALTER COLUMN approved_by DROP NOT NULL,
  ADD COLUMN status text NOT NULL DEFAULT 'approved' CHECK (status IN ('draft', 'approved', 'applied', 'cancelled')),
  ADD COLUMN changes jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(changes) = 'object'),
  ADD COLUMN previous jsonb,
  ADD COLUMN recorded_by uuid,
  ADD COLUMN approved_at timestamptz,
  ADD COLUMN applied_at timestamptz,
  ADD COLUMN cancelled_at timestamptz,
  ADD COLUMN cancel_reason text,
  ADD CONSTRAINT summary_valid CHECK (length(btrim(summary)) BETWEEN 5 AND 2000),
  ADD CONSTRAINT amendment_state CHECK (
       (status = 'draft' AND approved_at IS NULL AND applied_at IS NULL)
    OR (status = 'approved' AND applied_at IS NULL)
    OR (status = 'applied' AND applied_at IS NOT NULL)
    OR (status = 'cancelled' AND cancelled_at IS NOT NULL AND cancel_reason IS NOT NULL));
ALTER TABLE commercial.contract_amendments ALTER COLUMN status SET DEFAULT 'draft';
ALTER TABLE commercial.contract_amendments ADD CONSTRAINT contract_amendments_id_tenant UNIQUE (id, tenant_id);
ALTER TABLE commercial.contract_documents ADD CONSTRAINT contract_documents_amendment_fk
  FOREIGN KEY (amendment_id, tenant_id) REFERENCES commercial.contract_amendments(id, tenant_id);
COMMENT ON COLUMN commercial.contract_amendments.changes IS
  'What the amendment changes from its effective date: {"contract": {"term_end", "total_contract_value_minor", "renewal_notice_days"}, '
  '"licence_terms": [{"licence_id", "set": {licence term fields}}]}. Empty for a document-only amendment.';

-- The structure of an amendment's changes; NULL when valid, otherwise why not.
CREATE OR REPLACE FUNCTION commercial.amendment_changes_problem(p_contract uuid, p_changes jsonb) RETURNS text
LANGUAGE plpgsql STABLE AS $$
DECLARE k text; v jsonb; e jsonb; f text;
  term_fields text[] := ARRAY['jurisdictions', 'environments', 'institutional_users', 'connected_accounts', 'api_requests_per_minute', 'data_limits',
                              'affiliates', 'subcontracting_rights', 'partner_rights', 'renewal_terms', 'support_entitlement', 'audit_rights'];
BEGIN
  FOR k, v IN SELECT * FROM jsonb_each(p_changes) LOOP
    IF k = 'contract' THEN
      IF jsonb_typeof(v) <> 'object' OR v = '{}' THEN RETURN 'contract changes are an object with at least one field'; END IF;
      FOR f IN SELECT jsonb_object_keys(v) LOOP
        IF f NOT IN ('term_end', 'total_contract_value_minor', 'renewal_notice_days') THEN
          RETURN format('an amendment cannot change the contract''s %s', f);
        END IF;
      END LOOP;
      IF v ? 'term_end' AND (jsonb_typeof(v -> 'term_end') <> 'string' OR (v ->> 'term_end') !~ '^\d{4}-\d{2}-\d{2}$') THEN RETURN 'term_end is a date'; END IF;
      IF v ? 'total_contract_value_minor' AND (jsonb_typeof(v -> 'total_contract_value_minor') <> 'number' OR (v ->> 'total_contract_value_minor')::numeric < 0
         OR (v ->> 'total_contract_value_minor')::numeric <> trunc((v ->> 'total_contract_value_minor')::numeric)) THEN
        RETURN 'total_contract_value_minor is a whole number of minor units';
      END IF;
      IF v ? 'renewal_notice_days' AND jsonb_typeof(v -> 'renewal_notice_days') <> 'array' THEN RETURN 'renewal_notice_days is a list of days'; END IF;
    ELSIF k = 'licence_terms' THEN
      IF jsonb_typeof(v) <> 'array' OR jsonb_array_length(v) = 0 THEN RETURN 'licence_terms is a list of {licence_id, set}'; END IF;
      FOR e IN SELECT * FROM jsonb_array_elements(v) LOOP
        IF jsonb_typeof(e) <> 'object' OR NOT (e ? 'licence_id') OR NOT (e ? 'set') OR jsonb_typeof(e -> 'set') <> 'object' OR (e -> 'set') = '{}' THEN
          RETURN 'each licence_terms entry names licence_id and the fields it sets';
        END IF;
        IF NOT EXISTS (SELECT 1 FROM commercial.licences l JOIN commercial.licence_entitlements t ON t.licence_id = l.id
                        WHERE l.id::text = e ->> 'licence_id' AND l.contract_id = p_contract AND l.status <> 'terminated') THEN
          RETURN format('licence %s is not a licence of this contract with recorded terms', e ->> 'licence_id');
        END IF;
        FOR f IN SELECT jsonb_object_keys(e -> 'set') LOOP
          IF NOT (f = ANY (term_fields)) THEN RETURN format('an amendment cannot set the licence term %s', f); END IF;
        END LOOP;
      END LOOP;
    ELSE
      RETURN format('an amendment changes the contract or licence_terms, not %s', k);
    END IF;
  END LOOP;
  RETURN NULL;
END
$$;

CREATE OR REPLACE FUNCTION commercial.amendment_digest(p_amendment uuid) RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT commercial.sha256_hex(concat_ws('|', a.contract_id::text, a.amendment_no::text, a.effective_at::text, a.summary, a.changes::text,
           (SELECT string_agg(d.document_type || ':' || d.content_sha256, ',' ORDER BY d.document_type, d.version)
              FROM commercial.contract_documents d WHERE d.amendment_id = a.id)))
    FROM commercial.contract_amendments a WHERE a.id = p_amendment
$$;

-- ================================================================ IP schedules (§10.3) and subcontracts (§13, §16)
CREATE TABLE commercial.ip_schedules (
    id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id             uuid NOT NULL,
    contract_id           uuid NOT NULL,
    deliverable           text NOT NULL CHECK (length(btrim(deliverable)) BETWEEN 2 AND 200),
    description           text NOT NULL CHECK (length(btrim(description)) BETWEEN 5 AND 4000),
    ownership             text NOT NULL CHECK (ownership IN ('thyron_retained', 'customer_licensed_internal_use', 'assigned_to_customer')),
    reusable_platform_improvement boolean NOT NULL DEFAULT false,
    licence_terms         text CHECK (licence_terms IS NULL OR length(btrim(licence_terms)) BETWEEN 5 AND 4000),
    licence_back          text CHECK (licence_back IS NULL OR length(btrim(licence_back)) BETWEEN 5 AND 4000),
    valuation_reference   text CHECK (valuation_reference IS NULL OR length(btrim(valuation_reference)) BETWEEN 3 AND 200),
    agreement_reference   text CHECK (agreement_reference IS NULL OR length(btrim(agreement_reference)) BETWEEN 3 AND 200),
    agreement_sha256      char(64) CHECK (agreement_sha256 IS NULL OR agreement_sha256 ~ '^[0-9a-f]{64}$'),
    status                text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'withdrawn')),
    amendment_id          uuid,
    recorded_by           uuid,
    recorded_at           timestamptz NOT NULL DEFAULT now(),
    approved_at           timestamptz,
    approved_by           text,
    withdrawn_at          timestamptz,
    withdraw_reason       text,
    UNIQUE (id, tenant_id),
    FOREIGN KEY (contract_id, tenant_id) REFERENCES commercial.contracts(id, tenant_id),
    FOREIGN KEY (amendment_id, tenant_id) REFERENCES commercial.contract_amendments(id, tenant_id),
    -- THYRON retains reusable platform improvements (§10.3, first default).
    CHECK (NOT reusable_platform_improvement OR ownership = 'thyron_retained'),
    -- A customer-specific deliverable licensed to the customer states the licence.
    CHECK (ownership <> 'customer_licensed_internal_use' OR licence_terms IS NOT NULL),
    -- Any assignment needs an explicit written agreement and a separate valuation (§10.3).
    CHECK (ownership <> 'assigned_to_customer' OR (agreement_reference IS NOT NULL AND agreement_sha256 IS NOT NULL AND valuation_reference IS NOT NULL)),
    CHECK ((status = 'approved') = (approved_at IS NOT NULL)),
    CHECK ((status = 'withdrawn') = (withdrawn_at IS NOT NULL AND withdraw_reason IS NOT NULL))
);
COMMENT ON TABLE commercial.ip_schedules IS
  'The IP schedule of customer-funded custom development (specification 11 §10.3): per deliverable, who owns it, the licence to the customer or back to THYRON, and for an assignment the written agreement and valuation. Approved under the §16 matrix (an assignment by the board).';

CREATE OR REPLACE FUNCTION commercial.ip_schedule_digest(p_id uuid) RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT commercial.sha256_hex(concat_ws('|', s.contract_id::text, s.deliverable, s.description, s.ownership, s.reusable_platform_improvement::text, s.licence_terms,
           s.licence_back, s.valuation_reference, s.agreement_reference, s.agreement_sha256))
    FROM commercial.ip_schedules s WHERE s.id = p_id
$$;

CREATE TABLE commercial.subcontracts (
    id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id             uuid NOT NULL,
    contract_id           uuid NOT NULL,
    subcontractor_name    text NOT NULL CHECK (length(btrim(subcontractor_name)) BETWEEN 2 AND 200),
    partner_id            uuid REFERENCES global.partners(id),
    services              text[] NOT NULL CHECK (cardinality(services) BETWEEN 1 AND 7 AND services <@ ARRAY['implementation', 'integration', 'hosting',
                            'managed_operations', 'support', 'training', 'development']),
    scope                 text NOT NULL CHECK (length(btrim(scope)) BETWEEN 5 AND 4000),
    customer_data_access  text NOT NULL CHECK (customer_data_access IN ('none', 'metadata', 'customer_data')),
    locations             text[] NOT NULL DEFAULT '{}',
    security_obligations  text NOT NULL CHECK (length(btrim(security_obligations)) BETWEEN 5 AND 4000),
    major                 boolean NOT NULL DEFAULT false,
    status                text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'active', 'ended', 'withdrawn')),
    recorded_by           uuid,
    recorded_at           timestamptz NOT NULL DEFAULT now(),
    approved_at           timestamptz,
    approved_by           text,
    status_changed_at     timestamptz NOT NULL DEFAULT now(),
    status_reason         text,
    UNIQUE (id, tenant_id),
    FOREIGN KEY (contract_id, tenant_id) REFERENCES commercial.contracts(id, tenant_id),
    -- Subcontracting that touches customer data, hosting or managed operations is major (§16).
    CHECK (major OR (customer_data_access <> 'customer_data' AND NOT (services && ARRAY['hosting', 'managed_operations']))),
    CHECK (status = 'draft' OR status = 'withdrawn' OR approved_at IS NOT NULL)
);
COMMENT ON TABLE commercial.subcontracts IS
  'Subcontracting under a customer contract (specification 11 §13 procurement and subcontractor controls, §14.2, §16): major subcontracting (customer data, hosting or managed operations) needs contract and security approval before it starts.';

CREATE OR REPLACE FUNCTION commercial.subcontract_digest(p_id uuid) RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT commercial.sha256_hex(concat_ws('|', s.contract_id::text, s.subcontractor_name, s.partner_id::text, array_to_string(s.services, ','), s.scope,
           s.customer_data_access, array_to_string(s.locations, ','), s.security_obligations, s.major::text))
    FROM commercial.subcontracts s WHERE s.id = p_id
$$;

-- ================================================================ approvals: the rules on recording one
CREATE OR REPLACE FUNCTION commercial.check_contract_approval() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid;
  recorder uuid; k record; cap record;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'approvals are append-only: record a new decision' USING ERRCODE = 'insufficient_privilege', HINT = 'commercial.immutable';
  END IF;
  SELECT c.tenant_id, c.status, c.created_by INTO k FROM commercial.contracts c WHERE c.id = NEW.contract_id;
  IF k IS NULL THEN
    RAISE EXCEPTION 'no such contract' USING ERRCODE = 'check_violation', HINT = 'commercial.contract_invalid';
  END IF;
  NEW.tenant_id := k.tenant_id;
  IF NEW.subject = 'contract' THEN
    recorder := k.created_by;
    IF k.status NOT IN ('draft', 'negotiation', 'signed', 'active') THEN
      RAISE EXCEPTION 'a % contract is not approved any more', k.status USING ERRCODE = 'check_violation', HINT = 'commercial.contract_final';
    END IF;
    NEW.terms_digest := commercial.contract_digest(NEW.contract_id);
  ELSIF NEW.subject = 'amendment' THEN
    SELECT a.recorded_by, a.status INTO cap FROM commercial.contract_amendments a WHERE a.id = NEW.subject_id AND a.contract_id = NEW.contract_id;
    IF cap IS NULL OR cap.status <> 'draft' THEN
      RAISE EXCEPTION 'only a draft amendment of this contract is approved' USING ERRCODE = 'check_violation', HINT = 'commercial.amendment_not_draft';
    END IF;
    recorder := cap.recorded_by;
    NEW.terms_digest := commercial.amendment_digest(NEW.subject_id);
  ELSIF NEW.subject = 'ip_schedule' THEN
    SELECT s.recorded_by, s.status INTO cap FROM commercial.ip_schedules s WHERE s.id = NEW.subject_id AND s.contract_id = NEW.contract_id;
    IF cap IS NULL OR cap.status <> 'draft' THEN
      RAISE EXCEPTION 'only a draft IP schedule of this contract is approved' USING ERRCODE = 'check_violation', HINT = 'commercial.ip_schedule_not_draft';
    END IF;
    recorder := cap.recorded_by;
    NEW.terms_digest := commercial.ip_schedule_digest(NEW.subject_id);
  ELSE
    SELECT s.recorded_by, s.status INTO cap FROM commercial.subcontracts s WHERE s.id = NEW.subject_id AND s.contract_id = NEW.contract_id;
    IF cap IS NULL OR cap.status <> 'draft' THEN
      RAISE EXCEPTION 'only a draft subcontract of this contract is approved' USING ERRCODE = 'check_violation', HINT = 'commercial.subcontract_not_draft';
    END IF;
    recorder := cap.recorded_by;
    NEW.terms_digest := commercial.subcontract_digest(NEW.subject_id);
  END IF;
  NEW.decided_at := clock_timestamp();
  -- Staff record their own decisions: the approver is the signed-in commercial administrator.
  IF current_user = 'thyron_commercial_admin' THEN
    IF actor IS NULL OR NOT global.actor_is_operator('commercial_admin') THEN
      RAISE EXCEPTION 'approvals are recorded by the approver, an active THYRON commercial administrator' USING ERRCODE = 'insufficient_privilege', HINT = 'commercial.not_permitted';
    END IF;
    NEW.approver_id := actor;
  END IF;
  SELECT g.title INTO cap FROM global.approver_capacities g WHERE g.operator_id = NEW.approver_id AND g.capacity = NEW.capacity AND g.status = 'active';
  IF cap IS NULL THEN
    RAISE EXCEPTION 'the approver holds no active % approval capacity', NEW.capacity USING ERRCODE = 'insufficient_privilege', HINT = 'commercial.capacity_required';
  END IF;
  NEW.approver_title := cap.title;
  NEW.approver_name := global.operator_name(NEW.approver_id);
  IF recorder IS NOT NULL AND recorder = NEW.approver_id THEN
    RAISE EXCEPTION 'whoever recorded it does not approve it (two-person rule)' USING ERRCODE = 'check_violation', HINT = 'commercial.two_person_rule';
  END IF;
  IF NEW.capacity = 'board' AND NEW.decision_reference IS NULL THEN
    RAISE EXCEPTION 'a board approval names its resolution or minute' USING ERRCODE = 'check_violation', HINT = 'commercial.decision_reference_required';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER contract_approvals_rules BEFORE INSERT OR UPDATE OR DELETE ON commercial.contract_approvals
  FOR EACH ROW EXECUTE FUNCTION commercial.check_contract_approval();

-- ================================================================ contracts: recording, signing, amendment
-- The rules of migration 0015 with two changes: a contract's edition is
-- fixed once signed, and an approved amendment may change the end date,
-- value and renewal notice of a signed contract, only through
-- commercial.apply_due_amendments (the owner, with the amendment named).
CREATE OR REPLACE FUNCTION commercial.check_contract() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE amending boolean;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status NOT IN ('draft', 'negotiation') AND current_user = 'thyron_commercial_admin' THEN
      RAISE EXCEPTION 'a contract is recorded as a draft and then signed' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.tenant_id <> OLD.tenant_id THEN
    RAISE EXCEPTION 'a contract never moves to another customer' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status <> OLD.status AND NOT (
       (OLD.status = 'draft'       AND NEW.status IN ('negotiation', 'signed', 'terminated'))
    OR (OLD.status = 'negotiation' AND NEW.status IN ('draft', 'signed', 'terminated'))
    OR (OLD.status = 'signed'      AND NEW.status IN ('active', 'terminated'))
    OR (OLD.status = 'active'      AND NEW.status IN ('expired', 'terminated'))) THEN
    RAISE EXCEPTION 'contract status cannot change from % to %', OLD.status, NEW.status USING ERRCODE = 'check_violation';
  END IF;
  amending := current_user = 'thyron_owner' AND COALESCE(current_setting('thyron.amendment_contract', true), '') = OLD.id::text;
  IF OLD.status IN ('signed', 'active', 'expired', 'terminated') AND (
       NEW.reference <> OLD.reference OR NEW.contract_type <> OLD.contract_type OR NEW.approval_authority <> OLD.approval_authority
    OR NEW.approved_by IS DISTINCT FROM OLD.approved_by OR NEW.signed_at IS DISTINCT FROM OLD.signed_at
    OR NEW.term_start IS DISTINCT FROM OLD.term_start OR NEW.currency <> OLD.currency OR NEW.edition <> OLD.edition
    OR NEW.created_by IS DISTINCT FROM OLD.created_by
    OR (NOT amending AND (NEW.term_end IS DISTINCT FROM OLD.term_end OR NEW.total_contract_value_minor IS DISTINCT FROM OLD.total_contract_value_minor
                          OR NEW.renewal_notice_days <> OLD.renewal_notice_days))) THEN
    RAISE EXCEPTION 'a signed contract''s terms are changed only by amendment' USING ERRCODE = 'check_violation', HINT = 'commercial.contract_signed';
  END IF;
  RETURN NEW;
END
$$;

-- A customer's edition, whoever records the contract (row-level security may hide the tenant).
CREATE OR REPLACE FUNCTION commercial.tenant_edition(p_tenant uuid) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE was text := COALESCE(current_setting('thyron.commercial_job', true), ''); e text;
BEGIN
  PERFORM set_config('thyron.commercial_job', 'on', true);
  SELECT t.edition INTO e FROM organisation.tenants t WHERE t.id = p_tenant;
  PERFORM set_config('thyron.commercial_job', was, true);
  RETURN e;
END
$$;
REVOKE ALL ON FUNCTION commercial.tenant_edition(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION commercial.tenant_edition(uuid) TO thyron_commercial_admin, thyron_app, thyron_worker;

-- Recording and signing by THYRON commercial administration (runs after contracts_rules).
CREATE OR REPLACE FUNCTION commercial.check_contract_signing() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid;
  staff boolean := current_user = 'thyron_commercial_admin';
  missing text; unmet text; t_edition text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.edition IS NULL THEN
      NEW.edition := commercial.tenant_edition(NEW.tenant_id);
    END IF;
    IF staff THEN
      NEW.created_by := actor;
      NEW.approved_by := NULL;
      NEW.signed_at := NULL;
    END IF;
    IF NEW.approval_authority IS NULL THEN
      SELECT r.authority INTO NEW.approval_authority
        FROM commercial.required_authorities('contract', jsonb_build_object('edition', NEW.edition, 'contract_type', NEW.contract_type)) r LIMIT 1;
    END IF;
    RETURN NEW;
  END IF;
  IF NOT staff THEN
    RETURN NEW;
  END IF;
  IF NEW.created_by IS DISTINCT FROM OLD.created_by THEN
    RAISE EXCEPTION 'who recorded a contract never changes' USING ERRCODE = 'check_violation', HINT = 'commercial.immutable';
  END IF;
  IF NEW.edition <> OLD.edition AND OLD.status NOT IN ('draft', 'negotiation') THEN
    RAISE EXCEPTION 'a signed contract''s terms are changed only by amendment' USING ERRCODE = 'check_violation', HINT = 'commercial.contract_signed';
  END IF;
  IF NEW.approved_by IS DISTINCT FROM OLD.approved_by THEN
    RAISE EXCEPTION 'approved_by is written from the recorded approvals when the contract is signed' USING ERRCODE = 'check_violation', HINT = 'commercial.approved_by_derived';
  END IF;
  IF NEW.status = 'signed' AND OLD.status IN ('draft', 'negotiation') THEN
    SELECT string_agg(m, ', ' ORDER BY m) INTO missing FROM unnest(commercial.missing_contract_documents(NEW.id, 'signature')) m;
    IF missing IS NOT NULL THEN
      RAISE EXCEPTION 'the contract needs these documents before signature: %', missing USING ERRCODE = 'check_violation', HINT = 'commercial.documents_missing';
    END IF;
    IF EXISTS (SELECT 1 FROM commercial.ip_schedules s WHERE s.contract_id = NEW.id AND s.status = 'draft') THEN
      RAISE EXCEPTION 'every IP schedule of the contract is approved or withdrawn before signature' USING ERRCODE = 'check_violation', HINT = 'commercial.ip_schedule_unapproved';
    END IF;
    -- Approvals on exactly these terms: the update's own values (not yet stored) are what is signed.
    IF commercial.contract_digest(NEW.id) <> commercial.sha256_hex(concat_ws('|', NEW.contract_type, NEW.edition, NEW.approval_authority, NEW.reference, NEW.currency,
         NEW.total_contract_value_minor::text, NEW.term_start::text, NEW.term_end::text, array_to_string(NEW.renewal_notice_days, ','),
         (SELECT string_agg(d.document_type || ':' || d.content_sha256, ',' ORDER BY d.document_type)
            FROM (SELECT DISTINCT ON (x.document_type) x.document_type, x.content_sha256 FROM commercial.contract_documents x
                   WHERE x.contract_id = NEW.id ORDER BY x.document_type, x.version DESC) d))) THEN
      RAISE EXCEPTION 'the terms change while signing: record the change, have it approved, then sign' USING ERRCODE = 'check_violation', HINT = 'commercial.approval_required';
    END IF;
    SELECT string_agg(format('%s (%s)', u.capacity, u.authority), ', ') INTO unmet
      FROM commercial.unmet_approvals(NEW.id, 'contract', NULL, commercial.contract_authorities(NEW.id), commercial.contract_digest(NEW.id)) u;
    IF unmet IS NOT NULL THEN
      RAISE EXCEPTION 'the contract needs these approvals on its current terms before signature: %', unmet USING ERRCODE = 'check_violation', HINT = 'commercial.approval_required';
    END IF;
    IF OLD.created_by IS NULL AND NOT EXISTS (SELECT 1 FROM commercial.contract_approvals a WHERE a.contract_id = NEW.id AND a.subject = 'contract'
                                               AND a.decision = 'approved' AND a.approver_id IS DISTINCT FROM actor) THEN
      RAISE EXCEPTION 'someone other than the signer approves the contract (two-person rule)' USING ERRCODE = 'check_violation', HINT = 'commercial.two_person_rule';
    END IF;
    NEW.approved_by := commercial.approval_summary(NEW.id, 'contract', NULL, commercial.contract_digest(NEW.id));
    NEW.signed_at := COALESCE(NEW.signed_at, now());
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER contracts_signing BEFORE INSERT OR UPDATE ON commercial.contracts
  FOR EACH ROW EXECUTE FUNCTION commercial.check_contract_signing();

-- The required document types (global.contract_document_requirements) a contract has no version of.
CREATE OR REPLACE FUNCTION commercial.missing_contract_documents(p_contract uuid, p_for text) RETURNS text[]
LANGUAGE sql STABLE AS $$
  SELECT COALESCE(array_agg(DISTINCT r.document_type ORDER BY r.document_type), '{}')
    FROM commercial.contracts c
    JOIN global.contract_document_requirements r
      ON r.required_for = p_for AND (r.contract_type IS NULL OR r.contract_type = c.contract_type) AND (r.edition IS NULL OR r.edition = c.edition)
   WHERE c.id = p_contract
     AND NOT EXISTS (SELECT 1 FROM commercial.contract_documents d
                      LEFT JOIN commercial.contract_amendments a ON a.id = d.amendment_id
                      WHERE d.contract_id = c.id AND d.document_type = r.document_type
                        AND (d.amendment_id IS NULL OR a.status IN ('approved', 'applied')))
$$;
COMMENT ON FUNCTION commercial.missing_contract_documents(uuid, text) IS
  'The document types a contract must have before signature or before a maintenance period (global.contract_document_requirements); a document recorded under an amendment counts once the amendment is approved.';

-- Licences: the §16 matrix for the licence's features, checked against the
-- contract's recorded approvals when THYRON commercial administration issues
-- it (the label rule of migration 0004 stays for every other writer).
CREATE OR REPLACE FUNCTION commercial.check_licence_approval() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE authority text; unmet text;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.exclusive = OLD.exclusive AND NEW.transferable = OLD.transferable AND NEW.licence_model = OLD.licence_model AND NEW.edition = OLD.edition THEN
    RETURN NEW;
  END IF;
  IF current_user = 'thyron_commercial_admin' THEN
    SELECT string_agg(DISTINCT format('%s (%s)', u.capacity, u.authority), ', ') INTO unmet
      FROM commercial.unmet_approvals(NEW.contract_id, 'contract', NULL,
             ARRAY(SELECT r.authority FROM commercial.required_authorities('licence', jsonb_build_object('licence_model', NEW.licence_model, 'edition', NEW.edition,
                     'exclusive', NEW.exclusive, 'transferable', NEW.transferable)) r), NULL) u;
    IF unmet IS NOT NULL THEN
      RAISE EXCEPTION 'this licence needs these approvals recorded on its contract: % (specification 11 §16)', unmet
        USING ERRCODE = 'insufficient_privilege', HINT = 'commercial.approval_required';
    END IF;
    RETURN NEW;
  END IF;
  SELECT approval_authority INTO authority FROM commercial.contracts WHERE id = NEW.contract_id;
  IF (NEW.exclusive OR NEW.transferable OR (NEW.licence_model = 'perpetual' AND NEW.edition IN ('national', 'sovereign')))
     AND authority <> 'board' THEN
    RAISE EXCEPTION 'exclusive, transferable or perpetual national licences require board approval'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;

-- ================================================================ documents: the rules on recording a version
CREATE OR REPLACE FUNCTION commercial.check_contract_document() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE k record; a record;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'contract documents are append-only: record a new version' USING ERRCODE = 'insufficient_privilege', HINT = 'commercial.immutable';
  END IF;
  SELECT c.tenant_id, c.status INTO k FROM commercial.contracts c WHERE c.id = NEW.contract_id;
  IF k IS NULL THEN RAISE EXCEPTION 'no such contract' USING ERRCODE = 'check_violation', HINT = 'commercial.contract_invalid'; END IF;
  NEW.tenant_id := k.tenant_id;
  IF current_user = 'thyron_commercial_admin' THEN
    NEW.recorded_by := NULLIF(current_setting('app.actor_id', true), '')::uuid;
  END IF;
  NEW.created_at := now();
  SELECT COALESCE(max(d.version), 0) + 1 INTO NEW.version FROM commercial.contract_documents d
   WHERE d.contract_id = NEW.contract_id AND d.document_type = NEW.document_type;
  IF k.status IN ('expired', 'terminated') THEN
    RAISE EXCEPTION 'the contract is %', k.status USING ERRCODE = 'check_violation', HINT = 'commercial.contract_final';
  END IF;
  IF k.status IN ('signed', 'active') THEN
    SELECT x.status INTO a FROM commercial.contract_amendments x WHERE x.id = NEW.amendment_id AND x.contract_id = NEW.contract_id;
    IF a IS NULL OR a.status <> 'draft' THEN
      RAISE EXCEPTION 'after signature a document is recorded under a draft amendment of the contract' USING ERRCODE = 'check_violation', HINT = 'commercial.amendment_required';
    END IF;
  ELSIF NEW.amendment_id IS NOT NULL THEN
    RAISE EXCEPTION 'an unsigned contract''s documents are recorded without an amendment' USING ERRCODE = 'check_violation', HINT = 'commercial.amendment_invalid';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER contract_documents_rules BEFORE INSERT OR UPDATE OR DELETE ON commercial.contract_documents
  FOR EACH ROW EXECUTE FUNCTION commercial.check_contract_document();

-- ================================================================ amendments: recording, approval, application
CREATE OR REPLACE FUNCTION commercial.check_amendment() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  staff boolean := current_user = 'thyron_commercial_admin';
  k record; problem text; unmet text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'amendments are cancelled, never deleted' USING ERRCODE = 'insufficient_privilege', HINT = 'commercial.immutable';
  END IF;
  SELECT c.tenant_id, c.status INTO k FROM commercial.contracts c WHERE c.id = NEW.contract_id;
  IF TG_OP = 'INSERT' THEN
    NEW.tenant_id := k.tenant_id;
    IF NOT staff THEN RETURN NEW; END IF;   -- the owner and fixtures record history as it was
    IF k.status NOT IN ('signed', 'active') THEN
      RAISE EXCEPTION 'only a signed or active contract is amended (a draft is simply changed)' USING ERRCODE = 'check_violation', HINT = 'commercial.contract_not_signed';
    END IF;
    NEW.status := 'draft'; NEW.recorded_by := NULLIF(current_setting('app.actor_id', true), '')::uuid; NEW.created_at := now();
    NEW.approved_by := NULL; NEW.approved_at := NULL; NEW.applied_at := NULL; NEW.previous := NULL; NEW.cancelled_at := NULL; NEW.cancel_reason := NULL;
    SELECT COALESCE(max(a.amendment_no), 0) + 1 INTO NEW.amendment_no FROM commercial.contract_amendments a WHERE a.contract_id = NEW.contract_id;
    problem := commercial.amendment_changes_problem(NEW.contract_id, NEW.changes);
    IF problem IS NOT NULL THEN
      RAISE EXCEPTION '%', problem USING ERRCODE = 'check_violation', HINT = 'commercial.amendment_invalid';
    END IF;
    RETURN NEW;
  END IF;
  -- UPDATE
  IF NEW.contract_id <> OLD.contract_id OR NEW.tenant_id <> OLD.tenant_id OR NEW.amendment_no <> OLD.amendment_no OR NEW.recorded_by IS DISTINCT FROM OLD.recorded_by
     OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'an amendment''s contract, number and author never change' USING ERRCODE = 'check_violation', HINT = 'commercial.immutable';
  END IF;
  IF current_user = 'thyron_owner' AND COALESCE(current_setting('thyron.amendment_apply', true), '') = OLD.id::text THEN
    RETURN NEW;   -- commercial.apply_due_amendments
  END IF;
  IF NOT staff THEN RETURN NEW; END IF;
  IF OLD.status <> 'draft' AND (NEW.effective_at <> OLD.effective_at OR NEW.summary <> OLD.summary OR NEW.changes <> OLD.changes) THEN
    RAISE EXCEPTION 'an approved amendment never changes: cancel it and record another' USING ERRCODE = 'check_violation', HINT = 'commercial.amendment_fixed';
  END IF;
  IF NEW.previous IS DISTINCT FROM OLD.previous OR NEW.applied_at IS DISTINCT FROM OLD.applied_at OR (NEW.status = 'applied' AND OLD.status <> 'applied') THEN
    RAISE EXCEPTION 'an amendment is applied by the platform on its effective date' USING ERRCODE = 'check_violation', HINT = 'commercial.amendment_applied_by_platform';
  END IF;
  IF OLD.status = 'draft' AND NEW.changes <> OLD.changes THEN
    problem := commercial.amendment_changes_problem(NEW.contract_id, NEW.changes);
    IF problem IS NOT NULL THEN RAISE EXCEPTION '%', problem USING ERRCODE = 'check_violation', HINT = 'commercial.amendment_invalid'; END IF;
  END IF;
  IF NEW.status <> OLD.status THEN
    IF NOT ((OLD.status = 'draft' AND NEW.status IN ('approved', 'cancelled')) OR (OLD.status = 'approved' AND NEW.status = 'cancelled')) THEN
      RAISE EXCEPTION 'an amendment cannot move from % to %', OLD.status, NEW.status USING ERRCODE = 'check_violation', HINT = 'commercial.invalid_transition';
    END IF;
    IF NEW.status = 'approved' THEN
      IF k.status NOT IN ('signed', 'active') THEN
        RAISE EXCEPTION 'the contract is %', k.status USING ERRCODE = 'check_violation', HINT = 'commercial.contract_final';
      END IF;
      IF NEW.effective_at <> OLD.effective_at OR NEW.summary <> OLD.summary OR NEW.changes <> OLD.changes THEN
        RAISE EXCEPTION 'an amendment is approved as it was recorded' USING ERRCODE = 'check_violation', HINT = 'commercial.approval_required';
      END IF;
      IF EXISTS (SELECT 1 FROM commercial.ip_schedules s WHERE s.amendment_id = NEW.id AND s.status = 'draft') THEN
        RAISE EXCEPTION 'every IP schedule of the amendment is approved or withdrawn first' USING ERRCODE = 'check_violation', HINT = 'commercial.ip_schedule_unapproved';
      END IF;
      SELECT string_agg(format('%s (%s)', u.capacity, u.authority), ', ') INTO unmet
        FROM commercial.unmet_approvals(NEW.contract_id, 'amendment', NEW.id, commercial.contract_authorities(NEW.contract_id), commercial.amendment_digest(NEW.id)) u;
      IF unmet IS NOT NULL THEN
        RAISE EXCEPTION 'the amendment needs these approvals: %', unmet USING ERRCODE = 'check_violation', HINT = 'commercial.approval_required';
      END IF;
      NEW.approved_by := commercial.approval_summary(NEW.contract_id, 'amendment', NEW.id, commercial.amendment_digest(NEW.id));
      NEW.approved_at := now();
    ELSIF NEW.status = 'cancelled' THEN
      IF COALESCE(length(btrim(NEW.cancel_reason)), 0) < 5 THEN
        RAISE EXCEPTION 'a cancellation gives its reason' USING ERRCODE = 'check_violation', HINT = 'commercial.reason_required';
      END IF;
      NEW.cancelled_at := now();
    END IF;
  ELSIF NEW.approved_by IS DISTINCT FROM OLD.approved_by OR NEW.approved_at IS DISTINCT FROM OLD.approved_at THEN
    RAISE EXCEPTION 'approved_by is written from the recorded approvals' USING ERRCODE = 'check_violation', HINT = 'commercial.approved_by_derived';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER contract_amendments_rules BEFORE INSERT OR UPDATE OR DELETE ON commercial.contract_amendments
  FOR EACH ROW EXECUTE FUNCTION commercial.check_amendment();

-- Applies every approved amendment whose effective date has come, in order,
-- keeping the values it replaces. Internal: p_on is the day to apply for.
CREATE OR REPLACE FUNCTION commercial.amendments_apply(p_contract uuid, p_on date)
RETURNS TABLE (amendment_id uuid, contract_id uuid, tenant_id uuid, amendment_no integer, effective_at date)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
DECLARE a record; c record; e jsonb; prev jsonb; prev_terms jsonb; t record; f text; v jsonb;
BEGIN
  PERFORM set_config('thyron.commercial_job', 'on', true);
  FOR a IN SELECT x.* FROM commercial.contract_amendments x
            WHERE x.status = 'approved' AND x.effective_at <= p_on AND (p_contract IS NULL OR x.contract_id = p_contract)
            ORDER BY x.contract_id, x.amendment_no FOR UPDATE LOOP
    SELECT * INTO c FROM commercial.contracts WHERE id = a.contract_id FOR UPDATE;
    CONTINUE WHEN c.status NOT IN ('signed', 'active');
    prev := '{}';
    IF a.changes ? 'contract' THEN
      prev := jsonb_build_object('contract', jsonb_build_object('term_end', c.term_end, 'total_contract_value_minor', c.total_contract_value_minor,
                                                                 'renewal_notice_days', to_jsonb(c.renewal_notice_days)));
      PERFORM set_config('thyron.amendment_contract', c.id::text, true);
      UPDATE commercial.contracts SET
        term_end = CASE WHEN a.changes -> 'contract' ? 'term_end' THEN (a.changes -> 'contract' ->> 'term_end')::date ELSE term_end END,
        total_contract_value_minor = CASE WHEN a.changes -> 'contract' ? 'total_contract_value_minor' THEN (a.changes -> 'contract' ->> 'total_contract_value_minor')::bigint ELSE total_contract_value_minor END,
        renewal_notice_days = CASE WHEN a.changes -> 'contract' ? 'renewal_notice_days'
                                   THEN ARRAY(SELECT jsonb_array_elements_text(a.changes -> 'contract' -> 'renewal_notice_days')::integer) ELSE renewal_notice_days END
       WHERE id = c.id;
      PERFORM set_config('thyron.amendment_contract', '', true);
    END IF;
    IF a.changes ? 'licence_terms' THEN
      prev_terms := '[]';
      FOR e IN SELECT * FROM jsonb_array_elements(a.changes -> 'licence_terms') LOOP
        SELECT * INTO t FROM commercial.licence_entitlements WHERE licence_id = (e ->> 'licence_id')::uuid FOR UPDATE;
        prev_terms := prev_terms || jsonb_build_array(jsonb_build_object('licence_id', e ->> 'licence_id',
          'set', (SELECT jsonb_object_agg(k, to_jsonb(t) -> k) FROM jsonb_object_keys(e -> 'set') k)));
        UPDATE commercial.licence_entitlements x SET
          jurisdictions = CASE WHEN e -> 'set' ? 'jurisdictions' THEN ARRAY(SELECT jsonb_array_elements_text(e -> 'set' -> 'jurisdictions')) ELSE x.jurisdictions END,
          environments = CASE WHEN e -> 'set' ? 'environments' THEN (e -> 'set' ->> 'environments')::smallint ELSE x.environments END,
          institutional_users = CASE WHEN e -> 'set' ? 'institutional_users' THEN (e -> 'set' ->> 'institutional_users')::integer ELSE x.institutional_users END,
          connected_accounts = CASE WHEN e -> 'set' ? 'connected_accounts' THEN (e -> 'set' ->> 'connected_accounts')::integer ELSE x.connected_accounts END,
          api_requests_per_minute = CASE WHEN e -> 'set' ? 'api_requests_per_minute' THEN (e -> 'set' ->> 'api_requests_per_minute')::integer ELSE x.api_requests_per_minute END,
          data_limits = CASE WHEN e -> 'set' ? 'data_limits' THEN e -> 'set' -> 'data_limits' ELSE x.data_limits END,
          affiliates = CASE WHEN e -> 'set' ? 'affiliates' THEN ARRAY(SELECT jsonb_array_elements_text(e -> 'set' -> 'affiliates')) ELSE x.affiliates END,
          subcontracting_rights = CASE WHEN e -> 'set' ? 'subcontracting_rights' THEN e -> 'set' ->> 'subcontracting_rights' ELSE x.subcontracting_rights END,
          partner_rights = CASE WHEN e -> 'set' ? 'partner_rights' THEN e -> 'set' ->> 'partner_rights' ELSE x.partner_rights END,
          renewal_terms = CASE WHEN e -> 'set' ? 'renewal_terms' THEN e -> 'set' ->> 'renewal_terms' ELSE x.renewal_terms END,
          support_entitlement = CASE WHEN e -> 'set' ? 'support_entitlement' THEN e -> 'set' ->> 'support_entitlement' ELSE x.support_entitlement END,
          audit_rights = CASE WHEN e -> 'set' ? 'audit_rights' THEN e -> 'set' ->> 'audit_rights' ELSE x.audit_rights END
         WHERE x.licence_id = (e ->> 'licence_id')::uuid;
      END LOOP;
      prev := prev || jsonb_build_object('licence_terms', prev_terms);
    END IF;
    PERFORM set_config('thyron.amendment_apply', a.id::text, true);
    UPDATE commercial.contract_amendments SET status = 'applied', applied_at = now(), previous = prev WHERE id = a.id;
    PERFORM set_config('thyron.amendment_apply', '', true);
    INSERT INTO events.outbox (tenant_id, event_type, aggregate_type, aggregate_id, actor_type, actor_id, payload)
    VALUES (NULL, 'contract.amended', 'contract', a.contract_id, 'system', 'contract-lifecycle',
            jsonb_build_object('contract_id', a.contract_id, 'tenant_id', a.tenant_id, 'amendment_id', a.id, 'amendment_no', a.amendment_no,
                               'effective_at', a.effective_at, 'changed', ARRAY(SELECT jsonb_object_keys(a.changes))));
    amendment_id := a.id; contract_id := a.contract_id; tenant_id := a.tenant_id; amendment_no := a.amendment_no; effective_at := a.effective_at;
    RETURN NEXT;
  END LOOP;
  PERFORM set_config('thyron.commercial_job', '', true);
END
$$;
REVOKE ALL ON FUNCTION commercial.amendments_apply(uuid, date) FROM PUBLIC;

-- For THYRON commercial administration: applies a contract's due amendments now (never early).
CREATE OR REPLACE FUNCTION commercial.apply_due_amendments(p_contract uuid)
RETURNS TABLE (amendment_id uuid, contract_id uuid, tenant_id uuid, amendment_no integer, effective_at date)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NOT (pg_has_role(session_user, 'thyron_commercial_admin', 'MEMBER') AND global.actor_is_operator('commercial_admin')) THEN
    RAISE EXCEPTION 'amendments are applied by THYRON commercial administration or on schedule' USING ERRCODE = 'insufficient_privilege', HINT = 'commercial.not_permitted';
  END IF;
  IF p_contract IS NULL THEN
    RAISE EXCEPTION 'name the contract' USING ERRCODE = 'check_violation', HINT = 'commercial.contract_invalid';
  END IF;
  RETURN QUERY SELECT * FROM commercial.amendments_apply(p_contract, current_date);
END
$$;
REVOKE ALL ON FUNCTION commercial.apply_due_amendments(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION commercial.apply_due_amendments(uuid) TO thyron_commercial_admin;

-- ================================================================ IP schedules and subcontracts: rules
CREATE OR REPLACE FUNCTION commercial.check_ip_schedule() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE staff boolean := current_user = 'thyron_commercial_admin'; k record; a record; unmet text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'IP schedules are withdrawn, never deleted' USING ERRCODE = 'insufficient_privilege', HINT = 'commercial.immutable';
  END IF;
  SELECT c.tenant_id, c.status INTO k FROM commercial.contracts c WHERE c.id = NEW.contract_id;
  IF TG_OP = 'INSERT' THEN
    NEW.tenant_id := k.tenant_id;
    IF NOT staff THEN RETURN NEW; END IF;
    NEW.status := 'draft'; NEW.recorded_by := NULLIF(current_setting('app.actor_id', true), '')::uuid; NEW.recorded_at := now();
    NEW.approved_at := NULL; NEW.approved_by := NULL; NEW.withdrawn_at := NULL; NEW.withdraw_reason := NULL;
    IF k.status IN ('expired', 'terminated') THEN
      RAISE EXCEPTION 'the contract is %', k.status USING ERRCODE = 'check_violation', HINT = 'commercial.contract_final';
    END IF;
    IF k.status IN ('signed', 'active') THEN
      SELECT x.status INTO a FROM commercial.contract_amendments x WHERE x.id = NEW.amendment_id AND x.contract_id = NEW.contract_id;
      IF a IS NULL OR a.status <> 'draft' THEN
        RAISE EXCEPTION 'after signature an IP schedule is added under a draft amendment' USING ERRCODE = 'check_violation', HINT = 'commercial.amendment_required';
      END IF;
    END IF;
    RETURN NEW;
  END IF;
  IF NOT staff THEN RETURN NEW; END IF;
  IF NEW.contract_id <> OLD.contract_id OR NEW.recorded_by IS DISTINCT FROM OLD.recorded_by OR NEW.amendment_id IS DISTINCT FROM OLD.amendment_id THEN
    RAISE EXCEPTION 'an IP schedule''s contract and author never change' USING ERRCODE = 'check_violation', HINT = 'commercial.immutable';
  END IF;
  IF OLD.status <> 'draft' AND commercial.ip_schedule_digest(OLD.id) <> commercial.sha256_hex(concat_ws('|', NEW.contract_id::text, NEW.deliverable, NEW.description,
       NEW.ownership, NEW.reusable_platform_improvement::text, NEW.licence_terms, NEW.licence_back, NEW.valuation_reference, NEW.agreement_reference, NEW.agreement_sha256)) THEN
    RAISE EXCEPTION 'an approved IP schedule never changes: withdraw it and record another' USING ERRCODE = 'check_violation', HINT = 'commercial.immutable';
  END IF;
  IF NEW.status <> OLD.status THEN
    IF NOT ((OLD.status = 'draft' AND NEW.status IN ('approved', 'withdrawn')) OR (OLD.status = 'approved' AND NEW.status = 'withdrawn')) THEN
      RAISE EXCEPTION 'an IP schedule cannot move from % to %', OLD.status, NEW.status USING ERRCODE = 'check_violation', HINT = 'commercial.invalid_transition';
    END IF;
    IF NEW.status = 'approved' THEN
      SELECT string_agg(format('%s (%s)', u.capacity, u.authority), ', ') INTO unmet
        FROM commercial.unmet_approvals(NEW.contract_id, 'ip_schedule', NEW.id,
               ARRAY(SELECT r.authority FROM commercial.required_authorities('ip_schedule', jsonb_build_object('ownership', NEW.ownership)) r),
               commercial.ip_schedule_digest(NEW.id)) u;
      IF unmet IS NOT NULL THEN
        RAISE EXCEPTION 'the IP schedule needs these approvals: %', unmet USING ERRCODE = 'check_violation', HINT = 'commercial.approval_required';
      END IF;
      NEW.approved_by := commercial.approval_summary(NEW.contract_id, 'ip_schedule', NEW.id, commercial.ip_schedule_digest(NEW.id));
      NEW.approved_at := now();
    ELSE
      IF COALESCE(length(btrim(NEW.withdraw_reason)), 0) < 5 THEN
        RAISE EXCEPTION 'a withdrawal gives its reason' USING ERRCODE = 'check_violation', HINT = 'commercial.reason_required';
      END IF;
      NEW.withdrawn_at := now();
    END IF;
  ELSIF NEW.approved_by IS DISTINCT FROM OLD.approved_by OR NEW.approved_at IS DISTINCT FROM OLD.approved_at THEN
    RAISE EXCEPTION 'approved_by is written from the recorded approvals' USING ERRCODE = 'check_violation', HINT = 'commercial.approved_by_derived';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER ip_schedules_rules BEFORE INSERT OR UPDATE OR DELETE ON commercial.ip_schedules
  FOR EACH ROW EXECUTE FUNCTION commercial.check_ip_schedule();

CREATE OR REPLACE FUNCTION commercial.check_subcontract() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE staff boolean := current_user = 'thyron_commercial_admin'; k record; unmet text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'subcontracts are ended or withdrawn, never deleted' USING ERRCODE = 'insufficient_privilege', HINT = 'commercial.immutable';
  END IF;
  -- Customer data, hosting or managed operations make a subcontract major (§16).
  IF NEW.customer_data_access = 'customer_data' OR NEW.services && ARRAY['hosting', 'managed_operations'] THEN NEW.major := true; END IF;
  SELECT c.tenant_id, c.status INTO k FROM commercial.contracts c WHERE c.id = NEW.contract_id;
  IF TG_OP = 'INSERT' THEN
    NEW.tenant_id := k.tenant_id;
    IF NOT staff THEN RETURN NEW; END IF;
    NEW.status := 'draft'; NEW.recorded_by := NULLIF(current_setting('app.actor_id', true), '')::uuid; NEW.recorded_at := now(); NEW.status_changed_at := now();
    NEW.approved_at := NULL; NEW.approved_by := NULL;
    IF k.status IN ('expired', 'terminated') THEN
      RAISE EXCEPTION 'the contract is %', k.status USING ERRCODE = 'check_violation', HINT = 'commercial.contract_final';
    END IF;
    RETURN NEW;
  END IF;
  IF NOT staff THEN RETURN NEW; END IF;
  IF NEW.contract_id <> OLD.contract_id OR NEW.recorded_by IS DISTINCT FROM OLD.recorded_by THEN
    RAISE EXCEPTION 'a subcontract''s contract and author never change' USING ERRCODE = 'check_violation', HINT = 'commercial.immutable';
  END IF;
  IF OLD.status <> 'draft' AND commercial.subcontract_digest(OLD.id) <> commercial.sha256_hex(concat_ws('|', NEW.contract_id::text, NEW.subcontractor_name, NEW.partner_id::text,
       array_to_string(NEW.services, ','), NEW.scope, NEW.customer_data_access, array_to_string(NEW.locations, ','), NEW.security_obligations, NEW.major::text)) THEN
    RAISE EXCEPTION 'an approved subcontract never changes: end it and record another' USING ERRCODE = 'check_violation', HINT = 'commercial.immutable';
  END IF;
  IF NEW.status <> OLD.status THEN
    IF NOT ((OLD.status = 'draft' AND NEW.status IN ('approved', 'withdrawn')) OR (OLD.status = 'approved' AND NEW.status IN ('active', 'withdrawn'))
            OR (OLD.status = 'active' AND NEW.status = 'ended')) THEN
      RAISE EXCEPTION 'a subcontract cannot move from % to %', OLD.status, NEW.status USING ERRCODE = 'check_violation', HINT = 'commercial.invalid_transition';
    END IF;
    IF NEW.status = 'approved' THEN
      SELECT string_agg(format('%s (%s)', u.capacity, u.authority), ', ') INTO unmet
        FROM commercial.unmet_approvals(NEW.contract_id, 'subcontract', NEW.id,
               ARRAY(SELECT r.authority FROM commercial.required_authorities('subcontract', jsonb_build_object('major', NEW.major)) r),
               commercial.subcontract_digest(NEW.id)) u;
      IF unmet IS NOT NULL THEN
        RAISE EXCEPTION 'the subcontract needs these approvals: %', unmet USING ERRCODE = 'check_violation', HINT = 'commercial.approval_required';
      END IF;
      NEW.approved_by := commercial.approval_summary(NEW.contract_id, 'subcontract', NEW.id, commercial.subcontract_digest(NEW.id));
      NEW.approved_at := now();
    END IF;
    IF NEW.status = 'active' AND k.status NOT IN ('signed', 'active') THEN
      RAISE EXCEPTION 'a subcontract starts under a signed contract' USING ERRCODE = 'check_violation', HINT = 'commercial.contract_not_signed';
    END IF;
    IF NEW.status IN ('withdrawn', 'ended') AND COALESCE(length(btrim(NEW.status_reason)), 0) < 5 THEN
      RAISE EXCEPTION 'give the reason' USING ERRCODE = 'check_violation', HINT = 'commercial.reason_required';
    END IF;
    NEW.status_changed_at := now();
  ELSIF NEW.approved_by IS DISTINCT FROM OLD.approved_by OR NEW.approved_at IS DISTINCT FROM OLD.approved_at THEN
    RAISE EXCEPTION 'approved_by is written from the recorded approvals' USING ERRCODE = 'check_violation', HINT = 'commercial.approved_by_derived';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER subcontracts_rules BEFORE INSERT OR UPDATE OR DELETE ON commercial.subcontracts
  FOR EACH ROW EXECUTE FUNCTION commercial.check_subcontract();

-- ================================================================ maintenance periods (§4.2, C-003)
ALTER TABLE commercial.maintenance_periods
  ADD COLUMN covers text[] NOT NULL DEFAULT '{security_updates,defect_corrections,minor_releases,compatibility_updates,technical_support}'
    CHECK (cardinality(covers) >= 1 AND covers <@ ARRAY['security_updates', 'defect_corrections', 'minor_releases', 'compatibility_updates', 'technical_support']),
  ADD COLUMN recorded_by uuid,
  ADD COLUMN recorded_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN status_changed_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN status_reason text,
  ADD CONSTRAINT maintenance_periods_id_tenant UNIQUE (id, tenant_id),
  ADD CONSTRAINT maintenance_period_length CHECK (period_end <= (period_start + interval '5 years')::date);
COMMENT ON TABLE commercial.maintenance_periods IS
  'Maintenance and support of a perpetual licence (specification 11 §4.2): which updates and support it covers and when. Without a current period the licence stays valid, but updates released after maintenance ended and support are withheld (C-003; migration 0035).';

CREATE OR REPLACE FUNCTION commercial.check_maintenance_period() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE staff boolean := current_user = 'thyron_commercial_admin'; lic record; missing text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'maintenance periods are cancelled, never deleted' USING ERRCODE = 'insufficient_privilege', HINT = 'commercial.immutable';
  END IF;
  IF TG_OP = 'INSERT' THEN
    SELECT l.tenant_id, l.licence_model, l.status, l.contract_id INTO lic FROM commercial.licences l WHERE l.id = NEW.licence_id;
    IF lic IS NULL THEN RAISE EXCEPTION 'no such licence' USING ERRCODE = 'check_violation', HINT = 'commercial.licence_invalid'; END IF;
    NEW.tenant_id := lic.tenant_id;
    IF NOT staff THEN RETURN NEW; END IF;
    NEW.status := 'active'; NEW.recorded_by := NULLIF(current_setting('app.actor_id', true), '')::uuid; NEW.recorded_at := now(); NEW.status_changed_at := now();
    IF lic.licence_model <> 'perpetual' THEN
      RAISE EXCEPTION 'maintenance periods belong to perpetual licences: a subscription includes its updates and support'
        USING ERRCODE = 'check_violation', HINT = 'commercial.maintenance_perpetual_only';
    END IF;
    IF lic.status = 'terminated' THEN
      RAISE EXCEPTION 'the licence is terminated' USING ERRCODE = 'check_violation', HINT = 'commercial.licence_terminated';
    END IF;
    SELECT string_agg(m, ', ') INTO missing FROM unnest(commercial.missing_contract_documents(lic.contract_id, 'maintenance')) m;
    IF missing IS NOT NULL THEN
      RAISE EXCEPTION 'record the contract''s %, then its maintenance periods', missing USING ERRCODE = 'check_violation', HINT = 'commercial.documents_missing';
    END IF;
    IF EXISTS (SELECT 1 FROM commercial.maintenance_periods p WHERE p.licence_id = NEW.licence_id AND p.status <> 'cancelled'
                 AND daterange(p.period_start, p.period_end) && daterange(NEW.period_start, NEW.period_end)) THEN
      RAISE EXCEPTION 'maintenance periods of a licence never overlap' USING ERRCODE = 'check_violation', HINT = 'commercial.maintenance_overlap';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.licence_id <> OLD.licence_id OR NEW.tenant_id <> OLD.tenant_id OR NEW.period_start <> OLD.period_start OR NEW.period_end <> OLD.period_end
     OR NEW.fee_percentage <> OLD.fee_percentage OR NEW.covers <> OLD.covers OR NEW.recorded_by IS DISTINCT FROM OLD.recorded_by THEN
    RAISE EXCEPTION 'a maintenance period never changes: cancel it and record another' USING ERRCODE = 'check_violation', HINT = 'commercial.immutable';
  END IF;
  IF NEW.status <> OLD.status THEN
    IF staff AND NOT (OLD.status = 'active' AND NEW.status = 'cancelled') THEN
      RAISE EXCEPTION 'staff cancel a maintenance period; lapse and renewal are recorded by the platform' USING ERRCODE = 'check_violation', HINT = 'commercial.invalid_transition';
    END IF;
    IF NEW.status = 'cancelled' AND COALESCE(length(btrim(NEW.status_reason)), 0) < 5 THEN
      RAISE EXCEPTION 'a cancellation gives its reason' USING ERRCODE = 'check_violation', HINT = 'commercial.reason_required';
    END IF;
    NEW.status_changed_at := now();
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER maintenance_periods_rules BEFORE INSERT OR UPDATE OR DELETE ON commercial.maintenance_periods
  FOR EACH ROW EXECUTE FUNCTION commercial.check_maintenance_period();

-- not_applicable (a subscription: its term includes updates), none, current or lapsed.
CREATE OR REPLACE FUNCTION commercial.maintenance_standing(p_licence uuid, p_on date DEFAULT current_date) RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT CASE
    WHEN l.licence_model <> 'perpetual' THEN 'not_applicable'
    WHEN NOT EXISTS (SELECT 1 FROM commercial.maintenance_periods p WHERE p.licence_id = l.id AND p.status <> 'cancelled') THEN 'none'
    WHEN EXISTS (SELECT 1 FROM commercial.maintenance_periods p WHERE p.licence_id = l.id AND p.status <> 'cancelled'
                   AND p.period_start <= p_on AND p_on < p.period_end) THEN 'current'
    ELSE 'lapsed' END
    FROM commercial.licences l WHERE l.id = p_licence
$$;

-- The last day (exclusive) of release dates a perpetual licence is entitled to updates for: the end of its latest maintenance.
CREATE OR REPLACE FUNCTION commercial.updates_entitled_until(p_licence uuid) RETURNS date
LANGUAGE sql STABLE AS $$
  SELECT max(p.period_end) FROM commercial.maintenance_periods p WHERE p.licence_id = p_licence AND p.status <> 'cancelled'
$$;

-- Whether a licence may receive a product release (C-003): entitled, not
-- entitled (no maintenance covering the release date), licence_inactive or
-- not_released. A perpetual licence's version scope (a semver range) is
-- checked as well by the deployment against its signed licence file
-- (packages/release-tools, maintenance_until).
CREATE OR REPLACE FUNCTION commercial.release_entitlement(p_licence uuid, p_version uuid) RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT CASE
    WHEN v.released_at IS NULL THEN 'not_released'
    WHEN l.status NOT IN ('active', 'suspended') OR commercial.licence_standing(l.term_start, l.term_end) NOT IN ('in_term', 'in_grace') THEN 'licence_inactive'
    WHEN l.licence_model = 'subscription' THEN 'entitled'
    WHEN EXISTS (SELECT 1 FROM commercial.maintenance_periods p WHERE p.licence_id = l.id AND p.status <> 'cancelled'
                   AND p.period_start <= v.released_at::date AND v.released_at::date < p.period_end) THEN 'entitled'
    ELSE 'not_entitled' END
    FROM commercial.licences l, global.product_versions v WHERE l.id = p_licence AND v.id = p_version
$$;
GRANT SELECT (id, version, channel, released_at, end_of_support) ON global.product_versions TO thyron_commercial_admin;
GRANT EXECUTE ON FUNCTION commercial.maintenance_standing(uuid, date), commercial.updates_entitled_until(uuid), commercial.release_entitlement(uuid, uuid)
  TO thyron_commercial_admin, thyron_app;

-- ================================================================ milestones (§9.4)
ALTER TABLE commercial.contract_milestones
  ADD COLUMN due_on date,
  ADD COLUMN created_by uuid,
  ADD COLUMN created_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN acceptance_route text CHECK (acceptance_route IN ('customer', 'staff_with_evidence')),
  ADD COLUMN accepted_by_user uuid REFERENCES identity.users(id),
  ADD COLUMN accepted_by_membership uuid REFERENCES identity.memberships(id),
  ADD COLUMN accepted_by_operator uuid REFERENCES global.platform_operators(id),
  ADD COLUMN acceptance_evidence_ref text CHECK (acceptance_evidence_ref IS NULL OR length(btrim(acceptance_evidence_ref)) BETWEEN 3 AND 200),
  ADD COLUMN acceptance_evidence_sha256 char(64) CHECK (acceptance_evidence_sha256 IS NULL OR acceptance_evidence_sha256 ~ '^[0-9a-f]{64}$'),
  ADD COLUMN acceptance_note text CHECK (acceptance_note IS NULL OR length(acceptance_note) <= 2000),
  ADD CONSTRAINT milestone_name_valid CHECK (length(btrim(name)) BETWEEN 2 AND 200),
  ADD CONSTRAINT milestone_criteria_valid CHECK (length(btrim(acceptance_criteria)) BETWEEN 5 AND 4000),
  ADD CONSTRAINT milestone_acceptance_route CHECK (
       accepted_at IS NULL
    OR acceptance_route IS NULL   -- recorded before migration 0035
    OR (acceptance_route = 'customer' AND accepted_by_user IS NOT NULL AND accepted_by_membership IS NOT NULL)
    OR (acceptance_route = 'staff_with_evidence' AND accepted_by_operator IS NOT NULL AND acceptance_evidence_ref IS NOT NULL AND acceptance_evidence_sha256 IS NOT NULL));
-- Customers no longer write acceptance columns: commercial.accept_milestone records it (the acceptor from the session).
REVOKE UPDATE (accepted_at, accepted_by) ON commercial.contract_milestones FROM thyron_app;
REVOKE INSERT, UPDATE ON commercial.contract_milestones FROM thyron_app, thyron_worker;

CREATE OR REPLACE FUNCTION commercial.check_milestone() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  staff boolean := current_user = 'thyron_commercial_admin';
  customer boolean := current_user = 'thyron_owner' AND COALESCE(current_setting('thyron.milestone_acceptance', true), '') = COALESCE(NEW.id::text, '-');
  actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid; k record;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'milestones are never deleted' USING ERRCODE = 'insufficient_privilege', HINT = 'commercial.immutable';
  END IF;
  SELECT c.tenant_id, c.status INTO k FROM commercial.contracts c WHERE c.id = NEW.contract_id;
  IF TG_OP = 'INSERT' THEN
    NEW.tenant_id := k.tenant_id;
    IF NOT staff THEN RETURN NEW; END IF;
    NEW.created_by := actor; NEW.created_at := now();
    NEW.accepted_at := NULL; NEW.accepted_by := NULL; NEW.acceptance_route := NULL; NEW.accepted_by_user := NULL; NEW.accepted_by_membership := NULL;
    NEW.accepted_by_operator := NULL; NEW.acceptance_evidence_ref := NULL; NEW.acceptance_evidence_sha256 := NULL; NEW.acceptance_note := NULL;
    IF k.status IN ('expired', 'terminated') THEN
      RAISE EXCEPTION 'the contract is %', k.status USING ERRCODE = 'check_violation', HINT = 'commercial.contract_final';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.contract_id <> OLD.contract_id OR NEW.tenant_id <> OLD.tenant_id OR NEW.created_by IS DISTINCT FROM OLD.created_by OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'a milestone''s contract never changes' USING ERRCODE = 'check_violation', HINT = 'commercial.immutable';
  END IF;
  IF OLD.accepted_at IS NOT NULL THEN
    IF NEW IS DISTINCT FROM OLD THEN
      RAISE EXCEPTION 'an accepted milestone never changes' USING ERRCODE = 'check_violation', HINT = 'commercial.milestone_accepted';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.accepted_at IS NOT NULL THEN
    IF k.status NOT IN ('signed', 'active') THEN
      RAISE EXCEPTION 'a milestone is accepted under a signed contract' USING ERRCODE = 'check_violation', HINT = 'commercial.contract_not_signed';
    END IF;
    IF NEW.sequence <> OLD.sequence OR NEW.name <> OLD.name OR NEW.payment_percentage <> OLD.payment_percentage OR NEW.acceptance_criteria <> OLD.acceptance_criteria
       OR NEW.payment_requires_acceptance <> OLD.payment_requires_acceptance OR NEW.due_on IS DISTINCT FROM OLD.due_on THEN
      RAISE EXCEPTION 'a milestone is accepted as it stands' USING ERRCODE = 'check_violation', HINT = 'commercial.milestone_changed';
    END IF;
    IF customer THEN
      NEW.acceptance_route := 'customer'; NEW.accepted_by_operator := NULL; NEW.accepted_at := now();
    ELSIF staff THEN
      IF NEW.acceptance_evidence_ref IS NULL OR NEW.acceptance_evidence_sha256 IS NULL THEN
        RAISE EXCEPTION 'THYRON records a customer''s acceptance only with its evidence: a reference and the SHA-256 of the signed acceptance'
          USING ERRCODE = 'check_violation', HINT = 'commercial.acceptance_evidence_required';
      END IF;
      NEW.acceptance_route := 'staff_with_evidence'; NEW.accepted_by_operator := actor; NEW.accepted_by_user := NULL; NEW.accepted_by_membership := NULL;
      NEW.accepted_at := now();
      NEW.accepted_by := format('%s (THYRON, on evidence %s)', global.operator_name(actor), NEW.acceptance_evidence_ref);
      IF NOT global.actor_is_operator('commercial_admin') THEN
        RAISE EXCEPTION 'only an active THYRON commercial administrator records an acceptance' USING ERRCODE = 'insufficient_privilege', HINT = 'commercial.not_permitted';
      END IF;
    ELSIF current_user <> 'thyron_owner' OR session_user IN (SELECT rolname FROM pg_roles WHERE NOT rolsuper) THEN
      -- Neither the customer's function nor staff: refuse (superusers loading history excepted).
      IF NOT (SELECT rolsuper FROM pg_roles WHERE rolname = session_user) THEN
        RAISE EXCEPTION 'a milestone is accepted by the customer''s acceptor or by THYRON with evidence' USING ERRCODE = 'insufficient_privilege', HINT = 'commercial.acceptor_required';
      END IF;
    END IF;
    RETURN NEW;
  END IF;
  IF NOT staff THEN RETURN NEW; END IF;
  IF k.status IN ('expired', 'terminated') THEN
    RAISE EXCEPTION 'the contract is %', k.status USING ERRCODE = 'check_violation', HINT = 'commercial.contract_final';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER contract_milestones_rules BEFORE INSERT OR UPDATE OR DELETE ON commercial.contract_milestones
  FOR EACH ROW EXECUTE FUNCTION commercial.check_milestone();

-- A contract's milestone payments never add up to more than 100%.
CREATE OR REPLACE FUNCTION commercial.check_milestone_total() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE total numeric;
BEGIN
  PERFORM 1 FROM commercial.contracts WHERE id = NEW.contract_id FOR UPDATE;
  SELECT COALESCE(sum(payment_percentage), 0) INTO total FROM commercial.contract_milestones WHERE contract_id = NEW.contract_id;
  IF total > 100 THEN
    RAISE EXCEPTION 'the contract''s milestone payments add up to % percent: at most 100', total USING ERRCODE = 'check_violation', HINT = 'commercial.milestones_over_100';
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER contract_milestones_total AFTER INSERT OR UPDATE OF payment_percentage, contract_id ON commercial.contract_milestones
  FOR EACH ROW EXECUTE FUNCTION commercial.check_milestone_total();

-- The customer's acceptance: the signed-in member, holding a tenant-level
-- tenant_owner or contract_manager role, records it; never a name typed in.
CREATE OR REPLACE FUNCTION commercial.accept_milestone(p_milestone uuid, p_evidence_ref text, p_note text)
RETURNS TABLE (id uuid, accepted_at timestamptz, accepted_by text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
DECLARE m record; mem record; who text;
BEGIN
  IF security.current_tenant_id() IS NULL OR security.current_actor_id() IS NULL OR NOT pg_has_role(session_user, 'thyron_app', 'MEMBER') THEN
    RAISE EXCEPTION 'a milestone is accepted by a signed-in member of the customer' USING ERRCODE = 'insufficient_privilege', HINT = 'commercial.acceptor_required';
  END IF;
  SELECT x.id, x.tenant_id, x.accepted_at INTO m FROM commercial.contract_milestones x WHERE x.id = p_milestone AND x.tenant_id = security.current_tenant_id() FOR UPDATE;
  IF m IS NULL THEN
    RAISE EXCEPTION 'no such milestone' USING ERRCODE = 'no_data_found', HINT = 'request.not_found';
  END IF;
  IF m.accepted_at IS NOT NULL THEN
    RAISE EXCEPTION 'the milestone is already accepted' USING ERRCODE = 'check_violation', HINT = 'commercial.milestone_accepted';
  END IF;
  SELECT ms.id, ms.role_code INTO mem FROM identity.memberships ms
   WHERE ms.tenant_id = security.current_tenant_id() AND ms.user_id = security.current_actor_id() AND ms.workspace_id IS NULL AND ms.status = 'active'
     AND (ms.expires_at IS NULL OR ms.expires_at > now()) AND ms.role_code IN ('tenant_owner', 'contract_manager')
   ORDER BY CASE ms.role_code WHEN 'tenant_owner' THEN 0 ELSE 1 END LIMIT 1;
  IF mem IS NULL THEN
    RAISE EXCEPTION 'only the customer''s tenant owner or contract manager accepts a milestone' USING ERRCODE = 'insufficient_privilege', HINT = 'commercial.acceptor_required';
  END IF;
  SELECT format('%s (%s)', u.display_name, r.name) INTO who FROM identity.users u, identity.roles r WHERE u.id = security.current_actor_id() AND r.code = mem.role_code;
  PERFORM set_config('thyron.milestone_acceptance', p_milestone::text, true);
  UPDATE commercial.contract_milestones x SET accepted_at = now(), accepted_by = who, accepted_by_user = security.current_actor_id(), accepted_by_membership = mem.id,
         acceptance_evidence_ref = NULLIF(btrim(p_evidence_ref), ''), acceptance_note = NULLIF(btrim(p_note), '')
   WHERE x.id = p_milestone;
  PERFORM set_config('thyron.milestone_acceptance', '', true);
  RETURN QUERY SELECT x.id, x.accepted_at, x.accepted_by FROM commercial.contract_milestones x WHERE x.id = p_milestone;
END
$$;
REVOKE ALL ON FUNCTION commercial.accept_milestone(uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION commercial.accept_milestone(uuid, text, text) TO thyron_app;

-- ================================================================ SLA commitments, linked to the SLOs
ALTER TABLE commercial.sla_commitments
  ADD COLUMN slo_code text REFERENCES global.service_level_objectives(code),
  ADD COLUMN target_value numeric CHECK (target_value IS NULL OR target_value >= 0),
  ADD COLUMN target_unit text CHECK (target_unit IN ('percent', 'milliseconds', 'seconds', 'minutes', 'hours', 'days', 'count')),
  ADD COLUMN service_credit_pct numeric(5,2) CHECK (service_credit_pct IS NULL OR (service_credit_pct > 0 AND service_credit_pct <= 100)),
  ADD COLUMN status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'retired')),
  ADD COLUMN amendment_id uuid,
  ADD COLUMN recorded_by uuid,
  ADD COLUMN recorded_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN retired_at timestamptz,
  ADD COLUMN retire_reason text,
  ADD CONSTRAINT sla_amendment_fk FOREIGN KEY (amendment_id, tenant_id) REFERENCES commercial.contract_amendments(id, tenant_id),
  ADD CONSTRAINT sla_retired CHECK ((status = 'retired') = (retired_at IS NOT NULL AND retire_reason IS NOT NULL)),
  ADD CONSTRAINT sla_target CHECK ((target_value IS NULL) = (target_unit IS NULL));

CREATE OR REPLACE FUNCTION commercial.check_sla_commitment() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE staff boolean := current_user = 'thyron_commercial_admin'; k record; a record;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'SLA commitments are retired, never deleted' USING ERRCODE = 'insufficient_privilege', HINT = 'commercial.immutable';
  END IF;
  SELECT c.tenant_id, c.status INTO k FROM commercial.contracts c WHERE c.id = NEW.contract_id;
  IF TG_OP = 'INSERT' THEN
    NEW.tenant_id := k.tenant_id;
    IF NEW.slo_code IS NOT NULL AND (NEW.metric IS NULL OR btrim(NEW.metric) = '') THEN NEW.metric := NEW.slo_code; END IF;
    IF NOT staff THEN RETURN NEW; END IF;
    NEW.status := 'active'; NEW.recorded_by := NULLIF(current_setting('app.actor_id', true), '')::uuid; NEW.recorded_at := now(); NEW.retired_at := NULL; NEW.retire_reason := NULL;
    IF k.status IN ('expired', 'terminated') THEN
      RAISE EXCEPTION 'the contract is %', k.status USING ERRCODE = 'check_violation', HINT = 'commercial.contract_final';
    END IF;
  ELSE
    IF NEW.contract_id <> OLD.contract_id OR NEW.metric <> OLD.metric OR NEW.target <> OLD.target OR NEW.measurement_period <> OLD.measurement_period
       OR NEW.service_credit IS DISTINCT FROM OLD.service_credit OR NEW.slo_code IS DISTINCT FROM OLD.slo_code OR NEW.target_value IS DISTINCT FROM OLD.target_value
       OR NEW.target_unit IS DISTINCT FROM OLD.target_unit OR NEW.service_credit_pct IS DISTINCT FROM OLD.service_credit_pct OR NEW.recorded_by IS DISTINCT FROM OLD.recorded_by THEN
      IF staff THEN
        RAISE EXCEPTION 'an SLA commitment never changes: retire it and record another' USING ERRCODE = 'check_violation', HINT = 'commercial.immutable';
      END IF;
    END IF;
    IF NOT staff THEN RETURN NEW; END IF;
    IF NEW.status = OLD.status THEN RETURN NEW; END IF;
    IF NOT (OLD.status = 'active' AND NEW.status = 'retired') THEN
      RAISE EXCEPTION 'a retired commitment stays retired' USING ERRCODE = 'check_violation', HINT = 'commercial.invalid_transition';
    END IF;
    IF COALESCE(length(btrim(NEW.retire_reason)), 0) < 5 THEN
      RAISE EXCEPTION 'a retirement gives its reason' USING ERRCODE = 'check_violation', HINT = 'commercial.reason_required';
    END IF;
    NEW.retired_at := now();
  END IF;
  -- Once the contract is signed, commitments are added and retired only under an amendment.
  IF k.status IN ('signed', 'active') THEN
    SELECT x.status INTO a FROM commercial.contract_amendments x WHERE x.id = NEW.amendment_id AND x.contract_id = NEW.contract_id;
    IF a IS NULL OR a.status NOT IN ('draft', 'approved', 'applied') OR (TG_OP = 'UPDATE' AND NEW.amendment_id IS NOT DISTINCT FROM OLD.amendment_id) THEN
      RAISE EXCEPTION 'after signature an SLA commitment is added or retired under an amendment of the contract' USING ERRCODE = 'check_violation', HINT = 'commercial.amendment_required';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER sla_commitments_rules BEFORE INSERT OR UPDATE OR DELETE ON commercial.sla_commitments
  FOR EACH ROW EXECUTE FUNCTION commercial.check_sla_commitment();

-- ================================================================ renewal alerts (C-011)
ALTER TABLE commercial.renewal_alerts
  ADD COLUMN subject text NOT NULL DEFAULT 'licence_term' CHECK (subject IN ('licence_term', 'maintenance_period')),
  ADD COLUMN maintenance_period_id uuid,
  ADD COLUMN notice_days integer CHECK (notice_days IS NULL OR notice_days BETWEEN 1 AND 365),
  ADD COLUMN raised_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN acknowledged_by uuid REFERENCES global.platform_operators(id),
  ADD COLUMN acknowledged_at timestamptz,
  ADD COLUMN closed_at timestamptz,
  ADD CONSTRAINT renewal_alert_period_fk FOREIGN KEY (maintenance_period_id, tenant_id) REFERENCES commercial.maintenance_periods(id, tenant_id),
  ADD CONSTRAINT renewal_alert_subject CHECK ((subject = 'maintenance_period') = (maintenance_period_id IS NOT NULL)),
  ADD CONSTRAINT renewal_alert_closed CHECK ((status IN ('renewed', 'lapsed')) = (closed_at IS NOT NULL));
CREATE UNIQUE INDEX renewal_alerts_once ON commercial.renewal_alerts (licence_id, subject, COALESCE(maintenance_period_id, '00000000-0000-0000-0000-000000000000'::uuid), due_at, notice_days);
CREATE INDEX renewal_alerts_open ON commercial.renewal_alerts (status) WHERE status IN ('open', 'acknowledged');

CREATE OR REPLACE FUNCTION commercial.check_renewal_alert() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'renewal alerts are closed, never deleted' USING ERRCODE = 'insufficient_privilege', HINT = 'commercial.immutable';
  END IF;
  IF current_user = 'thyron_commercial_admin' THEN
    IF TG_OP = 'INSERT' THEN
      RAISE EXCEPTION 'renewal alerts are raised by the platform at the contracted notice windows' USING ERRCODE = 'insufficient_privilege', HINT = 'commercial.not_permitted';
    END IF;
    IF NOT (OLD.status = 'open' AND NEW.status = 'acknowledged') THEN
      RAISE EXCEPTION 'staff acknowledge an open alert; renewal and lapse are recorded by the platform' USING ERRCODE = 'check_violation', HINT = 'commercial.invalid_transition';
    END IF;
    NEW.acknowledged_by := NULLIF(current_setting('app.actor_id', true), '')::uuid; NEW.acknowledged_at := now();
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER renewal_alerts_rules BEFORE INSERT OR UPDATE OR DELETE ON commercial.renewal_alerts
  FOR EACH ROW EXECUTE FUNCTION commercial.check_renewal_alert();

-- ================================================================ the scheduled lifecycle check
CREATE TABLE global.commercial_lifecycle_runs (
    id                  bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    ran_at              timestamptz NOT NULL DEFAULT now(),
    region              text CHECK (region ~ '^[a-z0-9][a-z0-9-]{1,40}$'),
    amendments_applied  integer NOT NULL CHECK (amendments_applied >= 0),
    maintenance_lapsed  integer NOT NULL CHECK (maintenance_lapsed >= 0),
    maintenance_renewed integer NOT NULL CHECK (maintenance_renewed >= 0),
    alerts_opened       integer NOT NULL CHECK (alerts_opened >= 0),
    alerts_closed       integer NOT NULL CHECK (alerts_closed >= 0)
);
CREATE INDEX commercial_lifecycle_runs_ran_at ON global.commercial_lifecycle_runs (ran_at DESC);
COMMENT ON TABLE global.commercial_lifecycle_runs IS 'Each scheduled contract-lifecycle check that ran (migration 0035): when, from which control-plane region, and what it changed. Append-only.';
CREATE TRIGGER commercial_lifecycle_runs_append_only BEFORE UPDATE OR DELETE ON global.commercial_lifecycle_runs
  FOR EACH ROW EXECUTE FUNCTION security.forbid_change();
ALTER TABLE global.commercial_lifecycle_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE global.commercial_lifecycle_runs FORCE ROW LEVEL SECURITY;
REVOKE ALL ON global.commercial_lifecycle_runs FROM PUBLIC, thyron_app, thyron_worker, thyron_auditor;
CREATE POLICY owner_all ON global.commercial_lifecycle_runs FOR ALL TO thyron_owner USING (true) WITH CHECK (true);
CREATE POLICY commercial_admin_read ON global.commercial_lifecycle_runs FOR SELECT TO thyron_commercial_admin USING (true);
GRANT SELECT ON global.commercial_lifecycle_runs TO thyron_commercial_admin;

CREATE OR REPLACE FUNCTION security.commercial_lifecycle_session() RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT COALESCE(current_setting('app.tenant_id', true), '') = '' AND COALESCE(current_setting('app.actor_id', true), '') = ''
     AND pg_has_role(session_user, 'thyron_commercial_lifecycle', 'MEMBER')
$$;
REVOKE ALL ON FUNCTION security.commercial_lifecycle_session() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION security.commercial_lifecycle_session() TO thyron_owner;

-- The work of one round, for a day (internal; the entry point below passes today).
CREATE OR REPLACE FUNCTION commercial.lifecycle_apply(p_on date)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  applied integer; lapsed integer := 0; renewed integer := 0; opened integer := 0; closed integer := 0; n integer;
  r record; d integer; new_id uuid;
BEGIN
  SELECT count(*) INTO applied FROM commercial.amendments_apply(NULL, p_on);
  PERFORM set_config('thyron.commercial_job', 'on', true);

  -- Maintenance periods that ended: renewed when another period continues them, lapsed otherwise.
  FOR r IN SELECT p.id, p.licence_id, p.period_end FROM commercial.maintenance_periods p WHERE p.status = 'active' AND p.period_end <= p_on FOR UPDATE LOOP
    IF EXISTS (SELECT 1 FROM commercial.maintenance_periods q WHERE q.licence_id = r.licence_id AND q.id <> r.id AND q.status <> 'cancelled'
                 AND q.period_start <= r.period_end AND q.period_end > r.period_end) THEN
      UPDATE commercial.maintenance_periods SET status = 'renewed', status_changed_at = now() WHERE id = r.id;
      renewed := renewed + 1;
    ELSE
      UPDATE commercial.maintenance_periods SET status = 'lapsed', status_changed_at = now() WHERE id = r.id;
      lapsed := lapsed + 1;
    END IF;
  END LOOP;

  -- Subscriptions: an alert at each contracted notice window before the end of the term.
  FOR r IN SELECT l.id, l.tenant_id, l.term_end, c.renewal_notice_days, c.id AS contract_id
             FROM commercial.licences l JOIN commercial.contracts c ON c.id = l.contract_id
            WHERE l.licence_model = 'subscription' AND l.status IN ('active', 'suspended') AND l.term_end IS NOT NULL
              AND commercial.licence_standing(l.term_start, l.term_end, p_on) IN ('in_term', 'in_grace')
              AND NOT EXISTS (SELECT 1 FROM commercial.licences s WHERE s.renews_licence_id = l.id AND s.status IN ('pending', 'active')) LOOP
    FOREACH d IN ARRAY r.renewal_notice_days LOOP
      CONTINUE WHEN p_on < r.term_end - d;
      -- Only the nearest window that has come: a late first run raises one alert, not several.
      CONTINUE WHEN EXISTS (SELECT 1 FROM unnest(r.renewal_notice_days) e WHERE e < d AND p_on >= r.term_end - e);
      INSERT INTO commercial.renewal_alerts (tenant_id, licence_id, subject, due_at, notice_days, status)
      VALUES (r.tenant_id, r.id, 'licence_term', r.term_end, d, 'open') ON CONFLICT DO NOTHING RETURNING id INTO new_id;
      IF new_id IS NOT NULL THEN
        opened := opened + 1;
        INSERT INTO events.outbox (tenant_id, event_type, aggregate_type, aggregate_id, actor_type, actor_id, payload)
        VALUES (NULL, 'licence.renewal_due', 'licence', r.id, 'system', 'contract-lifecycle',
                jsonb_build_object('renewal_alert_id', new_id, 'licence_id', r.id, 'tenant_id', r.tenant_id, 'contract_id', r.contract_id,
                                   'term_end', r.term_end, 'notice_days', d, 'days_remaining', r.term_end - p_on));
        new_id := NULL;
      END IF;
    END LOOP;
  END LOOP;

  -- Perpetual licences: an alert at each window before the end of the latest maintenance period.
  FOR r IN SELECT DISTINCT ON (p.licence_id) p.id, p.licence_id, p.tenant_id, p.period_end, c.renewal_notice_days
             FROM commercial.maintenance_periods p JOIN commercial.licences l ON l.id = p.licence_id JOIN commercial.contracts c ON c.id = l.contract_id
            WHERE p.status IN ('active') AND l.status IN ('active', 'suspended')
            ORDER BY p.licence_id, p.period_end DESC LOOP
    CONTINUE WHEN EXISTS (SELECT 1 FROM commercial.maintenance_periods q WHERE q.licence_id = r.licence_id AND q.id <> r.id AND q.status <> 'cancelled'
                            AND q.period_start <= r.period_end AND q.period_end > r.period_end);
    FOREACH d IN ARRAY r.renewal_notice_days LOOP
      CONTINUE WHEN p_on < r.period_end - d OR p_on >= r.period_end;
      CONTINUE WHEN EXISTS (SELECT 1 FROM unnest(r.renewal_notice_days) e WHERE e < d AND p_on >= r.period_end - e);
      INSERT INTO commercial.renewal_alerts (tenant_id, licence_id, subject, maintenance_period_id, due_at, notice_days, status)
      VALUES (r.tenant_id, r.licence_id, 'maintenance_period', r.id, r.period_end, d, 'open') ON CONFLICT DO NOTHING RETURNING id INTO new_id;
      IF new_id IS NOT NULL THEN
        opened := opened + 1;
        INSERT INTO events.outbox (tenant_id, event_type, aggregate_type, aggregate_id, actor_type, actor_id, payload)
        VALUES (NULL, 'maintenance.period.expiring', 'maintenance_period', r.id, 'system', 'contract-lifecycle',
                jsonb_build_object('renewal_alert_id', new_id, 'maintenance_period_id', r.id, 'licence_id', r.licence_id, 'tenant_id', r.tenant_id,
                                   'ends_on', r.period_end, 'notice_days', d, 'days_remaining', r.period_end - p_on));
        new_id := NULL;
      END IF;
    END LOOP;
  END LOOP;

  -- Close what was renewed or has lapsed.
  WITH done AS (
    UPDATE commercial.renewal_alerts a SET
      status = CASE WHEN (a.subject = 'licence_term' AND EXISTS (SELECT 1 FROM commercial.licences s WHERE s.renews_licence_id = a.licence_id AND s.status IN ('pending', 'active')))
                      OR (a.subject = 'maintenance_period' AND EXISTS (SELECT 1 FROM commercial.maintenance_periods q, commercial.maintenance_periods p
                           WHERE p.id = a.maintenance_period_id AND q.licence_id = p.licence_id AND q.id <> p.id AND q.status <> 'cancelled'
                             AND q.period_start <= p.period_end AND q.period_end > p.period_end))
                    THEN 'renewed' ELSE 'lapsed' END,
      closed_at = now()
     WHERE a.status IN ('open', 'acknowledged') AND (
           (a.subject = 'licence_term' AND (
              EXISTS (SELECT 1 FROM commercial.licences s WHERE s.renews_licence_id = a.licence_id AND s.status IN ('pending', 'active'))
              OR EXISTS (SELECT 1 FROM commercial.licences l WHERE l.id = a.licence_id
                           AND (l.status = 'terminated' OR commercial.licence_standing(l.term_start, l.term_end, p_on) = 'ended'))))
        OR (a.subject = 'maintenance_period' AND (
              EXISTS (SELECT 1 FROM commercial.maintenance_periods q, commercial.maintenance_periods p
                       WHERE p.id = a.maintenance_period_id AND q.licence_id = p.licence_id AND q.id <> p.id AND q.status <> 'cancelled'
                         AND q.period_start <= p.period_end AND q.period_end > p.period_end)
              OR a.due_at <= p_on
              OR EXISTS (SELECT 1 FROM commercial.licences l WHERE l.id = a.licence_id AND l.status = 'terminated'))))
    RETURNING 1)
  SELECT count(*) INTO n FROM done;
  closed := n;
  PERFORM set_config('thyron.commercial_job', '', true);
  RETURN jsonb_build_object('amendments_applied', applied, 'maintenance_lapsed', lapsed, 'maintenance_renewed', renewed,
                            'alerts_opened', opened, 'alerts_closed', closed);
END
$$;
REVOKE ALL ON FUNCTION commercial.lifecycle_apply(date) FROM PUBLIC;

CREATE OR REPLACE FUNCTION commercial.run_lifecycle_check(p_region text, p_min_spacing_seconds integer)
RETURNS TABLE (run_status text, run_id bigint, results jsonb)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE last_id bigint; r jsonb; new_id bigint;
BEGIN
  IF NOT security.commercial_lifecycle_session() THEN
    RAISE EXCEPTION 'the contract-lifecycle check runs with the control plane''s lifecycle login, outside any tenant or staff context'
      USING ERRCODE = 'insufficient_privilege', HINT = 'commercial.not_permitted';
  END IF;
  IF p_region IS NOT NULL AND p_region !~ '^[a-z0-9][a-z0-9-]{1,40}$' THEN
    RAISE EXCEPTION 'the region is a region code' USING ERRCODE = 'check_violation', HINT = 'commercial.region_invalid';
  END IF;
  IF p_min_spacing_seconds IS NULL OR p_min_spacing_seconds NOT BETWEEN 0 AND 86400 THEN
    RAISE EXCEPTION 'the spacing between runs is 0 to 86400 seconds' USING ERRCODE = 'check_violation', HINT = 'commercial.spacing_invalid';
  END IF;
  IF pg_is_in_recovery() THEN
    RETURN QUERY SELECT 'replica'::text, NULL::bigint, '{}'::jsonb; RETURN;
  END IF;
  IF NOT pg_try_advisory_xact_lock(hashtextextended('thyron.commercial_lifecycle_check', 0)) THEN
    RETURN QUERY SELECT 'busy'::text, NULL::bigint, '{}'::jsonb; RETURN;
  END IF;
  SELECT x.id INTO last_id FROM global.commercial_lifecycle_runs x
   WHERE x.ran_at > clock_timestamp() - make_interval(secs => p_min_spacing_seconds) ORDER BY x.ran_at DESC LIMIT 1;
  IF last_id IS NOT NULL THEN
    RETURN QUERY SELECT 'recent'::text, last_id, '{}'::jsonb; RETURN;
  END IF;
  r := commercial.lifecycle_apply(current_date);
  INSERT INTO global.commercial_lifecycle_runs (ran_at, region, amendments_applied, maintenance_lapsed, maintenance_renewed, alerts_opened, alerts_closed)
  VALUES (clock_timestamp(), p_region, (r ->> 'amendments_applied')::integer, (r ->> 'maintenance_lapsed')::integer, (r ->> 'maintenance_renewed')::integer,
          (r ->> 'alerts_opened')::integer, (r ->> 'alerts_closed')::integer)
  RETURNING id INTO new_id;
  RETURN QUERY SELECT 'ran'::text, new_id, r;
END
$$;
REVOKE ALL ON FUNCTION commercial.run_lifecycle_check(text, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION commercial.run_lifecycle_check(text, integer) TO thyron_commercial_lifecycle;

-- The licence and renewal series of infra/monitoring/rules/commercial.yaml
-- and METRICS.md: identifiers and dates only, never a customer's name.
CREATE OR REPLACE FUNCTION commercial.lifecycle_snapshot()
RETURNS TABLE (licence_id uuid, licence_model text, standing text, national_environment text, term_end date, grace_end date,
               maintenance_standing text, maintenance_end date, open_alerts integer, last_run_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NOT security.commercial_lifecycle_session() THEN
    RAISE EXCEPTION 'the licence metrics are read by the control plane''s lifecycle login' USING ERRCODE = 'insufficient_privilege', HINT = 'commercial.not_permitted';
  END IF;
  PERFORM set_config('thyron.commercial_job', 'on', true);
  RETURN QUERY
    SELECT l.id, l.licence_model, commercial.licence_standing(l.term_start, l.term_end), g.iso_code::text, l.term_end,
           CASE WHEN l.term_end IS NULL THEN NULL ELSE l.term_end + commercial.licence_grace_days() END,
           commercial.maintenance_standing(l.id), commercial.updates_entitled_until(l.id),
           (SELECT count(*)::integer FROM commercial.renewal_alerts a WHERE a.licence_id = l.id AND a.status IN ('open', 'acknowledged')),
           (SELECT max(x.ran_at) FROM global.commercial_lifecycle_runs x)
      FROM commercial.licences l
      JOIN organisation.tenants t ON t.id = l.tenant_id
      JOIN national.environments e ON e.id = t.national_environment_id
      JOIN global.countries g ON g.id = e.country_id
     WHERE l.status IN ('active', 'suspended')
     ORDER BY l.id;
END
$$;
REVOKE ALL ON FUNCTION commercial.lifecycle_snapshot() FROM PUBLIC;

-- When the check last ran, from any region (THY-MON-41), even with no licence to report.
CREATE OR REPLACE FUNCTION commercial.lifecycle_last_run() RETURNS timestamptz
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NOT security.commercial_lifecycle_session() THEN
    RAISE EXCEPTION 'read by the control plane''s lifecycle login' USING ERRCODE = 'insufficient_privilege', HINT = 'commercial.not_permitted';
  END IF;
  RETURN (SELECT max(x.ran_at) FROM global.commercial_lifecycle_runs x);
END
$$;
REVOKE ALL ON FUNCTION commercial.lifecycle_last_run() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION commercial.lifecycle_last_run() TO thyron_commercial_lifecycle;
GRANT EXECUTE ON FUNCTION commercial.lifecycle_snapshot() TO thyron_commercial_lifecycle;
GRANT USAGE ON SCHEMA commercial, global, compliance TO thyron_commercial_lifecycle;
GRANT INSERT ON compliance.audit_events TO thyron_commercial_lifecycle;
CREATE POLICY audit_commercial_lifecycle_insert ON compliance.audit_events FOR INSERT TO thyron_commercial_lifecycle
  WITH CHECK (tenant_id IS NULL AND actor_type = 'service' AND action = 'commercial.lifecycle.checked');

-- The owner's functions above (amendments_apply, lifecycle_apply,
-- lifecycle_snapshot) work across customers: their policies hold only while
-- one of them runs (thyron.commercial_job), and only the owner has them.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['commercial.contracts', 'commercial.licences', 'commercial.licence_entitlements', 'commercial.contract_amendments',
                           'commercial.maintenance_periods', 'commercial.renewal_alerts', 'commercial.contract_documents'] LOOP
    EXECUTE format($p$CREATE POLICY commercial_job ON %s FOR ALL TO thyron_owner
                      USING (current_setting('thyron.commercial_job', true) = 'on') WITH CHECK (current_setting('thyron.commercial_job', true) = 'on')$p$, t);
  END LOOP;
END
$$;
CREATE POLICY commercial_job_read ON organisation.tenants FOR SELECT TO thyron_owner USING (current_setting('thyron.commercial_job', true) = 'on');
CREATE POLICY commercial_lifecycle_announcements ON events.outbox FOR INSERT TO thyron_owner
  WITH CHECK (tenant_id IS NULL AND actor_id = 'contract-lifecycle'
              AND event_type IN ('contract.amended', 'licence.renewal_due', 'maintenance.period.expiring'));

-- ================================================================ privileges and row-level security
-- New tenant tables: the customer's own rows for the application (read
-- only, and not the approvals: those are THYRON's governance), everything
-- for THYRON commercial administration.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['contract_approvals', 'ip_schedules', 'subcontracts'] LOOP
    EXECUTE format('ALTER TABLE commercial.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE commercial.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON commercial.%I FROM PUBLIC, thyron_app, thyron_worker', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON commercial.%I FOR ALL TO thyron_app, thyron_worker, thyron_owner
                      USING (tenant_id = security.current_tenant_id()) WITH CHECK (tenant_id = security.current_tenant_id())', t);
    EXECUTE format('CREATE POLICY commercial_admin_all ON commercial.%I FOR ALL TO thyron_commercial_admin USING (true) WITH CHECK (true)', t);
  END LOOP;
END
$$;
GRANT SELECT, INSERT ON commercial.contract_approvals TO thyron_commercial_admin;
GRANT SELECT, INSERT, UPDATE ON commercial.ip_schedules, commercial.subcontracts TO thyron_commercial_admin;
GRANT SELECT ON commercial.ip_schedules, commercial.subcontracts TO thyron_app;
-- Documents: commercial administration records versions (missing from migration 0015).
GRANT SELECT, INSERT ON commercial.contract_documents TO thyron_commercial_admin;
CREATE POLICY commercial_admin_all ON commercial.contract_documents FOR ALL TO thyron_commercial_admin USING (true) WITH CHECK (true);
-- Renewal alerts: commercial administration reads and acknowledges them.
GRANT SELECT, UPDATE (status) ON commercial.renewal_alerts TO thyron_commercial_admin;
CREATE POLICY commercial_admin_all ON commercial.renewal_alerts FOR ALL TO thyron_commercial_admin USING (true) WITH CHECK (true);
-- Column-level writes for the lifecycle tables (what staff may set; the triggers set the rest).
REVOKE INSERT, UPDATE ON commercial.contract_amendments, commercial.maintenance_periods, commercial.contract_milestones, commercial.sla_commitments
  FROM thyron_commercial_admin;
GRANT INSERT (id, contract_id, tenant_id, effective_at, summary, changes), UPDATE (effective_at, summary, changes, status, cancel_reason)
  ON commercial.contract_amendments TO thyron_commercial_admin;
GRANT INSERT (id, licence_id, tenant_id, fee_percentage, period_start, period_end, covers), UPDATE (status, status_reason)
  ON commercial.maintenance_periods TO thyron_commercial_admin;
GRANT INSERT (id, contract_id, tenant_id, sequence, name, payment_percentage, acceptance_criteria, payment_requires_acceptance, due_on),
  UPDATE (sequence, name, payment_percentage, acceptance_criteria, payment_requires_acceptance, due_on, accepted_at, acceptance_evidence_ref,
          acceptance_evidence_sha256, acceptance_note)
  ON commercial.contract_milestones TO thyron_commercial_admin;
GRANT INSERT (id, contract_id, tenant_id, metric, target, measurement_period, service_credit, slo_code, target_value, target_unit, service_credit_pct, amendment_id),
  UPDATE (status, retire_reason, amendment_id)
  ON commercial.sla_commitments TO thyron_commercial_admin;
-- The application and worker no longer write the lifecycle tables at all.
REVOKE INSERT, UPDATE ON commercial.contract_amendments, commercial.contract_documents, commercial.maintenance_periods, commercial.sla_commitments,
  commercial.renewal_alerts, commercial.contract_milestones FROM thyron_worker;
REVOKE INSERT, UPDATE ON commercial.renewal_alerts FROM thyron_app;
GRANT EXECUTE ON FUNCTION commercial.facts_match(jsonb, jsonb), commercial.required_authorities(text, jsonb), commercial.sha256_hex(text),
  commercial.contract_digest(uuid), commercial.contract_authorities(uuid), commercial.unmet_approvals(uuid, text, uuid, text[], text),
  commercial.approval_summary(uuid, text, uuid, text), commercial.missing_contract_documents(uuid, text), commercial.amendment_digest(uuid),
  commercial.ip_schedule_digest(uuid), commercial.subcontract_digest(uuid), commercial.amendment_changes_problem(uuid, jsonb)
  TO thyron_commercial_admin;
GRANT EXECUTE ON FUNCTION commercial.missing_contract_documents(uuid, text) TO thyron_app;

RESET ROLE;
