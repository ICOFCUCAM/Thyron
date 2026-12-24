-- THYRON database migration 0059: transparency reports and plain-language
-- policy summaries (milestone M22 workstream A, D-45; premium upgrade review
-- items 213 and 215).
--
--   * Transparency (review 213): THYRON staff record each request a
--     government or other authority made to THYRON about customer data or
--     content, its outcome and, for a refusal, its ground. A record is shown
--     only once a THYRON super administrator other than the person who
--     recorded it approves it for publication; a report for a period is
--     computed from approved records only, frozen when published, and never
--     names a customer, a person or the request's text. What is published and
--     how often is an open owner decision (D-45): publishing stays OFF until
--     a super administrator configures it (global.transparency_settings), and
--     customers see published reports only while it is on.
--   * Policy documents (review 215): THYRON's privacy notice, acceptable use
--     policy and AI use policy, each in versions per language (and, where a
--     country has its own, per national environment): the legal text and a
--     plain-language summary stored together. A version is written by one
--     super administrator and approved by another; the summary never
--     replaces the legal text (both are always returned together) and no
--     version is ever changed: a correction is a new version.
--   * Both live on the global control plane. Nothing is seeded: no figure and
--     no policy text exists until staff record it (spec 09: nothing is shown
--     before it is real).
SET ROLE thyron_owner;

-- ======================================================================
-- 1. Transparency
-- ======================================================================
CREATE TABLE global.transparency_settings (
    id                 smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    publishing_enabled boolean NOT NULL DEFAULT false,
    cadence            text CHECK (cadence IN ('quarterly', 'half_yearly', 'yearly')),
    reason             text CHECK (reason IS NULL OR length(btrim(reason)) BETWEEN 5 AND 1000),
    updated_by         uuid REFERENCES global.platform_operators(id),
    updated_at         timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT transparency_cadence CHECK (NOT publishing_enabled OR cadence IS NOT NULL)
);
INSERT INTO global.transparency_settings (id) VALUES (1);

CREATE TABLE global.transparency_requests (
    id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    -- The national environment the request concerns (no default: always named).
    environment_id         uuid NOT NULL REFERENCES national.environments(id),
    received_on            date NOT NULL CHECK (received_on <= current_date),
    authority_kind         text NOT NULL CHECK (authority_kind IN ('court', 'law_enforcement', 'intelligence_service', 'regulator', 'government_body', 'other')),
    request_type           text NOT NULL CHECK (request_type IN ('customer_data', 'content_removal', 'account_restriction', 'disclosure_of_staff_access', 'other')),
    legal_basis_cited      boolean NOT NULL,
    -- Internal only, never published: the reference of the request in THYRON's legal records.
    internal_reference     text NOT NULL CHECK (length(btrim(internal_reference)) BETWEEN 3 AND 200),
    outcome                text NOT NULL DEFAULT 'pending' CHECK (outcome IN ('pending', 'complied', 'partially_complied', 'refused', 'withdrawn')),
    refusal_ground         text CHECK (refusal_ground IN ('no_legal_basis', 'overbroad', 'not_held', 'outside_jurisdiction', 'customer_rights', 'other')),
    customer_notified      boolean,
    recorded_by            uuid NOT NULL REFERENCES global.platform_operators(id),
    recorded_at            timestamptz NOT NULL DEFAULT now(),
    outcome_recorded_at    timestamptz,
    publication            text NOT NULL DEFAULT 'not_decided' CHECK (publication IN ('not_decided', 'approved', 'withheld')),
    publication_decided_by uuid REFERENCES global.platform_operators(id),
    publication_decided_at timestamptz,
    publication_note       text CHECK (publication_note IS NULL OR length(btrim(publication_note)) BETWEEN 5 AND 1000),
    CONSTRAINT transparency_refusal CHECK ((outcome IN ('refused', 'partially_complied')) = (refusal_ground IS NOT NULL)),
    CONSTRAINT transparency_publication CHECK ((publication = 'not_decided') = (publication_decided_by IS NULL))
);

CREATE TABLE global.transparency_reports (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    period_start   date NOT NULL,
    period_end     date NOT NULL,
    environment_id uuid REFERENCES national.environments(id),   -- NULL: every environment
    figures        jsonb NOT NULL CHECK (jsonb_typeof(figures) = 'object'),
    records        integer NOT NULL CHECK (records >= 0),
    published_by   uuid NOT NULL REFERENCES global.platform_operators(id),
    published_at   timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT transparency_period CHECK (period_end > period_start AND period_end - period_start <= 366),
    UNIQUE NULLS NOT DISTINCT (period_start, period_end, environment_id)
);
CREATE TRIGGER transparency_reports_append_only BEFORE UPDATE OR DELETE ON global.transparency_reports
  FOR EACH ROW EXECUTE FUNCTION security.forbid_change();

-- ======================================================================
-- 2. Policy documents
-- ======================================================================
CREATE TABLE global.policy_documents (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    policy_kind      text NOT NULL CHECK (policy_kind IN ('privacy', 'acceptable_use', 'ai_use')),
    language         text NOT NULL CHECK (language ~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$'),
    environment_id   uuid REFERENCES national.environments(id),   -- NULL: every country without its own
    version          integer NOT NULL CHECK (version >= 1),
    legal_text       text NOT NULL CHECK (length(btrim(legal_text)) BETWEEN 50 AND 200000),
    summary          text NOT NULL CHECK (length(btrim(summary)) BETWEEN 20 AND 8000),
    legal_text_sha256 char(64) NOT NULL,
    effective_from   date NOT NULL,
    written_by       uuid NOT NULL REFERENCES global.platform_operators(id),
    written_at       timestamptz NOT NULL DEFAULT now(),
    approved_by      uuid REFERENCES global.platform_operators(id),
    approved_at      timestamptz,
    UNIQUE NULLS NOT DISTINCT (policy_kind, language, environment_id, version),
    CONSTRAINT policy_documents_two_people CHECK (approved_by IS NULL OR approved_by <> written_by),
    CONSTRAINT policy_documents_approved CHECK ((approved_by IS NULL) = (approved_at IS NULL))
);
-- No version is ever changed, except to record its approval once.
CREATE OR REPLACE FUNCTION global.check_policy_document_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD.approved_by IS NOT NULL
     OR (NEW.id, NEW.policy_kind, NEW.language, NEW.environment_id, NEW.version, NEW.legal_text, NEW.summary, NEW.legal_text_sha256, NEW.effective_from,
         NEW.written_by, NEW.written_at)
        IS DISTINCT FROM (OLD.id, OLD.policy_kind, OLD.language, OLD.environment_id, OLD.version, OLD.legal_text, OLD.summary, OLD.legal_text_sha256,
                          OLD.effective_from, OLD.written_by, OLD.written_at) THEN
    RAISE EXCEPTION 'a policy version is never changed: write a new version' USING ERRCODE = 'check_violation', HINT = 'policy.immutable';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER policy_documents_immutable BEFORE UPDATE OR DELETE ON global.policy_documents
  FOR EACH ROW EXECUTE FUNCTION global.check_policy_document_change();

-- ---------------------------------------------------------------- isolation: functions only
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['transparency_settings', 'transparency_requests', 'transparency_reports', 'policy_documents'] LOOP
    EXECUTE format('ALTER TABLE global.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE global.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON global.%I FROM PUBLIC, thyron_app, thyron_worker, thyron_platform_admin, thyron_national_admin, thyron_commercial_admin', t);
    EXECUTE format('CREATE POLICY functions_only ON global.%I FOR ALL TO thyron_owner USING (true) WITH CHECK (true)', t);
  END LOOP;
END $$;

-- ---------------------------------------------------------------- staff
CREATE OR REPLACE FUNCTION global.staff_role() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT o.role_code FROM global.platform_operators o
   WHERE o.id = NULLIF(current_setting('app.actor_id', true), '')::uuid AND o.status = 'active' AND o.kind = 'human'
$$;
REVOKE ALL ON FUNCTION global.staff_role() FROM PUBLIC;

CREATE OR REPLACE FUNCTION global.record_transparency_request(p_environment uuid, p_received date, p_authority text, p_type text, p_legal_basis boolean,
  p_reference text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE id_ uuid;
BEGIN
  IF global.staff_role() IS DISTINCT FROM 'platform_super_admin' AND global.staff_role() IS DISTINCT FROM 'platform_operator' THEN
    RAISE EXCEPTION 'THYRON platform staff record authority requests' USING ERRCODE = 'insufficient_privilege', HINT = 'global.not_permitted';
  END IF;
  INSERT INTO global.transparency_requests (environment_id, received_on, authority_kind, request_type, legal_basis_cited, internal_reference, recorded_by)
  VALUES (p_environment, p_received, p_authority, p_type, p_legal_basis, btrim(p_reference), NULLIF(current_setting('app.actor_id', true), '')::uuid)
  RETURNING id INTO id_;
  RETURN id_;
END
$$;

CREATE OR REPLACE FUNCTION global.record_transparency_outcome(p_id uuid, p_outcome text, p_ground text, p_customer_notified boolean) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE r global.transparency_requests;
BEGIN
  IF global.staff_role() IS DISTINCT FROM 'platform_super_admin' AND global.staff_role() IS DISTINCT FROM 'platform_operator' THEN
    RAISE EXCEPTION 'THYRON platform staff record outcomes' USING ERRCODE = 'insufficient_privilege', HINT = 'global.not_permitted';
  END IF;
  SELECT * INTO r FROM global.transparency_requests x WHERE x.id = p_id FOR UPDATE;
  IF r.id IS NULL THEN RAISE EXCEPTION 'no such request' USING ERRCODE = 'no_data_found', HINT = 'request.not_found'; END IF;
  IF r.publication <> 'not_decided' THEN
    RAISE EXCEPTION 'the record''s publication was decided: it no longer changes' USING ERRCODE = 'check_violation', HINT = 'transparency.record_closed';
  END IF;
  UPDATE global.transparency_requests x SET outcome = p_outcome, refusal_ground = p_ground, customer_notified = p_customer_notified, outcome_recorded_at = now()
   WHERE x.id = p_id;
END
$$;

-- A super administrator other than the recorder approves (or withholds) a decided record for publication.
CREATE OR REPLACE FUNCTION global.decide_transparency_publication(p_id uuid, p_approve boolean, p_note text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE r global.transparency_requests; op uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid;
BEGIN
  IF global.staff_role() IS DISTINCT FROM 'platform_super_admin' THEN
    RAISE EXCEPTION 'a THYRON super administrator decides publication' USING ERRCODE = 'insufficient_privilege', HINT = 'global.not_permitted';
  END IF;
  SELECT * INTO r FROM global.transparency_requests x WHERE x.id = p_id FOR UPDATE;
  IF r.id IS NULL THEN RAISE EXCEPTION 'no such request' USING ERRCODE = 'no_data_found', HINT = 'request.not_found'; END IF;
  IF r.recorded_by = op THEN
    RAISE EXCEPTION 'the person who recorded it does not approve its publication' USING ERRCODE = 'insufficient_privilege', HINT = 'global.two_person_rule';
  END IF;
  IF r.outcome = 'pending' THEN
    RAISE EXCEPTION 'a request is published only once its outcome is recorded' USING ERRCODE = 'check_violation', HINT = 'transparency.outcome_required';
  END IF;
  IF r.publication <> 'not_decided' THEN
    RAISE EXCEPTION 'publication was already decided' USING ERRCODE = 'check_violation', HINT = 'transparency.record_closed';
  END IF;
  IF p_note IS NULL OR length(btrim(p_note)) NOT BETWEEN 5 AND 1000 THEN
    RAISE EXCEPTION 'a decision gives its reason' USING ERRCODE = 'check_violation', HINT = 'transparency.reason_required';
  END IF;
  UPDATE global.transparency_requests x SET publication = CASE WHEN p_approve THEN 'approved' ELSE 'withheld' END, publication_decided_by = op,
         publication_decided_at = now(), publication_note = btrim(p_note) WHERE x.id = p_id;
END
$$;

CREATE OR REPLACE FUNCTION global.set_transparency_publishing(p_enabled boolean, p_cadence text, p_reason text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF global.staff_role() IS DISTINCT FROM 'platform_super_admin' THEN
    RAISE EXCEPTION 'a THYRON super administrator configures publishing' USING ERRCODE = 'insufficient_privilege', HINT = 'global.not_permitted';
  END IF;
  IF p_reason IS NULL OR length(btrim(p_reason)) NOT BETWEEN 5 AND 1000 THEN
    RAISE EXCEPTION 'a change gives its reason' USING ERRCODE = 'check_violation', HINT = 'transparency.reason_required';
  END IF;
  UPDATE global.transparency_settings SET publishing_enabled = p_enabled, cadence = p_cadence, reason = btrim(p_reason),
         updated_by = NULLIF(current_setting('app.actor_id', true), '')::uuid, updated_at = now() WHERE id = 1;
END
$$;

-- The figures of a period, from approved records only: counts by authority, type, outcome and refusal ground.
CREATE OR REPLACE FUNCTION global.transparency_figures(p_start date, p_end date, p_environment uuid, OUT figures jsonb, OUT records integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  WITH a AS (SELECT * FROM global.transparency_requests r
              WHERE r.publication = 'approved' AND r.received_on >= p_start AND r.received_on < p_end
                AND (p_environment IS NULL OR r.environment_id = p_environment))
  SELECT jsonb_build_object(
           'by_authority', COALESCE((SELECT jsonb_object_agg(k, n) FROM (SELECT authority_kind k, count(*) n FROM a GROUP BY 1) x), '{}'),
           'by_type',      COALESCE((SELECT jsonb_object_agg(k, n) FROM (SELECT request_type k, count(*) n FROM a GROUP BY 1) x), '{}'),
           'by_outcome',   COALESCE((SELECT jsonb_object_agg(k, n) FROM (SELECT outcome k, count(*) n FROM a GROUP BY 1) x), '{}'),
           'refusal_grounds', COALESCE((SELECT jsonb_object_agg(k, n) FROM (SELECT refusal_ground k, count(*) n FROM a WHERE refusal_ground IS NOT NULL GROUP BY 1) x), '{}'),
           'legal_basis_cited', (SELECT count(*) FROM a WHERE legal_basis_cited),
           'customer_notified', (SELECT count(*) FROM a WHERE customer_notified)),
         (SELECT count(*)::integer FROM a)
$$;

CREATE OR REPLACE FUNCTION global.publish_transparency_report(p_start date, p_end date, p_environment uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE s global.transparency_settings; f record; id_ uuid;
BEGIN
  IF global.staff_role() IS DISTINCT FROM 'platform_super_admin' THEN
    RAISE EXCEPTION 'a THYRON super administrator publishes a report' USING ERRCODE = 'insufficient_privilege', HINT = 'global.not_permitted';
  END IF;
  SELECT * INTO s FROM global.transparency_settings WHERE id = 1;
  IF NOT s.publishing_enabled THEN
    RAISE EXCEPTION 'transparency publishing is not configured (an owner decision)' USING ERRCODE = 'check_violation', HINT = 'transparency.publishing_off';
  END IF;
  IF p_end > current_date THEN
    RAISE EXCEPTION 'a report covers a period that has ended' USING ERRCODE = 'check_violation', HINT = 'transparency.period_invalid';
  END IF;
  IF EXISTS (SELECT 1 FROM global.transparency_requests r WHERE r.received_on >= p_start AND r.received_on < p_end
                AND (p_environment IS NULL OR r.environment_id = p_environment) AND (r.outcome = 'pending' OR r.publication = 'not_decided')) THEN
    RAISE EXCEPTION 'every request of the period has its outcome and its publication decided first' USING ERRCODE = 'check_violation',
      HINT = 'transparency.period_open';
  END IF;
  SELECT * INTO f FROM global.transparency_figures(p_start, p_end, p_environment);
  INSERT INTO global.transparency_reports (period_start, period_end, environment_id, figures, records, published_by)
  VALUES (p_start, p_end, p_environment, f.figures, f.records, NULLIF(current_setting('app.actor_id', true), '')::uuid) RETURNING id INTO id_;
  RETURN id_;
END
$$;

CREATE OR REPLACE FUNCTION global.list_transparency_requests()
RETURNS SETOF global.transparency_requests
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF global.staff_role() IS DISTINCT FROM 'platform_super_admin' AND global.staff_role() IS DISTINCT FROM 'platform_operator' THEN
    RAISE EXCEPTION 'THYRON platform staff only' USING ERRCODE = 'insufficient_privilege', HINT = 'global.not_permitted';
  END IF;
  RETURN QUERY SELECT * FROM global.transparency_requests ORDER BY received_on DESC, recorded_at DESC LIMIT 1000;
END
$$;

CREATE OR REPLACE FUNCTION global.transparency_state()
RETURNS TABLE (publishing_enabled boolean, cadence text, reason text, updated_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT s.publishing_enabled, s.cadence, s.reason, s.updated_at FROM global.transparency_settings s WHERE s.id = 1
$$;

-- What anyone signed in may read: published reports, only while publishing is on.
CREATE OR REPLACE FUNCTION global.published_transparency_reports()
RETURNS TABLE (id uuid, period_start date, period_end date, environment_id uuid, environment_name text, figures jsonb, records integer, published_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT r.id, r.period_start, r.period_end, r.environment_id, e.name, r.figures, r.records, r.published_at
    FROM global.transparency_reports r LEFT JOIN national.environments e ON e.id = r.environment_id
   WHERE (SELECT s.publishing_enabled FROM global.transparency_settings s WHERE s.id = 1)
   ORDER BY r.period_end DESC, e.name NULLS FIRST
$$;

-- ---------------------------------------------------------------- policy documents
CREATE OR REPLACE FUNCTION global.write_policy_document(p_kind text, p_language text, p_environment uuid, p_legal_text text, p_summary text,
  p_effective date) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE v integer; id_ uuid;
BEGIN
  IF global.staff_role() IS DISTINCT FROM 'platform_super_admin' THEN
    RAISE EXCEPTION 'a THYRON super administrator writes a policy version' USING ERRCODE = 'insufficient_privilege', HINT = 'global.not_permitted';
  END IF;
  SELECT COALESCE(max(d.version), 0) + 1 INTO v FROM global.policy_documents d
   WHERE d.policy_kind = p_kind AND d.language = p_language AND d.environment_id IS NOT DISTINCT FROM p_environment;
  INSERT INTO global.policy_documents (policy_kind, language, environment_id, version, legal_text, summary, legal_text_sha256, effective_from, written_by)
  VALUES (p_kind, p_language, p_environment, v, p_legal_text, p_summary, encode(sha256(convert_to(p_legal_text, 'UTF8')), 'hex'), p_effective,
          NULLIF(current_setting('app.actor_id', true), '')::uuid)
  RETURNING id INTO id_;
  RETURN id_;
END
$$;

CREATE OR REPLACE FUNCTION global.approve_policy_document(p_id uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE d global.policy_documents; op uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid;
BEGIN
  IF global.staff_role() IS DISTINCT FROM 'platform_super_admin' THEN
    RAISE EXCEPTION 'a THYRON super administrator approves a policy version' USING ERRCODE = 'insufficient_privilege', HINT = 'global.not_permitted';
  END IF;
  SELECT * INTO d FROM global.policy_documents x WHERE x.id = p_id FOR UPDATE;
  IF d.id IS NULL THEN RAISE EXCEPTION 'no such version' USING ERRCODE = 'no_data_found', HINT = 'request.not_found'; END IF;
  IF d.written_by = op THEN
    RAISE EXCEPTION 'the writer does not approve their own version' USING ERRCODE = 'insufficient_privilege', HINT = 'global.two_person_rule';
  END IF;
  IF d.approved_by IS NOT NULL THEN RAISE EXCEPTION 'already approved' USING ERRCODE = 'check_violation', HINT = 'policy.immutable'; END IF;
  UPDATE global.policy_documents x SET approved_by = op, approved_at = now() WHERE x.id = p_id;
END
$$;

CREATE OR REPLACE FUNCTION global.list_policy_documents()
RETURNS TABLE (id uuid, policy_kind text, language text, environment_id uuid, version integer, summary text, legal_text_sha256 text, effective_from date,
               written_by uuid, written_at timestamptz, approved_by uuid, approved_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF global.staff_role() IS NULL THEN
    RAISE EXCEPTION 'THYRON staff only' USING ERRCODE = 'insufficient_privilege', HINT = 'global.not_permitted';
  END IF;
  RETURN QUERY SELECT d.id, d.policy_kind, d.language, d.environment_id, d.version, d.summary, d.legal_text_sha256::text, d.effective_from, d.written_by,
                      d.written_at, d.approved_by, d.approved_at
                 FROM global.policy_documents d ORDER BY d.policy_kind, d.language, d.environment_id NULLS FIRST, d.version DESC LIMIT 1000;
END
$$;

-- The versions in force for a tenant: per kind and language, the latest
-- approved version already effective, its country's own where it has one.
CREATE OR REPLACE FUNCTION global.policies_in_force(p_tenant uuid)
RETURNS TABLE (id uuid, policy_kind text, language text, version integer, legal_text text, summary text, legal_text_sha256 text, effective_from date,
               approved_at timestamptz, country_specific boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE env uuid;
BEGIN
  PERFORM set_config('thyron.switch_lookup', 'on', true);
  SELECT t.national_environment_id INTO env FROM organisation.tenants t WHERE t.id = p_tenant;
  PERFORM set_config('thyron.switch_lookup', '', true);
  RETURN QUERY
    SELECT DISTINCT ON (d.policy_kind, d.language) d.id, d.policy_kind, d.language, d.version, d.legal_text, d.summary, d.legal_text_sha256::text,
           d.effective_from, d.approved_at, d.environment_id IS NOT NULL
      FROM global.policy_documents d
     WHERE d.approved_by IS NOT NULL AND d.effective_from <= current_date AND (d.environment_id IS NULL OR d.environment_id = env)
     ORDER BY d.policy_kind, d.language, (d.environment_id IS NOT NULL) DESC, d.version DESC;
END
$$;

REVOKE ALL ON FUNCTION global.record_transparency_request(uuid, date, text, text, boolean, text), global.record_transparency_outcome(uuid, text, text, boolean),
  global.decide_transparency_publication(uuid, boolean, text), global.set_transparency_publishing(boolean, text, text),
  global.transparency_figures(date, date, uuid), global.publish_transparency_report(date, date, uuid), global.list_transparency_requests(),
  global.transparency_state(), global.published_transparency_reports(), global.write_policy_document(text, text, uuid, text, text, date),
  global.approve_policy_document(uuid), global.list_policy_documents(), global.policies_in_force(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION global.staff_role() TO thyron_platform_admin;
GRANT EXECUTE ON FUNCTION global.record_transparency_request(uuid, date, text, text, boolean, text), global.record_transparency_outcome(uuid, text, text, boolean),
  global.decide_transparency_publication(uuid, boolean, text), global.set_transparency_publishing(boolean, text, text),
  global.transparency_figures(date, date, uuid), global.publish_transparency_report(date, date, uuid), global.list_transparency_requests(),
  global.transparency_state(), global.published_transparency_reports(), global.write_policy_document(text, text, uuid, text, text, date),
  global.approve_policy_document(uuid), global.list_policy_documents() TO thyron_platform_admin;
GRANT EXECUTE ON FUNCTION global.published_transparency_reports(), global.transparency_state(), global.policies_in_force(uuid) TO thyron_app;

RESET ROLE;
