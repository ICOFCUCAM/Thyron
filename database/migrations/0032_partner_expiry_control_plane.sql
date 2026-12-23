-- THYRON database migration 0032: the partner-expiry check on the global
-- control plane (milestone M16; ADR-0040 "not built yet"; specification 10
-- §4 and §6.4, 23 §3.2; docs/partners/PROGRAMME.md).
--
-- Until now the scheduled check ran with the workers' login (thyron_worker),
-- which a control plane must never hold (infrastructure rule K16: it runs no
-- tenant work). The global registry lives on the control plane, so the check
-- moves there, with a login of its own that can do nothing else:
--
--   * thyron_partner_expiry: a group role with no table privileges. It may
--     run global.run_partner_expiry_check, read the programme's health
--     counts (global.partner_programme_health) and write the platform audit
--     record of a run. A control-plane login is a member of it alone.
--   * global.run_partner_expiry_check(notice days, region, spacing): the
--     scheduled check. It runs once across every control-plane region: only
--     on the database writer (a replica answers 'replica'), only one run at
--     a time (a transaction-level advisory lock; a concurrent caller answers
--     'busy') and at most once per spacing (a run recorded more recently
--     answers 'recent'). Each run is recorded in global.partner_expiry_runs
--     with the region that made it. The check itself stays idempotent: a
--     certification is announced once and expired once, whoever runs it.
--   * global.expire_partner_certifications: unchanged for a THYRON super
--     administrator (on demand, through the staff API). The workers' login
--     loses it: no data plane runs the check any more.
--   * global.partner_programme_health(notice days): counts for the partner
--     alerts THY-MON-26 (certifications expiring within the notice period)
--     and THY-MON-27 (live support arrangements with a cover gap). Counts
--     only, for the control plane's login; it reads on a replica as well.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'thyron_partner_expiry') THEN
    CREATE ROLE thyron_partner_expiry NOLOGIN;   -- the control plane's scheduled partner-expiry check
  END IF;
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO thyron_partner_expiry', current_database());
END
$$;
SET ROLE thyron_owner;

GRANT USAGE ON SCHEMA global, compliance TO thyron_partner_expiry;

-- ---------------------------------------------------------------- the run log
CREATE TABLE global.partner_expiry_runs (
    id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    ran_at        timestamptz NOT NULL DEFAULT now(),
    region        text CHECK (region ~ '^[a-z0-9][a-z0-9-]{1,40}$'),
    notice_days   integer NOT NULL CHECK (notice_days BETWEEN 1 AND 365),
    expired       integer NOT NULL CHECK (expired >= 0),
    expiring      integer NOT NULL CHECK (expiring >= 0),
    lapsed_live   integer NOT NULL CHECK (lapsed_live >= 0)
);
CREATE INDEX partner_expiry_runs_ran_at ON global.partner_expiry_runs (ran_at DESC);
COMMENT ON TABLE global.partner_expiry_runs IS 'Each scheduled partner-expiry check that ran (migration 0032): when, from which control-plane region, and what it changed. Append-only.';
CREATE TRIGGER partner_expiry_runs_append_only BEFORE UPDATE OR DELETE ON global.partner_expiry_runs
  FOR EACH ROW EXECUTE FUNCTION security.forbid_change();
ALTER TABLE global.partner_expiry_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE global.partner_expiry_runs FORCE ROW LEVEL SECURITY;
REVOKE ALL ON global.partner_expiry_runs FROM PUBLIC, thyron_app, thyron_worker, thyron_auditor;
CREATE POLICY owner_all ON global.partner_expiry_runs FOR ALL TO thyron_owner USING (true) WITH CHECK (true);
CREATE POLICY staff_read ON global.partner_expiry_runs FOR SELECT TO thyron_platform_admin USING (true);
GRANT SELECT ON global.partner_expiry_runs TO thyron_platform_admin;

-- ---------------------------------------------------------------- the check itself (internal)
-- The body of migration 0030's check, unchanged, without its caller test:
-- run only through the two entry points below.
CREATE OR REPLACE FUNCTION global.partner_expiry_apply(p_notice_days integer)
RETURNS TABLE (certification_id uuid, partner_id uuid, engineer_id uuid, scope text, expires_on date, outcome text, live_arrangements integer)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
DECLARE c record; n integer; was_reason text := current_setting('app.change_reason', true);
BEGIN
  IF p_notice_days IS NULL OR p_notice_days NOT BETWEEN 1 AND 365 THEN
    RAISE EXCEPTION 'the notice period is 1 to 365 days' USING ERRCODE = 'check_violation', HINT = 'partner.notice_invalid';
  END IF;
  PERFORM set_config('app.change_reason', '', true);
  FOR c IN SELECT x.id, x.partner_id, x.engineer_id, x.scope, x.expires_on, x.status, x.expiry_notified_at
             FROM global.partner_certifications x
            WHERE x.status IN ('active', 'suspended')
              AND (x.expires_on < current_date OR (x.expiry_notified_at IS NULL AND x.expires_on < current_date + p_notice_days))
            ORDER BY x.expires_on, x.id FOR UPDATE LOOP
    SELECT count(*) INTO n FROM commercial.partner_support_arrangements a
     WHERE a.partner_id = c.partner_id AND a.status IN ('active', 'suspended') AND c.scope = ANY (a.scopes);
    IF c.expires_on < current_date THEN
      UPDATE global.partner_certifications SET status = 'expired' WHERE id = c.id;
      outcome := 'expired';
    ELSE
      UPDATE global.partner_certifications SET expiry_notified_at = now() WHERE id = c.id;
      outcome := 'expiring';
    END IF;
    INSERT INTO events.outbox (tenant_id, event_type, aggregate_type, aggregate_id, actor_type, actor_id, payload)
    VALUES (NULL, 'partner.certification.' || outcome, 'partner_certification', c.id, 'system', 'partner-expiry-check',
            jsonb_build_object('certification_id', c.id, 'partner_id', c.partner_id, 'engineer_id', c.engineer_id, 'scope', c.scope,
                               'expires_on', c.expires_on, 'days_remaining', c.expires_on - current_date, 'live_arrangements', n));
    certification_id := c.id; partner_id := c.partner_id; engineer_id := c.engineer_id; scope := c.scope; expires_on := c.expires_on; live_arrangements := n;
    RETURN NEXT;
  END LOOP;
  PERFORM set_config('app.change_reason', COALESCE(was_reason, ''), true);
END
$$;
REVOKE ALL ON FUNCTION global.partner_expiry_apply(integer) FROM PUBLIC;

-- ---------------------------------------------------------------- on demand: a super administrator
CREATE OR REPLACE FUNCTION global.expire_partner_certifications(p_notice_days integer)
RETURNS TABLE (certification_id uuid, partner_id uuid, engineer_id uuid, scope text, expires_on date, outcome text, live_arrangements integer)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NULLIF(current_setting('app.actor_id', true), '') IS NULL
     OR NOT (pg_has_role(session_user, 'thyron_platform_admin', 'MEMBER') AND global.actor_is_operator('platform_super_admin')) THEN
    RAISE EXCEPTION 'the expiry check is run on schedule by the control plane, or now by a THYRON super administrator'
      USING ERRCODE = 'insufficient_privilege', HINT = 'partner.not_permitted';
  END IF;
  RETURN QUERY SELECT * FROM global.partner_expiry_apply(p_notice_days);
END
$$;
REVOKE ALL ON FUNCTION global.expire_partner_certifications(integer) FROM PUBLIC, thyron_worker;
GRANT EXECUTE ON FUNCTION global.expire_partner_certifications(integer) TO thyron_platform_admin;

-- ---------------------------------------------------------------- on schedule: the control plane
CREATE OR REPLACE FUNCTION security.partner_expiry_session() RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT COALESCE(current_setting('app.tenant_id', true), '') = '' AND COALESCE(current_setting('app.actor_id', true), '') = ''
     AND pg_has_role(session_user, 'thyron_partner_expiry', 'MEMBER')
$$;
REVOKE ALL ON FUNCTION security.partner_expiry_session() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION security.partner_expiry_session() TO thyron_owner;

CREATE OR REPLACE FUNCTION global.run_partner_expiry_check(p_notice_days integer, p_region text, p_min_spacing_seconds integer)
RETURNS TABLE (run_status text, run_id bigint, results jsonb)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE last_id bigint; r jsonb; new_id bigint;
BEGIN
  IF NOT security.partner_expiry_session() THEN
    RAISE EXCEPTION 'the scheduled expiry check runs with the control plane''s partner-expiry login, outside any tenant or staff context'
      USING ERRCODE = 'insufficient_privilege', HINT = 'partner.not_permitted';
  END IF;
  IF p_notice_days IS NULL OR p_notice_days NOT BETWEEN 1 AND 365 THEN
    RAISE EXCEPTION 'the notice period is 1 to 365 days' USING ERRCODE = 'check_violation', HINT = 'partner.notice_invalid';
  END IF;
  IF p_region IS NOT NULL AND p_region !~ '^[a-z0-9][a-z0-9-]{1,40}$' THEN
    RAISE EXCEPTION 'the region is a region code' USING ERRCODE = 'check_violation', HINT = 'partner.region_invalid';
  END IF;
  IF p_min_spacing_seconds IS NULL OR p_min_spacing_seconds NOT BETWEEN 0 AND 86400 THEN
    RAISE EXCEPTION 'the spacing between runs is 0 to 86400 seconds' USING ERRCODE = 'check_violation', HINT = 'partner.spacing_invalid';
  END IF;
  -- Only the writer runs it: a replica in another region answers and changes nothing.
  IF pg_is_in_recovery() THEN
    RETURN QUERY SELECT 'replica'::text, NULL::bigint, '[]'::jsonb; RETURN;
  END IF;
  -- One run at a time across every region (held to the end of the transaction).
  IF NOT pg_try_advisory_xact_lock(hashtextextended('thyron.partner_expiry_check', 0)) THEN
    RETURN QUERY SELECT 'busy'::text, NULL::bigint, '[]'::jsonb; RETURN;
  END IF;
  -- Read after the lock: this statement sees a run committed by the lock's last holder.
  SELECT x.id INTO last_id FROM global.partner_expiry_runs x
   WHERE x.ran_at > clock_timestamp() - make_interval(secs => p_min_spacing_seconds) ORDER BY x.ran_at DESC LIMIT 1;
  IF last_id IS NOT NULL THEN
    RETURN QUERY SELECT 'recent'::text, last_id, '[]'::jsonb; RETURN;
  END IF;
  SELECT COALESCE(jsonb_agg(to_jsonb(a) ORDER BY a.expires_on, a.certification_id), '[]'::jsonb) INTO r
    FROM global.partner_expiry_apply(p_notice_days) a;
  INSERT INTO global.partner_expiry_runs (ran_at, region, notice_days, expired, expiring, lapsed_live)
  VALUES (clock_timestamp(), p_region, p_notice_days,
          (SELECT count(*) FROM jsonb_array_elements(r) e WHERE e ->> 'outcome' = 'expired'),
          (SELECT count(*) FROM jsonb_array_elements(r) e WHERE e ->> 'outcome' = 'expiring'),
          (SELECT count(*) FROM jsonb_array_elements(r) e WHERE e ->> 'outcome' = 'expired' AND (e ->> 'live_arrangements')::integer > 0))
  RETURNING id INTO new_id;
  RETURN QUERY SELECT 'ran'::text, new_id, r;
END
$$;
REVOKE ALL ON FUNCTION global.run_partner_expiry_check(integer, text, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION global.run_partner_expiry_check(integer, text, integer) TO thyron_partner_expiry;

-- ---------------------------------------------------------------- the partner alerts' counts
CREATE OR REPLACE FUNCTION global.partner_programme_health(p_notice_days integer)
RETURNS TABLE (certifications_expiring bigint, certifications_overdue bigint, arrangements_with_gaps bigint, last_run_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NOT security.partner_expiry_session() THEN
    RAISE EXCEPTION 'the partner programme''s health is read by the control plane' USING ERRCODE = 'insufficient_privilege', HINT = 'partner.not_permitted';
  END IF;
  IF p_notice_days IS NULL OR p_notice_days NOT BETWEEN 1 AND 365 THEN
    RAISE EXCEPTION 'the notice period is 1 to 365 days' USING ERRCODE = 'check_violation', HINT = 'partner.notice_invalid';
  END IF;
  RETURN QUERY SELECT
    (SELECT count(*) FROM global.partner_certifications c
      WHERE c.status IN ('active', 'suspended') AND c.expires_on >= current_date AND c.expires_on < current_date + p_notice_days),
    -- Past their date but not yet marked expired: the scheduled check has not run.
    (SELECT count(*) FROM global.partner_certifications c WHERE c.status IN ('active', 'suspended') AND c.expires_on < current_date),
    (SELECT count(*) FROM commercial.partner_support_arrangements a
      WHERE a.status IN ('active', 'suspended') AND cardinality(global.support_arrangement_gaps(a.id)) > 0),
    (SELECT max(x.ran_at) FROM global.partner_expiry_runs x);
END
$$;
REVOKE ALL ON FUNCTION global.partner_programme_health(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION global.partner_programme_health(integer) TO thyron_partner_expiry;

-- ---------------------------------------------------------------- the run's platform audit record
GRANT INSERT ON compliance.audit_events TO thyron_partner_expiry;
CREATE POLICY audit_partner_expiry_insert ON compliance.audit_events FOR INSERT TO thyron_partner_expiry
  WITH CHECK (tenant_id IS NULL AND actor_type = 'service' AND action = 'global.partner.expiry_checked');

RESET ROLE;
