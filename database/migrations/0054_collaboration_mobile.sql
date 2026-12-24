-- THYRON database migration 0054: mobile, collaboration and external access
-- (milestone M21, workstream E "Mobile, collaboration and integrations",
-- D-43; premium upgrade review items 186-190, 197-199).
--
--   * Feature switches per national environment (national.feature_switch):
--     the open owner decisions of D-43 are features that stay OFF until the
--     country's configuration (national.environments.configuration, versioned
--     with a reason on every change, M3) names them under
--     "feature_switches" with the value true. Nothing here switches one on.
--     This migration reads `web_push`, `guest_access` and `briefing_links`.
--   * Web Push (review 187): a person's push subscriptions, their quiet hours
--     (in a time zone they choose: there is no default) and a per-kind push
--     choice on their notification preferences. A notice queues a push only
--     where the country switched web_push on, the person subscribed and wants
--     push for that kind (critical kinds by default, others only when chosen).
--     The queue holds the notice's id only: the payload names no content.
--     During quiet hours a push waits until they end, unless it is a
--     mandatory kind and the person lets those through.
--   * A recorded team channel per incident and per case (review 188):
--     append-only messages with mentions; visible only to those who can see
--     the incident, or who have access to the case (need to know), never to
--     guests; kept exactly as long as their incident or case (deleted with
--     it, held with it). A mention notifies the person once per subject.
--   * Meetings on incidents (review 189): links only (https), with minutes
--     kept as append-only versions.
--   * Calendar feeds (review 190): per person, revocable, a secret stored as
--     its SHA-256 only, rotated by replacing the hash.
--   * Read-only briefing links (review 197): a share link to one approved or
--     published content version, with an expiry within the customer's limit,
--     revocable, its token stored as a hash; it stops working when the item
--     is withdrawn or archived, or the switch is turned off.
--   * Watermarked exports (review 198): every watermarked document is
--     recorded (who, when, what, its hash) in compliance.export_watermarks.
--   * Guest access for external counsel on one case (review 199): requested
--     by the case's lead or a manager, approved by another person (tenant
--     owner or compliance officer), time-boxed within the customer's limit,
--     through an invitation for the guest-only role `external_counsel`; on
--     acceptance a read grant on that case and the membership expire
--     together, enforced at sign-in and by case need-to-know.
SET ROLE thyron_owner;

-- ======================================================================
-- 1. Feature switches per national environment
-- ======================================================================
CREATE POLICY feature_switch_lookup ON organisation.tenants FOR SELECT TO thyron_owner
  USING (current_setting('thyron.switch_lookup', true) = 'on');

-- True only when the tenant's national environment names the feature under
-- configuration.feature_switches with the JSON value true. Off otherwise.
CREATE OR REPLACE FUNCTION national.feature_switch(p_tenant uuid, p_feature text) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE r boolean;
BEGIN
  IF p_feature IS NULL OR p_feature !~ '^[a-z][a-z_]{1,40}$' THEN RETURN false; END IF;
  PERFORM set_config('thyron.switch_lookup', 'on', true);
  SELECT COALESCE(e.configuration -> 'feature_switches' -> p_feature = 'true'::jsonb, false) INTO r
    FROM organisation.tenants t JOIN national.environments e ON e.id = t.national_environment_id
   WHERE t.id = p_tenant;
  PERFORM set_config('thyron.switch_lookup', '', true);
  RETURN COALESCE(r, false);
END
$$;
REVOKE ALL ON FUNCTION national.feature_switch(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION national.feature_switch(uuid, text) TO thyron_app, thyron_worker;

-- ======================================================================
-- 2. Web Push
-- ======================================================================
CREATE TABLE notifications.push_subscriptions (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id    uuid NOT NULL REFERENCES organisation.tenants(id),
    user_id      uuid NOT NULL REFERENCES identity.users(id),
    -- The browser maker's push service address for this device (a capability URL).
    endpoint     text NOT NULL UNIQUE CHECK (endpoint ~ '^https://[^\s/@]+/' AND length(endpoint) <= 2000),
    p256dh       text NOT NULL CHECK (p256dh ~ '^[A-Za-z0-9_-]{80,100}$'),
    auth_secret  text NOT NULL CHECK (auth_secret ~ '^[A-Za-z0-9_-]{16,32}$'),
    -- The person's own name for the device ("work phone"); optional.
    device_label text CHECK (length(btrim(device_label)) BETWEEN 1 AND 100),
    created_at   timestamptz NOT NULL DEFAULT now(),
    last_push_at timestamptz,
    revoked_at   timestamptz,
    revoke_reason text CHECK (revoke_reason IN ('person', 'gone', 'membership_ended', 'switch_off'))
);
CREATE INDEX push_subscriptions_person ON notifications.push_subscriptions (tenant_id, user_id) WHERE revoked_at IS NULL;

CREATE TABLE notifications.push_settings (
    tenant_id      uuid NOT NULL REFERENCES organisation.tenants(id),
    user_id        uuid NOT NULL REFERENCES identity.users(id),
    quiet_start    time,
    quiet_end      time,
    -- The person's own time zone for the quiet hours: no default (THYRON is global).
    time_zone      text,
    -- Mandatory kinds (SEV1/SEV2 incidents, publishing suspended) arrive during quiet hours.
    mandatory_breaks_quiet boolean NOT NULL DEFAULT true,
    updated_at     timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, user_id),
    CONSTRAINT push_settings_quiet CHECK ((quiet_start IS NULL) = (quiet_end IS NULL) AND (quiet_start IS NULL OR quiet_start <> quiet_end)),
    CONSTRAINT push_settings_zone CHECK (quiet_start IS NULL OR time_zone IS NOT NULL),
    CONSTRAINT push_settings_zone_form CHECK (time_zone IS NULL OR time_zone ~ '^[A-Za-z][A-Za-z0-9_+-]*(/[A-Za-z0-9_+-]+){0,2}$')
);

ALTER TABLE notifications.preferences ADD COLUMN push boolean;

CREATE TABLE notifications.push_deliveries (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES organisation.tenants(id),
    notification_id uuid NOT NULL REFERENCES notifications.notifications(id) ON DELETE CASCADE,
    subscription_id uuid NOT NULL REFERENCES notifications.push_subscriptions(id) ON DELETE CASCADE,
    status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed', 'dropped')),
    attempts        integer NOT NULL DEFAULT 0,
    last_error      text CHECK (length(last_error) <= 500),
    next_attempt_at timestamptz NOT NULL DEFAULT now(),
    created_at      timestamptz NOT NULL DEFAULT now(),
    sent_at         timestamptz,
    UNIQUE (notification_id, subscription_id)
);
CREATE INDEX push_deliveries_due ON notifications.push_deliveries (next_attempt_at) WHERE status = 'pending';

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['push_subscriptions', 'push_settings', 'push_deliveries'] LOOP
    EXECUTE format('ALTER TABLE notifications.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE notifications.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON notifications.%I FROM PUBLIC, thyron_app, thyron_worker', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON notifications.%I FOR ALL TO thyron_worker, thyron_owner
                      USING (tenant_id = security.current_tenant_id()) WITH CHECK (tenant_id = security.current_tenant_id())', t);
  END LOOP;
END $$;
CREATE POLICY own_devices ON notifications.push_subscriptions FOR ALL TO thyron_app
  USING (tenant_id = security.current_tenant_id() AND user_id = security.current_actor_id())
  WITH CHECK (tenant_id = security.current_tenant_id() AND user_id = security.current_actor_id());
CREATE POLICY own_settings ON notifications.push_settings FOR ALL TO thyron_app
  USING (tenant_id = security.current_tenant_id() AND user_id = security.current_actor_id())
  WITH CHECK (tenant_id = security.current_tenant_id() AND user_id = security.current_actor_id());
CREATE POLICY push_queue ON notifications.push_deliveries FOR ALL TO thyron_owner
  USING (security.worker_session() AND current_setting('thyron.notify', true) = 'on')
  WITH CHECK (security.worker_session() AND current_setting('thyron.notify', true) = 'on');
CREATE POLICY push_queue ON notifications.push_subscriptions FOR ALL TO thyron_owner
  USING (security.worker_session() AND current_setting('thyron.notify', true) = 'on')
  WITH CHECK (security.worker_session() AND current_setting('thyron.notify', true) = 'on');
CREATE POLICY push_queue ON notifications.push_settings FOR SELECT TO thyron_owner
  USING (security.worker_session() AND current_setting('thyron.notify', true) = 'on');
GRANT SELECT, INSERT (tenant_id, user_id, endpoint, p256dh, auth_secret, device_label), UPDATE (revoked_at, revoke_reason, device_label)
  ON notifications.push_subscriptions TO thyron_app;
GRANT SELECT, INSERT, UPDATE (quiet_start, quiet_end, time_zone, mandatory_breaks_quiet, updated_at), DELETE ON notifications.push_settings TO thyron_app;
GRANT UPDATE (push) ON notifications.preferences TO thyron_app;
GRANT INSERT (tenant_id, user_id, kind, in_app, email, push) ON notifications.preferences TO thyron_app;
GRANT SELECT ON notifications.push_subscriptions, notifications.push_settings, notifications.push_deliveries TO thyron_worker;

-- Subscribing: only where push is switched on, at most ten devices, revocation final.
CREATE OR REPLACE FUNCTION notifications.check_push_subscription() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF current_user = 'thyron_app' AND NOT national.feature_switch(NEW.tenant_id, 'web_push') THEN
      RAISE EXCEPTION 'push notifications are not switched on for this country' USING ERRCODE = 'insufficient_privilege', HINT = 'notifications.push_off';
    END IF;
    IF (SELECT count(*) FROM notifications.push_subscriptions s WHERE s.tenant_id = NEW.tenant_id AND s.user_id = NEW.user_id AND s.revoked_at IS NULL) >= 10 THEN
      RAISE EXCEPTION 'at most ten devices receive push notifications' USING ERRCODE = 'check_violation', HINT = 'notifications.push_devices_limit';
    END IF;
    NEW.revoked_at := NULL; NEW.revoke_reason := NULL;
    RETURN NEW;
  END IF;
  IF OLD.revoked_at IS NOT NULL AND (NEW.revoked_at IS DISTINCT FROM OLD.revoked_at OR NEW.revoke_reason IS DISTINCT FROM OLD.revoke_reason) THEN
    RAISE EXCEPTION 'a revoked device stays revoked: subscribe again' USING ERRCODE = 'check_violation', HINT = 'notifications.immutable';
  END IF;
  IF NEW.revoked_at IS NOT NULL AND OLD.revoked_at IS NULL THEN
    NEW.revoked_at := now(); NEW.revoke_reason := COALESCE(NEW.revoke_reason, 'person');
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER push_subscriptions_rules BEFORE INSERT OR UPDATE ON notifications.push_subscriptions
  FOR EACH ROW EXECUTE FUNCTION notifications.check_push_subscription();

CREATE OR REPLACE FUNCTION notifications.check_push_settings() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.time_zone IS NOT NULL AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_timezone_names z WHERE z.name = NEW.time_zone) THEN
    RAISE EXCEPTION 'unknown time zone' USING ERRCODE = 'check_violation', HINT = 'notifications.time_zone_unknown';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER push_settings_rules BEFORE INSERT OR UPDATE ON notifications.push_settings
  FOR EACH ROW EXECUTE FUNCTION notifications.check_push_settings();

-- A notice queues one push per live device of the person, where the
-- country switched push on and the person wants push for that kind (by
-- default: critical kinds only). Runs where the notice is written (inside
-- notifications.fan_out and the functions below, in the tenant's context).
CREATE OR REPLACE FUNCTION notifications.queue_push() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE wants boolean; previous text := current_setting('app.tenant_id', true);
BEGIN
  IF NOT national.feature_switch(NEW.tenant_id, 'web_push') THEN RETURN NULL; END IF;
  -- The notice's own tenant, whichever session wrote it (the relay's worker session has none).
  PERFORM set_config('app.tenant_id', NEW.tenant_id::text, true);
  SELECT p.push INTO wants FROM notifications.preferences p WHERE p.tenant_id = NEW.tenant_id AND p.user_id = NEW.user_id AND p.kind = NEW.kind;
  IF COALESCE(wants, NEW.severity = 'critical') THEN
    INSERT INTO notifications.push_deliveries (tenant_id, notification_id, subscription_id)
    SELECT NEW.tenant_id, NEW.id, s.id FROM notifications.push_subscriptions s
     WHERE s.tenant_id = NEW.tenant_id AND s.user_id = NEW.user_id AND s.revoked_at IS NULL
    ON CONFLICT DO NOTHING;
  END IF;
  PERFORM set_config('app.tenant_id', COALESCE(previous, ''), true);
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION notifications.queue_push() FROM PUBLIC;
CREATE TRIGGER notifications_queue_push AFTER INSERT ON notifications.notifications
  FOR EACH ROW EXECUTE FUNCTION notifications.queue_push();

-- When the person's quiet hours end, or NULL when they are not in them now.
CREATE OR REPLACE FUNCTION notifications.quiet_until(p_tenant uuid, p_user uuid, p_mandatory boolean, p_at timestamptz DEFAULT now())
RETURNS timestamptz
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE s record; local_ts timestamp; t time; end_local timestamp;
BEGIN
  SELECT x.* INTO s FROM notifications.push_settings x WHERE x.tenant_id = p_tenant AND x.user_id = p_user;
  IF s.quiet_start IS NULL OR (p_mandatory AND s.mandatory_breaks_quiet) THEN RETURN NULL; END IF;
  local_ts := p_at AT TIME ZONE s.time_zone;
  t := local_ts::time;
  IF s.quiet_start < s.quiet_end THEN
    IF t >= s.quiet_start AND t < s.quiet_end THEN end_local := local_ts::date + s.quiet_end; ELSE RETURN NULL; END IF;
  ELSE   -- across midnight, e.g. 22:00-07:00
    IF t >= s.quiet_start THEN end_local := local_ts::date + 1 + s.quiet_end;
    ELSIF t < s.quiet_end THEN end_local := local_ts::date + s.quiet_end;
    ELSE RETURN NULL; END IF;
  END IF;
  RETURN end_local AT TIME ZONE s.time_zone;
END
$$;
REVOKE ALL ON FUNCTION notifications.quiet_until(uuid, uuid, boolean, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION notifications.quiet_until(uuid, uuid, boolean, timestamptz) TO thyron_worker, thyron_app;

-- The push queue, for the worker: due deliveries with the device's keys and
-- the notice id. Deliveries in quiet hours are moved to their end; those
-- whose country switched push off, or whose device was revoked, are dropped.
CREATE OR REPLACE FUNCTION notifications.claim_pushes(p_limit integer)
RETURNS TABLE (delivery_id uuid, tenant_id uuid, notification_id uuid, endpoint text, p256dh text, auth_secret text, attempts integer)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
DECLARE d record; q timestamptz; n integer := 0;
BEGIN
  IF NOT security.worker_session() THEN
    RAISE EXCEPTION 'pushes are sent by the worker' USING ERRCODE = 'insufficient_privilege', HINT = 'notifications.not_permitted';
  END IF;
  PERFORM set_config('thyron.notify', 'on', true);
  FOR d IN SELECT x.id, x.tenant_id, x.notification_id, x.attempts, s.endpoint, s.p256dh, s.auth_secret, s.revoked_at, s.user_id,
                  EXISTS (SELECT 1 FROM notifications.notifications nn JOIN notifications.rules r ON r.kind = nn.kind AND r.mandatory WHERE nn.id = x.notification_id) AS mandatory
             FROM notifications.push_deliveries x JOIN notifications.push_subscriptions s ON s.id = x.subscription_id
            WHERE x.status = 'pending' AND x.next_attempt_at <= now()
            ORDER BY x.next_attempt_at LIMIT GREATEST(p_limit, 1) * 4 FOR UPDATE OF x SKIP LOCKED LOOP
    IF d.revoked_at IS NOT NULL OR NOT national.feature_switch(d.tenant_id, 'web_push') THEN
      UPDATE notifications.push_deliveries SET status = 'dropped', last_error = 'device revoked or push switched off' WHERE id = d.id;
      CONTINUE;
    END IF;
    q := notifications.quiet_until(d.tenant_id, d.user_id, d.mandatory);
    IF q IS NOT NULL THEN
      UPDATE notifications.push_deliveries SET next_attempt_at = q WHERE id = d.id;
      CONTINUE;
    END IF;
    EXIT WHEN n >= p_limit;
    n := n + 1;
    UPDATE notifications.push_deliveries SET attempts = attempts + 1, next_attempt_at = now() + interval '2 minutes' WHERE id = d.id;
    delivery_id := d.id; tenant_id := d.tenant_id; notification_id := d.notification_id; endpoint := d.endpoint;
    p256dh := d.p256dh; auth_secret := d.auth_secret; attempts := d.attempts + 1;
    RETURN NEXT;
  END LOOP;
  PERFORM set_config('thyron.notify', '', true);
END
$$;

-- The outcome of one push: sent; retry (back-off, at most five attempts);
-- gone (the push service says the device unsubscribed: the device is
-- revoked); rejected (given up).
CREATE OR REPLACE FUNCTION notifications.record_push_attempt(p_delivery uuid, p_outcome text, p_error text) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE d record; s text;
BEGIN
  IF NOT security.worker_session() THEN
    RAISE EXCEPTION 'pushes are sent by the worker' USING ERRCODE = 'insufficient_privilege', HINT = 'notifications.not_permitted';
  END IF;
  IF p_outcome IS NULL OR p_outcome NOT IN ('sent', 'retry', 'gone', 'rejected') THEN
    RAISE EXCEPTION 'unknown outcome' USING ERRCODE = 'check_violation', HINT = 'notifications.outcome_unknown';
  END IF;
  PERFORM set_config('thyron.notify', 'on', true);
  SELECT x.id, x.attempts, x.subscription_id INTO d FROM notifications.push_deliveries x WHERE x.id = p_delivery FOR UPDATE;
  IF d.id IS NULL THEN PERFORM set_config('thyron.notify', '', true); RETURN NULL; END IF;
  IF p_outcome = 'sent' THEN
    UPDATE notifications.push_deliveries SET status = 'sent', sent_at = now(), last_error = NULL WHERE id = p_delivery;
    UPDATE notifications.push_subscriptions SET last_push_at = now() WHERE id = d.subscription_id;
    s := 'sent';
  ELSIF p_outcome = 'gone' THEN
    UPDATE notifications.push_deliveries SET status = 'dropped', last_error = left(COALESCE(p_error, 'unsubscribed'), 500) WHERE id = p_delivery;
    UPDATE notifications.push_subscriptions SET revoked_at = now(), revoke_reason = 'gone' WHERE id = d.subscription_id AND revoked_at IS NULL;
    UPDATE notifications.push_deliveries SET status = 'dropped', last_error = 'device unsubscribed' WHERE subscription_id = d.subscription_id AND status = 'pending';
    s := 'dropped';
  ELSIF p_outcome = 'rejected' OR d.attempts >= 5 THEN
    UPDATE notifications.push_deliveries SET status = 'failed', last_error = left(COALESCE(p_error, 'rejected'), 500) WHERE id = p_delivery;
    s := 'failed';
  ELSE
    UPDATE notifications.push_deliveries SET last_error = left(p_error, 500), next_attempt_at = now() + make_interval(secs => 30 * power(2, d.attempts)::integer)
     WHERE id = p_delivery;
    s := 'pending';
  END IF;
  PERFORM set_config('thyron.notify', '', true);
  RETURN s;
END
$$;

CREATE OR REPLACE FUNCTION notifications.push_health() RETURNS TABLE (pending bigint, failed_24h bigint, oldest_pending_seconds bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
BEGIN
  IF NOT security.worker_session() THEN RAISE EXCEPTION 'worker only' USING ERRCODE = 'insufficient_privilege'; END IF;
  PERFORM set_config('thyron.notify', 'on', true);
  RETURN QUERY SELECT count(*) FILTER (WHERE d.status = 'pending' AND d.next_attempt_at <= now()),
                      count(*) FILTER (WHERE d.status = 'failed' AND d.created_at > now() - interval '24 hours'),
                      COALESCE(extract(epoch FROM now() - min(d.next_attempt_at) FILTER (WHERE d.status = 'pending' AND d.next_attempt_at <= now()))::bigint, 0)
    FROM notifications.push_deliveries d;
END
$$;
REVOKE ALL ON FUNCTION notifications.claim_pushes(integer), notifications.record_push_attempt(uuid, text, text), notifications.push_health() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION notifications.claim_pushes(integer), notifications.record_push_attempt(uuid, text, text), notifications.push_health() TO thyron_worker;

-- ======================================================================
-- 3. Team channels per incident and case, with mentions
-- ======================================================================
-- The guest-only role (section 7): external counsel on one case.
INSERT INTO identity.roles (code, name, scope, permissions) VALUES
  ('external_counsel', 'External Counsel (guest)', 'workspace', '{case.guest_read}');

-- True when the actor holds the guest role in this tenant.
CREATE OR REPLACE FUNCTION security.actor_is_guest() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM identity.memberships m WHERE m.tenant_id = security.current_tenant_id()
                    AND m.user_id = security.current_actor_id() AND m.role_code = 'external_counsel' AND m.status = 'active')
$$;
REVOKE ALL ON FUNCTION security.actor_is_guest() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION security.actor_is_guest() TO thyron_app, thyron_worker, thyron_owner;

CREATE TABLE intelligence.channel_messages (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id    uuid NOT NULL,
    workspace_id uuid NOT NULL,
    incident_id  uuid,
    case_id      uuid,
    -- NULL for a message written by governed automation or the system.
    author_id    uuid REFERENCES identity.users(id),
    author_kind  text NOT NULL DEFAULT 'person' CHECK (author_kind IN ('person', 'automation', 'system')),
    body         text NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 4000),
    mentions     uuid[] NOT NULL DEFAULT '{}' CHECK (cardinality(mentions) <= 20),
    created_at   timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT channel_messages_one_subject CHECK (num_nonnulls(incident_id, case_id) = 1),
    CONSTRAINT channel_messages_author CHECK ((author_kind = 'person') = (author_id IS NOT NULL)),
    FOREIGN KEY (workspace_id, tenant_id) REFERENCES organisation.workspaces(id, tenant_id),
    FOREIGN KEY (incident_id, tenant_id) REFERENCES intelligence.incidents(id, tenant_id) ON DELETE CASCADE,
    FOREIGN KEY (case_id, tenant_id) REFERENCES intelligence.cases(id, tenant_id) ON DELETE CASCADE
);
CREATE INDEX channel_messages_incident ON intelligence.channel_messages (incident_id, created_at) WHERE incident_id IS NOT NULL;
CREATE INDEX channel_messages_case ON intelligence.channel_messages (case_id, created_at) WHERE case_id IS NOT NULL;
ALTER TABLE intelligence.channel_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE intelligence.channel_messages FORCE ROW LEVEL SECURITY;
REVOKE ALL ON intelligence.channel_messages FROM PUBLIC;
CREATE POLICY tenant_isolation ON intelligence.channel_messages FOR ALL TO thyron_app, thyron_worker, thyron_owner
  USING (tenant_id = security.current_tenant_id() AND (security.tenant_scope() OR workspace_id = security.current_workspace_id()))
  WITH CHECK (tenant_id = security.current_tenant_id() AND (security.tenant_scope() OR workspace_id = security.current_workspace_id()));
-- Need to know: the subject must be visible (incidents) or accessible (cases), and guests never see the team's channel.
CREATE POLICY channel_need_to_know ON intelligence.channel_messages AS RESTRICTIVE FOR ALL TO thyron_app
  USING (NOT security.actor_is_guest()
         AND (incident_id IS NULL OR EXISTS (SELECT 1 FROM intelligence.incidents i WHERE i.id = incident_id))
         AND (case_id IS NULL OR security.has_case_access(case_id)))
  WITH CHECK (NOT security.actor_is_guest()
         AND (incident_id IS NULL OR EXISTS (SELECT 1 FROM intelligence.incidents i WHERE i.id = incident_id))
         AND (case_id IS NULL OR security.case_access_at_least(case_id, 'contribute')));
GRANT SELECT, INSERT (tenant_id, workspace_id, incident_id, case_id, author_id, body, mentions) ON intelligence.channel_messages TO thyron_app;
GRANT SELECT ON intelligence.channel_messages TO thyron_worker;

-- A message is written once by the signed-in person (or by automation
-- through intelligence.post_automation_message), in its subject's
-- workspace; each mention names a member who can see the subject.
CREATE OR REPLACE FUNCTION intelligence.check_channel_message() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid; ws uuid; m uuid; lead uuid;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'channel messages are a record: never changed' USING ERRCODE = 'insufficient_privilege', HINT = 'collaboration.immutable';
  END IF;
  IF current_user = 'thyron_app' THEN
    IF actor IS NULL THEN RAISE EXCEPTION 'no signed-in user' USING ERRCODE = 'insufficient_privilege'; END IF;
    NEW.author_id := actor; NEW.author_kind := 'person'; NEW.created_at := now();
  END IF;
  IF NEW.incident_id IS NOT NULL THEN
    SELECT i.workspace_id INTO ws FROM intelligence.incidents i WHERE i.id = NEW.incident_id;
  ELSE
    SELECT c.workspace_id, c.lead_investigator INTO ws, lead FROM intelligence.cases c WHERE c.id = NEW.case_id;
  END IF;
  IF ws IS NULL OR ws <> NEW.workspace_id THEN
    RAISE EXCEPTION 'a message belongs to its subject''s workspace' USING ERRCODE = 'check_violation', HINT = 'collaboration.subject_invalid';
  END IF;
  NEW.mentions := ARRAY(SELECT DISTINCT x FROM unnest(NEW.mentions) x WHERE x IS DISTINCT FROM NEW.author_id);
  FOREACH m IN ARRAY NEW.mentions LOOP
    IF NOT EXISTS (SELECT 1 FROM identity.memberships x WHERE x.tenant_id = NEW.tenant_id AND x.user_id = m AND x.status = 'active'
                     AND x.role_code <> 'external_counsel' AND (x.expires_at IS NULL OR x.expires_at > now())
                     AND (x.workspace_id IS NULL OR x.workspace_id = NEW.workspace_id))
       OR (NEW.case_id IS NOT NULL AND m IS DISTINCT FROM lead AND NOT EXISTS (
             SELECT 1 FROM intelligence.case_access_grants g WHERE g.case_id = NEW.case_id AND g.user_id = m AND g.revoked_at IS NULL
                AND (g.expires_at IS NULL OR g.expires_at > now()))) THEN
      RAISE EXCEPTION 'a mention names a member who can see this %', CASE WHEN NEW.case_id IS NULL THEN 'incident' ELSE 'case' END
        USING ERRCODE = 'check_violation', HINT = 'collaboration.mention_invalid';
    END IF;
  END LOOP;
  RETURN NEW;
END
$$;
-- Deletion happens only with the subject (foreign-key cascade, run by the database), never by a role.
CREATE TRIGGER channel_messages_rules BEFORE INSERT OR UPDATE ON intelligence.channel_messages
  FOR EACH ROW EXECUTE FUNCTION intelligence.check_channel_message();

-- Mentions notify once per person and subject while the notice is unread.
ALTER TABLE notifications.rules DROP CONSTRAINT rules_recipients_check;
ALTER TABLE notifications.rules ADD CONSTRAINT rules_recipients_check CHECK (recipients IN ('job_requester', 'workspace_deciders', 'review_requester',
  'incident_responders', 'authorisation_officers', 'commercial_contacts', 'tenant_owners', 'compliance_officers', 'alert_on_call', 'note_mentions', 'task_assignee',
  'mentioned_users', 'automation_targets'));
-- alert_on_call (0044) and note_mentions, task_assignee (0045) are kept: each redefinition carries every earlier kind.
-- (the two new kinds are added at the end, as the catalogue's owner cannot write past its own row-level security)

CREATE OR REPLACE FUNCTION intelligence.notify_mentions() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE ev uuid := gen_random_uuid(); subj text := CASE WHEN NEW.incident_id IS NULL THEN 'case' ELSE 'incident' END;
BEGIN
  INSERT INTO events.outbox (id, tenant_id, workspace_id, event_type, aggregate_type, aggregate_id, actor_type, actor_id, payload)
  VALUES (ev, NEW.tenant_id, NEW.workspace_id, 'collaboration.channel.message_posted', subj, COALESCE(NEW.incident_id, NEW.case_id),
          CASE NEW.author_kind WHEN 'person' THEN 'user' ELSE 'system' END, NEW.author_id::text,
          jsonb_build_object('message_id', NEW.id, subj || '_id', COALESCE(NEW.incident_id, NEW.case_id), 'mentions', to_jsonb(NEW.mentions),
                             'author_kind', NEW.author_kind));
  INSERT INTO notifications.notifications (tenant_id, workspace_id, user_id, kind, severity, subject_type, subject_id, params, event_id)
  SELECT NEW.tenant_id, NEW.workspace_id, m, 'channel.mentioned', 'info', subj, COALESCE(NEW.incident_id, NEW.case_id),
         jsonb_build_object('message_id', NEW.id), ev
    FROM unnest(NEW.mentions) m
   WHERE NOT EXISTS (SELECT 1 FROM notifications.preferences p WHERE p.tenant_id = NEW.tenant_id AND p.user_id = m AND p.kind = 'channel.mentioned'
                        AND p.in_app IS FALSE AND p.email IS NOT TRUE AND p.push IS NOT TRUE)
  ON CONFLICT DO NOTHING;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION intelligence.notify_mentions() FROM PUBLIC;
CREATE TRIGGER channel_messages_mentions AFTER INSERT ON intelligence.channel_messages
  FOR EACH ROW EXECUTE FUNCTION intelligence.notify_mentions();

-- ======================================================================
-- 4. Meetings on incidents (links only) and their minutes
-- ======================================================================
CREATE TABLE intelligence.incident_meetings (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id    uuid NOT NULL,
    workspace_id uuid NOT NULL,
    incident_id  uuid NOT NULL,
    title        text NOT NULL CHECK (length(btrim(title)) BETWEEN 3 AND 200),
    -- A link to the customer's own meeting service; THYRON builds no video service.
    join_url     text NOT NULL CHECK (join_url ~ '^https://[^\s/@:]+(:[0-9]{2,5})?(/[^\s]*)?$' AND length(join_url) <= 2000),
    starts_at    timestamptz NOT NULL,
    ends_at      timestamptz,
    status       text NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'held', 'cancelled')),
    created_by   uuid NOT NULL REFERENCES identity.users(id),
    created_at   timestamptz NOT NULL DEFAULT now(),
    UNIQUE (id, tenant_id),
    CONSTRAINT incident_meetings_period CHECK (ends_at IS NULL OR ends_at > starts_at),
    FOREIGN KEY (workspace_id, tenant_id) REFERENCES organisation.workspaces(id, tenant_id),
    FOREIGN KEY (incident_id, tenant_id) REFERENCES intelligence.incidents(id, tenant_id) ON DELETE CASCADE
);
CREATE INDEX incident_meetings_incident ON intelligence.incident_meetings (incident_id, starts_at);

-- Minutes: every version kept; the latest is shown.
CREATE TABLE intelligence.meeting_minutes (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id    uuid NOT NULL,
    workspace_id uuid NOT NULL,
    meeting_id   uuid NOT NULL,
    version      integer NOT NULL CHECK (version >= 1),
    body         text NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 20000),
    recorded_by  uuid NOT NULL REFERENCES identity.users(id),
    recorded_at  timestamptz NOT NULL DEFAULT now(),
    UNIQUE (meeting_id, version),
    FOREIGN KEY (workspace_id, tenant_id) REFERENCES organisation.workspaces(id, tenant_id),
    FOREIGN KEY (meeting_id, tenant_id) REFERENCES intelligence.incident_meetings(id, tenant_id) ON DELETE CASCADE
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['incident_meetings', 'meeting_minutes'] LOOP
    EXECUTE format('ALTER TABLE intelligence.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE intelligence.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON intelligence.%I FROM PUBLIC', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON intelligence.%I FOR ALL TO thyron_app, thyron_worker, thyron_owner
       USING (tenant_id = security.current_tenant_id() AND (security.tenant_scope() OR workspace_id = security.current_workspace_id()))
       WITH CHECK (tenant_id = security.current_tenant_id() AND (security.tenant_scope() OR workspace_id = security.current_workspace_id()))', t);
  END LOOP;
END $$;
CREATE POLICY meeting_need_to_know ON intelligence.incident_meetings AS RESTRICTIVE FOR ALL TO thyron_app
  USING (NOT security.actor_is_guest() AND EXISTS (SELECT 1 FROM intelligence.incidents i WHERE i.id = incident_id))
  WITH CHECK (NOT security.actor_is_guest() AND EXISTS (SELECT 1 FROM intelligence.incidents i WHERE i.id = incident_id));
CREATE POLICY minutes_need_to_know ON intelligence.meeting_minutes AS RESTRICTIVE FOR ALL TO thyron_app
  USING (EXISTS (SELECT 1 FROM intelligence.incident_meetings x WHERE x.id = meeting_id))
  WITH CHECK (EXISTS (SELECT 1 FROM intelligence.incident_meetings x WHERE x.id = meeting_id));
GRANT SELECT, INSERT (tenant_id, workspace_id, incident_id, title, join_url, starts_at, ends_at), UPDATE (status)
  ON intelligence.incident_meetings TO thyron_app;
GRANT SELECT, INSERT (tenant_id, workspace_id, meeting_id, body) ON intelligence.meeting_minutes TO thyron_app;
GRANT SELECT ON intelligence.incident_meetings, intelligence.meeting_minutes TO thyron_worker;

-- Meetings are added by the incident's commander or a coordinator; minutes
-- by them, as a new version; only the status of a meeting changes.
CREATE OR REPLACE FUNCTION intelligence.check_meeting() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid; i record;
BEGIN
  SELECT x.workspace_id, x.commander_id INTO i FROM intelligence.incidents x WHERE x.id = NEW.incident_id;
  IF i.workspace_id IS NULL OR i.workspace_id <> NEW.workspace_id THEN
    RAISE EXCEPTION 'a meeting belongs to its incident''s workspace' USING ERRCODE = 'check_violation', HINT = 'collaboration.subject_invalid';
  END IF;
  IF current_user = 'thyron_app' THEN
    IF actor IS NULL OR NOT (actor = i.commander_id OR identity.actor_holds_role(NEW.tenant_id, NEW.workspace_id, ARRAY['incident_coordinator'])) THEN
      RAISE EXCEPTION 'the incident''s commander or a coordinator arranges its meetings' USING ERRCODE = 'insufficient_privilege', HINT = 'collaboration.not_permitted';
    END IF;
    IF TG_OP = 'INSERT' THEN NEW.created_by := actor; NEW.created_at := now(); NEW.status := 'scheduled'; END IF;
  END IF;
  IF TG_OP = 'UPDATE' AND ((NEW.tenant_id, NEW.workspace_id, NEW.incident_id, NEW.title, NEW.join_url, NEW.starts_at, NEW.ends_at, NEW.created_by, NEW.created_at)
                           IS DISTINCT FROM (OLD.tenant_id, OLD.workspace_id, OLD.incident_id, OLD.title, OLD.join_url, OLD.starts_at, OLD.ends_at, OLD.created_by, OLD.created_at)
                           OR OLD.status = 'cancelled') THEN
    RAISE EXCEPTION 'a meeting only changes its status, and a cancelled one is final' USING ERRCODE = 'check_violation', HINT = 'collaboration.immutable';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER incident_meetings_rules BEFORE INSERT OR UPDATE ON intelligence.incident_meetings
  FOR EACH ROW EXECUTE FUNCTION intelligence.check_meeting();

CREATE OR REPLACE FUNCTION intelligence.check_minutes() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid; mt record;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'minutes are kept: record a new version' USING ERRCODE = 'insufficient_privilege', HINT = 'collaboration.immutable';
  END IF;
  SELECT x.workspace_id, x.status, i.commander_id INTO mt
    FROM intelligence.incident_meetings x JOIN intelligence.incidents i ON i.id = x.incident_id WHERE x.id = NEW.meeting_id;
  IF mt.workspace_id IS NULL OR mt.workspace_id <> NEW.workspace_id THEN
    RAISE EXCEPTION 'minutes belong to their meeting''s workspace' USING ERRCODE = 'check_violation', HINT = 'collaboration.subject_invalid';
  END IF;
  IF current_user = 'thyron_app' THEN
    IF actor IS NULL OR NOT (actor = mt.commander_id OR identity.actor_holds_role(NEW.tenant_id, NEW.workspace_id, ARRAY['incident_coordinator'])) THEN
      RAISE EXCEPTION 'the incident''s commander or a coordinator records the minutes' USING ERRCODE = 'insufficient_privilege', HINT = 'collaboration.not_permitted';
    END IF;
    NEW.recorded_by := actor;
  END IF;
  IF mt.status = 'cancelled' THEN
    RAISE EXCEPTION 'a cancelled meeting has no minutes' USING ERRCODE = 'check_violation', HINT = 'collaboration.meeting_cancelled';
  END IF;
  NEW.recorded_at := now();
  NEW.version := COALESCE((SELECT max(v.version) FROM intelligence.meeting_minutes v WHERE v.meeting_id = NEW.meeting_id), 0) + 1;
  RETURN NEW;
END
$$;
CREATE TRIGGER meeting_minutes_rules BEFORE INSERT OR UPDATE OR DELETE ON intelligence.meeting_minutes
  FOR EACH ROW EXECUTE FUNCTION intelligence.check_minutes();
REVOKE UPDATE, DELETE ON intelligence.meeting_minutes FROM thyron_app;

-- ======================================================================
-- 5. Calendar feeds
-- ======================================================================
CREATE TABLE organisation.calendar_feeds (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id     uuid NOT NULL REFERENCES organisation.tenants(id),
    user_id       uuid NOT NULL REFERENCES identity.users(id),
    -- The workspace whose items the feed lists; NULL: every workspace the person may see.
    workspace_id  uuid,
    name          text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 100),
    kinds         text[] NOT NULL CHECK (cardinality(kinds) BETWEEN 1 AND 2 AND kinds <@ ARRAY['publications', 'authorisation_expiries']),
    -- Only the SHA-256 of the secret in the feed's address; the secret is shown once.
    secret_sha256 text NOT NULL UNIQUE CHECK (secret_sha256 ~ '^[0-9a-f]{64}$'),
    created_at    timestamptz NOT NULL DEFAULT now(),
    rotated_at    timestamptz,
    revoked_at    timestamptz,
    last_used_at  timestamptz,
    FOREIGN KEY (workspace_id, tenant_id) REFERENCES organisation.workspaces(id, tenant_id)
);
CREATE INDEX calendar_feeds_person ON organisation.calendar_feeds (tenant_id, user_id);
ALTER TABLE organisation.calendar_feeds ENABLE ROW LEVEL SECURITY;
ALTER TABLE organisation.calendar_feeds FORCE ROW LEVEL SECURITY;
REVOKE ALL ON organisation.calendar_feeds FROM PUBLIC;
CREATE POLICY own_feeds ON organisation.calendar_feeds FOR ALL TO thyron_app
  USING (tenant_id = security.current_tenant_id() AND user_id = security.current_actor_id()
         AND (security.tenant_scope() OR workspace_id IS NULL OR workspace_id = security.current_workspace_id()))
  WITH CHECK (tenant_id = security.current_tenant_id() AND user_id = security.current_actor_id()
         AND (security.tenant_scope() OR workspace_id IS NULL OR workspace_id = security.current_workspace_id()));
CREATE POLICY tenant_isolation ON organisation.calendar_feeds FOR ALL TO thyron_worker, thyron_owner
  USING (tenant_id = security.current_tenant_id() AND (security.tenant_scope() OR workspace_id IS NULL OR workspace_id = security.current_workspace_id()))
  WITH CHECK (tenant_id = security.current_tenant_id() AND (security.tenant_scope() OR workspace_id IS NULL OR workspace_id = security.current_workspace_id()));
CREATE POLICY feed_lookup ON organisation.calendar_feeds FOR ALL TO thyron_owner
  USING (current_setting('thyron.feed_lookup', true) = 'on') WITH CHECK (current_setting('thyron.feed_lookup', true) = 'on');
GRANT SELECT (id, tenant_id, user_id, workspace_id, name, kinds, created_at, rotated_at, revoked_at, last_used_at),
      INSERT (tenant_id, user_id, workspace_id, name, kinds, secret_sha256), UPDATE (secret_sha256, rotated_at, revoked_at)
  ON organisation.calendar_feeds TO thyron_app;
GRANT SELECT ON organisation.calendar_feeds TO thyron_worker;

CREATE OR REPLACE FUNCTION organisation.check_calendar_feed() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.created_at := now(); NEW.revoked_at := NULL; NEW.rotated_at := NULL; NEW.last_used_at := NULL;
    IF (SELECT count(*) FROM organisation.calendar_feeds f WHERE f.tenant_id = NEW.tenant_id AND f.user_id = NEW.user_id AND f.revoked_at IS NULL) >= 10 THEN
      RAISE EXCEPTION 'at most ten calendar feeds per person' USING ERRCODE = 'check_violation', HINT = 'collaboration.feeds_limit';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.revoked_at IS NOT NULL THEN
    RAISE EXCEPTION 'a revoked feed stays revoked' USING ERRCODE = 'check_violation', HINT = 'collaboration.feed_revoked';
  END IF;
  IF (NEW.tenant_id, NEW.user_id, NEW.workspace_id, NEW.name, NEW.kinds, NEW.created_at) IS DISTINCT FROM
     (OLD.tenant_id, OLD.user_id, OLD.workspace_id, OLD.name, OLD.kinds, OLD.created_at) THEN
    RAISE EXCEPTION 'a feed is only rotated or revoked' USING ERRCODE = 'check_violation', HINT = 'collaboration.immutable';
  END IF;
  IF NEW.secret_sha256 <> OLD.secret_sha256 THEN NEW.rotated_at := now(); END IF;
  IF NEW.revoked_at IS NOT NULL THEN NEW.revoked_at := now(); END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER calendar_feeds_rules BEFORE INSERT OR UPDATE ON organisation.calendar_feeds
  FOR EACH ROW EXECUTE FUNCTION organisation.check_calendar_feed();

-- The feed a secret opens, if it is live and its person still an active member:
-- the context the API then reads the titles in (the person's own rights).
CREATE OR REPLACE FUNCTION organisation.resolve_calendar_feed(p_secret_sha256 text)
RETURNS TABLE (feed_id uuid, tenant_id uuid, user_id uuid, workspace_id uuid, kinds text[], scope text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
DECLARE f record; sc text;
BEGIN
  PERFORM set_config('thyron.feed_lookup', 'on', true);
  SELECT x.* INTO f FROM organisation.calendar_feeds x WHERE x.secret_sha256 = p_secret_sha256 AND x.revoked_at IS NULL;
  IF f.id IS NOT NULL THEN
    SELECT CASE WHEN bool_or(m.workspace_id IS NULL) THEN 'tenant' ELSE 'workspace' END INTO sc
      FROM identity.memberships m JOIN organisation.tenants t ON t.id = m.tenant_id
     WHERE m.tenant_id = f.tenant_id AND m.user_id = f.user_id AND m.status = 'active' AND (m.expires_at IS NULL OR m.expires_at > now())
       AND m.role_code <> 'external_counsel' AND (f.workspace_id IS NULL OR m.workspace_id IS NULL OR m.workspace_id = f.workspace_id);
    IF sc IS NOT NULL THEN
      UPDATE organisation.calendar_feeds SET last_used_at = now() WHERE id = f.id;
      feed_id := f.id; tenant_id := f.tenant_id; user_id := f.user_id; workspace_id := f.workspace_id; kinds := f.kinds; scope := sc;
      RETURN NEXT;
    END IF;
  END IF;
  PERFORM set_config('thyron.feed_lookup', '', true);
END
$$;
CREATE POLICY feed_lookup ON identity.memberships FOR SELECT TO thyron_owner USING (current_setting('thyron.feed_lookup', true) = 'on');
CREATE POLICY feed_lookup ON organisation.tenants FOR SELECT TO thyron_owner USING (current_setting('thyron.feed_lookup', true) = 'on');
REVOKE ALL ON FUNCTION organisation.resolve_calendar_feed(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION organisation.resolve_calendar_feed(text) TO thyron_app;

-- ======================================================================
-- 6. External access limits, briefing share links and watermarks
-- ======================================================================
-- The customer's own limits for guests and share links (owner decision
-- D-43: off by default; the country's switch must also be on).
CREATE TABLE organisation.external_access_settings (
    tenant_id            uuid PRIMARY KEY REFERENCES organisation.tenants(id),
    guest_access_enabled boolean NOT NULL DEFAULT false,
    guest_max_days       integer CHECK (guest_max_days BETWEEN 1 AND 90),
    share_links_enabled  boolean NOT NULL DEFAULT false,
    share_link_max_days  integer CHECK (share_link_max_days BETWEEN 1 AND 90),
    updated_by           uuid REFERENCES identity.users(id),
    updated_at           timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT external_access_guest_limit CHECK (NOT guest_access_enabled OR guest_max_days IS NOT NULL),
    CONSTRAINT external_access_share_limit CHECK (NOT share_links_enabled OR share_link_max_days IS NOT NULL)
);
ALTER TABLE organisation.external_access_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE organisation.external_access_settings FORCE ROW LEVEL SECURITY;
REVOKE ALL ON organisation.external_access_settings FROM PUBLIC;
CREATE POLICY tenant_isolation ON organisation.external_access_settings FOR ALL TO thyron_app, thyron_worker, thyron_owner
  USING (tenant_id = security.current_tenant_id()) WITH CHECK (tenant_id = security.current_tenant_id());
GRANT SELECT, INSERT, UPDATE (guest_access_enabled, guest_max_days, share_links_enabled, share_link_max_days, updated_by, updated_at)
  ON organisation.external_access_settings TO thyron_app;
GRANT SELECT ON organisation.external_access_settings TO thyron_worker;
CREATE OR REPLACE FUNCTION organisation.check_external_access() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid;
BEGIN
  IF current_user = 'thyron_app' AND (actor IS NULL OR NOT identity.actor_is_tenant_owner(NEW.tenant_id)) THEN
    RAISE EXCEPTION 'the tenant owner sets the limits for external access' USING ERRCODE = 'insufficient_privilege', HINT = 'collaboration.not_permitted';
  END IF;
  NEW.updated_by := actor; NEW.updated_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER external_access_settings_rules BEFORE INSERT OR UPDATE ON organisation.external_access_settings
  FOR EACH ROW EXECUTE FUNCTION organisation.check_external_access();

CREATE TABLE content.share_links (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id      uuid NOT NULL,
    workspace_id   uuid NOT NULL,
    asset_id       uuid NOT NULL,
    version_id     uuid NOT NULL,
    token_sha256   text NOT NULL UNIQUE CHECK (token_sha256 ~ '^[0-9a-f]{64}$'),
    -- Who the link is for, as the sharer describes them ("partner ministry"); shown in the watermark.
    recipient_label text NOT NULL CHECK (length(btrim(recipient_label)) BETWEEN 2 AND 200),
    created_by     uuid NOT NULL REFERENCES identity.users(id),
    created_at     timestamptz NOT NULL DEFAULT now(),
    expires_at     timestamptz NOT NULL,
    revoked_at     timestamptz,
    revoked_by     uuid REFERENCES identity.users(id),
    revoke_reason  text CHECK (length(btrim(revoke_reason)) BETWEEN 5 AND 500),
    view_count     integer NOT NULL DEFAULT 0,
    last_viewed_at timestamptz,
    UNIQUE (id, tenant_id),
    CONSTRAINT share_links_revoked CHECK ((revoked_at IS NULL) = (revoked_by IS NULL) OR revoked_by IS NULL),
    FOREIGN KEY (workspace_id, tenant_id) REFERENCES organisation.workspaces(id, tenant_id),
    FOREIGN KEY (asset_id, tenant_id) REFERENCES content.assets(id, tenant_id),
    FOREIGN KEY (version_id, tenant_id) REFERENCES content.versions(id, tenant_id)
);
ALTER TABLE content.share_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE content.share_links FORCE ROW LEVEL SECURITY;
REVOKE ALL ON content.share_links FROM PUBLIC;
CREATE POLICY tenant_isolation ON content.share_links FOR ALL TO thyron_app, thyron_worker, thyron_owner
  USING (tenant_id = security.current_tenant_id() AND (security.tenant_scope() OR workspace_id = security.current_workspace_id()))
  WITH CHECK (tenant_id = security.current_tenant_id() AND (security.tenant_scope() OR workspace_id = security.current_workspace_id()));
CREATE POLICY share_lookup ON content.share_links FOR ALL TO thyron_owner
  USING (current_setting('thyron.share_lookup', true) = 'on') WITH CHECK (current_setting('thyron.share_lookup', true) = 'on');
GRANT SELECT (id, tenant_id, workspace_id, asset_id, version_id, recipient_label, created_by, created_at, expires_at, revoked_at, revoked_by,
              revoke_reason, view_count, last_viewed_at),
      INSERT (tenant_id, workspace_id, asset_id, version_id, token_sha256, recipient_label, expires_at), UPDATE (revoked_at, revoke_reason)
  ON content.share_links TO thyron_app;
GRANT SELECT ON content.share_links TO thyron_worker;

-- A link shares the approved latest version of an approved or published
-- item, is made by an editorial decider, within the customer's limit, and
-- only where the country and the customer switched share links on.
CREATE OR REPLACE FUNCTION content.check_share_link() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid; a record; lim integer;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF current_user = 'thyron_app' THEN
      IF actor IS NULL OR NOT identity.actor_has_permission(NEW.tenant_id, NEW.workspace_id, 'approval.decide') THEN
        RAISE EXCEPTION 'an editorial decider shares a briefing' USING ERRCODE = 'insufficient_privilege', HINT = 'collaboration.not_permitted';
      END IF;
      NEW.created_by := actor;
    END IF;
    IF NOT national.feature_switch(NEW.tenant_id, 'briefing_links') THEN
      RAISE EXCEPTION 'briefing links are not switched on for this country' USING ERRCODE = 'insufficient_privilege', HINT = 'collaboration.share_links_off';
    END IF;
    SELECT CASE WHEN s.share_links_enabled THEN s.share_link_max_days END INTO lim FROM organisation.external_access_settings s WHERE s.tenant_id = NEW.tenant_id;
    IF lim IS NULL THEN
      RAISE EXCEPTION 'the customer has not switched briefing links on' USING ERRCODE = 'insufficient_privilege', HINT = 'collaboration.share_links_off';
    END IF;
    IF NEW.expires_at <= now() OR NEW.expires_at > now() + make_interval(days => lim) THEN
      RAISE EXCEPTION 'a briefing link expires within % days', lim USING ERRCODE = 'check_violation', HINT = 'collaboration.expiry_beyond_limit';
    END IF;
    SELECT x.status, x.workspace_id INTO a FROM content.assets x WHERE x.id = NEW.asset_id;
    IF a.status NOT IN ('approved', 'published') OR a.workspace_id <> NEW.workspace_id THEN
      RAISE EXCEPTION 'only approved or published content is shared' USING ERRCODE = 'check_violation', HINT = 'collaboration.not_approved';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM content.versions v WHERE v.id = NEW.version_id AND v.asset_id = NEW.asset_id
                      AND v.version_number = (SELECT max(w.version_number) FROM content.versions w WHERE w.asset_id = NEW.asset_id))
       OR NOT EXISTS (SELECT 1 FROM editorial.approvals ap WHERE ap.version_id = NEW.version_id AND ap.decision = 'approved') THEN
      RAISE EXCEPTION 'the link shares the approved latest version' USING ERRCODE = 'check_violation', HINT = 'collaboration.not_approved';
    END IF;
    NEW.created_at := now(); NEW.revoked_at := NULL; NEW.revoked_by := NULL; NEW.view_count := 0; NEW.last_viewed_at := NULL;
    RETURN NEW;
  END IF;
  IF current_user = 'thyron_app' THEN
    IF OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL OR NEW.revoke_reason IS NULL THEN
      RAISE EXCEPTION 'a link is only revoked, once, with a reason' USING ERRCODE = 'check_violation', HINT = 'collaboration.immutable';
    END IF;
    IF NOT (actor = OLD.created_by OR identity.actor_has_permission(OLD.tenant_id, OLD.workspace_id, 'approval.decide')) THEN
      RAISE EXCEPTION 'the sharer or an editorial decider revokes a link' USING ERRCODE = 'insufficient_privilege', HINT = 'collaboration.not_permitted';
    END IF;
    NEW.revoked_at := now(); NEW.revoked_by := actor;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER share_links_rules BEFORE INSERT OR UPDATE ON content.share_links
  FOR EACH ROW EXECUTE FUNCTION content.check_share_link();

-- What a live link shows (read-only), counting the view. Nothing when the
-- link is unknown, revoked or expired, the item was withdrawn or archived,
-- or a switch was turned off since.
CREATE POLICY share_lookup ON content.assets FOR SELECT TO thyron_owner USING (current_setting('thyron.share_lookup', true) = 'on');
CREATE POLICY share_lookup ON content.versions FOR SELECT TO thyron_owner USING (current_setting('thyron.share_lookup', true) = 'on');
CREATE POLICY share_lookup ON organisation.external_access_settings FOR SELECT TO thyron_owner USING (current_setting('thyron.share_lookup', true) = 'on');
CREATE POLICY share_lookup ON identity.users FOR SELECT TO thyron_owner USING (current_setting('thyron.share_lookup', true) = 'on');
CREATE OR REPLACE FUNCTION content.view_share_link(p_token_sha256 text)
RETURNS TABLE (link_id uuid, tenant_id uuid, workspace_id uuid, asset_id uuid, version_id uuid, title text, body text, language text,
               disclosure_label text, recipient_label text, shared_by text, created_by uuid, expires_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
DECLARE l record;
BEGIN
  PERFORM set_config('thyron.share_lookup', 'on', true);
  SELECT s.*, v.title AS v_title, v.body AS v_body, v.language AS v_language, v.disclosure_label AS v_disclosure, u.display_name AS sharer
    INTO l
    FROM content.share_links s JOIN content.assets a ON a.id = s.asset_id JOIN content.versions v ON v.id = s.version_id
    JOIN identity.users u ON u.id = s.created_by
    JOIN organisation.external_access_settings x ON x.tenant_id = s.tenant_id
   WHERE s.token_sha256 = p_token_sha256 AND s.revoked_at IS NULL AND s.expires_at > now()
     AND a.status IN ('approved', 'published') AND x.share_links_enabled;
  IF l.id IS NOT NULL AND national.feature_switch(l.tenant_id, 'briefing_links') THEN
    UPDATE content.share_links SET view_count = view_count + 1, last_viewed_at = now() WHERE id = l.id;
    link_id := l.id; tenant_id := l.tenant_id; workspace_id := l.workspace_id; asset_id := l.asset_id; version_id := l.version_id;
    title := l.v_title; body := l.v_body; language := l.v_language; disclosure_label := l.v_disclosure; recipient_label := l.recipient_label;
    shared_by := l.sharer; created_by := l.created_by; expires_at := l.expires_at;
    RETURN NEXT;
  END IF;
  PERFORM set_config('thyron.share_lookup', '', true);
END
$$;
REVOKE ALL ON FUNCTION content.view_share_link(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION content.view_share_link(text) TO thyron_app;

-- Every watermarked document: who received it, when, what, and its hash, so a copy found later can be traced.
CREATE TABLE compliance.export_watermarks (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id    uuid NOT NULL REFERENCES organisation.tenants(id),
    workspace_id uuid,
    recipient_kind text NOT NULL CHECK (recipient_kind IN ('person', 'guest', 'share_link', 'api_key')),
    -- The person (or the share link or API key) the document was made for.
    recipient_id uuid NOT NULL,
    object_type  text NOT NULL CHECK (object_type ~ '^[a-z][a-z_]{1,40}$'),
    object_id    uuid,
    format       text NOT NULL CHECK (format IN ('csv', 'json', 'stix', 'ics', 'html', 'text', 'binary')),
    sha256       text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
    created_at   timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (workspace_id, tenant_id) REFERENCES organisation.workspaces(id, tenant_id)
);
CREATE INDEX export_watermarks_tenant ON compliance.export_watermarks (tenant_id, created_at DESC);
ALTER TABLE compliance.export_watermarks ENABLE ROW LEVEL SECURITY;
ALTER TABLE compliance.export_watermarks FORCE ROW LEVEL SECURITY;
REVOKE ALL ON compliance.export_watermarks FROM PUBLIC;
CREATE POLICY tenant_isolation ON compliance.export_watermarks FOR ALL TO thyron_app, thyron_worker, thyron_owner
  USING (tenant_id = security.current_tenant_id() AND (security.tenant_scope() OR workspace_id IS NULL OR workspace_id = security.current_workspace_id()))
  WITH CHECK (tenant_id = security.current_tenant_id() AND (security.tenant_scope() OR workspace_id IS NULL OR workspace_id = security.current_workspace_id()));
GRANT SELECT, INSERT (id, tenant_id, workspace_id, recipient_kind, recipient_id, object_type, object_id, format, sha256) ON compliance.export_watermarks TO thyron_app;
GRANT SELECT ON compliance.export_watermarks TO thyron_worker;
CREATE TRIGGER export_watermarks_append_only BEFORE UPDATE OR DELETE ON compliance.export_watermarks
  FOR EACH ROW WHEN (current_user IN ('thyron_app', 'thyron_worker')) EXECUTE FUNCTION security.forbid_change();

-- ======================================================================
-- 7. Guest access for external counsel on one case
-- ======================================================================
CREATE TABLE intelligence.case_guest_grants (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL,
    workspace_id    uuid NOT NULL,
    case_id         uuid NOT NULL,
    guest_email     text NOT NULL CHECK (guest_email = lower(guest_email) AND guest_email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
    guest_name      text NOT NULL CHECK (length(btrim(guest_name)) BETWEEN 2 AND 200),
    purpose         text NOT NULL CHECK (length(btrim(purpose)) BETWEEN 10 AND 2000),
    days            integer NOT NULL CHECK (days BETWEEN 1 AND 90),
    status          text NOT NULL DEFAULT 'requested' CHECK (status IN ('requested', 'refused', 'approved', 'active', 'revoked', 'expired')),
    requested_by    uuid NOT NULL REFERENCES identity.users(id),
    requested_at    timestamptz NOT NULL DEFAULT now(),
    decided_by      uuid REFERENCES identity.users(id),
    decided_at      timestamptz,
    decision_note   text CHECK (length(btrim(decision_note)) BETWEEN 5 AND 2000),
    expires_at      timestamptz,
    invitation_id   uuid REFERENCES identity.invitations(id),
    user_id         uuid REFERENCES identity.users(id),
    access_grant_id uuid,
    activated_at    timestamptz,
    revoked_by      uuid REFERENCES identity.users(id),
    revoked_at      timestamptz,
    revoke_reason   text CHECK (length(btrim(revoke_reason)) BETWEEN 5 AND 2000),
    UNIQUE (id, tenant_id),
    CONSTRAINT guest_two_people CHECK (decided_by IS NULL OR decided_by <> requested_by),
    CONSTRAINT guest_decided CHECK (status NOT IN ('refused', 'approved', 'active', 'expired') OR decided_at IS NOT NULL),
    CONSTRAINT guest_expiry CHECK (status NOT IN ('approved', 'active', 'expired') OR expires_at IS NOT NULL),
    FOREIGN KEY (workspace_id, tenant_id) REFERENCES organisation.workspaces(id, tenant_id),
    FOREIGN KEY (case_id, tenant_id) REFERENCES intelligence.cases(id, tenant_id)
);
CREATE UNIQUE INDEX case_guest_grants_live ON intelligence.case_guest_grants (case_id, guest_email) WHERE status IN ('requested', 'approved', 'active');
ALTER TABLE intelligence.case_guest_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE intelligence.case_guest_grants FORCE ROW LEVEL SECURITY;
REVOKE ALL ON intelligence.case_guest_grants FROM PUBLIC;
CREATE POLICY tenant_isolation ON intelligence.case_guest_grants FOR ALL TO thyron_app, thyron_worker, thyron_owner
  USING (tenant_id = security.current_tenant_id() AND (security.tenant_scope() OR workspace_id = security.current_workspace_id()))
  WITH CHECK (tenant_id = security.current_tenant_id() AND (security.tenant_scope() OR workspace_id = security.current_workspace_id()));
-- Seen by those with access to the case, by tenant owners and compliance officers (who decide), and by the guest.
CREATE POLICY guest_need_to_know ON intelligence.case_guest_grants AS RESTRICTIVE FOR ALL TO thyron_app
  USING (user_id = security.current_actor_id() OR (NOT security.actor_is_guest() AND (security.has_case_access(case_id)
         OR identity.actor_holds_role(tenant_id, NULL, ARRAY['tenant_owner', 'compliance_officer']))))
  WITH CHECK (NOT security.actor_is_guest());
GRANT SELECT ON intelligence.case_guest_grants TO thyron_app, thyron_worker;
CREATE TRIGGER case_guest_grants_direct BEFORE INSERT OR UPDATE OR DELETE ON intelligence.case_guest_grants
  FOR EACH ROW WHEN (current_user IN ('thyron_app', 'thyron_worker')) EXECUTE FUNCTION security.forbid_change();

-- The guest role is granted only through an approved guest grant (never by an invitation a person writes).
CREATE OR REPLACE FUNCTION identity.check_guest_invitation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.role_code = 'external_counsel' AND current_user = 'thyron_app' THEN
    RAISE EXCEPTION 'guest access is requested and approved for one case' USING ERRCODE = 'insufficient_privilege', HINT = 'collaboration.guest_by_grant_only';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER invitations_guest_role BEFORE INSERT ON identity.invitations
  FOR EACH ROW EXECUTE FUNCTION identity.check_guest_invitation();

-- Request: the case's lead or a manager, where the country and the customer allow guests, within the customer's limit.
CREATE OR REPLACE FUNCTION intelligence.request_guest_access(p_case uuid, p_email text, p_name text, p_purpose text, p_days integer) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE actor uuid := security.current_actor_id(); c record; lim integer; gid uuid;
BEGIN
  IF actor IS NULL OR security.actor_is_guest() OR NOT security.case_access_at_least(p_case, 'manage') THEN
    RAISE EXCEPTION 'the case''s lead or a manager asks for guest access' USING ERRCODE = 'insufficient_privilege', HINT = 'collaboration.not_permitted';
  END IF;
  SELECT x.id, x.tenant_id, x.workspace_id, x.status INTO c FROM intelligence.cases x WHERE x.id = p_case;
  IF c.id IS NULL THEN RAISE EXCEPTION 'no such case' USING ERRCODE = 'no_data_found', HINT = 'request.not_found'; END IF;
  IF c.status NOT IN ('open', 'suspended') THEN
    RAISE EXCEPTION 'a closed case takes no guests' USING ERRCODE = 'check_violation', HINT = 'intelligence.case_final';
  END IF;
  IF NOT national.feature_switch(c.tenant_id, 'guest_access') THEN
    RAISE EXCEPTION 'guest access is not switched on for this country' USING ERRCODE = 'insufficient_privilege', HINT = 'collaboration.guest_access_off';
  END IF;
  SELECT CASE WHEN s.guest_access_enabled THEN s.guest_max_days END INTO lim FROM organisation.external_access_settings s WHERE s.tenant_id = c.tenant_id;
  IF lim IS NULL THEN
    RAISE EXCEPTION 'the customer has not switched guest access on' USING ERRCODE = 'insufficient_privilege', HINT = 'collaboration.guest_access_off';
  END IF;
  IF p_days IS NULL OR p_days < 1 OR p_days > lim THEN
    RAISE EXCEPTION 'guest access lasts at most % days', lim USING ERRCODE = 'check_violation', HINT = 'collaboration.expiry_beyond_limit';
  END IF;
  IF EXISTS (SELECT 1 FROM identity.memberships m JOIN identity.users u ON u.id = m.user_id
              WHERE m.tenant_id = c.tenant_id AND lower(u.email) = lower(p_email) AND m.status = 'active' AND m.role_code <> 'external_counsel') THEN
    RAISE EXCEPTION 'this person is a member: grant case access instead' USING ERRCODE = 'check_violation', HINT = 'collaboration.guest_is_member';
  END IF;
  INSERT INTO intelligence.case_guest_grants (tenant_id, workspace_id, case_id, guest_email, guest_name, purpose, days, requested_by)
  VALUES (c.tenant_id, c.workspace_id, p_case, lower(btrim(p_email)), btrim(p_name), btrim(p_purpose), p_days, actor) RETURNING id INTO gid;
  INSERT INTO events.outbox (tenant_id, workspace_id, event_type, aggregate_type, aggregate_id, actor_type, actor_id, payload)
  VALUES (c.tenant_id, c.workspace_id, 'collaboration.guest_access.requested', 'case', p_case, 'user', actor::text,
          jsonb_build_object('grant_id', gid, 'case_id', p_case, 'days_remaining', p_days));
  RETURN gid;
END
$$;

-- Decide: another person, a tenant owner or compliance officer. Approval
-- creates the guest's invitation (its token hash is given by the API, which
-- shows the token once) and starts the period now.
CREATE OR REPLACE FUNCTION intelligence.decide_guest_access(p_grant uuid, p_approve boolean, p_note text, p_token_sha256 text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE actor uuid := security.current_actor_id(); g record; inv uuid;
BEGIN
  SELECT x.* INTO g FROM intelligence.case_guest_grants x WHERE x.id = p_grant AND x.tenant_id = security.current_tenant_id() FOR UPDATE;
  IF g.id IS NULL THEN RAISE EXCEPTION 'no such request' USING ERRCODE = 'no_data_found', HINT = 'request.not_found'; END IF;
  IF actor IS NULL OR NOT identity.actor_holds_role(g.tenant_id, NULL, ARRAY['tenant_owner', 'compliance_officer']) THEN
    RAISE EXCEPTION 'a tenant owner or compliance officer decides guest access' USING ERRCODE = 'insufficient_privilege', HINT = 'collaboration.not_permitted';
  END IF;
  IF actor = g.requested_by THEN
    RAISE EXCEPTION 'the requester cannot approve their own request' USING ERRCODE = 'insufficient_privilege', HINT = 'collaboration.two_person_rule';
  END IF;
  IF g.status <> 'requested' THEN
    RAISE EXCEPTION 'the request was already decided' USING ERRCODE = 'check_violation', HINT = 'collaboration.not_open';
  END IF;
  IF p_note IS NULL OR length(btrim(p_note)) < 5 THEN
    RAISE EXCEPTION 'a decision gives its reason' USING ERRCODE = 'check_violation', HINT = 'collaboration.reason_required';
  END IF;
  IF NOT p_approve THEN
    UPDATE intelligence.case_guest_grants SET status = 'refused', decided_by = actor, decided_at = now(), decision_note = btrim(p_note) WHERE id = p_grant;
    RETURN NULL;
  END IF;
  IF NOT national.feature_switch(g.tenant_id, 'guest_access')
     OR NOT EXISTS (SELECT 1 FROM organisation.external_access_settings s WHERE s.tenant_id = g.tenant_id AND s.guest_access_enabled AND s.guest_max_days >= g.days) THEN
    RAISE EXCEPTION 'guest access is no longer allowed within these limits' USING ERRCODE = 'insufficient_privilege', HINT = 'collaboration.guest_access_off';
  END IF;
  INSERT INTO identity.invitations (tenant_id, workspace_id, email, role_code, invited_by, token_sha256, expires_at)
  VALUES (g.tenant_id, g.workspace_id, g.guest_email, 'external_counsel', actor, p_token_sha256,
          LEAST(now() + interval '7 days', now() + make_interval(days => g.days))) RETURNING id INTO inv;
  UPDATE intelligence.case_guest_grants SET status = 'approved', decided_by = actor, decided_at = now(), decision_note = btrim(p_note),
         expires_at = now() + make_interval(days => g.days), invitation_id = inv WHERE id = p_grant;
  RETURN inv;
END
$$;

-- On acceptance of the guest's invitation: the read grant on the case and
-- the membership, both ending when the guest access does.
CREATE OR REPLACE FUNCTION intelligence.activate_guest_access() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE g record; previous text := current_setting('app.tenant_id', true); gid uuid;
BEGIN
  IF NEW.role_code <> 'external_counsel' OR NEW.status <> 'accepted' OR OLD.status = 'accepted' THEN RETURN NULL; END IF;
  PERFORM set_config('app.tenant_id', NEW.tenant_id::text, true);
  PERFORM set_config('app.scope', 'tenant', true);
  SELECT x.* INTO g FROM intelligence.case_guest_grants x WHERE x.invitation_id = NEW.id FOR UPDATE;
  IF g.id IS NOT NULL AND g.status = 'approved' AND g.expires_at > now() THEN
    INSERT INTO intelligence.case_access_grants (tenant_id, workspace_id, case_id, user_id, access_level, granted_by, expires_at, reason)
    VALUES (g.tenant_id, g.workspace_id, g.case_id, NEW.accepted_by, 'read', g.decided_by, g.expires_at, 'Guest access for external counsel: ' || left(g.purpose, 1900))
    RETURNING id INTO gid;
    UPDATE identity.memberships SET expires_at = g.expires_at
     WHERE tenant_id = g.tenant_id AND user_id = NEW.accepted_by AND role_code = 'external_counsel' AND workspace_id = g.workspace_id AND status = 'active';
    UPDATE intelligence.case_guest_grants SET status = 'active', user_id = NEW.accepted_by, access_grant_id = gid, activated_at = now() WHERE id = g.id;
  END IF;
  PERFORM set_config('app.tenant_id', COALESCE(previous, ''), true);
  PERFORM set_config('app.scope', '', true);
  RETURN NULL;
END
$$;
CREATE TRIGGER invitations_guest_activation AFTER UPDATE OF status ON identity.invitations
  FOR EACH ROW EXECUTE FUNCTION intelligence.activate_guest_access();

-- Revoke: the requester, the case's lead or a manager, a tenant owner or compliance officer.
CREATE OR REPLACE FUNCTION intelligence.revoke_guest_access(p_grant uuid, p_reason text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE actor uuid := security.current_actor_id(); g record;
BEGIN
  SELECT x.* INTO g FROM intelligence.case_guest_grants x WHERE x.id = p_grant AND x.tenant_id = security.current_tenant_id() FOR UPDATE;
  IF g.id IS NULL THEN RAISE EXCEPTION 'no such grant' USING ERRCODE = 'no_data_found', HINT = 'request.not_found'; END IF;
  IF actor IS NULL OR security.actor_is_guest() OR NOT (actor = g.requested_by OR security.case_access_at_least(g.case_id, 'manage')
     OR identity.actor_holds_role(g.tenant_id, NULL, ARRAY['tenant_owner', 'compliance_officer'])) THEN
    RAISE EXCEPTION 'not permitted to end this guest access' USING ERRCODE = 'insufficient_privilege', HINT = 'collaboration.not_permitted';
  END IF;
  IF g.status NOT IN ('requested', 'approved', 'active') THEN
    RAISE EXCEPTION 'this guest access has already ended' USING ERRCODE = 'check_violation', HINT = 'collaboration.not_open';
  END IF;
  IF p_reason IS NULL OR length(btrim(p_reason)) < 5 THEN
    RAISE EXCEPTION 'give a reason' USING ERRCODE = 'check_violation', HINT = 'collaboration.reason_required';
  END IF;
  IF g.access_grant_id IS NOT NULL THEN
    UPDATE intelligence.case_access_grants SET revoked_at = now(), revoked_by = actor, revoke_reason = btrim(p_reason)
     WHERE id = g.access_grant_id AND revoked_at IS NULL;
  END IF;
  IF g.user_id IS NOT NULL THEN
    UPDATE identity.memberships SET status = 'revoked'
     WHERE tenant_id = g.tenant_id AND user_id = g.user_id AND role_code = 'external_counsel' AND workspace_id = g.workspace_id AND status = 'active';
  END IF;
  IF g.invitation_id IS NOT NULL THEN
    UPDATE identity.invitations SET status = 'revoked', revoked_by = actor, revoked_at = now() WHERE id = g.invitation_id AND status = 'pending';
  END IF;
  UPDATE intelligence.case_guest_grants SET status = 'revoked', revoked_by = actor, revoked_at = now(), revoke_reason = btrim(p_reason) WHERE id = p_grant;
END
$$;

-- Expired guest access is closed by the maintenance round (the database
-- already refuses the expired grant and membership; this keeps the record truthful).
CREATE OR REPLACE FUNCTION intelligence.expire_guest_access() RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE n integer;
BEGIN
  IF NOT security.worker_session() THEN RAISE EXCEPTION 'worker only' USING ERRCODE = 'insufficient_privilege'; END IF;
  PERFORM set_config('thyron.guest_expiry', 'on', true);
  UPDATE intelligence.case_guest_grants SET status = 'expired' WHERE status IN ('approved', 'active') AND expires_at <= now();
  GET DIAGNOSTICS n = ROW_COUNT;
  PERFORM set_config('thyron.guest_expiry', '', true);
  RETURN n;
END
$$;
CREATE POLICY guest_expiry ON intelligence.case_guest_grants FOR ALL TO thyron_owner
  USING (security.worker_session() AND current_setting('thyron.guest_expiry', true) = 'on')
  WITH CHECK (security.worker_session() AND current_setting('thyron.guest_expiry', true) = 'on');
REVOKE ALL ON FUNCTION intelligence.request_guest_access(uuid, text, text, text, integer), intelligence.decide_guest_access(uuid, boolean, text, text),
  intelligence.revoke_guest_access(uuid, text), intelligence.expire_guest_access(), intelligence.activate_guest_access() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION intelligence.request_guest_access(uuid, text, text, text, integer), intelligence.decide_guest_access(uuid, boolean, text, text),
  intelligence.revoke_guest_access(uuid, text) TO thyron_app;
GRANT EXECUTE ON FUNCTION intelligence.expire_guest_access() TO thyron_worker;

-- ======================================================================
-- 8. Personal data: a person who leaves the customer stops receiving pushes and feeds
-- ======================================================================
CREATE OR REPLACE FUNCTION identity.end_personal_channels() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE previous text := current_setting('app.tenant_id', true);
BEGIN
  IF NEW.status = 'revoked' AND OLD.status <> 'revoked' AND NOT EXISTS (
       SELECT 1 FROM identity.memberships m WHERE m.tenant_id = NEW.tenant_id AND m.user_id = NEW.user_id AND m.status <> 'revoked' AND m.id <> NEW.id) THEN
    PERFORM set_config('app.tenant_id', NEW.tenant_id::text, true);
    UPDATE notifications.push_subscriptions SET revoked_at = now(), revoke_reason = 'membership_ended'
     WHERE tenant_id = NEW.tenant_id AND user_id = NEW.user_id AND revoked_at IS NULL;
    PERFORM set_config('app.scope', 'tenant', true);
    UPDATE organisation.calendar_feeds SET revoked_at = now() WHERE tenant_id = NEW.tenant_id AND user_id = NEW.user_id AND revoked_at IS NULL;
    PERFORM set_config('app.tenant_id', COALESCE(previous, ''), true);
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION identity.end_personal_channels() FROM PUBLIC;
CREATE TRIGGER memberships_end_personal_channels AFTER UPDATE OF status ON identity.memberships
  FOR EACH ROW EXECUTE FUNCTION identity.end_personal_channels();

RESET ROLE;

-- New notification kinds: a mention in a team channel (sent by the channel's
-- own trigger; the rule exists so a person can choose how it arrives) and a
-- guest access request awaiting a decision.
INSERT INTO notifications.rules (event_type, kind, severity, recipients, match, exclude, mandatory, email_default) VALUES
  ('collaboration.channel.message_posted', 'channel.mentioned', 'info', 'mentioned_users', '{}', NULL, false, false),
  ('collaboration.guest_access.requested', 'guest_access.requested', 'warning', 'tenant_owners', '{}', NULL, false, false);

-- The data export leaves out secrets and device keys, with the reason.
ALTER TABLE compliance.export_exclusions DISABLE TRIGGER USER;
INSERT INTO compliance.export_exclusions (table_name, column_name, reason) VALUES
  ('notifications.push_subscriptions', 'endpoint', 'A capability address at the browser maker''s push service; it is the device''s credential, not customer data'),
  ('notifications.push_subscriptions', 'p256dh', 'The device''s public encryption key for push; a credential, not customer data'),
  ('notifications.push_subscriptions', 'auth_secret', 'The device''s push authentication secret; a credential, never exported'),
  ('notifications.push_deliveries', NULL, 'The push queue: notice ids and attempt counts only, no customer data'),
  ('organisation.calendar_feeds', 'secret_sha256', 'The hash of a feed''s secret address; a credential, never exported'),
  ('content.share_links', 'token_sha256', 'The hash of a share link''s token; a credential, never exported');
ALTER TABLE compliance.export_exclusions ENABLE TRIGGER USER;
