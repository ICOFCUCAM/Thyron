-- THYRON database migration 0038: platform operations (milestone M18,
-- workstream G; specifications 05 §4, 08, 09, 20 NFR-RL-05 / NFR-SE-09 /
-- NFR-PR-04, 21 THR-051 / THR-054, 22 §4–§5, 23 §3; risk RSK-027).
--
--   * The outbox relay (05 §4, NFR-RL-04/05, ALR-04). events.outbox gains a
--     sequence (order of writing; occurred_at is the transaction time and is
--     shared by every event of one transaction), the time of the next
--     attempt and the time an event was set aside. events.claim_batch hands
--     the relay the oldest pending event of each aggregate (at most one per
--     aggregate, so events of one aggregate are delivered in order; SKIP
--     LOCKED, so relays share the work). events.record_delivery records the
--     outcome: delivered, retried with exponential back-off, or, after the
--     retry limit, moved to events.dead_letters, so that a poison event never
--     blocks its aggregate's stream. THYRON staff replay or discard a dead
--     letter with a reason; the payload of a customer's event is shown, and
--     a customer's event replayed, only under a just-in-time grant.
--   * Notifications (05 §3.2): notifications.rules maps event types to a
--     kind of notification and a closed vocabulary of recipients, resolved
--     by the database from the event's own records (the job's requester, the
--     workspace's deciders, the incident's responders and so on).
--     notifications.fan_out turns one delivered event into in-app
--     notifications (one per person, never twice; an unread notice of the
--     same kind about the same thing is not repeated) and, where an e-mail
--     adapter is configured and the person chose e-mail, an e-mail delivery
--     to send. Preferences are per person and kind; a mandatory kind (a
--     SEV1 or SEV2 incident) cannot be switched off in the app. The text is
--     never stored: the applications render kind and parameters in the
--     reader's language. THYRON staff have their own notices
--     (global.staff_notifications): dead letters and access requests.
--   * Authorisation expiry warnings (19 §8 rule 4): the worker's scheduled
--     check announces each active legal authorisation 30 and 7 days before
--     it expires, once per threshold.
--   * Just-in-time staff access (NFR-SE-09, THR-054, RSK-027):
--     compliance.staff_access_grants. A THYRON operator asks for access to
--     one customer, for named purposes (support_read, event_replay,
--     tenant_deletion), with a reason and at most 4 hours; another super
--     administrator approves or refuses it; it ends by itself, or earlier
--     when revoked. global.staff_access_active() is what the database checks
--     where staff reach a customer: the support summary, a customer's dead
--     letters, and scheduling the customer's deletion. The customer reads
--     every grant on its tenant.
--   * The tenant-wide publishing kill switch (04, 09 F, 19 §7): set by the
--     tenant owner (organisation.set_publishing_suspension) or by THYRON
--     staff (global.set_tenant_publishing_suspension); the customer cannot
--     lift a suspension staff imposed.
--   * Data subject requests (22 §5 steps 3 and 5): the subject's data is
--     located across identity, content, AI, publishing, intelligence,
--     notifications and the audit trail (counts and ids, never another
--     subject's data), exported as records, and erased by an erasure job
--     that keeps what the law requires (approvals and publication records
--     keep the pseudonymous id, 22 §4). Every step is recorded in
--     compliance.dsr_actions.
--   * Retention for every data class of 22 §4 (NFR-PR-04): compliance.run_retention,
--     run nightly by the worker, applies the tenant's policy or the default
--     period to each class, never to anything under a legal hold, and
--     records each class's outcome (compliance.retention_runs): anonymises
--     people whose memberships ended, reduces AI execution logs to usage
--     metadata, deletes final publishing records and read notifications;
--     the legal-evidential and ledger classes, which 22 §4 deletes only after
--     review, raise a review item for the compliance officer
--     (compliance.retention_reviews). Observations keep their own round
--     (intelligence.run_maintenance, migration 0020).
SET ROLE thyron_owner;

-- ======================================================================
-- 1. The outbox relay
-- ======================================================================
ALTER TABLE events.outbox
  ADD COLUMN seq              bigint GENERATED ALWAYS AS IDENTITY,
  ADD COLUMN next_attempt_at  timestamptz,
  ADD COLUMN dead_lettered_at timestamptz;
CREATE UNIQUE INDEX outbox_seq ON events.outbox (seq);
CREATE INDEX outbox_pending ON events.outbox (seq) WHERE published_at IS NULL AND dead_lettered_at IS NULL;
CREATE INDEX outbox_pending_aggregate ON events.outbox (aggregate_type, aggregate_id, seq) WHERE published_at IS NULL AND dead_lettered_at IS NULL;
GRANT UPDATE (next_attempt_at, dead_lettered_at) ON events.outbox TO thyron_relay;

-- Poison events, set aside after the retry limit (NFR-RL-05). The payload
-- stays in the outbox row; staff see it only under a grant.
CREATE TABLE events.dead_letters (
    id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    event_id          uuid NOT NULL,
    tenant_id         uuid,
    event_type        text NOT NULL,
    aggregate_type    text NOT NULL,
    aggregate_id      uuid NOT NULL,
    attempts          integer NOT NULL CHECK (attempts >= 1),
    last_error        text CHECK (length(last_error) <= 2000),
    dead_at           timestamptz NOT NULL DEFAULT now(),
    status            text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'replayed', 'discarded')),
    resolved_by       uuid REFERENCES global.platform_operators(id),
    resolved_at       timestamptz,
    resolution_reason text CHECK (length(resolution_reason) BETWEEN 5 AND 500),
    CHECK ((status = 'open') = (resolved_at IS NULL)),
    CHECK ((status = 'open') = (resolution_reason IS NULL))
);
CREATE UNIQUE INDEX dead_letters_one_open ON events.dead_letters (event_id) WHERE status = 'open';
CREATE INDEX dead_letters_status ON events.dead_letters (status, dead_at);
ALTER TABLE events.dead_letters ENABLE ROW LEVEL SECURITY;
ALTER TABLE events.dead_letters FORCE ROW LEVEL SECURITY;
CREATE POLICY relay_write ON events.dead_letters FOR ALL TO thyron_relay USING (true) WITH CHECK (status = 'open');
CREATE POLICY staff_read ON events.dead_letters FOR SELECT TO thyron_platform_admin USING (true);
CREATE POLICY resolve ON events.dead_letters FOR ALL TO thyron_owner
  USING (current_setting('thyron.dead_letter', true) = 'on' OR tenant_id = security.current_tenant_id())
  WITH CHECK (current_setting('thyron.dead_letter', true) = 'on' OR tenant_id = security.current_tenant_id());
REVOKE ALL ON events.dead_letters FROM PUBLIC;
GRANT SELECT, INSERT ON events.dead_letters TO thyron_relay;
GRANT SELECT ON events.dead_letters TO thyron_platform_admin;
-- A replay or discard by staff changes the outbox row through the functions below.
CREATE POLICY dead_letter_resolve ON events.outbox FOR ALL TO thyron_owner
  USING (current_setting('thyron.dead_letter', true) = 'on') WITH CHECK (current_setting('thyron.dead_letter', true) = 'on');

-- The oldest pending event of each aggregate whose earlier events are all
-- delivered or set aside, due now; locked for this relay, skipped by others.
CREATE OR REPLACE FUNCTION events.claim_batch(p_limit integer)
RETURNS TABLE (id uuid, seq bigint, tenant_id uuid, workspace_id uuid, event_type text, event_version smallint, aggregate_type text, aggregate_id uuid,
               correlation_id text, actor_type text, actor_id text, payload jsonb, occurred_at timestamptz, attempts integer)
LANGUAGE sql VOLATILE AS $$
  SELECT o.id, o.seq, o.tenant_id, o.workspace_id, o.event_type, o.event_version, o.aggregate_type, o.aggregate_id,
         o.correlation_id, o.actor_type, o.actor_id, o.payload, o.occurred_at, o.attempts
    FROM events.outbox o
   WHERE o.published_at IS NULL AND o.dead_lettered_at IS NULL
     AND (o.next_attempt_at IS NULL OR o.next_attempt_at <= clock_timestamp())
     AND NOT EXISTS (SELECT 1 FROM events.outbox p
                      WHERE p.aggregate_type = o.aggregate_type AND p.aggregate_id = o.aggregate_id
                        AND p.published_at IS NULL AND p.dead_lettered_at IS NULL AND p.seq < o.seq)
   ORDER BY o.seq
   LIMIT LEAST(GREATEST(COALESCE(p_limit, 50), 1), 500)
     FOR UPDATE OF o SKIP LOCKED
$$;
REVOKE ALL ON FUNCTION events.claim_batch(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION events.claim_batch(integer) TO thyron_relay;

-- Staff notices (dead letters, access requests and decisions). Written only
-- by the functions of this migration; each operator reads and marks their own.
CREATE TABLE global.staff_notifications (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    operator_id uuid NOT NULL REFERENCES global.platform_operators(id),
    kind        text NOT NULL CHECK (kind ~ '^[a-z][a-z_]*(\.[a-z_]+)+$'),
    severity    text NOT NULL DEFAULT 'info' CHECK (severity IN ('info', 'warning', 'critical')),
    subject_type text NOT NULL CHECK (subject_type ~ '^[a-z][a-z_]*$'),
    subject_id  uuid NOT NULL,
    params      jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(params) = 'object' AND pg_column_size(params) <= 4096),
    created_at  timestamptz NOT NULL DEFAULT now(),
    read_at     timestamptz
);
CREATE INDEX staff_notifications_inbox ON global.staff_notifications (operator_id, created_at DESC);
CREATE UNIQUE INDEX staff_notifications_unread_once ON global.staff_notifications (operator_id, kind, subject_id) WHERE read_at IS NULL;
ALTER TABLE global.staff_notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE global.staff_notifications FORCE ROW LEVEL SECURITY;
CREATE POLICY own_inbox ON global.staff_notifications FOR ALL TO thyron_platform_admin, thyron_commercial_admin, thyron_national_admin
  USING (operator_id = security.current_actor_id()) WITH CHECK (operator_id = security.current_actor_id());
CREATE POLICY write ON global.staff_notifications FOR INSERT TO thyron_owner WITH CHECK (true);
REVOKE ALL ON global.staff_notifications FROM PUBLIC, thyron_app, thyron_worker;
GRANT SELECT, UPDATE (read_at) ON global.staff_notifications TO thyron_platform_admin, thyron_commercial_admin, thyron_national_admin;

CREATE OR REPLACE FUNCTION global.notify_operators(p_kind text, p_severity text, p_subject_type text, p_subject_id uuid, p_params jsonb,
                                                   p_roles text[], p_except uuid) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE n integer;
BEGIN
  INSERT INTO global.staff_notifications (operator_id, kind, severity, subject_type, subject_id, params)
  SELECT o.id, p_kind, p_severity, p_subject_type, p_subject_id, COALESCE(p_params, '{}')
    FROM global.platform_operators o
   WHERE o.status = 'active' AND o.kind = 'human' AND o.role_code = ANY (p_roles) AND o.id IS DISTINCT FROM p_except
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END
$$;
REVOKE ALL ON FUNCTION global.notify_operators(text, text, text, uuid, jsonb, text[], uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION global.notify_operators(text, text, text, uuid, jsonb, text[], uuid) TO thyron_relay;
GRANT USAGE ON SCHEMA global TO thyron_relay;

-- The outcome of one delivery: 'delivered', 'retry' (with back-off) or
-- 'dead_lettered' once the event has failed p_max_attempts times.
CREATE OR REPLACE FUNCTION events.record_delivery(p_id uuid, p_ok boolean, p_error text, p_max_attempts integer, p_backoff_seconds integer)
RETURNS text
LANGUAGE plpgsql VOLATILE AS $$
DECLARE o record; n integer; wait_s double precision; dl uuid;
BEGIN
  SELECT x.id, x.tenant_id, x.event_type, x.aggregate_type, x.aggregate_id, x.attempts INTO o FROM events.outbox x WHERE x.id = p_id;
  IF o.id IS NULL THEN RAISE EXCEPTION 'no such event' USING ERRCODE = 'no_data_found'; END IF;
  IF p_ok THEN
    UPDATE events.outbox SET published_at = now(), attempts = attempts + 1, last_error = NULL, next_attempt_at = NULL WHERE id = p_id;
    RETURN 'delivered';
  END IF;
  n := o.attempts + 1;
  IF n >= GREATEST(COALESCE(p_max_attempts, 5), 1) THEN
    UPDATE events.outbox SET attempts = n, last_error = left(p_error, 2000), dead_lettered_at = now(), next_attempt_at = NULL WHERE id = p_id;
    INSERT INTO events.dead_letters (event_id, tenant_id, event_type, aggregate_type, aggregate_id, attempts, last_error)
    VALUES (o.id, o.tenant_id, o.event_type, o.aggregate_type, o.aggregate_id, n, left(p_error, 2000))
    ON CONFLICT DO NOTHING RETURNING id INTO dl;
    IF dl IS NOT NULL THEN
      PERFORM global.notify_operators('events.dead_lettered', 'warning', 'dead_letter', dl,
        jsonb_build_object('event_type', o.event_type, 'attempts', n), ARRAY['platform_super_admin', 'platform_operator'], NULL);
    END IF;
    RETURN 'dead_lettered';
  END IF;
  -- Exponential back-off: base × 2^(attempt − 1), at most an hour.
  wait_s := LEAST(GREATEST(COALESCE(p_backoff_seconds, 2), 1)::double precision * power(2, n - 1), 3600);
  UPDATE events.outbox SET attempts = n, last_error = left(p_error, 2000), next_attempt_at = clock_timestamp() + make_interval(secs => wait_s) WHERE id = p_id;
  RETURN 'retry';
END
$$;
REVOKE ALL ON FUNCTION events.record_delivery(uuid, boolean, text, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION events.record_delivery(uuid, boolean, text, integer, integer) TO thyron_relay;

-- What the relay's metrics report (NFR-PF-10, ALR-04, THY-MON-45).
CREATE OR REPLACE FUNCTION events.relay_health()
RETURNS TABLE (pending bigint, retrying bigint, oldest_pending_seconds double precision, dead_letters_open bigint)
LANGUAGE sql STABLE AS $$
  SELECT (SELECT count(*) FROM events.outbox WHERE published_at IS NULL AND dead_lettered_at IS NULL),
         (SELECT count(*) FROM events.outbox WHERE published_at IS NULL AND dead_lettered_at IS NULL AND attempts > 0),
         COALESCE((SELECT extract(epoch FROM clock_timestamp() - min(occurred_at)) FROM events.outbox WHERE published_at IS NULL AND dead_lettered_at IS NULL), 0),
         (SELECT count(*) FROM events.dead_letters WHERE status = 'open')
$$;
REVOKE ALL ON FUNCTION events.relay_health() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION events.relay_health() TO thyron_relay;

-- ======================================================================
-- 2. Just-in-time staff access
-- ======================================================================
CREATE TABLE compliance.staff_access_grants (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id        uuid NOT NULL REFERENCES organisation.tenants(id),
    requested_by     uuid NOT NULL REFERENCES global.platform_operators(id),
    scopes           text[] NOT NULL CHECK (cardinality(scopes) BETWEEN 1 AND 3 AND scopes <@ ARRAY['support_read', 'event_replay', 'tenant_deletion']),
    reason           text NOT NULL CHECK (length(reason) BETWEEN 10 AND 1000),
    duration_minutes integer NOT NULL CHECK (duration_minutes BETWEEN 15 AND 240),
    requested_at     timestamptz NOT NULL DEFAULT now(),
    status           text NOT NULL DEFAULT 'requested' CHECK (status IN ('requested', 'approved', 'refused', 'revoked')),
    decided_by       uuid REFERENCES global.platform_operators(id),
    decided_at       timestamptz,
    decision_reason  text CHECK (length(decision_reason) BETWEEN 5 AND 500),
    starts_at        timestamptz,
    expires_at       timestamptz,
    revoked_by       uuid REFERENCES global.platform_operators(id),
    revoked_at       timestamptz,
    revoke_reason    text CHECK (length(revoke_reason) BETWEEN 5 AND 500),
    -- Two people: the approver is never the requester (NFR-SE-09).
    CHECK (decided_by IS NULL OR decided_by <> requested_by),
    CHECK ((status = 'requested') = (decided_at IS NULL)),
    CHECK ((status IN ('approved', 'revoked')) = (expires_at IS NOT NULL AND starts_at IS NOT NULL)),
    CHECK (expires_at IS NULL OR expires_at <= starts_at + interval '4 hours'),
    CHECK ((status = 'revoked') = (revoked_at IS NOT NULL))
);
CREATE INDEX staff_access_grants_tenant ON compliance.staff_access_grants (tenant_id, requested_at DESC);
CREATE INDEX staff_access_grants_live ON compliance.staff_access_grants (requested_by, tenant_id) WHERE status = 'approved';
ALTER TABLE compliance.staff_access_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE compliance.staff_access_grants FORCE ROW LEVEL SECURITY;
-- The customer sees every grant on its tenant (transparency, 10 §6.4); its export holds them.
CREATE POLICY tenant_read ON compliance.staff_access_grants FOR SELECT TO thyron_app, thyron_worker
  USING (tenant_id = security.current_tenant_id());
CREATE POLICY tenant_isolation ON compliance.staff_access_grants FOR SELECT TO thyron_owner USING (tenant_id = security.current_tenant_id());
CREATE POLICY staff_read ON compliance.staff_access_grants FOR SELECT TO thyron_platform_admin USING (true);
CREATE POLICY grant_functions ON compliance.staff_access_grants FOR ALL TO thyron_owner
  USING (current_setting('thyron.staff_access', true) = 'on') WITH CHECK (current_setting('thyron.staff_access', true) = 'on');
REVOKE ALL ON compliance.staff_access_grants FROM PUBLIC, thyron_app, thyron_worker;
GRANT SELECT ON compliance.staff_access_grants TO thyron_app, thyron_worker, thyron_platform_admin;

-- Does the signed-in operator hold a live grant for this purpose on this customer?
CREATE OR REPLACE FUNCTION global.staff_access_active(p_tenant uuid, p_scope text) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE ok boolean;
BEGIN
  PERFORM set_config('thyron.staff_access', 'on', true);
  SELECT EXISTS (SELECT 1 FROM compliance.staff_access_grants g JOIN global.platform_operators o ON o.id = g.requested_by
                  WHERE g.tenant_id = p_tenant AND g.requested_by = NULLIF(current_setting('app.actor_id', true), '')::uuid
                    AND o.status = 'active' AND g.status = 'approved' AND p_scope = ANY (g.scopes)
                    AND now() >= g.starts_at AND now() < g.expires_at) INTO ok;
  PERFORM set_config('thyron.staff_access', '', true);
  RETURN ok;
END
$$;
REVOKE ALL ON FUNCTION global.staff_access_active(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION global.staff_access_active(uuid, text) TO thyron_platform_admin, thyron_owner;

-- The tenant-scoped announcement of a grant, for the customer's notifications.
CREATE POLICY staff_access_announcements ON events.outbox FOR INSERT TO thyron_owner
  WITH CHECK (current_setting('thyron.staff_access', true) = 'on' AND event_type LIKE 'compliance.staff\_access.%' AND aggregate_type = 'staff_access_grant');

CREATE OR REPLACE FUNCTION global.request_staff_access(p_tenant uuid, p_scopes text[], p_reason text, p_minutes integer) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid; g uuid; n integer;
BEGIN
  IF NOT (global.actor_is_operator('platform_super_admin') OR global.actor_is_operator('platform_operator')) THEN
    RAISE EXCEPTION 'only THYRON platform staff ask for access to a customer' USING ERRCODE = 'insufficient_privilege', HINT = 'global.not_permitted';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM organisation.tenants t WHERE t.id = p_tenant) THEN
    RAISE EXCEPTION 'no such customer' USING ERRCODE = 'no_data_found', HINT = 'global.not_found';
  END IF;
  SELECT count(*) INTO n FROM global.platform_operators o
   WHERE o.status = 'active' AND o.kind = 'human' AND o.role_code = 'platform_super_admin' AND o.id <> actor;
  IF n = 0 THEN
    RAISE EXCEPTION 'no second super administrator can approve this request' USING ERRCODE = 'check_violation', HINT = 'global.access_no_approver';
  END IF;
  PERFORM set_config('thyron.staff_access', 'on', true);
  INSERT INTO compliance.staff_access_grants (tenant_id, requested_by, scopes, reason, duration_minutes)
  VALUES (p_tenant, actor, ARRAY(SELECT DISTINCT unnest(p_scopes) ORDER BY 1), p_reason, p_minutes) RETURNING id INTO g;
  PERFORM set_config('thyron.staff_access', '', true);
  PERFORM global.notify_operators('staff_access.requested', 'warning', 'staff_access_grant', g,
    jsonb_build_object('tenant_id', p_tenant, 'scopes', to_jsonb(p_scopes), 'duration_minutes', p_minutes), ARRAY['platform_super_admin'], actor);
  RETURN g;
END
$$;

CREATE OR REPLACE FUNCTION global.decide_staff_access(p_grant uuid, p_approve boolean, p_reason text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid; g compliance.staff_access_grants;
BEGIN
  IF NOT global.actor_is_operator('platform_super_admin') THEN
    RAISE EXCEPTION 'only a THYRON super administrator decides an access request' USING ERRCODE = 'insufficient_privilege', HINT = 'global.not_permitted';
  END IF;
  PERFORM set_config('thyron.staff_access', 'on', true);
  SELECT * INTO g FROM compliance.staff_access_grants WHERE id = p_grant FOR UPDATE;
  IF g.id IS NULL THEN RAISE EXCEPTION 'no such access request' USING ERRCODE = 'no_data_found', HINT = 'global.not_found'; END IF;
  IF g.requested_by = actor THEN
    RAISE EXCEPTION 'an access request is decided by a second person, never its requester' USING ERRCODE = 'insufficient_privilege', HINT = 'global.two_person_rule';
  END IF;
  IF g.status <> 'requested' OR g.requested_at < now() - interval '24 hours' THEN
    RAISE EXCEPTION 'the request is no longer open (decided, or older than 24 hours)' USING ERRCODE = 'check_violation', HINT = 'global.access_not_open';
  END IF;
  IF p_reason IS NULL OR length(p_reason) NOT BETWEEN 5 AND 500 THEN
    RAISE EXCEPTION 'a decision gives a reason of 5 to 500 characters' USING ERRCODE = 'check_violation', HINT = 'global.reason_required';
  END IF;
  UPDATE compliance.staff_access_grants
     SET status = CASE WHEN p_approve THEN 'approved' ELSE 'refused' END, decided_by = actor, decided_at = now(), decision_reason = p_reason,
         starts_at = CASE WHEN p_approve THEN now() END, expires_at = CASE WHEN p_approve THEN now() + make_interval(mins => g.duration_minutes) END
   WHERE id = p_grant;
  IF p_approve THEN
    INSERT INTO events.outbox (tenant_id, event_type, aggregate_type, aggregate_id, actor_type, actor_id, payload)
    VALUES (g.tenant_id, 'compliance.staff_access.granted', 'staff_access_grant', g.id, 'system', 'thyron-staff',
            jsonb_build_object('grant_id', g.id, 'scopes', to_jsonb(g.scopes), 'expires_at', now() + make_interval(mins => g.duration_minutes)));
  END IF;
  PERFORM set_config('thyron.staff_access', '', true);
  INSERT INTO global.staff_notifications (operator_id, kind, severity, subject_type, subject_id, params)
  VALUES (g.requested_by, CASE WHEN p_approve THEN 'staff_access.approved' ELSE 'staff_access.refused' END, 'info', 'staff_access_grant', g.id,
          jsonb_build_object('tenant_id', g.tenant_id)) ON CONFLICT DO NOTHING;
END
$$;

CREATE OR REPLACE FUNCTION global.revoke_staff_access(p_grant uuid, p_reason text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid; g compliance.staff_access_grants;
BEGIN
  PERFORM set_config('thyron.staff_access', 'on', true);
  SELECT * INTO g FROM compliance.staff_access_grants WHERE id = p_grant FOR UPDATE;
  IF g.id IS NULL THEN RAISE EXCEPTION 'no such grant' USING ERRCODE = 'no_data_found', HINT = 'global.not_found'; END IF;
  IF NOT (g.requested_by = actor OR global.actor_is_operator('platform_super_admin')) THEN
    RAISE EXCEPTION 'a grant is ended by its holder or a super administrator' USING ERRCODE = 'insufficient_privilege', HINT = 'global.not_permitted';
  END IF;
  IF g.status <> 'approved' OR g.expires_at <= now() THEN
    RAISE EXCEPTION 'only a live grant is revoked' USING ERRCODE = 'check_violation', HINT = 'global.access_not_live';
  END IF;
  IF p_reason IS NULL OR length(p_reason) NOT BETWEEN 5 AND 500 THEN
    RAISE EXCEPTION 'a revocation gives a reason of 5 to 500 characters' USING ERRCODE = 'check_violation', HINT = 'global.reason_required';
  END IF;
  UPDATE compliance.staff_access_grants SET status = 'revoked', revoked_by = actor, revoked_at = now(), revoke_reason = p_reason,
         expires_at = LEAST(expires_at, now()) WHERE id = p_grant;
  PERFORM set_config('thyron.staff_access', '', true);
END
$$;
REVOKE ALL ON FUNCTION global.request_staff_access(uuid, text[], text, integer), global.decide_staff_access(uuid, boolean, text),
  global.revoke_staff_access(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION global.request_staff_access(uuid, text[], text, integer), global.decide_staff_access(uuid, boolean, text),
  global.revoke_staff_access(uuid, text) TO thyron_platform_admin;

-- Scheduling a customer's deletion needs a live grant for it (in addition to 0028's safeguards).
CREATE OR REPLACE FUNCTION compliance.require_deletion_grant() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT global.staff_access_active(NEW.tenant_id, 'tenant_deletion') THEN
    RAISE EXCEPTION 'scheduling a customer''s deletion needs a live just-in-time grant for tenant_deletion (NFR-SE-09)'
      USING ERRCODE = 'insufficient_privilege', HINT = 'global.access_grant_required';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER tenant_deletions_need_grant BEFORE INSERT ON compliance.tenant_deletions
  FOR EACH ROW EXECUTE FUNCTION compliance.require_deletion_grant();

-- The support summary of one customer under a support_read grant: counts and
-- states, never content, credentials or people's details.
CREATE OR REPLACE FUNCTION global.tenant_support_summary(p_tenant uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE out jsonb; was_tenant text := current_setting('app.tenant_id', true); was_scope text := current_setting('app.scope', true);
BEGIN
  IF NOT global.staff_access_active(p_tenant, 'support_read') THEN
    RAISE EXCEPTION 'the support view of a customer needs a live just-in-time grant for support_read (NFR-SE-09)'
      USING ERRCODE = 'insufficient_privilege', HINT = 'global.access_grant_required';
  END IF;
  PERFORM set_config('app.tenant_id', p_tenant::text, true), set_config('app.scope', 'tenant', true);
  SELECT jsonb_build_object(
    'tenant', (SELECT jsonb_build_object('status', t.status, 'publishing_suspended', t.publishing_suspended, 'ai_suspended', t.ai_suspended)
                 FROM organisation.tenants t WHERE t.id = p_tenant),
    'workspaces', (SELECT COALESCE(jsonb_object_agg(s.status, s.n), '{}') FROM (SELECT w.status, count(*) AS n FROM organisation.workspaces w GROUP BY w.status) s),
    'memberships', (SELECT COALESCE(jsonb_object_agg(s.role_code, s.n), '{}') FROM (SELECT m.role_code, count(*) AS n FROM identity.memberships m
                      WHERE m.status = 'active' GROUP BY m.role_code) s),
    'accounts', (SELECT COALESCE(jsonb_object_agg(s.connection_status, s.n), '{}') FROM (SELECT a.connection_status, count(*) AS n
                   FROM accounts.social_accounts a GROUP BY a.connection_status) s),
    'publishing_jobs_7d', (SELECT COALESCE(jsonb_object_agg(s.status, s.n), '{}') FROM (SELECT j.status, count(*) AS n FROM publishing.jobs j
                   WHERE j.created_at > now() - interval '7 days' GROUP BY j.status) s),
    'ai_tasks_7d', (SELECT COALESCE(jsonb_object_agg(s.status, s.n), '{}') FROM (SELECT k.status, count(*) AS n FROM ai.tasks k
                   WHERE k.created_at > now() - interval '7 days' GROUP BY k.status) s),
    'open_incidents', (SELECT COALESCE(jsonb_object_agg(s.severity, s.n), '{}') FROM (SELECT i.severity, count(*) AS n FROM intelligence.incidents i
                   WHERE i.status <> 'closed' GROUP BY i.severity) s),
    'events', (SELECT jsonb_build_object('pending', count(*) FILTER (WHERE o.published_at IS NULL AND o.dead_lettered_at IS NULL),
                                         'dead_lettered', count(*) FILTER (WHERE o.dead_lettered_at IS NOT NULL AND o.published_at IS NULL))
                 FROM events.outbox o WHERE o.tenant_id = p_tenant)) INTO out;
  PERFORM set_config('app.tenant_id', COALESCE(was_tenant, ''), true), set_config('app.scope', COALESCE(was_scope, ''), true);
  RETURN out;
END
$$;
-- The summary reads the customer's outbox counts in its context.
CREATE POLICY support_summary ON events.outbox FOR SELECT TO thyron_owner USING (tenant_id = security.current_tenant_id());
REVOKE ALL ON FUNCTION global.tenant_support_summary(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION global.tenant_support_summary(uuid) TO thyron_platform_admin;

-- Dead letters: the payload, replay and discard (platform staff; a customer's event needs a grant).
CREATE OR REPLACE FUNCTION events.dead_letter_payload(p_id uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE d events.dead_letters; out jsonb;
BEGIN
  IF NOT (global.actor_is_operator('platform_super_admin') OR global.actor_is_operator('platform_operator')) THEN
    RAISE EXCEPTION 'only THYRON platform staff read dead letters' USING ERRCODE = 'insufficient_privilege', HINT = 'global.not_permitted';
  END IF;
  PERFORM set_config('thyron.dead_letter', 'on', true);
  SELECT * INTO d FROM events.dead_letters WHERE id = p_id;
  IF d.id IS NULL THEN RAISE EXCEPTION 'no such dead letter' USING ERRCODE = 'no_data_found', HINT = 'global.not_found'; END IF;
  IF d.tenant_id IS NOT NULL AND NOT global.staff_access_active(d.tenant_id, 'event_replay') THEN
    RAISE EXCEPTION 'a customer''s event is read only under a live just-in-time grant for event_replay (NFR-SE-09)'
      USING ERRCODE = 'insufficient_privilege', HINT = 'global.access_grant_required';
  END IF;
  SELECT payload INTO out FROM events.outbox WHERE id = d.event_id;
  PERFORM set_config('thyron.dead_letter', '', true);
  RETURN out;
END
$$;

CREATE OR REPLACE FUNCTION events.resolve_dead_letter(p_id uuid, p_action text, p_reason text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid; d events.dead_letters;
BEGIN
  IF NOT (global.actor_is_operator('platform_super_admin') OR global.actor_is_operator('platform_operator')) THEN
    RAISE EXCEPTION 'only THYRON platform staff resolve dead letters' USING ERRCODE = 'insufficient_privilege', HINT = 'global.not_permitted';
  END IF;
  IF p_action NOT IN ('replay', 'discard') THEN
    RAISE EXCEPTION 'a dead letter is replayed or discarded' USING ERRCODE = 'check_violation', HINT = 'global.validation';
  END IF;
  IF p_reason IS NULL OR length(p_reason) NOT BETWEEN 5 AND 500 THEN
    RAISE EXCEPTION 'a reason of 5 to 500 characters is required' USING ERRCODE = 'check_violation', HINT = 'global.reason_required';
  END IF;
  PERFORM set_config('thyron.dead_letter', 'on', true);
  SELECT * INTO d FROM events.dead_letters WHERE id = p_id FOR UPDATE;
  IF d.id IS NULL THEN RAISE EXCEPTION 'no such dead letter' USING ERRCODE = 'no_data_found', HINT = 'global.not_found'; END IF;
  IF d.status <> 'open' THEN
    RAISE EXCEPTION 'the dead letter was already resolved' USING ERRCODE = 'check_violation', HINT = 'global.dead_letter_resolved';
  END IF;
  IF p_action = 'replay' AND d.tenant_id IS NOT NULL AND NOT global.staff_access_active(d.tenant_id, 'event_replay') THEN
    RAISE EXCEPTION 'a customer''s event is replayed only under a live just-in-time grant for event_replay (NFR-SE-09)'
      USING ERRCODE = 'insufficient_privilege', HINT = 'global.access_grant_required';
  END IF;
  UPDATE events.dead_letters SET status = CASE WHEN p_action = 'replay' THEN 'replayed' ELSE 'discarded' END,
         resolved_by = actor, resolved_at = now(), resolution_reason = p_reason WHERE id = p_id;
  IF p_action = 'replay' THEN
    -- Delivered again from the start; consumers are idempotent (processed_events).
    UPDATE events.outbox SET dead_lettered_at = NULL, attempts = 0, next_attempt_at = NULL, last_error = NULL WHERE id = d.event_id;
  END IF;
  PERFORM set_config('thyron.dead_letter', '', true);
END
$$;
REVOKE ALL ON FUNCTION events.dead_letter_payload(uuid), events.resolve_dead_letter(uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION events.dead_letter_payload(uuid), events.resolve_dead_letter(uuid, text, text) TO thyron_platform_admin;
GRANT USAGE ON SCHEMA events TO thyron_platform_admin;

-- ======================================================================
-- 3. Notifications
-- ======================================================================
CREATE SCHEMA IF NOT EXISTS notifications;
GRANT USAGE ON SCHEMA notifications TO thyron_app, thyron_worker;

-- Which events notify whom. The recipients are a closed vocabulary, each
-- resolved by notifications.recipients from the event's own records.
CREATE TABLE notifications.rules (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    event_type  text NOT NULL CHECK (event_type ~ '^[a-z]+(\.[a-z_]+)+$'),
    kind        text NOT NULL CHECK (kind ~ '^[a-z][a-z_]*(\.[a-z_]+)+$'),
    severity    text NOT NULL CHECK (severity IN ('info', 'warning', 'critical')),
    recipients  text NOT NULL CHECK (recipients IN ('job_requester', 'workspace_deciders', 'review_requester', 'incident_responders',
                                                    'authorisation_officers', 'commercial_contacts', 'tenant_owners', 'compliance_officers')),
    match       jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(match) = 'object'),
    exclude     jsonb CHECK (exclude IS NULL OR jsonb_typeof(exclude) = 'object'),
    -- In-app notices of a mandatory kind cannot be switched off (SEV1/SEV2 incidents).
    mandatory   boolean NOT NULL DEFAULT false,
    -- E-mail when the person has not chosen: on for critical notices, else off.
    email_default boolean NOT NULL DEFAULT false,
    UNIQUE (event_type, kind, match)
);
INSERT INTO notifications.rules (event_type, kind, severity, recipients, match, exclude, mandatory, email_default) VALUES
  ('publishing.job.failed',                 'publishing.failed',        'warning',  'job_requester',          '{"outcome": "failed"}',    '{"will_retry": true}', false, false),
  ('publishing.job.failed',                 'publishing.ambiguous',     'warning',  'job_requester',          '{"outcome": "ambiguous"}', NULL, false, false),
  ('content.review.requested',              'review.requested',         'info',     'workspace_deciders',     '{}', NULL, false, false),
  ('content.approved',                      'approval.approved',        'info',     'review_requester',       '{}', NULL, false, false),
  ('content.rejected',                      'approval.rejected',        'info',     'review_requester',       '{}', NULL, false, false),
  ('incident.declared',                     'incident.declared',        'critical', 'incident_responders',    '{"severity": "SEV1"}', NULL, true, true),
  ('incident.declared',                     'incident.declared',        'critical', 'incident_responders',    '{"severity": "SEV2"}', NULL, true, true),
  ('incident.severity.changed',             'incident.escalated',       'critical', 'incident_responders',    '{"severity": "SEV1"}', NULL, true, true),
  ('incident.severity.changed',             'incident.escalated',       'critical', 'incident_responders',    '{"severity": "SEV2"}', NULL, true, true),
  ('intelligence.authorisation.expiring',   'authorisation.expiring',   'warning',  'authorisation_officers', '{}', NULL, false, true),
  ('intelligence.authorisation.expired',    'authorisation.expired',    'warning',  'authorisation_officers', '{}', NULL, false, false),
  ('commercial.renewal_alert.raised',       'licence.renewal_due',      'warning',  'commercial_contacts',    '{}', NULL, false, true),
  ('organisation.tenant.publishing_suspended', 'publishing.suspended',  'critical', 'tenant_owners',          '{}', NULL, true, true),
  ('compliance.staff_access.granted',       'staff_access.granted',     'warning',  'compliance_officers',    '{}', NULL, false, false);
ALTER TABLE notifications.rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE notifications.rules FORCE ROW LEVEL SECURITY;
CREATE POLICY catalogue_read ON notifications.rules FOR SELECT TO thyron_app, thyron_worker, thyron_owner USING (true);
REVOKE ALL ON notifications.rules FROM PUBLIC;
GRANT SELECT ON notifications.rules TO thyron_app, thyron_worker;

CREATE TABLE notifications.notifications (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id    uuid NOT NULL REFERENCES organisation.tenants(id),
    workspace_id uuid,
    user_id      uuid NOT NULL REFERENCES identity.users(id),
    kind         text NOT NULL,
    severity     text NOT NULL CHECK (severity IN ('info', 'warning', 'critical')),
    subject_type text NOT NULL,
    subject_id   uuid NOT NULL,
    params       jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(params) = 'object' AND pg_column_size(params) <= 4096),
    event_id     uuid NOT NULL,
    in_app       boolean NOT NULL DEFAULT true,
    created_at   timestamptz NOT NULL DEFAULT now(),
    read_at      timestamptz,
    UNIQUE (event_id, user_id, kind),
    FOREIGN KEY (workspace_id, tenant_id) REFERENCES organisation.workspaces(id, tenant_id)
);
CREATE INDEX notifications_inbox ON notifications.notifications (tenant_id, user_id, created_at DESC);
CREATE UNIQUE INDEX notifications_unread_once ON notifications.notifications (user_id, kind, subject_id) WHERE read_at IS NULL;

CREATE TABLE notifications.preferences (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id  uuid NOT NULL REFERENCES organisation.tenants(id),
    user_id    uuid NOT NULL REFERENCES identity.users(id),
    kind       text NOT NULL,
    in_app     boolean NOT NULL DEFAULT true,
    email      boolean NOT NULL DEFAULT false,
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, user_id, kind)
);

CREATE TABLE notifications.email_deliveries (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES organisation.tenants(id),
    notification_id uuid NOT NULL UNIQUE REFERENCES notifications.notifications(id) ON DELETE CASCADE,
    status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed')),
    attempts        integer NOT NULL DEFAULT 0,
    last_error      text CHECK (length(last_error) <= 1000),
    next_attempt_at timestamptz NOT NULL DEFAULT now(),
    created_at      timestamptz NOT NULL DEFAULT now(),
    sent_at         timestamptz
);
CREATE INDEX email_deliveries_due ON notifications.email_deliveries (next_attempt_at) WHERE status = 'pending';

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['notifications', 'preferences', 'email_deliveries'] LOOP
    EXECUTE format('ALTER TABLE notifications.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE notifications.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON notifications.%I FROM PUBLIC, thyron_app, thyron_worker', t);
  END LOOP;
END $$;
-- The person's own notices, in the workspace they work in (or tenant-wide ones).
CREATE POLICY own_inbox ON notifications.notifications FOR ALL TO thyron_app
  USING (tenant_id = security.current_tenant_id() AND user_id = security.current_actor_id() AND in_app
         AND (security.tenant_scope() OR workspace_id IS NULL OR workspace_id = security.current_workspace_id()))
  WITH CHECK (tenant_id = security.current_tenant_id() AND user_id = security.current_actor_id()
         AND (security.tenant_scope() OR workspace_id IS NULL OR workspace_id = security.current_workspace_id()));
CREATE POLICY own_preferences ON notifications.preferences FOR ALL TO thyron_app
  USING (tenant_id = security.current_tenant_id() AND user_id = security.current_actor_id())
  WITH CHECK (tenant_id = security.current_tenant_id() AND user_id = security.current_actor_id());
-- The export (worker) and the functions (owner) read in the tenant's context.
CREATE POLICY tenant_isolation ON notifications.notifications FOR ALL TO thyron_worker, thyron_owner
  USING (tenant_id = security.current_tenant_id() AND (security.tenant_scope() OR workspace_id IS NULL OR workspace_id = security.current_workspace_id()))
  WITH CHECK (tenant_id = security.current_tenant_id() AND (security.tenant_scope() OR workspace_id IS NULL OR workspace_id = security.current_workspace_id()));
CREATE POLICY tenant_isolation ON notifications.preferences FOR ALL TO thyron_worker, thyron_owner
  USING (tenant_id = security.current_tenant_id()) WITH CHECK (tenant_id = security.current_tenant_id());
CREATE POLICY tenant_isolation ON notifications.email_deliveries FOR ALL TO thyron_worker, thyron_owner
  USING (tenant_id = security.current_tenant_id()) WITH CHECK (tenant_id = security.current_tenant_id());
-- The e-mail queue across tenants, in a worker session only.
CREATE POLICY email_queue ON notifications.email_deliveries FOR ALL TO thyron_owner
  USING (security.worker_session() AND current_setting('thyron.notify', true) = 'on')
  WITH CHECK (security.worker_session() AND current_setting('thyron.notify', true) = 'on');
CREATE POLICY email_queue ON notifications.notifications FOR SELECT TO thyron_owner
  USING (security.worker_session() AND current_setting('thyron.notify', true) = 'on');
CREATE POLICY email_lookup ON identity.users FOR SELECT TO thyron_owner
  USING (security.worker_session() AND current_setting('thyron.notify', true) = 'on');
GRANT SELECT, UPDATE (read_at) ON notifications.notifications TO thyron_app;
GRANT SELECT, INSERT, UPDATE (in_app, email, updated_at), DELETE ON notifications.preferences TO thyron_app;
GRANT SELECT ON notifications.notifications, notifications.preferences, notifications.email_deliveries TO thyron_worker;

-- Preferences name a known kind; a mandatory kind stays in the app.
CREATE OR REPLACE FUNCTION notifications.check_preference() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM notifications.rules r WHERE r.kind = NEW.kind) THEN
    RAISE EXCEPTION 'unknown notification kind' USING ERRCODE = 'check_violation', HINT = 'notifications.kind_unknown';
  END IF;
  IF NOT NEW.in_app AND EXISTS (SELECT 1 FROM notifications.rules r WHERE r.kind = NEW.kind AND r.mandatory) THEN
    RAISE EXCEPTION 'this notification cannot be switched off in the application' USING ERRCODE = 'check_violation', HINT = 'notifications.mandatory';
  END IF;
  IF TG_OP = 'UPDATE' AND (NEW.tenant_id <> OLD.tenant_id OR NEW.user_id <> OLD.user_id OR NEW.kind <> OLD.kind) THEN
    RAISE EXCEPTION 'a preference changes only its choices' USING ERRCODE = 'check_violation', HINT = 'notifications.immutable';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER preferences_check BEFORE INSERT OR UPDATE ON notifications.preferences
  FOR EACH ROW EXECUTE FUNCTION notifications.check_preference();

-- A notice is only ever marked read.
CREATE OR REPLACE FUNCTION notifications.check_notification_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF current_user = 'thyron_app' AND (NEW.id <> OLD.id OR NEW.kind <> OLD.kind OR NEW.params <> OLD.params OR NEW.user_id <> OLD.user_id
                                      OR NEW.subject_id <> OLD.subject_id OR (OLD.read_at IS NOT NULL AND NEW.read_at IS DISTINCT FROM OLD.read_at)) THEN
    RAISE EXCEPTION 'a notification is only marked read, once' USING ERRCODE = 'check_violation', HINT = 'notifications.immutable';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER notifications_read_only BEFORE UPDATE ON notifications.notifications
  FOR EACH ROW EXECUTE FUNCTION notifications.check_notification_change();

-- The members of the event's tenant who receive a notice under a rule.
-- Runs inside fan_out, in the event's tenant context.
CREATE OR REPLACE FUNCTION notifications.recipients(p_rule text, p_tenant uuid, p_workspace uuid, p_payload jsonb, p_actor text)
RETURNS TABLE (user_id uuid)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE pid uuid;
BEGIN
  IF p_rule = 'job_requester' THEN
    RETURN QUERY SELECT j.created_by FROM publishing.jobs j WHERE j.id = (p_payload ->> 'job_id')::uuid AND j.tenant_id = p_tenant;
  ELSIF p_rule = 'workspace_deciders' THEN
    RETURN QUERY SELECT DISTINCT m.user_id FROM identity.memberships m JOIN identity.roles r ON r.code = m.role_code
      WHERE m.tenant_id = p_tenant AND m.status = 'active' AND (m.expires_at IS NULL OR m.expires_at > now())
        AND (m.workspace_id IS NULL OR m.workspace_id = p_workspace)
        AND ('approval.decide' = ANY (r.permissions) OR 'approval.*' = ANY (r.permissions))
        AND m.user_id::text IS DISTINCT FROM (p_payload ->> 'requested_by');
  ELSIF p_rule = 'review_requester' THEN
    RETURN QUERY SELECT q.requested_by FROM editorial.approvals a JOIN editorial.review_requests q ON q.id = a.review_request_id
      WHERE a.id = (p_payload ->> 'approval_id')::uuid AND a.tenant_id = p_tenant;
  ELSIF p_rule = 'incident_responders' THEN
    pid := (p_payload ->> 'incident_id')::uuid;
    RETURN QUERY SELECT DISTINCT x.u FROM (
      SELECT i.commander_id AS u FROM intelligence.incidents i WHERE i.id = pid AND i.tenant_id = p_tenant
      UNION
      SELECT m.user_id FROM identity.memberships m WHERE m.tenant_id = p_tenant AND m.status = 'active'
         AND (m.expires_at IS NULL OR m.expires_at > now())
         AND ((m.role_code = 'incident_coordinator' AND (m.workspace_id IS NULL OR m.workspace_id = p_workspace))
              OR m.role_code IN ('tenant_owner', 'compliance_officer'))) x WHERE x.u IS NOT NULL;
  ELSIF p_rule = 'authorisation_officers' THEN
    pid := (p_payload ->> 'authorisation_id')::uuid;
    RETURN QUERY SELECT DISTINCT x.u FROM (
      SELECT a.recorded_by AS u FROM intelligence.legal_authorisations a WHERE a.id = pid AND a.tenant_id = p_tenant
      UNION SELECT a.verified_by FROM intelligence.legal_authorisations a WHERE a.id = pid AND a.tenant_id = p_tenant
      UNION SELECT m.user_id FROM identity.memberships m WHERE m.tenant_id = p_tenant AND m.status = 'active'
         AND (m.expires_at IS NULL OR m.expires_at > now()) AND m.role_code = 'authorisation_officer') x
      WHERE x.u IS NOT NULL
        AND EXISTS (SELECT 1 FROM identity.memberships m WHERE m.tenant_id = p_tenant AND m.user_id = x.u AND m.status = 'active');
  ELSIF p_rule IN ('commercial_contacts', 'tenant_owners', 'compliance_officers') THEN
    RETURN QUERY SELECT DISTINCT m.user_id FROM identity.memberships m
      WHERE m.tenant_id = p_tenant AND m.status = 'active' AND (m.expires_at IS NULL OR m.expires_at > now())
        AND m.role_code = ANY (CASE p_rule WHEN 'commercial_contacts' THEN ARRAY['tenant_owner', 'contract_manager', 'licence_admin']
                                           WHEN 'tenant_owners' THEN ARRAY['tenant_owner']
                                           ELSE ARRAY['tenant_owner', 'compliance_officer'] END);
  END IF;
END
$$;
REVOKE ALL ON FUNCTION notifications.recipients(text, uuid, uuid, jsonb, text) FROM PUBLIC;

-- The parameters a notice keeps: identifiers, codes and dates from the
-- payload, never free text the event carries.
CREATE OR REPLACE FUNCTION notifications.safe_params(p jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE AS $$
  SELECT COALESCE(jsonb_object_agg(k, v), '{}') FROM jsonb_each(p) AS e(k, v)
   WHERE k IN ('job_id', 'account_id', 'version_id', 'asset_id', 'approval_id', 'review_request_id', 'incident_id', 'authorisation_id',
               'reference', 'valid_until', 'days_remaining', 'threshold_days', 'severity', 'previous_severity', 'category', 'outcome',
               'error_code', 'attempt_no', 'licence_id', 'due_at', 'grant_id', 'scopes', 'expires_at', 'decision')
     AND jsonb_typeof(v) IN ('string', 'number', 'boolean', 'array') AND pg_column_size(v) <= 512
$$;

-- One delivered event to its notices. Idempotent: a notice is created once
-- per event, person and kind; an unread notice of the same kind about the
-- same thing is not repeated. E-mail deliveries are created only when the
-- caller has an e-mail adapter (p_email) and the person wants e-mail.
CREATE POLICY fan_out_read ON events.outbox FOR SELECT TO thyron_owner
  USING (security.worker_session() AND current_setting('thyron.notify', true) = 'on');
CREATE OR REPLACE FUNCTION notifications.fan_out(p_event uuid, p_email boolean) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE e record; r record; u uuid; pref record; nid uuid; n integer := 0; ws uuid;
BEGIN
  IF NOT security.worker_session() THEN
    RAISE EXCEPTION 'notifications are created by the worker, outside any tenant context' USING ERRCODE = 'insufficient_privilege', HINT = 'notifications.not_permitted';
  END IF;
  PERFORM set_config('thyron.notify', 'on', true);
  SELECT o.id, o.tenant_id, o.workspace_id, o.event_type, o.aggregate_type, o.aggregate_id, o.payload, o.actor_id INTO e FROM events.outbox o WHERE o.id = p_event;
  PERFORM set_config('thyron.notify', '', true);
  IF e.id IS NULL OR e.tenant_id IS NULL THEN RETURN 0; END IF;
  PERFORM set_config('app.tenant_id', e.tenant_id::text, true), set_config('app.scope', 'tenant', true), set_config('app.workspace_id', '', true);
  ws := COALESCE(e.workspace_id, NULLIF(e.payload ->> 'workspace_id', '')::uuid);
  FOR r IN SELECT * FROM notifications.rules x WHERE x.event_type = e.event_type AND e.payload @> x.match
                                                  AND NOT (x.exclude IS NOT NULL AND e.payload @> x.exclude) ORDER BY x.kind, x.id LOOP
    FOR u IN SELECT q.user_id FROM notifications.recipients(r.recipients, e.tenant_id, ws, e.payload, e.actor_id) q WHERE q.user_id IS NOT NULL LOOP
      SELECT p.in_app, p.email INTO pref FROM notifications.preferences p WHERE p.tenant_id = e.tenant_id AND p.user_id = u AND p.kind = r.kind;
      IF NOT r.mandatory AND pref.in_app IS FALSE AND pref.email IS NOT TRUE THEN CONTINUE; END IF;
      nid := NULL;
      INSERT INTO notifications.notifications (tenant_id, workspace_id, user_id, kind, severity, subject_type, subject_id, params, event_id, in_app)
      VALUES (e.tenant_id, ws, u, r.kind, r.severity, e.aggregate_type, e.aggregate_id, notifications.safe_params(e.payload), e.id,
              r.mandatory OR pref.in_app IS NOT FALSE)
      ON CONFLICT DO NOTHING RETURNING id INTO nid;
      IF nid IS NOT NULL THEN
        n := n + 1;
        IF p_email AND COALESCE(pref.email, r.email_default) THEN
          INSERT INTO notifications.email_deliveries (tenant_id, notification_id) VALUES (e.tenant_id, nid);
        END IF;
      END IF;
    END LOOP;
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true), set_config('app.scope', '', true);
  RETURN n;
END
$$;
REVOKE ALL ON FUNCTION notifications.fan_out(uuid, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION notifications.fan_out(uuid, boolean) TO thyron_worker;

-- The e-mail queue: due deliveries with what the message needs (the
-- address is read at sending time, never copied into the queue).
CREATE OR REPLACE FUNCTION notifications.claim_emails(p_limit integer)
RETURNS TABLE (delivery_id uuid, tenant_id uuid, email text, kind text, severity text, subject_type text, subject_id uuid, params jsonb, created_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NOT security.worker_session() THEN
    RAISE EXCEPTION 'e-mails are sent by the worker' USING ERRCODE = 'insufficient_privilege', HINT = 'notifications.not_permitted';
  END IF;
  PERFORM set_config('thyron.notify', 'on', true);
  RETURN QUERY
  WITH due AS (
    SELECT d.id FROM notifications.email_deliveries d WHERE d.status = 'pending' AND d.next_attempt_at <= now()
     ORDER BY d.next_attempt_at LIMIT LEAST(GREATEST(COALESCE(p_limit, 20), 1), 200) FOR UPDATE SKIP LOCKED),
  taken AS (
    UPDATE notifications.email_deliveries d SET attempts = d.attempts + 1, next_attempt_at = now() + interval '10 minutes'
      FROM due WHERE d.id = due.id RETURNING d.id, d.tenant_id, d.notification_id)
  SELECT t.id, t.tenant_id, u.email, n.kind, n.severity, n.subject_type, n.subject_id, n.params, n.created_at
    FROM taken t JOIN notifications.notifications n ON n.id = t.notification_id JOIN identity.users u ON u.id = n.user_id
   WHERE u.status = 'active';
  PERFORM set_config('thyron.notify', '', true);
END
$$;

CREATE OR REPLACE FUNCTION notifications.record_email(p_delivery uuid, p_ok boolean, p_error text) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE d record; s text;
BEGIN
  IF NOT security.worker_session() THEN
    RAISE EXCEPTION 'e-mails are sent by the worker' USING ERRCODE = 'insufficient_privilege', HINT = 'notifications.not_permitted';
  END IF;
  PERFORM set_config('thyron.notify', 'on', true);
  SELECT x.id, x.attempts INTO d FROM notifications.email_deliveries x WHERE x.id = p_delivery FOR UPDATE;
  IF d.id IS NULL THEN PERFORM set_config('thyron.notify', '', true); RETURN NULL; END IF;
  s := CASE WHEN p_ok THEN 'sent' WHEN d.attempts >= 5 THEN 'failed' ELSE 'pending' END;
  UPDATE notifications.email_deliveries SET status = s, sent_at = CASE WHEN p_ok THEN now() END, last_error = CASE WHEN p_ok THEN NULL ELSE left(p_error, 1000) END,
         next_attempt_at = CASE WHEN s = 'pending' THEN now() + make_interval(secs => 30 * power(2, d.attempts)) ELSE next_attempt_at END
   WHERE id = p_delivery;
  PERFORM set_config('thyron.notify', '', true);
  RETURN s;
END
$$;
REVOKE ALL ON FUNCTION notifications.claim_emails(integer), notifications.record_email(uuid, boolean, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION notifications.claim_emails(integer), notifications.record_email(uuid, boolean, text) TO thyron_worker;

-- E-mail queue health (THY-MON-46).
CREATE OR REPLACE FUNCTION notifications.email_health() RETURNS TABLE (pending bigint, failed_24h bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NOT security.worker_session() THEN RAISE EXCEPTION 'worker only' USING ERRCODE = 'insufficient_privilege'; END IF;
  PERFORM set_config('thyron.notify', 'on', true);
  RETURN QUERY SELECT count(*) FILTER (WHERE d.status = 'pending'), count(*) FILTER (WHERE d.status = 'failed' AND d.created_at > now() - interval '24 hours')
    FROM notifications.email_deliveries d;
END
$$;
REVOKE ALL ON FUNCTION notifications.email_health() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION notifications.email_health() TO thyron_worker;

-- ======================================================================
-- 4. Authorisation expiry warnings (19 §8 rule 4: 30 and 7 days)
-- ======================================================================
CREATE TABLE intelligence.authorisation_expiry_notices (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id        uuid NOT NULL,
    workspace_id     uuid NOT NULL,
    authorisation_id uuid NOT NULL,
    threshold_days   integer NOT NULL CHECK (threshold_days IN (30, 7)),
    valid_until      date NOT NULL,
    noticed_at       timestamptz NOT NULL DEFAULT now(),
    UNIQUE (authorisation_id, threshold_days, valid_until),
    FOREIGN KEY (authorisation_id, tenant_id) REFERENCES intelligence.legal_authorisations(id, tenant_id),
    FOREIGN KEY (workspace_id, tenant_id) REFERENCES organisation.workspaces(id, tenant_id)
);
ALTER TABLE intelligence.authorisation_expiry_notices ENABLE ROW LEVEL SECURITY;
ALTER TABLE intelligence.authorisation_expiry_notices FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON intelligence.authorisation_expiry_notices FOR SELECT TO thyron_app, thyron_worker, thyron_owner
  USING (tenant_id = security.current_tenant_id() AND (security.tenant_scope() OR workspace_id = security.current_workspace_id()));
CREATE POLICY expiry_check ON intelligence.authorisation_expiry_notices FOR ALL TO thyron_owner
  USING (security.worker_session() AND current_setting('thyron.notify', true) = 'on')
  WITH CHECK (security.worker_session() AND current_setting('thyron.notify', true) = 'on');
REVOKE ALL ON intelligence.authorisation_expiry_notices FROM PUBLIC, thyron_app, thyron_worker;
GRANT SELECT ON intelligence.authorisation_expiry_notices TO thyron_app, thyron_worker;
CREATE POLICY expiry_announcements ON events.outbox FOR INSERT TO thyron_owner
  WITH CHECK (current_setting('thyron.notify', true) = 'on' AND event_type = 'intelligence.authorisation.expiring' AND aggregate_type = 'legal_authorisation');

CREATE OR REPLACE FUNCTION intelligence.check_authorisation_expiry() RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE a record; th integer; days integer; out jsonb := '[]';
BEGIN
  IF NOT security.worker_session() THEN
    RAISE EXCEPTION 'the expiry check runs in a worker session without tenant context' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM set_config('thyron.intel_maintenance', 'on', true);
  PERFORM set_config('thyron.notify', 'on', true);
  FOR a IN SELECT x.id, x.tenant_id, x.workspace_id, x.reference, x.valid_until FROM intelligence.legal_authorisations x
            WHERE x.status = 'active' AND x.valid_until >= current_date AND x.valid_until <= current_date + 30 ORDER BY x.valid_until, x.id LOOP
    days := a.valid_until - current_date;
    th := CASE WHEN days <= 7 THEN 7 ELSE 30 END;
    IF EXISTS (SELECT 1 FROM intelligence.authorisation_expiry_notices n WHERE n.authorisation_id = a.id AND n.threshold_days = th AND n.valid_until = a.valid_until) THEN
      CONTINUE;
    END IF;
    INSERT INTO intelligence.authorisation_expiry_notices (tenant_id, workspace_id, authorisation_id, threshold_days, valid_until)
    VALUES (a.tenant_id, a.workspace_id, a.id, th, a.valid_until);
    INSERT INTO events.outbox (tenant_id, workspace_id, event_type, aggregate_type, aggregate_id, actor_type, actor_id, payload)
    VALUES (a.tenant_id, a.workspace_id, 'intelligence.authorisation.expiring', 'legal_authorisation', a.id, 'system', 'authorisation-expiry-check',
            jsonb_build_object('authorisation_id', a.id, 'reference', a.reference, 'valid_until', a.valid_until, 'days_remaining', days, 'threshold_days', th));
    out := out || jsonb_build_object('authorisation_id', a.id, 'tenant_id', a.tenant_id, 'threshold_days', th, 'days_remaining', days);
  END LOOP;
  PERFORM set_config('thyron.notify', '', true);
  PERFORM set_config('thyron.intel_maintenance', '', true);
  RETURN out;
END
$$;
REVOKE ALL ON FUNCTION intelligence.check_authorisation_expiry() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION intelligence.check_authorisation_expiry() TO thyron_worker;

-- ======================================================================
-- 5. The tenant-wide publishing kill switch
-- ======================================================================
ALTER TABLE organisation.tenants
  ADD COLUMN publishing_suspended_reason   text CHECK (length(publishing_suspended_reason) BETWEEN 5 AND 500),
  ADD COLUMN publishing_suspended_at       timestamptz,
  ADD COLUMN publishing_suspended_by_staff boolean NOT NULL DEFAULT false;
CREATE POLICY publishing_suspension_announcements ON events.outbox FOR INSERT TO thyron_owner
  WITH CHECK (current_setting('thyron.publishing_suspension', true) = 'on' AND event_type LIKE 'organisation.tenant.publishing\_%' AND aggregate_type = 'tenant');

CREATE OR REPLACE FUNCTION organisation.apply_publishing_suspension(p_tenant uuid, p_suspended boolean, p_reason text, p_staff boolean, p_actor text)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE t record; was_tenant text := current_setting('app.tenant_id', true); was_scope text := current_setting('app.scope', true);
BEGIN
  IF p_reason IS NULL OR length(p_reason) NOT BETWEEN 5 AND 500 THEN
    RAISE EXCEPTION 'a reason of 5 to 500 characters is required' USING ERRCODE = 'check_violation', HINT = 'publishing.reason_required';
  END IF;
  PERFORM set_config('app.tenant_id', p_tenant::text, true), set_config('app.scope', 'tenant', true);
  SELECT x.id, x.publishing_suspended, x.publishing_suspended_by_staff INTO t FROM organisation.tenants x WHERE x.id = p_tenant FOR UPDATE;
  IF t.id IS NULL THEN RAISE EXCEPTION 'no such customer' USING ERRCODE = 'no_data_found', HINT = 'global.not_found'; END IF;
  IF NOT p_staff AND NOT p_suspended AND t.publishing_suspended AND t.publishing_suspended_by_staff THEN
    RAISE EXCEPTION 'THYRON suspended publishing for this customer; only THYRON lifts it' USING ERRCODE = 'insufficient_privilege', HINT = 'publishing.suspended_by_staff';
  END IF;
  UPDATE organisation.tenants SET publishing_suspended = p_suspended, publishing_suspended_reason = p_reason,
         publishing_suspended_at = CASE WHEN p_suspended THEN now() END,
         publishing_suspended_by_staff = (p_suspended AND (p_staff OR (t.publishing_suspended AND t.publishing_suspended_by_staff)))
   WHERE id = p_tenant;
  PERFORM set_config('thyron.publishing_suspension', 'on', true);
  INSERT INTO events.outbox (tenant_id, event_type, aggregate_type, aggregate_id, actor_type, actor_id, payload)
  VALUES (p_tenant, CASE WHEN p_suspended THEN 'organisation.tenant.publishing_suspended' ELSE 'organisation.tenant.publishing_resumed' END,
          'tenant', p_tenant, CASE WHEN p_staff THEN 'system' ELSE 'user' END, p_actor,
          jsonb_build_object('suspended', p_suspended, 'by_staff', p_staff));
  PERFORM set_config('thyron.publishing_suspension', '', true);
  PERFORM set_config('app.tenant_id', COALESCE(was_tenant, ''), true), set_config('app.scope', COALESCE(was_scope, ''), true);
  RETURN p_suspended;
END
$$;
REVOKE ALL ON FUNCTION organisation.apply_publishing_suspension(uuid, boolean, text, boolean, text) FROM PUBLIC;

-- The tenant owner's switch (the customer's own emergency stop).
CREATE OR REPLACE FUNCTION organisation.set_publishing_suspension(p_suspended boolean, p_reason text) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE t uuid := security.current_tenant_id();
BEGIN
  IF t IS NULL OR NOT identity.actor_is_tenant_owner(t) THEN
    RAISE EXCEPTION 'only a tenant owner suspends or resumes publishing for the whole customer' USING ERRCODE = 'insufficient_privilege', HINT = 'publishing.not_permitted';
  END IF;
  RETURN organisation.apply_publishing_suspension(t, p_suspended, p_reason, false, current_setting('app.actor_id', true));
END
$$;
REVOKE ALL ON FUNCTION organisation.set_publishing_suspension(boolean, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION organisation.set_publishing_suspension(boolean, text) TO thyron_app;

-- THYRON's switch (abuse or compromise, 19 §9, 23 §6). Containment is not
-- delayed by a grant: it only stops activity, it reads nothing.
CREATE OR REPLACE FUNCTION global.set_tenant_publishing_suspension(p_tenant uuid, p_suspended boolean, p_reason text) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NOT (global.actor_is_operator('platform_super_admin') OR global.actor_is_operator('platform_operator')) THEN
    RAISE EXCEPTION 'only THYRON platform staff suspend a customer''s publishing' USING ERRCODE = 'insufficient_privilege', HINT = 'global.not_permitted';
  END IF;
  RETURN organisation.apply_publishing_suspension(p_tenant, p_suspended, p_reason, true, 'thyron-staff');
END
$$;
REVOKE ALL ON FUNCTION global.set_tenant_publishing_suspension(uuid, boolean, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION global.set_tenant_publishing_suspension(uuid, boolean, text) TO thyron_platform_admin;

-- ======================================================================
-- 6. Data subject requests: locate, export, erase (22 §5)
-- ======================================================================
CREATE TABLE compliance.dsr_actions (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id    uuid NOT NULL,
    request_id   uuid NOT NULL REFERENCES compliance.data_subject_requests(id),
    action       text NOT NULL CHECK (action IN ('located', 'exported', 'erased')),
    performed_by uuid NOT NULL REFERENCES identity.users(id),
    performed_at timestamptz NOT NULL DEFAULT now(),
    summary      jsonb NOT NULL CHECK (jsonb_typeof(summary) = 'object')
);
CREATE INDEX dsr_actions_request ON compliance.dsr_actions (request_id, performed_at);
ALTER TABLE compliance.dsr_actions ENABLE ROW LEVEL SECURITY;
ALTER TABLE compliance.dsr_actions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON compliance.dsr_actions FOR SELECT TO thyron_app, thyron_worker, thyron_owner USING (tenant_id = security.current_tenant_id());
CREATE POLICY record ON compliance.dsr_actions FOR INSERT TO thyron_owner WITH CHECK (tenant_id = security.current_tenant_id());
REVOKE ALL ON compliance.dsr_actions FROM PUBLIC, thyron_app, thyron_worker;
GRANT SELECT ON compliance.dsr_actions TO thyron_app, thyron_worker;
CREATE TRIGGER dsr_actions_append_only BEFORE UPDATE OR DELETE ON compliance.dsr_actions
  FOR EACH ROW EXECUTE FUNCTION security.forbid_change();

-- The request being worked on, by a compliance officer, after identity verification.
CREATE OR REPLACE FUNCTION compliance.dsr_in_progress(p_request uuid, p_types text[]) RETURNS compliance.data_subject_requests
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE d compliance.data_subject_requests; t uuid := security.current_tenant_id();
BEGIN
  IF t IS NULL OR NOT identity.actor_has_permission(t, NULL, 'compliance.dsr') THEN
    RAISE EXCEPTION 'only a compliance officer works on data subject requests' USING ERRCODE = 'insufficient_privilege', HINT = 'compliance.not_permitted';
  END IF;
  SELECT * INTO d FROM compliance.data_subject_requests r WHERE r.id = p_request AND r.tenant_id = t;
  IF d.id IS NULL THEN RAISE EXCEPTION 'no such request' USING ERRCODE = 'no_data_found', HINT = 'compliance.not_found'; END IF;
  IF NOT d.identity_verified OR d.status NOT IN ('in_progress', 'extended') THEN
    RAISE EXCEPTION 'the subject''s data is searched only for a request in progress, after identity verification' USING ERRCODE = 'check_violation',
      HINT = 'compliance.identity_unverified';
  END IF;
  IF p_types IS NOT NULL AND d.request_type <> ALL (p_types) THEN
    RAISE EXCEPTION 'this step does not apply to a % request', d.request_type USING ERRCODE = 'check_violation', HINT = 'compliance.dsr_type';
  END IF;
  RETURN d;
END
$$;
REVOKE ALL ON FUNCTION compliance.dsr_in_progress(uuid, text[]) FROM PUBLIC;

-- The tenant's people the identifiers name (an e-mail address or a user id).
CREATE OR REPLACE FUNCTION compliance.subject_users(p_email text, p_user uuid) RETURNS uuid[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT COALESCE(array_agg(DISTINCT u.id), '{}') FROM identity.users u
   WHERE (u.id = p_user OR (p_email IS NOT NULL AND lower(u.email) = lower(p_email)))
     AND EXISTS (SELECT 1 FROM identity.memberships m WHERE m.user_id = u.id AND m.tenant_id = security.current_tenant_id())
$$;
REVOKE ALL ON FUNCTION compliance.subject_users(text, uuid) FROM PUBLIC;

-- Where the subject's data is, by data class: counts and record ids.
CREATE OR REPLACE FUNCTION compliance.locate_subject(p_request uuid, p_email text, p_user uuid, p_name text)
RETURNS TABLE (data_class text, table_name text, records bigint, ids text[])
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE d compliance.data_subject_requests; users uuid[]; t uuid := security.current_tenant_id(); was_scope text := current_setting('app.scope', true);
        name_pattern text;
BEGIN
  d := compliance.dsr_in_progress(p_request, NULL);
  IF p_email IS NULL AND p_user IS NULL AND (p_name IS NULL OR length(trim(p_name)) < 3) THEN
    RAISE EXCEPTION 'name the subject by e-mail address, user id or a name of at least three characters' USING ERRCODE = 'check_violation', HINT = 'compliance.subject_required';
  END IF;
  PERFORM set_config('app.scope', 'tenant', true);
  users := compliance.subject_users(p_email, p_user);
  name_pattern := CASE WHEN p_name IS NOT NULL AND length(trim(p_name)) >= 3
                       THEN '%' || replace(replace(replace(trim(p_name), '\', '\\'), '%', '\%'), '_', '\_') || '%' END;
  RETURN QUERY
  WITH x(data_class, table_name, id) AS (
    SELECT 'identity_accounts', 'identity.users', u.id::text FROM identity.users u WHERE u.id = ANY (users)
    UNION ALL SELECT 'identity_accounts', 'identity.memberships', m.id::text FROM identity.memberships m WHERE m.tenant_id = t AND m.user_id = ANY (users)
    UNION ALL SELECT 'identity_accounts', 'identity.invitations', i.id::text FROM identity.invitations i WHERE i.tenant_id = t
                AND p_email IS NOT NULL AND lower(i.email) = lower(p_email)
    UNION ALL SELECT 'draft_content', 'content.assets', a.id::text FROM content.assets a WHERE a.created_by = ANY (users)
    UNION ALL SELECT 'draft_content', 'content.versions', v.id::text FROM content.versions v WHERE v.created_by = ANY (users)
    UNION ALL SELECT 'ai_execution_logs', 'ai.tasks', k.id::text FROM ai.tasks k WHERE k.requested_by = ANY (users)
    UNION ALL SELECT 'editorial_approvals', 'editorial.review_requests', q.id::text FROM editorial.review_requests q WHERE q.requested_by = ANY (users)
    UNION ALL SELECT 'editorial_approvals', 'editorial.approvals', a.id::text FROM editorial.approvals a WHERE a.reviewer_id = ANY (users)
    UNION ALL SELECT 'publishing_records', 'publishing.jobs', j.id::text FROM publishing.jobs j WHERE j.created_by = ANY (users)
    UNION ALL SELECT 'intelligence_cases', 'intelligence.incidents', i.id::text FROM intelligence.incidents i WHERE i.commander_id = ANY (users)
    UNION ALL SELECT 'observations', 'intelligence.observations', o.id::text FROM intelligence.observations o
                WHERE name_pattern IS NOT NULL AND o.anonymised_at IS NULL AND o.summary ILIKE name_pattern
    UNION ALL SELECT 'audit_events', 'compliance.audit_events', e.id::text FROM compliance.audit_events e
                WHERE e.tenant_id = t AND e.actor_id = ANY (users)
    UNION ALL SELECT 'identity_accounts', 'notifications.notifications', n.id::text FROM notifications.notifications n WHERE n.user_id = ANY (users)
    UNION ALL SELECT 'identity_accounts', 'notifications.preferences', p.id::text FROM notifications.preferences p WHERE p.user_id = ANY (users)
  )
  SELECT x.data_class, x.table_name, count(*), (array_agg(x.id ORDER BY x.id))[1:200] FROM x GROUP BY x.data_class, x.table_name ORDER BY 1, 2;
  PERFORM set_config('app.scope', COALESCE(was_scope, ''), true);
END
$$;
REVOKE ALL ON FUNCTION compliance.locate_subject(uuid, text, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION compliance.locate_subject(uuid, text, uuid, text) TO thyron_app;

-- The subject's own records for an access or portability request, as rows
-- for JSON Lines. Other people's data in the same records is not included
-- (the reviewer of the subject's content, for example, is an id only).
CREATE OR REPLACE FUNCTION compliance.subject_records(p_request uuid, p_email text, p_user uuid)
RETURNS TABLE (table_name text, record jsonb)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE d compliance.data_subject_requests; users uuid[]; t uuid := security.current_tenant_id(); was_scope text := current_setting('app.scope', true);
BEGIN
  d := compliance.dsr_in_progress(p_request, ARRAY['access', 'portability']);
  IF p_email IS NULL AND p_user IS NULL THEN
    RAISE EXCEPTION 'name the subject by e-mail address or user id' USING ERRCODE = 'check_violation', HINT = 'compliance.subject_required';
  END IF;
  PERFORM set_config('app.scope', 'tenant', true);
  users := compliance.subject_users(p_email, p_user);
  RETURN QUERY
    SELECT 'identity.users', jsonb_build_object('id', u.id, 'email', u.email, 'display_name', u.display_name, 'status', u.status, 'created_at', u.created_at)
      FROM identity.users u WHERE u.id = ANY (users)
    UNION ALL SELECT 'identity.memberships', jsonb_build_object('id', m.id, 'workspace_id', m.workspace_id, 'role_code', m.role_code, 'status', m.status,
                       'granted_at', m.granted_at, 'revoked_at', m.revoked_at) FROM identity.memberships m WHERE m.tenant_id = t AND m.user_id = ANY (users)
    UNION ALL SELECT 'content.versions', jsonb_build_object('id', v.id, 'asset_id', v.asset_id, 'version_number', v.version_number, 'title', v.title, 'body', v.body,
                       'created_at', v.created_at) FROM content.versions v WHERE v.created_by = ANY (users)
    UNION ALL SELECT 'ai.tasks', jsonb_build_object('id', k.id, 'task_type', k.task_type, 'status', k.status, 'created_at', k.created_at)
      FROM ai.tasks k WHERE k.requested_by = ANY (users)
    UNION ALL SELECT 'editorial.approvals', jsonb_build_object('id', a.id, 'version_id', a.version_id, 'decision', a.decision, 'reviewer_comment', a.reviewer_comment,
                       'decided_at', a.created_at) FROM editorial.approvals a WHERE a.reviewer_id = ANY (users)
    UNION ALL SELECT 'publishing.jobs', jsonb_build_object('id', j.id, 'version_id', j.version_id, 'account_id', j.account_id, 'status', j.status, 'created_at', j.created_at)
      FROM publishing.jobs j WHERE j.created_by = ANY (users)
    UNION ALL SELECT 'compliance.audit_events', jsonb_build_object('id', e.id, 'action', e.action, 'object_type', e.object_type, 'object_id', e.object_id,
                       'outcome', e.outcome, 'occurred_at', e.occurred_at)
      FROM compliance.audit_events e WHERE e.tenant_id = t AND e.actor_id = ANY (users)
    UNION ALL SELECT 'notifications.preferences', jsonb_build_object('kind', p.kind, 'in_app', p.in_app, 'email', p.email)
      FROM notifications.preferences p WHERE p.user_id = ANY (users);
  PERFORM set_config('app.scope', COALESCE(was_scope, ''), true);
END
$$;
REVOKE ALL ON FUNCTION compliance.subject_records(uuid, text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION compliance.subject_records(uuid, text, uuid) TO thyron_app;

-- Records a located or exported step (the API calls it after the search or export).
CREATE OR REPLACE FUNCTION compliance.record_dsr_action(p_request uuid, p_action text, p_summary jsonb) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE d compliance.data_subject_requests; id uuid;
BEGIN
  d := compliance.dsr_in_progress(p_request, NULL);
  IF p_action NOT IN ('located', 'exported') THEN RAISE EXCEPTION 'unknown step' USING ERRCODE = 'check_violation'; END IF;
  INSERT INTO compliance.dsr_actions (tenant_id, request_id, action, performed_by, summary)
  VALUES (d.tenant_id, d.id, p_action, security.current_actor_id(), COALESCE(p_summary, '{}')) RETURNING dsr_actions.id INTO id;
  RETURN id;
END
$$;
REVOKE ALL ON FUNCTION compliance.record_dsr_action(uuid, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION compliance.record_dsr_action(uuid, text, jsonb) TO thyron_app;

-- The erasure job for one person (22 §5 step 5). What 22 §4 keeps for
-- accountability (approvals, publication records, audit events) keeps the
-- pseudonymous id; the person's identity is removed:
--   * their memberships of this customer are revoked (never the last owner);
--   * their pending invitations are revoked and their address removed;
--   * their notices and preferences here are deleted;
--   * if they belong to no other customer, their name, address and sign-in
--     identity are erased (the record stays as the pseudonymous id).
CREATE POLICY dsr_erasure ON identity.users FOR UPDATE TO thyron_owner
  USING (current_setting('thyron.dsr_erasure', true) = 'on') WITH CHECK (current_setting('thyron.dsr_erasure', true) = 'on');
CREATE OR REPLACE FUNCTION compliance.erase_subject(p_request uuid, p_user uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE d compliance.data_subject_requests; t uuid := security.current_tenant_id(); was_scope text := current_setting('app.scope', true);
        revoked integer; invites integer; notices integer; prefs integer; anonymised integer := 0; out jsonb; owners integer; v_email text;
BEGIN
  d := compliance.dsr_in_progress(p_request, ARRAY['erasure']);
  PERFORM set_config('app.scope', 'tenant', true);
  IF NOT EXISTS (SELECT 1 FROM identity.memberships m WHERE m.tenant_id = t AND m.user_id = p_user) THEN
    RAISE EXCEPTION 'the person is not, and was not, a member of this customer' USING ERRCODE = 'no_data_found', HINT = 'compliance.subject_not_found';
  END IF;
  SELECT count(*) INTO owners FROM identity.memberships m WHERE m.tenant_id = t AND m.role_code = 'tenant_owner' AND m.status = 'active' AND m.user_id <> p_user;
  IF owners = 0 AND EXISTS (SELECT 1 FROM identity.memberships m WHERE m.tenant_id = t AND m.user_id = p_user AND m.role_code = 'tenant_owner' AND m.status = 'active') THEN
    RAISE EXCEPTION 'the last tenant owner is not erased; appoint another owner first' USING ERRCODE = 'check_violation', HINT = 'organisation.last_owner';
  END IF;
  SELECT u.email INTO v_email FROM identity.users u WHERE u.id = p_user;
  -- Membership and invitation rules are for the platform in use; erasure sets them aside for these statements only (as 0028 does).
  PERFORM set_config('session_replication_role', 'replica', true);
  UPDATE identity.memberships SET status = 'revoked', revoked_at = now(), revoked_by = security.current_actor_id()
   WHERE tenant_id = t AND user_id = p_user AND status <> 'revoked';
  GET DIAGNOSTICS revoked = ROW_COUNT;
  UPDATE identity.invitations i SET status = CASE WHEN i.status = 'pending' THEN 'revoked' ELSE i.status END, email = 'erased-' || i.id || '@erased.invalid'
   WHERE i.tenant_id = t AND v_email IS NOT NULL AND lower(i.email) = lower(v_email);
  GET DIAGNOSTICS invites = ROW_COUNT;
  PERFORM set_config('session_replication_role', 'origin', true);
  DELETE FROM notifications.notifications WHERE tenant_id = t AND user_id = p_user;
  GET DIAGNOSTICS notices = ROW_COUNT;
  DELETE FROM notifications.preferences WHERE tenant_id = t AND user_id = p_user;
  GET DIAGNOSTICS prefs = ROW_COUNT;
  IF NOT EXISTS (SELECT 1 FROM identity.memberships o WHERE o.user_id = p_user AND o.tenant_id <> t) THEN
    PERFORM set_config('thyron.dsr_erasure', 'on', true);
    PERFORM set_config('session_replication_role', 'replica', true);
    UPDATE identity.users u SET external_identity_id = 'erased:' || u.id, email = 'erased-' || u.id || '@erased.invalid', display_name = NULL,
           mfa_enrolled = false, status = 'deactivated'
     WHERE u.id = p_user AND u.external_identity_id NOT LIKE 'erased:%';
    GET DIAGNOSTICS anonymised = ROW_COUNT;
    PERFORM set_config('session_replication_role', 'origin', true);
    PERFORM set_config('thyron.dsr_erasure', '', true);
  END IF;
  out := jsonb_build_object('user_id', p_user, 'memberships_revoked', revoked, 'invitations_erased', invites, 'notifications_deleted', notices,
                            'preferences_deleted', prefs, 'identity_anonymised', anonymised = 1,
                            'kept', jsonb_build_array('editorial_approvals', 'publishing_records', 'audit_events'),
                            'kept_reason', 'Accountability records keep the pseudonymous id (22 §4)');
  INSERT INTO compliance.dsr_actions (tenant_id, request_id, action, performed_by, summary)
  VALUES (t, d.id, 'erased', security.current_actor_id(), out);
  PERFORM set_config('app.scope', COALESCE(was_scope, ''), true);
  RETURN out;
END
$$;
REVOKE ALL ON FUNCTION compliance.erase_subject(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION compliance.erase_subject(uuid, uuid) TO thyron_app;
-- Invitations are revoked by the erasure in the tenant's context.
CREATE POLICY dsr_erasure ON identity.invitations FOR UPDATE TO thyron_owner
  USING (tenant_id = security.current_tenant_id()) WITH CHECK (tenant_id = security.current_tenant_id());

-- ======================================================================
-- 7. Retention for every data class (22 §4, NFR-PR-04)
-- ======================================================================
-- The default period of each class (days), the action and whether 22 §4
-- deletes it only after review.
CREATE OR REPLACE FUNCTION compliance.retention_default(p_class text, OUT days integer, OUT action text, OUT review boolean)
LANGUAGE sql IMMUTABLE AS $$
  SELECT x.d, x.a, x.r FROM (VALUES
    ('identity_accounts',    90,    'anonymise', false),
    ('draft_content',        NULL,  'delete',    true),   -- life of the workspace
    ('published_content',    2557,  'delete',    true),   -- 7 years; public record and correction history
    ('ai_execution_logs',    90,    'delete',    false),  -- prompts and outputs; usage metadata kept
    ('ai_usage',             2557,  'delete',    true),
    ('editorial_approvals',  2557,  'delete',    true),
    ('publishing_records',   2557,  'delete',    false),
    ('monitoring_events',    395,   'delete',    false),  -- 13 months (intelligence.run_maintenance)
    ('observations',         90,    'delete',    false),  -- (intelligence.run_maintenance)
    ('intelligence_cases',   2192,  'delete',    true),   -- closure + 6 years, after review
    ('evidence',             2192,  'delete',    true),
    ('legal_authorisations', 2192,  'delete',    true),   -- expiry + 6 years
    ('audit_events',         2557,  'delete',    true),   -- partition drop after a chain checkpoint
    ('commercial_records',   3653,  'delete',    true)    -- 10 years after the contract ends
  ) AS x(c, d, a, r) WHERE x.c = p_class
$$;

CREATE TABLE compliance.retention_runs (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id      uuid NOT NULL,
    run_id         uuid NOT NULL,
    data_class     text NOT NULL,
    retention_days integer,
    policy_id      uuid,
    action         text NOT NULL CHECK (action IN ('delete', 'anonymise', 'archive', 'review', 'delegated', 'none')),
    eligible       bigint NOT NULL DEFAULT 0,
    deleted        bigint NOT NULL DEFAULT 0,
    anonymised     bigint NOT NULL DEFAULT 0,
    held           bigint NOT NULL DEFAULT 0,
    ran_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX retention_runs_tenant ON compliance.retention_runs (tenant_id, ran_at DESC);
CREATE TABLE compliance.retention_reviews (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id   uuid NOT NULL,
    data_class  text NOT NULL,
    cutoff      date NOT NULL,
    eligible    bigint NOT NULL,
    held        bigint NOT NULL DEFAULT 0,
    raised_at   timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now(),
    status      text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
    resolved_by uuid REFERENCES identity.users(id),
    resolved_at timestamptz,
    resolution  text CHECK (length(resolution) BETWEEN 5 AND 2000),
    CHECK ((status = 'resolved') = (resolved_at IS NOT NULL AND resolution IS NOT NULL))
);
CREATE UNIQUE INDEX retention_reviews_one_open ON compliance.retention_reviews (tenant_id, data_class) WHERE status = 'open';
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['retention_runs', 'retention_reviews'] LOOP
    EXECUTE format('ALTER TABLE compliance.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE compliance.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON compliance.%I FOR SELECT TO thyron_app, thyron_worker, thyron_owner USING (tenant_id = security.current_tenant_id())', t);
    EXECUTE format('CREATE POLICY retention_round ON compliance.%I FOR ALL TO thyron_owner
      USING (security.worker_session() AND current_setting(''thyron.retention'', true) = ''on'')
      WITH CHECK (security.worker_session() AND current_setting(''thyron.retention'', true) = ''on'')', t);
    EXECUTE format('REVOKE ALL ON compliance.%I FROM PUBLIC, thyron_app, thyron_worker', t);
    EXECUTE format('GRANT SELECT ON compliance.%I TO thyron_app, thyron_worker', t);
  END LOOP;
END $$;
CREATE TRIGGER retention_runs_append_only BEFORE UPDATE OR DELETE ON compliance.retention_runs
  FOR EACH ROW EXECUTE FUNCTION security.forbid_change();
-- The compliance officer resolves a review item once, with what was decided.
CREATE POLICY resolve ON compliance.retention_reviews FOR UPDATE TO thyron_owner
  USING (tenant_id = security.current_tenant_id() AND current_setting('thyron.retention_review', true) = 'on')
  WITH CHECK (tenant_id = security.current_tenant_id());
CREATE OR REPLACE FUNCTION compliance.resolve_retention_review(p_review uuid, p_resolution text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE t uuid := security.current_tenant_id(); n integer;
BEGIN
  IF t IS NULL OR NOT identity.actor_has_permission(t, NULL, 'compliance.retention') THEN
    RAISE EXCEPTION 'only a compliance officer resolves a retention review' USING ERRCODE = 'insufficient_privilege', HINT = 'compliance.not_permitted';
  END IF;
  IF p_resolution IS NULL OR length(p_resolution) NOT BETWEEN 5 AND 2000 THEN
    RAISE EXCEPTION 'a resolution of 5 to 2000 characters is required' USING ERRCODE = 'check_violation', HINT = 'compliance.reason_required';
  END IF;
  PERFORM set_config('thyron.retention_review', 'on', true);
  UPDATE compliance.retention_reviews SET status = 'resolved', resolved_by = security.current_actor_id(), resolved_at = now(), resolution = p_resolution,
         updated_at = now() WHERE id = p_review AND tenant_id = t AND status = 'open';
  GET DIAGNOSTICS n = ROW_COUNT;
  PERFORM set_config('thyron.retention_review', '', true);
  IF n = 0 THEN RAISE EXCEPTION 'no open review item' USING ERRCODE = 'no_data_found', HINT = 'compliance.not_found'; END IF;
END
$$;
REVOKE ALL ON FUNCTION compliance.resolve_retention_review(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION compliance.resolve_retention_review(uuid, text) TO thyron_app;

-- Owner access for the nightly round, in a worker session with the retention switch on.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['identity.memberships', 'ai.execution_logs', 'ai.tasks', 'publishing.jobs', 'publishing.attempts', 'publishing.receipts',
                           'publishing.reconciliations', 'content.assets', 'content.versions', 'editorial.approvals', 'intelligence.cases',
                           'intelligence.evidence_items', 'intelligence.legal_authorisations', 'compliance.audit_events', 'commercial.contracts',
                           'compliance.retention_policies', 'compliance.legal_holds', 'organisation.workspaces', 'notifications.notifications'] LOOP
    EXECUTE format('CREATE POLICY retention_round ON %s FOR ALL TO thyron_owner
      USING (security.worker_session() AND current_setting(''thyron.retention'', true) = ''on'')
      WITH CHECK (security.worker_session() AND current_setting(''thyron.retention'', true) = ''on'')', t);
  END LOOP;
END $$;
CREATE POLICY retention_round ON identity.users FOR ALL TO thyron_owner
  USING (security.worker_session() AND current_setting('thyron.retention', true) = 'on')
  WITH CHECK (security.worker_session() AND current_setting('thyron.retention', true) = 'on');
CREATE POLICY retention_round ON organisation.tenants FOR SELECT TO thyron_owner
  USING (security.worker_session() AND current_setting('thyron.retention', true) = 'on');

-- The tenant's period for a class: its latest policy in effect, or the default.
CREATE OR REPLACE FUNCTION compliance.retention_for_class(p_tenant uuid, p_class text, OUT days integer, OUT action text, OUT policy_id uuid)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE p record; def record;
BEGIN
  SELECT r.id, r.retention_days, r.action INTO p FROM compliance.retention_policies r
   WHERE r.tenant_id = p_tenant AND r.data_class = p_class AND r.effective_from <= current_date ORDER BY r.effective_from DESC, r.created_at DESC LIMIT 1;
  SELECT * INTO def FROM compliance.retention_default(p_class);
  days := COALESCE(p.retention_days, def.days); action := COALESCE(p.action, def.action); policy_id := p.id;
END
$$;
REVOKE ALL ON FUNCTION compliance.retention_for_class(uuid, text) FROM PUBLIC;

-- Workspaces of the tenant under a legal hold (scope workspace_id).
CREATE OR REPLACE FUNCTION compliance.held_workspaces(p_tenant uuid) RETURNS uuid[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT COALESCE(array_agg((h.scope ->> 'workspace_id')::uuid), '{}') FROM compliance.legal_holds h
   WHERE h.tenant_id = p_tenant AND h.released_at IS NULL AND h.scope ? 'workspace_id'
$$;
REVOKE ALL ON FUNCTION compliance.held_workspaces(uuid) FROM PUBLIC;

-- The nightly retention round (NFR-PR-04), across tenants, in a worker
-- session. Returns one summary per tenant; the worker writes each tenant's
-- summary audit event. Every class gets one retention_runs row per tenant.
CREATE OR REPLACE FUNCTION compliance.run_retention(p_limit integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE tn record; cls text; r record; cutoff timestamptz; held uuid[]; run uuid := gen_random_uuid(); lim integer := LEAST(GREATEST(COALESCE(p_limit, 5000), 1), 50000);
        eligible bigint; deleted bigint; anonymised bigint; nheld bigint; act text; summary jsonb; out jsonb := '[]'; ids uuid[]; jobs uuid[];
        classes text[] := ARRAY['identity_accounts', 'draft_content', 'published_content', 'ai_execution_logs', 'ai_usage', 'editorial_approvals',
                                'publishing_records', 'monitoring_events', 'observations', 'intelligence_cases', 'evidence', 'legal_authorisations',
                                'audit_events', 'commercial_records'];
BEGIN
  IF NOT security.worker_session() THEN
    RAISE EXCEPTION 'retention runs in a worker session without tenant context' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM set_config('thyron.retention', 'on', true);
  FOR tn IN SELECT t.id FROM organisation.tenants t ORDER BY t.id LOOP
    held := compliance.held_workspaces(tn.id);
    summary := '{}';
    FOREACH cls IN ARRAY classes LOOP
      SELECT * INTO r FROM compliance.retention_for_class(tn.id, cls);
      eligible := 0; deleted := 0; anonymised := 0; nheld := 0; act := r.action;
      cutoff := CASE WHEN r.days IS NULL THEN NULL ELSE now() - make_interval(days => r.days) END;
      IF cls IN ('observations', 'monitoring_events') THEN
        act := 'delegated';                               -- intelligence.run_maintenance (0020) applies retention_until
      ELSIF cutoff IS NULL THEN
        act := 'none';                                    -- kept for the life of the workspace unless a policy says otherwise
      ELSIF cls = 'identity_accounts' THEN
        -- People whose every membership (here and anywhere) ended before the cutoff, and who still have their identity.
        ids := ARRAY(SELECT u.id FROM identity.users u
                      WHERE u.external_identity_id NOT LIKE 'erased:%'
                        AND EXISTS (SELECT 1 FROM identity.memberships m WHERE m.user_id = u.id AND m.tenant_id = tn.id)
                        AND NOT EXISTS (SELECT 1 FROM identity.memberships m WHERE m.user_id = u.id
                                         AND NOT ((m.status = 'revoked' AND m.revoked_at < cutoff) OR (m.expires_at IS NOT NULL AND m.expires_at < cutoff)))
                      LIMIT lim);
        eligible := cardinality(ids);
        IF eligible > 0 THEN
          PERFORM set_config('session_replication_role', 'replica', true);
          UPDATE identity.users u SET external_identity_id = 'erased:' || u.id, email = 'erased-' || u.id || '@erased.invalid', display_name = NULL,
                 mfa_enrolled = false, status = 'deactivated' WHERE u.id = ANY (ids);
          GET DIAGNOSTICS anonymised = ROW_COUNT;
          PERFORM set_config('session_replication_role', 'origin', true);
        END IF;
        act := 'anonymise';
      ELSIF cls = 'ai_execution_logs' THEN
        -- Prompts and outputs go; tokens, model and outcome stay (usage metadata, billing evidence).
        SELECT count(*) FILTER (WHERE NOT (l.workspace_id = ANY (held))), count(*) FILTER (WHERE l.workspace_id = ANY (held)) INTO eligible, nheld
          FROM ai.execution_logs l WHERE l.tenant_id = tn.id AND l.created_at < cutoff AND l.detail <> '{}'::jsonb;
        PERFORM set_config('session_replication_role', 'replica', true);
        WITH x AS (SELECT l.id FROM ai.execution_logs l WHERE l.tenant_id = tn.id AND l.created_at < cutoff AND l.detail <> '{}'::jsonb
                    AND NOT (l.workspace_id = ANY (held)) LIMIT lim)
        UPDATE ai.execution_logs l SET detail = '{}'::jsonb FROM x WHERE l.id = x.id;
        GET DIAGNOSTICS deleted = ROW_COUNT;
        WITH x AS (SELECT k.id FROM ai.tasks k WHERE k.tenant_id = tn.id AND k.finished_at < cutoff AND (k.input <> '{}'::jsonb OR k.output IS NOT NULL)
                    AND NOT (k.workspace_id = ANY (held)) LIMIT lim)
        UPDATE ai.tasks k SET input = '{}'::jsonb, output = NULL FROM x WHERE k.id = x.id;
        PERFORM set_config('session_replication_role', 'origin', true);
        act := 'delete';
      ELSIF cls = 'publishing_records' THEN
        SELECT count(*) FILTER (WHERE NOT (j.workspace_id = ANY (held))), count(*) FILTER (WHERE j.workspace_id = ANY (held)) INTO eligible, nheld
          FROM publishing.jobs j WHERE j.tenant_id = tn.id AND j.created_at < cutoff AND j.status IN ('completed', 'failed', 'cancelled');
        jobs := ARRAY(SELECT j.id FROM publishing.jobs j WHERE j.tenant_id = tn.id AND j.created_at < cutoff AND j.status IN ('completed', 'failed', 'cancelled')
                       AND NOT (j.workspace_id = ANY (held)) ORDER BY j.created_at LIMIT lim);
        IF cardinality(jobs) > 0 THEN
          -- The ledger's own refusals are for the platform in use; the period is over. Children first (no foreign key checks in this mode).
          PERFORM set_config('session_replication_role', 'replica', true);
          DELETE FROM publishing.reconciliations x WHERE x.job_id = ANY (jobs);
          DELETE FROM publishing.attempts x WHERE x.job_id = ANY (jobs);
          DELETE FROM publishing.receipts x WHERE x.job_id = ANY (jobs);
          DELETE FROM publishing.jobs x WHERE x.id = ANY (jobs);
          GET DIAGNOSTICS deleted = ROW_COUNT;
          PERFORM set_config('session_replication_role', 'origin', true);
        END IF;
        act := 'delete';
      ELSE
        -- Classes 22 §4 deletes after review: count what is past its period and raise a review item.
        SELECT CASE cls
          WHEN 'draft_content' THEN (SELECT count(*) FROM content.assets a JOIN organisation.workspaces w ON w.id = a.workspace_id
                                      WHERE a.tenant_id = tn.id AND w.status = 'archived' AND a.status IN ('draft', 'archived') AND a.created_at < cutoff)
          WHEN 'published_content' THEN (SELECT count(*) FROM content.assets a WHERE a.tenant_id = tn.id AND a.status IN ('published', 'withdrawn') AND a.created_at < cutoff)
          WHEN 'ai_usage' THEN (SELECT count(*) FROM ai.tasks k WHERE k.tenant_id = tn.id AND k.created_at < cutoff)
          WHEN 'editorial_approvals' THEN (SELECT count(*) FROM editorial.approvals a WHERE a.tenant_id = tn.id AND a.created_at < cutoff)
          WHEN 'intelligence_cases' THEN (SELECT count(*) FROM intelligence.cases c WHERE c.tenant_id = tn.id AND c.status = 'closed' AND c.closed_at < cutoff)
          WHEN 'evidence' THEN (SELECT count(*) FROM intelligence.evidence_items e JOIN intelligence.cases c ON c.id = e.case_id
                                 WHERE e.tenant_id = tn.id AND c.status = 'closed' AND c.closed_at < cutoff)
          WHEN 'legal_authorisations' THEN (SELECT count(*) FROM intelligence.legal_authorisations a WHERE a.tenant_id = tn.id AND a.valid_until < cutoff::date)
          WHEN 'audit_events' THEN (SELECT count(*) FROM compliance.audit_events e WHERE e.tenant_id = tn.id AND e.occurred_at < cutoff)
          WHEN 'commercial_records' THEN (SELECT count(*) FROM commercial.contracts c WHERE c.tenant_id = tn.id AND c.term_end < cutoff::date)
          ELSE 0 END INTO eligible;
        act := 'review';
        IF eligible > 0 THEN
          INSERT INTO compliance.retention_reviews AS v (tenant_id, data_class, cutoff, eligible, held)
          VALUES (tn.id, cls, cutoff::date, eligible, nheld)
          ON CONFLICT (tenant_id, data_class) WHERE status = 'open'
          DO UPDATE SET cutoff = EXCLUDED.cutoff, eligible = EXCLUDED.eligible, held = EXCLUDED.held, updated_at = now();
        END IF;
      END IF;
      INSERT INTO compliance.retention_runs (tenant_id, run_id, data_class, retention_days, policy_id, action, eligible, deleted, anonymised, held)
      VALUES (tn.id, run, cls, r.days, r.policy_id, act, eligible, deleted, anonymised, nheld);
      IF eligible > 0 OR deleted > 0 OR anonymised > 0 OR nheld > 0 THEN
        summary := summary || jsonb_build_object(cls, jsonb_build_object('action', act, 'eligible', eligible, 'deleted', deleted, 'anonymised', anonymised, 'held', nheld));
      END IF;
    END LOOP;
    -- Read notices go after 90 days, every notice after a year (operational, not a 22 §4 class).
    DELETE FROM notifications.notifications n WHERE n.tenant_id = tn.id
       AND ((n.read_at IS NOT NULL AND n.read_at < now() - interval '90 days') OR n.created_at < now() - interval '1 year');
    out := out || jsonb_build_object('tenant_id', tn.id, 'run_id', run, 'classes', summary);
  END LOOP;
  PERFORM set_config('thyron.retention', '', true);
  RETURN out;
END
$$;
REVOKE ALL ON FUNCTION compliance.run_retention(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION compliance.run_retention(integer) TO thyron_worker;
-- Notices of a tenant deleted by the round, through its owner policy in a worker session.
CREATE POLICY retention_round_delete ON notifications.email_deliveries FOR ALL TO thyron_owner
  USING (security.worker_session() AND current_setting('thyron.retention', true) = 'on')
  WITH CHECK (security.worker_session() AND current_setting('thyron.retention', true) = 'on');

-- ======================================================================
-- 8. Export, deletion and the catalogues
-- ======================================================================
CREATE OR REPLACE FUNCTION compliance.export_schemas() RETURNS text[]
LANGUAGE sql IMMUTABLE AS $$
  SELECT ARRAY['organisation', 'identity', 'agency', 'accounts', 'content', 'ai', 'editorial', 'publishing', 'intelligence',
               'analytics', 'compliance', 'commercial', 'billing', 'events', 'notifications']
$$;
RESET ROLE;
ALTER TABLE compliance.export_exclusions DISABLE TRIGGER USER;
ALTER TABLE compliance.deletion_rules DISABLE TRIGGER USER;
-- The catalogues are fixed for the platform in use; a migration (as the superuser) extends them.
INSERT INTO compliance.export_exclusions (table_name, column_name, reason) VALUES
  ('events.dead_letters', NULL, 'Relay bookkeeping of events that could not be delivered; the changes themselves are exported as records and audit events'),
  ('notifications.email_deliveries', NULL, 'The e-mail queue: delivery state of notices that are themselves exported'),
  ('notifications.rules', NULL, 'The platform''s catalogue of notification rules; not customer data');
INSERT INTO compliance.deletion_rules (table_name, disposition, keep_where, reason) VALUES
  ('compliance.staff_access_grants', 'retain', NULL,
   'The record of THYRON staff access to the customer (NFR-SE-09); kept with the audit chain it accompanies'),
  ('compliance.dsr_actions', 'retain', NULL, 'The steps taken on data subject requests: accountability evidence, kept with the audit chain'),
  ('compliance.retention_runs', 'retain', NULL, 'The evidence that retention ran (NFR-PR-04): counts only, kept with the audit chain');
RESET ROLE;
ALTER TABLE compliance.export_exclusions ENABLE TRIGGER USER;
ALTER TABLE compliance.deletion_rules ENABLE TRIGGER USER;
