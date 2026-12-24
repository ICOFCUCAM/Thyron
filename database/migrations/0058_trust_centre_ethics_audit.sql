-- THYRON database migration 0058: ethics review of sensitive use cases and
-- the customer-verifiable audit chain (milestone M22 workstream A, D-45;
-- premium upgrade review items 212 and 214).
--
--   * Ethics review (review 214): before a customer can switch on one of the
--     sensitive capabilities of M21 it needs an approved ethics review of
--     that use case: a purpose, the safeguards, named reviewers, each one's
--     decision with any conditions, and a period. The review is an EXTRA
--     gate: each capability keeps its own switch and its country gate
--     (legal pack, national switch) exactly as before, and the review never
--     replaces them. Gated, each at its existing switch:
--       - coordinated_activity:  intelligence.feature_settings, switching
--                                `coordinated_activity` on (0043);
--       - guest_access:          organisation.external_access_settings,
--                                switching guest access on (0054);
--       - forensic_web_capture:  intelligence.web_captures, each capture
--                                request (the capability has no tenant switch
--                                of its own; 0046);
--       - individual_watchlists: intelligence.watchlist_entries, adding a
--                                private individual (0043).
--     Who sits on the review is an open owner decision (D-45), so the
--     reviewer roles and the number of reviewers come from the national
--     environment's configuration under "ethics_review"
--     ({"reviewer_roles": [...], "min_reviewers": n}); unconfigured, the
--     reviewers are compliance officers and tenant owners, at least two.
--     The requester (a tenant owner) is never a reviewer. Every named
--     reviewer approves, or one rejection rejects. An approval can be
--     withdrawn; it then admits no new switch-on or use.
--   * Audit chain export (review 212): compliance.export_audit_segment
--     returns a range of the tenant's own chain with every field exactly as
--     compliance.audit_row_hash (0007) hashes it, and the chain's head, so a
--     customer can re-compute and check the chain offline with the published
--     verifier (tools/audit-chain-verifier). Only holders of `audit.read`.
SET ROLE thyron_owner;

-- ======================================================================
-- 1. Ethics reviews
-- ======================================================================
CREATE TABLE compliance.ethics_reviews (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES organisation.tenants(id),
    use_case        text NOT NULL CHECK (use_case IN ('coordinated_activity', 'forensic_web_capture', 'individual_watchlists', 'guest_access')),
    purpose         text NOT NULL CHECK (length(btrim(purpose)) BETWEEN 20 AND 4000),
    safeguards      text NOT NULL CHECK (length(btrim(safeguards)) BETWEEN 20 AND 4000),
    reviewers       uuid[] NOT NULL CHECK (cardinality(reviewers) BETWEEN 1 AND 7 AND array_position(reviewers, NULL) IS NULL),
    requested_by    uuid NOT NULL REFERENCES identity.users(id),
    requested_at    timestamptz NOT NULL DEFAULT now(),
    valid_until     date,
    status          text NOT NULL DEFAULT 'in_review' CHECK (status IN ('in_review', 'approved', 'rejected', 'withdrawn')),
    conditions      text CHECK (conditions IS NULL OR length(conditions) <= 8000),
    decided_at      timestamptz,
    withdrawn_by    uuid REFERENCES identity.users(id),
    withdrawn_at    timestamptz,
    withdraw_reason text CHECK (withdraw_reason IS NULL OR length(btrim(withdraw_reason)) BETWEEN 5 AND 2000),
    UNIQUE (id, tenant_id),
    CONSTRAINT ethics_reviews_decided CHECK ((status IN ('approved', 'rejected')) = (decided_at IS NOT NULL) OR status = 'withdrawn'),
    CONSTRAINT ethics_reviews_withdrawn CHECK ((status = 'withdrawn') = (withdrawn_at IS NOT NULL))
);
CREATE INDEX ethics_reviews_tenant ON compliance.ethics_reviews (tenant_id, use_case, requested_at DESC);

CREATE TABLE compliance.ethics_review_votes (
    id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    tenant_id   uuid NOT NULL,
    review_id   uuid NOT NULL,
    reviewer_id uuid NOT NULL REFERENCES identity.users(id),
    vote        text NOT NULL CHECK (vote IN ('approve', 'reject')),
    comment     text NOT NULL CHECK (length(btrim(comment)) BETWEEN 5 AND 2000),
    conditions  text CHECK (conditions IS NULL OR length(btrim(conditions)) BETWEEN 5 AND 2000),
    voted_at    timestamptz NOT NULL DEFAULT now(),
    UNIQUE (review_id, reviewer_id),
    FOREIGN KEY (review_id, tenant_id) REFERENCES compliance.ethics_reviews(id, tenant_id)
);
CREATE TRIGGER ethics_review_votes_append_only BEFORE UPDATE OR DELETE ON compliance.ethics_review_votes
  FOR EACH ROW EXECUTE FUNCTION security.forbid_change();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['ethics_reviews', 'ethics_review_votes'] LOOP
    EXECUTE format('ALTER TABLE compliance.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE compliance.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON compliance.%I FROM PUBLIC, thyron_app, thyron_worker', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON compliance.%I FOR ALL TO thyron_app, thyron_worker, thyron_owner
                      USING (tenant_id = security.current_tenant_id()) WITH CHECK (tenant_id = security.current_tenant_id())', t);
    EXECUTE format('GRANT SELECT ON compliance.%I TO thyron_app, thyron_worker', t);
  END LOOP;
END $$;

-- The review's settings for a tenant: from its national environment's
-- configuration ("ethics_review"), else compliance officers and tenant
-- owners, at least two. Invalid configuration counts as none.
CREATE OR REPLACE FUNCTION compliance.ethics_review_settings(p_tenant uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE c jsonb; roles text[]; n integer;
BEGIN
  PERFORM set_config('thyron.switch_lookup', 'on', true);
  SELECT e.configuration -> 'ethics_review' INTO c FROM organisation.tenants t JOIN national.environments e ON e.id = t.national_environment_id WHERE t.id = p_tenant;
  PERFORM set_config('thyron.switch_lookup', '', true);
  IF jsonb_typeof(c -> 'reviewer_roles') = 'array' AND jsonb_array_length(c -> 'reviewer_roles') BETWEEN 1 AND 10 THEN
    SELECT array_agg(r.code ORDER BY r.code) INTO roles FROM identity.roles r
     WHERE r.code IN (SELECT jsonb_array_elements_text(c -> 'reviewer_roles')) AND r.code <> 'external_counsel';
  END IF;
  IF jsonb_typeof(c -> 'min_reviewers') = 'number' AND (c ->> 'min_reviewers') ~ '^[1-7]$' THEN n := (c ->> 'min_reviewers')::integer; END IF;
  RETURN jsonb_build_object('reviewer_roles', to_jsonb(COALESCE(roles, ARRAY['compliance_officer', 'tenant_owner'])), 'min_reviewers', COALESCE(n, 2),
                            'configured', roles IS NOT NULL OR n IS NOT NULL);
END
$$;
REVOKE ALL ON FUNCTION compliance.ethics_review_settings(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION compliance.ethics_review_settings(uuid) TO thyron_app, thyron_worker;

-- True when a person holds one of the tenant's reviewer roles (anywhere in the tenant).
CREATE OR REPLACE FUNCTION compliance.is_ethics_reviewer(p_tenant uuid, p_user uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM identity.memberships m
                  WHERE m.tenant_id = p_tenant AND m.user_id = p_user AND m.status = 'active' AND (m.expires_at IS NULL OR m.expires_at > now())
                    AND m.role_code IN (SELECT jsonb_array_elements_text(compliance.ethics_review_settings(p_tenant) -> 'reviewer_roles')))
$$;
REVOKE ALL ON FUNCTION compliance.is_ethics_reviewer(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION compliance.is_ethics_reviewer(uuid, uuid) TO thyron_app;

-- The gate: an approved, unexpired, unwithdrawn review of the use case.
CREATE OR REPLACE FUNCTION compliance.ethics_review_approved(p_tenant uuid, p_use_case text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM compliance.ethics_reviews r
                  WHERE r.tenant_id = p_tenant AND r.use_case = p_use_case AND r.status = 'approved'
                    AND (r.valid_until IS NULL OR r.valid_until >= current_date))
$$;
-- The policy above admits the owner only inside the tenant's context; the gate reads across that.
CREATE POLICY ethics_gate_read ON compliance.ethics_reviews FOR SELECT TO thyron_owner USING (current_setting('thyron.ethics_gate', true) = 'on');
CREATE OR REPLACE FUNCTION compliance.require_ethics_review(p_tenant uuid, p_use_case text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE ok boolean;
BEGIN
  PERFORM set_config('thyron.ethics_gate', 'on', true);
  ok := compliance.ethics_review_approved(p_tenant, p_use_case);
  PERFORM set_config('thyron.ethics_gate', '', true);
  IF NOT ok THEN
    RAISE EXCEPTION 'this use case needs an approved ethics review first (%)', p_use_case
      USING ERRCODE = 'insufficient_privilege', HINT = 'ethics.review_required';
  END IF;
END
$$;
REVOKE ALL ON FUNCTION compliance.ethics_review_approved(uuid, text), compliance.require_ethics_review(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION compliance.ethics_review_approved(uuid, text) TO thyron_app, thyron_worker, thyron_owner;
GRANT EXECUTE ON FUNCTION compliance.require_ethics_review(uuid, text) TO thyron_app, thyron_worker, thyron_owner;

-- A tenant owner asks for a review of one use case, naming its reviewers.
CREATE OR REPLACE FUNCTION compliance.request_ethics_review(p_use_case text, p_purpose text, p_safeguards text, p_reviewers uuid[], p_valid_until date)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE tn uuid := security.current_tenant_id(); actor uuid := security.current_actor_id(); s jsonb; rv uuid[]; id_ uuid;
BEGIN
  IF tn IS NULL OR actor IS NULL OR NOT identity.actor_is_tenant_owner(tn) THEN
    RAISE EXCEPTION 'a tenant owner asks for an ethics review' USING ERRCODE = 'insufficient_privilege', HINT = 'ethics.not_permitted';
  END IF;
  IF p_use_case NOT IN ('coordinated_activity', 'forensic_web_capture', 'individual_watchlists', 'guest_access') THEN
    RAISE EXCEPTION 'unknown use case' USING ERRCODE = 'check_violation', HINT = 'ethics.review_invalid';
  END IF;
  IF p_valid_until IS NOT NULL AND (p_valid_until <= current_date OR p_valid_until > current_date + 1096) THEN
    RAISE EXCEPTION 'a review is valid for at most three years from today' USING ERRCODE = 'check_violation', HINT = 'ethics.review_invalid';
  END IF;
  SELECT array_agg(DISTINCT x) INTO rv FROM unnest(p_reviewers) x WHERE x IS NOT NULL;
  s := compliance.ethics_review_settings(tn);
  IF rv IS NULL OR cardinality(rv) < (s ->> 'min_reviewers')::integer OR cardinality(rv) > 7 THEN
    RAISE EXCEPTION 'name at least % reviewers (at most 7)', s ->> 'min_reviewers' USING ERRCODE = 'check_violation', HINT = 'ethics.reviewers_invalid';
  END IF;
  IF actor = ANY (rv) THEN
    RAISE EXCEPTION 'the requester is never one of the reviewers' USING ERRCODE = 'check_violation', HINT = 'ethics.reviewers_invalid';
  END IF;
  IF EXISTS (SELECT 1 FROM unnest(rv) x WHERE NOT compliance.is_ethics_reviewer(tn, x)) THEN
    RAISE EXCEPTION 'every reviewer holds a reviewer role of this customer (%)', s -> 'reviewer_roles' USING ERRCODE = 'check_violation',
      HINT = 'ethics.reviewers_invalid';
  END IF;
  IF EXISTS (SELECT 1 FROM compliance.ethics_reviews r WHERE r.tenant_id = tn AND r.use_case = p_use_case AND r.status = 'in_review') THEN
    RAISE EXCEPTION 'a review of this use case is already open' USING ERRCODE = 'check_violation', HINT = 'ethics.review_open';
  END IF;
  INSERT INTO compliance.ethics_reviews (tenant_id, use_case, purpose, safeguards, reviewers, requested_by, valid_until)
  VALUES (tn, p_use_case, btrim(p_purpose), btrim(p_safeguards), rv, actor, p_valid_until) RETURNING id INTO id_;
  RETURN id_;
END
$$;

-- A named reviewer decides. All approve: approved, with every condition; one rejects: rejected.
CREATE OR REPLACE FUNCTION compliance.decide_ethics_review(p_review uuid, p_vote text, p_comment text, p_conditions text) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE tn uuid := security.current_tenant_id(); actor uuid := security.current_actor_id(); r compliance.ethics_reviews; approvals integer;
BEGIN
  SELECT * INTO r FROM compliance.ethics_reviews x WHERE x.id = p_review AND x.tenant_id = tn FOR UPDATE;
  IF r.id IS NULL THEN RAISE EXCEPTION 'no such review' USING ERRCODE = 'no_data_found', HINT = 'request.not_found'; END IF;
  IF actor IS NULL OR NOT actor = ANY (r.reviewers) OR NOT compliance.is_ethics_reviewer(tn, actor) THEN
    RAISE EXCEPTION 'only a named reviewer decides' USING ERRCODE = 'insufficient_privilege', HINT = 'ethics.not_reviewer';
  END IF;
  IF r.status <> 'in_review' THEN RAISE EXCEPTION 'the review is already decided' USING ERRCODE = 'check_violation', HINT = 'ethics.review_closed'; END IF;
  IF p_vote NOT IN ('approve', 'reject') THEN RAISE EXCEPTION 'approve or reject' USING ERRCODE = 'check_violation', HINT = 'ethics.review_invalid'; END IF;
  IF EXISTS (SELECT 1 FROM compliance.ethics_review_votes v WHERE v.review_id = r.id AND v.reviewer_id = actor) THEN
    RAISE EXCEPTION 'each reviewer decides once' USING ERRCODE = 'check_violation', HINT = 'ethics.already_decided';
  END IF;
  INSERT INTO compliance.ethics_review_votes (tenant_id, review_id, reviewer_id, vote, comment, conditions)
  VALUES (tn, r.id, actor, p_vote, btrim(p_comment), NULLIF(btrim(p_conditions), ''));
  IF p_vote = 'reject' THEN
    UPDATE compliance.ethics_reviews x SET status = 'rejected', decided_at = now() WHERE x.id = r.id;
    RETURN 'rejected';
  END IF;
  SELECT count(*) INTO approvals FROM compliance.ethics_review_votes v WHERE v.review_id = r.id AND v.vote = 'approve';
  IF approvals = cardinality(r.reviewers) THEN
    UPDATE compliance.ethics_reviews x SET status = 'approved', decided_at = now(),
           conditions = (SELECT string_agg(v.conditions, E'\n' ORDER BY v.id) FROM compliance.ethics_review_votes v WHERE v.review_id = r.id AND v.conditions IS NOT NULL)
     WHERE x.id = r.id;
    RETURN 'approved';
  END IF;
  RETURN 'in_review';
END
$$;

-- A tenant owner or a compliance officer withdraws a review (open or approved).
CREATE OR REPLACE FUNCTION compliance.withdraw_ethics_review(p_review uuid, p_reason text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE tn uuid := security.current_tenant_id(); actor uuid := security.current_actor_id(); r compliance.ethics_reviews;
BEGIN
  SELECT * INTO r FROM compliance.ethics_reviews x WHERE x.id = p_review AND x.tenant_id = tn FOR UPDATE;
  IF r.id IS NULL THEN RAISE EXCEPTION 'no such review' USING ERRCODE = 'no_data_found', HINT = 'request.not_found'; END IF;
  IF actor IS NULL OR NOT identity.actor_holds_role(tn, NULL, ARRAY['tenant_owner', 'compliance_officer']) THEN
    RAISE EXCEPTION 'a tenant owner or a compliance officer withdraws a review' USING ERRCODE = 'insufficient_privilege', HINT = 'ethics.not_permitted';
  END IF;
  IF r.status NOT IN ('in_review', 'approved') THEN RAISE EXCEPTION 'the review is closed' USING ERRCODE = 'check_violation', HINT = 'ethics.review_closed'; END IF;
  IF p_reason IS NULL OR length(btrim(p_reason)) NOT BETWEEN 5 AND 2000 THEN
    RAISE EXCEPTION 'a withdrawal gives its reason' USING ERRCODE = 'check_violation', HINT = 'ethics.reason_required';
  END IF;
  UPDATE compliance.ethics_reviews x SET status = 'withdrawn', withdrawn_by = actor, withdrawn_at = now(), withdraw_reason = btrim(p_reason) WHERE x.id = r.id;
END
$$;
REVOKE ALL ON FUNCTION compliance.request_ethics_review(text, text, text, uuid[], date), compliance.decide_ethics_review(uuid, text, text, text),
  compliance.withdraw_ethics_review(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION compliance.request_ethics_review(text, text, text, uuid[], date), compliance.decide_ethics_review(uuid, text, text, text),
  compliance.withdraw_ethics_review(uuid, text) TO thyron_app;

-- ---------------------------------------------------------------- the gates, at each capability's own switch
-- Named to run after each table's own rules (triggers fire in name order), so
-- a country or role refusal is reported first: the review never replaces it.
CREATE OR REPLACE FUNCTION compliance.ethics_gate() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF TG_TABLE_NAME = 'feature_settings' THEN
    IF NEW.enabled AND NEW.feature = 'coordinated_activity' THEN PERFORM compliance.require_ethics_review(NEW.tenant_id, 'coordinated_activity'); END IF;
  ELSIF TG_TABLE_NAME = 'external_access_settings' THEN
    IF NEW.guest_access_enabled AND (TG_OP = 'INSERT' OR NOT OLD.guest_access_enabled) THEN PERFORM compliance.require_ethics_review(NEW.tenant_id, 'guest_access'); END IF;
  ELSIF TG_TABLE_NAME = 'web_captures' THEN
    PERFORM compliance.require_ethics_review(NEW.tenant_id, 'forensic_web_capture');
  ELSIF TG_TABLE_NAME = 'watchlist_entries' THEN
    IF NEW.entry_type = 'individual' THEN PERFORM compliance.require_ethics_review(NEW.tenant_id, 'individual_watchlists'); END IF;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER zz_ethics_review_gate BEFORE INSERT ON intelligence.feature_settings FOR EACH ROW EXECUTE FUNCTION compliance.ethics_gate();
CREATE TRIGGER zz_ethics_review_gate BEFORE INSERT OR UPDATE OF guest_access_enabled ON organisation.external_access_settings
  FOR EACH ROW EXECUTE FUNCTION compliance.ethics_gate();
CREATE TRIGGER zz_ethics_review_gate BEFORE INSERT ON intelligence.web_captures FOR EACH ROW EXECUTE FUNCTION compliance.ethics_gate();
CREATE TRIGGER zz_ethics_review_gate BEFORE INSERT ON intelligence.watchlist_entries FOR EACH ROW EXECUTE FUNCTION compliance.ethics_gate();

-- ======================================================================
-- 2. The customer-verifiable audit chain
-- ======================================================================
-- Each field as text exactly as compliance.audit_row_hash renders it in
-- concat_ws (the type's output function; NULL stays NULL and is skipped):
-- row_hash = sha256(join('|', non-null fields in this order)).
CREATE OR REPLACE FUNCTION compliance.export_audit_segment(p_from_seq bigint, p_to_seq bigint)
RETURNS TABLE (seq bigint, chain_id text, seq_text text, tenant_id text, workspace_id text, actor_type text, actor_id text, action text, object_type text,
               object_id text, outcome text, reason text, request_id text, ip_address text, details text, occurred_at text, prev_hash text, row_hash text,
               head_seq bigint, head_hash text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
DECLARE t uuid := security.current_tenant_id(); h record;
BEGIN
  IF t IS NULL OR NOT identity.actor_has_permission(t, security.current_workspace_id(), 'audit.read') THEN
    RAISE EXCEPTION 'only an auditor or a compliance officer exports the audit chain' USING ERRCODE = 'insufficient_privilege', HINT = 'audit.not_permitted';
  END IF;
  IF p_from_seq IS NULL OR p_to_seq IS NULL OR p_from_seq < 1 OR p_to_seq < p_from_seq OR p_to_seq - p_from_seq >= 50000 THEN
    RAISE EXCEPTION 'a segment is 1 to 50000 consecutive sequence numbers from 1' USING ERRCODE = 'check_violation', HINT = 'audit.segment_invalid';
  END IF;
  SELECT ch.last_seq, ch.last_hash INTO h FROM compliance.audit_chain_heads ch WHERE ch.chain_id = t;
  RETURN QUERY
    SELECT e.seq, e.chain_id::text, e.seq::text, e.tenant_id::text, e.workspace_id::text, e.actor_type, e.actor_id::text, e.action, e.object_type,
           e.object_id::text, e.outcome, e.reason, e.request_id, CASE WHEN e.ip_address IS NULL THEN NULL ELSE format('%s', e.ip_address) END, e.details::text,
           to_char(e.occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US'), e.prev_hash::text, e.row_hash::text, h.last_seq, h.last_hash::text
      FROM compliance.audit_events e
     WHERE e.chain_id = t AND e.seq BETWEEN p_from_seq AND p_to_seq
     ORDER BY e.seq;
END
$$;
REVOKE ALL ON FUNCTION compliance.export_audit_segment(bigint, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION compliance.export_audit_segment(bigint, bigint) TO thyron_app;

-- The chain's head alone (for an empty or a future segment).
CREATE OR REPLACE FUNCTION compliance.audit_chain_head(OUT last_seq bigint, OUT last_hash text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE t uuid := security.current_tenant_id();
BEGIN
  IF t IS NULL OR NOT identity.actor_has_permission(t, security.current_workspace_id(), 'audit.read') THEN
    RAISE EXCEPTION 'only an auditor or a compliance officer reads the audit chain' USING ERRCODE = 'insufficient_privilege', HINT = 'audit.not_permitted';
  END IF;
  SELECT ch.last_seq, ch.last_hash INTO last_seq, last_hash FROM compliance.audit_chain_heads ch WHERE ch.chain_id = t;
END
$$;
REVOKE ALL ON FUNCTION compliance.audit_chain_head() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION compliance.audit_chain_head() TO thyron_app;

RESET ROLE;
