-- THYRON database migration 0061: automatic control evidence for ISO/IEC
-- 27001:2022 Annex A and SOC 2 (milestone M22, workstream B, D-45; premium
-- upgrade review item 206, supporting 207; specifications 08 §8.3, 20 NFR-SE-14, 21 THR-092,
-- docs/certification).
--
--   * global.control_mechanisms: THYRON's real mechanisms that produce
--     evidence (row-level security tests, the audit chain, backups, restore
--     tests, access reviews, change approvals, vulnerability scans, policy
--     checks, training records, key management), each with where its
--     evidence comes from (database records or CI artefacts) and how old its
--     latest evidence may be before it is stale (alert THY-MON-63).
--   * global.control_catalogue: the ISO/IEC 27001 Annex A controls and SOC 2
--     criteria each mechanism gives evidence FOR. The control ids and titles
--     are those of the readiness maps in docs/certification
--     (tools/assurance/check_mappings.py checks they exist there). Evidence
--     for a control is not a certification: THYRON holds none, and an
--     assessor decides whether a control is met.
--   * global.control_evidence: what each collection found, timestamped and
--     hashed, each item naming the previous item's hash (one chain), never
--     changed or deleted. Status: collected (the source is there and
--     passing), attention (there, but failing or overdue) or missing (no
--     source). Summaries hold counts and outcomes, never personal data or
--     customer content.
--   * global.access_reviews and global.staff_training_records: the records
--     two of the mechanisms read, entered by a THYRON super administrator
--     (a training record by someone other than the person trained).
--   * global.collect_control_evidence_db: the collectors that read the
--     database (counts only).
SET ROLE thyron_owner;

CREATE TABLE global.control_mechanisms (
    code           text PRIMARY KEY CHECK (code ~ '^[a-z][a-z_]{2,40}$'),
    name           text NOT NULL,
    description    text NOT NULL,
    source_kind    text NOT NULL CHECK (source_kind IN ('database', 'artefact', 'database_and_artefact')),
    max_age_hours  integer NOT NULL CHECK (max_age_hours BETWEEN 1 AND 2160)
);
INSERT INTO global.control_mechanisms (code, name, description, source_kind, max_age_hours) VALUES
  ('rls_tests', 'Row-level security and tenant isolation tests', 'The database suite (tests 01, 20) and the API isolation suite of the latest release''s CI results', 'artefact', 48),
  ('audit_chain', 'Tamper-evident audit chain', 'Verification of the platform chain and of the most recently active customer chains', 'database', 48),
  ('backups', 'Database backups', 'The backup job''s latest report (time, size, encryption, target) from the operations artefacts', 'artefact', 48),
  ('restore_tests', 'Restore tests', 'The restore check (database/tests/restore_check.sh) result of the latest release', 'artefact', 48),
  ('access_reviews', 'Access reviews', 'Periodic reviews of THYRON staff accounts and the just-in-time staff access grants of the period', 'database', 48),
  ('change_approvals', 'Change approvals', 'National configuration changes with their reasons, second-person approvals of staff access and of customer key operations', 'database', 48),
  ('vulnerability_scans', 'Vulnerability management', 'Dependency audit and penetration-test findings register from CI artefacts; open vulnerability reports from the disclosure intake', 'database_and_artefact', 48),
  ('policy_checks', 'Infrastructure policy checks', 'The infrastructure policy checks (infra/tools/check_policies.py) result of the latest release', 'artefact', 48),
  ('training_records', 'Security training records', 'Security training completed by THYRON staff, recorded by a super administrator', 'database', 48),
  ('key_management', 'Key management', 'Customer-managed keys by state, rotations, and the key service''s reachability', 'database', 48);
CREATE TRIGGER control_mechanisms_fixed BEFORE INSERT OR UPDATE OR DELETE ON global.control_mechanisms
  FOR EACH ROW WHEN (current_user <> 'thyron_owner') EXECUTE FUNCTION security.forbid_change();

CREATE TABLE global.control_catalogue (
    framework   text NOT NULL CHECK (framework IN ('iso27001_2022', 'soc2_tsc')),
    control_id  text NOT NULL CHECK (control_id ~ '^(A\.[5-8]\.[0-9]{1,2}|CC[0-9]\.[0-9]|A1\.[0-9]|C1\.[0-9]|PI1\.[0-9]|P[0-9]\.[0-9])$'),
    title       text NOT NULL,
    mechanism   text NOT NULL REFERENCES global.control_mechanisms(code),
    PRIMARY KEY (framework, control_id, mechanism)
);
INSERT INTO global.control_catalogue (framework, control_id, title, mechanism) VALUES
  ('iso27001_2022', 'A.5.15', 'Access control', 'rls_tests'),
  ('iso27001_2022', 'A.5.18', 'Access rights', 'access_reviews'),
  ('iso27001_2022', 'A.5.28', 'Collection of evidence', 'audit_chain'),
  ('iso27001_2022', 'A.5.30', 'ICT readiness for business continuity', 'restore_tests'),
  ('iso27001_2022', 'A.6.3', 'Information security awareness, education and training', 'training_records'),
  ('iso27001_2022', 'A.8.2', 'Privileged access rights', 'access_reviews'),
  ('iso27001_2022', 'A.8.3', 'Information access restriction', 'rls_tests'),
  ('iso27001_2022', 'A.8.8', 'Management of technical vulnerabilities', 'vulnerability_scans'),
  ('iso27001_2022', 'A.8.9', 'Configuration management', 'policy_checks'),
  ('iso27001_2022', 'A.8.13', 'Information backup', 'backups'),
  ('iso27001_2022', 'A.8.13', 'Information backup', 'restore_tests'),
  ('iso27001_2022', 'A.8.15', 'Logging', 'audit_chain'),
  ('iso27001_2022', 'A.8.24', 'Use of cryptography', 'key_management'),
  ('iso27001_2022', 'A.8.25', 'Secure development life cycle', 'policy_checks'),
  ('iso27001_2022', 'A.8.29', 'Security testing in development and acceptance', 'rls_tests'),
  ('iso27001_2022', 'A.8.32', 'Change management', 'change_approvals'),
  ('soc2_tsc', 'CC1.4', 'Commitment to competence', 'training_records'),
  ('soc2_tsc', 'CC4.1', 'Ongoing and separate evaluations', 'policy_checks'),
  ('soc2_tsc', 'CC6.1', 'Logical access security: software, infrastructure, architecture', 'rls_tests'),
  ('soc2_tsc', 'CC6.1', 'Logical access security: software, infrastructure, architecture', 'key_management'),
  ('soc2_tsc', 'CC6.2', 'Registration and authorisation of users', 'access_reviews'),
  ('soc2_tsc', 'CC6.3', 'Role-based access, least privilege, removal', 'access_reviews'),
  ('soc2_tsc', 'CC7.1', 'Detection of configuration changes and new vulnerabilities', 'vulnerability_scans'),
  ('soc2_tsc', 'CC7.1', 'Detection of configuration changes and new vulnerabilities', 'policy_checks'),
  ('soc2_tsc', 'CC7.2', 'Monitoring for anomalies and security events', 'audit_chain'),
  ('soc2_tsc', 'CC8.1', 'Change management', 'change_approvals'),
  ('soc2_tsc', 'A1.2', 'Environmental protections, backup and recovery infrastructure', 'backups'),
  ('soc2_tsc', 'A1.3', 'Recovery plan testing', 'restore_tests');
CREATE TRIGGER control_catalogue_fixed BEFORE INSERT OR UPDATE OR DELETE ON global.control_catalogue
  FOR EACH ROW WHEN (current_user <> 'thyron_owner') EXECUTE FUNCTION security.forbid_change();

CREATE TABLE global.control_evidence (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    seq           bigint NOT NULL UNIQUE CHECK (seq >= 1),
    mechanism     text NOT NULL REFERENCES global.control_mechanisms(code),
    collected_at  timestamptz NOT NULL DEFAULT now(),
    status        text NOT NULL CHECK (status IN ('collected', 'attention', 'missing')),
    -- Where it came from: "database", or the artefact's path relative to the configured artefact folder.
    source        text NOT NULL CHECK (length(source) BETWEEN 3 AND 300 AND source !~ '(^/|\.\.)'),
    summary       jsonb NOT NULL CHECK (jsonb_typeof(summary) = 'object' AND length(summary::text) <= 16384),
    -- Who collected it: the scheduler (NULL) or a super administrator who asked for a collection.
    collected_by  uuid REFERENCES global.platform_operators(id),
    prev_sha256   char(64) NOT NULL,
    sha256        char(64) NOT NULL
);
CREATE INDEX control_evidence_latest ON global.control_evidence (mechanism, collected_at DESC);
CREATE TRIGGER control_evidence_append_only BEFORE UPDATE OR DELETE ON global.control_evidence
  FOR EACH ROW EXECUTE FUNCTION security.forbid_change();
CREATE TRIGGER control_evidence_no_truncate BEFORE TRUNCATE ON global.control_evidence
  FOR EACH STATEMENT EXECUTE FUNCTION security.forbid_change();

-- The hash of one item: what anyone can recompute from the export.
CREATE OR REPLACE FUNCTION global.control_evidence_hash(e global.control_evidence) RETURNS char(64)
LANGUAGE sql IMMUTABLE AS $$
  SELECT encode(public.digest(concat_ws('|', e.seq, e.mechanism, to_char(e.collected_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    e.status, e.source, e.summary::text, e.prev_sha256), 'sha256'), 'hex')
$$;

CREATE TABLE global.access_reviews (
    id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    scope              text NOT NULL CHECK (scope IN ('platform_operators', 'national_admins', 'commercial_admins', 'service_accounts', 'infrastructure')),
    reviewed_on        date NOT NULL,
    reviewer           uuid NOT NULL REFERENCES global.platform_operators(id),
    accounts_reviewed  integer NOT NULL CHECK (accounts_reviewed >= 0),
    changes_made       integer NOT NULL CHECK (changes_made >= 0),
    notes              text NOT NULL CHECK (length(btrim(notes)) BETWEEN 10 AND 2000),
    recorded_at        timestamptz NOT NULL DEFAULT now(),
    CHECK (reviewed_on <= recorded_at::date)
);
CREATE TRIGGER access_reviews_append_only BEFORE UPDATE OR DELETE ON global.access_reviews
  FOR EACH ROW EXECUTE FUNCTION security.forbid_change();

CREATE TABLE global.staff_training_records (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    operator_id   uuid NOT NULL REFERENCES global.platform_operators(id),
    course        text NOT NULL CHECK (length(btrim(course)) BETWEEN 3 AND 200),
    completed_on  date NOT NULL,
    -- How it was evidenced (a certificate number, the provider's record); never a copy of a document.
    evidence_note text NOT NULL CHECK (length(btrim(evidence_note)) BETWEEN 5 AND 500),
    recorded_by   uuid NOT NULL REFERENCES global.platform_operators(id),
    recorded_at   timestamptz NOT NULL DEFAULT now(),
    CHECK (recorded_by <> operator_id),
    CHECK (completed_on <= recorded_at::date)
);
CREATE TRIGGER staff_training_records_append_only BEFORE UPDATE OR DELETE ON global.staff_training_records
  FOR EACH ROW EXECUTE FUNCTION security.forbid_change();

-- Records are entered by a super administrator, as themselves.
CREATE OR REPLACE FUNCTION global.check_assurance_record() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF current_user = 'thyron_platform_admin' THEN
    IF NOT global.actor_is_operator('platform_super_admin') THEN
      RAISE EXCEPTION 'a THYRON super administrator records assurance records' USING ERRCODE = 'insufficient_privilege', HINT = 'assurance.not_permitted';
    END IF;
    IF TG_TABLE_NAME = 'access_reviews' THEN NEW.reviewer := security.current_actor_id(); ELSE NEW.recorded_by := security.current_actor_id(); END IF;
  END IF;
  NEW.recorded_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER access_reviews_rules BEFORE INSERT ON global.access_reviews FOR EACH ROW EXECUTE FUNCTION global.check_assurance_record();
CREATE TRIGGER staff_training_records_rules BEFORE INSERT ON global.staff_training_records FOR EACH ROW EXECUTE FUNCTION global.check_assurance_record();

-- None of these is for customers. Staff read them; writes go through the rules above or the function below.
REVOKE ALL ON global.control_mechanisms, global.control_catalogue, global.control_evidence, global.access_reviews, global.staff_training_records
  FROM PUBLIC, thyron_app, thyron_worker, thyron_national_admin, thyron_commercial_admin;
GRANT SELECT ON global.control_mechanisms, global.control_catalogue, global.control_evidence, global.access_reviews, global.staff_training_records
  TO thyron_platform_admin;
GRANT INSERT (scope, reviewed_on, accounts_reviewed, changes_made, notes) ON global.access_reviews TO thyron_platform_admin;
GRANT INSERT (operator_id, course, completed_on, evidence_note) ON global.staff_training_records TO thyron_platform_admin;

-- Records one item of evidence: the database numbers, timestamps, chains and hashes it.
CREATE OR REPLACE FUNCTION global.record_control_evidence(p_mechanism text, p_status text, p_source text, p_summary jsonb)
RETURNS global.control_evidence LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE prev record; e global.control_evidence; actor uuid := security.current_actor_id();
BEGIN
  IF actor IS NOT NULL AND NOT global.actor_is_operator('platform_super_admin') THEN
    RAISE EXCEPTION 'evidence is collected by the scheduler or a super administrator' USING ERRCODE = 'insufficient_privilege', HINT = 'assurance.not_permitted';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('global.control_evidence'));
  SELECT seq, sha256 INTO prev FROM global.control_evidence ORDER BY seq DESC LIMIT 1;
  e.id := gen_random_uuid();
  e.seq := COALESCE(prev.seq, 0) + 1;
  e.mechanism := p_mechanism; e.status := p_status; e.source := p_source; e.summary := p_summary;
  e.collected_at := date_trunc('milliseconds', clock_timestamp());
  e.collected_by := actor;
  e.prev_sha256 := COALESCE(prev.sha256, repeat('0', 64));
  e.sha256 := global.control_evidence_hash(e);
  INSERT INTO global.control_evidence VALUES (e.*);
  RETURN e;
END
$$;

-- Verifies the evidence chain. NULL when intact, else the first bad sequence number.
CREATE OR REPLACE FUNCTION global.verify_control_evidence() RETURNS bigint
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE r global.control_evidence; expected_prev char(64) := repeat('0', 64); expected_seq bigint := 1;
BEGIN
  FOR r IN SELECT * FROM global.control_evidence ORDER BY seq LOOP
    IF r.seq <> expected_seq OR r.prev_sha256 <> expected_prev OR r.sha256 <> global.control_evidence_hash(r) THEN RETURN r.seq; END IF;
    expected_prev := r.sha256; expected_seq := expected_seq + 1;
  END LOOP;
  RETURN NULL;
END
$$;

-- The collectors below count rows of tables with row-level security.
CREATE POLICY assurance_counts ON compliance.staff_access_grants FOR SELECT TO thyron_owner USING (current_setting('thyron.assurance', true) = 'on');
CREATE POLICY assurance_counts ON organisation.key_operations FOR SELECT TO thyron_owner USING (current_setting('thyron.assurance', true) = 'on');

-- The collectors that read the database: counts and outcomes, no personal data.
CREATE OR REPLACE FUNCTION global.collect_control_evidence_db(p_mechanism text)
RETURNS TABLE (status text, summary jsonb)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
DECLARE s jsonb; st text; bad bigint; c record; checked integer := 0; broken integer := 0; last_review date; overdue boolean;
BEGIN
  PERFORM set_config('thyron.assurance', 'on', true);
  IF p_mechanism = 'audit_chain' THEN
    bad := compliance.verify_audit_chain('00000000-0000-0000-0000-000000000000');
    IF bad IS NOT NULL THEN broken := broken + 1; END IF;
    checked := 1;
    -- The 50 most recently written customer chains.
    FOR c IN SELECT h.chain_id FROM compliance.audit_chain_heads h WHERE h.chain_id <> '00000000-0000-0000-0000-000000000000'
              ORDER BY h.last_seq DESC LIMIT 50 LOOP
      checked := checked + 1;
      IF compliance.verify_audit_chain(c.chain_id) IS NOT NULL THEN broken := broken + 1; END IF;
    END LOOP;
    s := jsonb_build_object('chains_verified', checked, 'chains_broken', broken, 'platform_chain_intact', bad IS NULL,
                            'chains_total', (SELECT count(*) FROM compliance.audit_chain_heads));
    st := CASE WHEN broken = 0 THEN 'collected' ELSE 'attention' END;
  ELSIF p_mechanism = 'access_reviews' THEN
    SELECT max(reviewed_on) INTO last_review FROM global.access_reviews;
    overdue := last_review IS NULL OR last_review < current_date - 92;
    s := jsonb_build_object(
      'reviews_last_365_days', (SELECT count(*) FROM global.access_reviews WHERE reviewed_on > current_date - 365),
      'last_review_on', last_review, 'review_overdue', overdue, 'review_interval_days', 92,
      'active_staff_accounts', (SELECT jsonb_object_agg(role_code, n) FROM (SELECT role_code, count(*) n FROM global.platform_operators WHERE status = 'active' GROUP BY role_code) x),
      'staff_access_grants_90_days', (SELECT jsonb_build_object('requested', count(*), 'approved', count(*) FILTER (WHERE g.status IN ('approved', 'revoked')),
                                              'refused', count(*) FILTER (WHERE g.status = 'refused'), 'self_approved', count(*) FILTER (WHERE g.decided_by = g.requested_by))
                                        FROM compliance.staff_access_grants g WHERE g.requested_at > now() - interval '90 days'));
    st := CASE WHEN last_review IS NULL THEN 'missing' WHEN overdue THEN 'attention' ELSE 'collected' END;
  ELSIF p_mechanism = 'change_approvals' THEN
    s := jsonb_build_object(
      'national_configuration_changes_90_days', (SELECT count(*) FROM national.configuration_versions v WHERE v.created_at > now() - interval '90 days'),
      'national_changes_without_reason', (SELECT count(*) FROM national.configuration_versions v WHERE v.created_at > now() - interval '90 days' AND length(btrim(v.change_reason)) < 5),
      'staff_access_decisions_90_days', (SELECT count(*) FROM compliance.staff_access_grants g WHERE g.decided_at > now() - interval '90 days'),
      'customer_key_operations_decided_90_days', (SELECT count(*) FROM organisation.key_operations o WHERE o.decided_at > now() - interval '90 days'),
      'customer_key_operations_self_approved', (SELECT count(*) FROM organisation.key_operations o WHERE o.decided_by = o.requested_by));
    st := CASE WHEN (s ->> 'national_changes_without_reason')::int = 0 AND (s ->> 'customer_key_operations_self_approved')::int = 0 THEN 'collected' ELSE 'attention' END;
  ELSIF p_mechanism = 'training_records' THEN
    s := jsonb_build_object(
      'active_people', (SELECT count(*) FROM global.platform_operators o WHERE o.status = 'active' AND o.kind = 'human'),
      'trained_last_365_days', (SELECT count(DISTINCT t.operator_id) FROM global.staff_training_records t JOIN global.platform_operators o ON o.id = t.operator_id
                                 WHERE o.status = 'active' AND t.completed_on > current_date - 365),
      'records_total', (SELECT count(*) FROM global.staff_training_records));
    st := CASE WHEN (s ->> 'records_total')::int = 0 THEN 'missing'
               WHEN (s ->> 'trained_last_365_days')::int < (s ->> 'active_people')::int THEN 'attention' ELSE 'collected' END;
  ELSIF p_mechanism = 'key_management' THEN
    s := jsonb_build_object(
      'tenants_by_status', COALESCE((SELECT jsonb_object_agg(k.status, k.tenants) FROM organisation.key_protection_summary() k), '{}'),
      'rotated_last_90_days', COALESCE((SELECT sum(k.rotated_last_90_days) FROM organisation.key_protection_summary() k), 0),
      'operations_90_days', COALESCE((SELECT jsonb_object_agg(x.status, x.n) FROM (SELECT o.status, count(*) n FROM organisation.key_operations o
                                        WHERE o.requested_at > now() - interval '90 days' GROUP BY o.status) x), '{}'));
    st := 'collected';
  ELSE
    RAISE EXCEPTION 'no database collector for %', p_mechanism USING ERRCODE = 'check_violation', HINT = 'assurance.collector_unknown';
  END IF;
  PERFORM set_config('thyron.assurance', '', true);
  RETURN QUERY SELECT st, s;
END
$$;

REVOKE ALL ON FUNCTION global.record_control_evidence(text, text, text, jsonb), global.verify_control_evidence(),
  global.collect_control_evidence_db(text), global.control_evidence_hash(global.control_evidence) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION global.record_control_evidence(text, text, text, jsonb), global.verify_control_evidence(),
  global.collect_control_evidence_db(text), global.control_evidence_hash(global.control_evidence) TO thyron_platform_admin;

RESET ROLE;
