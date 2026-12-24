-- THYRON database migration 0067: the customer-facing status page (milestone
-- M22, workstream D, D-45; review item 228; specification 23 §5.2 and §5.3).
--
--   * status.components: what the status page shows (the web application,
--     alerts, incidents, cases, publishing, the website, the API), each with
--     the synthetic journeys that measure it. Its automated health comes from
--     those journeys' latest results (status.refresh_component_health, run by
--     the worker): all passing is operational, some failing degraded, all
--     failing an outage, none recent unknown. Staff may override a component
--     with a reason.
--   * status.incidents and status.incident_updates: incidents published by
--     THYRON staff (platform super administrators and operators), each with
--     its impact, the components affected and its updates, in the languages
--     staff wrote them in (English, French, Arabic; there is no default
--     language: a reader whose language is missing sees the text in the
--     language it was written in, marked as such). A draft is invisible until
--     published. Updates are append-only.
--   * status.subscribers: e-mail subscriptions, double opt-in (a confirmation
--     e-mail with a secret link; only its SHA-256 is stored), in the language
--     the subscriber chose, for all components or chosen ones; unsubscribe
--     with the same link. Personal data: the e-mail address only, deleted 30
--     days after unsubscribing or when never confirmed within 7 days.
--   * status.emails: the queue of status e-mails (confirmation, incident
--     updates), sent by the worker through the deployment's e-mail adapter
--     (the notifications path, FlyttMail where configured), with back-off.
--   * status.feed(): the page's whole content as JSON (components, published
--     incidents of the last 90 days with their updates): no person, no
--     customer, no subscriber. The worker publishes it to wherever the status
--     page is hosted, apart from the platform, once that is configured (an
--     owner decision, D-45): nothing is published until then.
SET ROLE thyron_owner;

CREATE SCHEMA IF NOT EXISTS status;
GRANT USAGE ON SCHEMA status TO thyron_worker, thyron_platform_admin;

CREATE OR REPLACE FUNCTION status.valid_text(p jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_typeof(p) = 'object' AND p <> '{}'::jsonb
     AND NOT EXISTS (SELECT 1 FROM jsonb_each(p) e
                      WHERE e.key NOT IN ('en', 'fr', 'ar') OR jsonb_typeof(e.value) <> 'string'
                         OR length(btrim(e.value #>> '{}')) NOT BETWEEN 1 AND 4000)
$$;

-- ======================================================================
-- 1. Components and their automated health
-- ======================================================================
CREATE TABLE status.components (
    code             text PRIMARY KEY CHECK (code ~ '^[a-z][a-z_]{1,40}$'),
    display_order    integer NOT NULL,
    journeys         text[] NOT NULL DEFAULT '{}' CHECK (journeys <@ ARRAY['sign_in', 'dashboard', 'alert', 'incident', 'case', 'publish_approval', 'website']),
    automated_status text NOT NULL DEFAULT 'unknown' CHECK (automated_status IN ('operational', 'degraded', 'outage', 'unknown')),
    automated_at     timestamptz,
    override_status  text CHECK (override_status IN ('operational', 'degraded', 'outage', 'maintenance')),
    override_reason  text CHECK (length(override_reason) BETWEEN 5 AND 500),
    override_by      uuid REFERENCES global.platform_operators(id),
    override_at      timestamptz,
    CHECK ((override_status IS NULL) = (override_reason IS NULL))
);
INSERT INTO status.components (code, display_order, journeys) VALUES
  ('web_application', 10, '{sign_in,dashboard}'),
  ('api',             20, '{dashboard}'),
  ('alerts',          30, '{alert}'),
  ('incidents',       40, '{incident}'),
  ('cases',           50, '{case}'),
  ('publishing',      60, '{publish_approval}'),
  ('website',         70, '{website}');
ALTER TABLE status.components ENABLE ROW LEVEL SECURITY;
ALTER TABLE status.components FORCE ROW LEVEL SECURITY;
CREATE POLICY staff_read ON status.components FOR SELECT TO thyron_platform_admin USING (true);
CREATE POLICY definer_read ON status.components FOR SELECT TO thyron_owner USING (true);
CREATE POLICY definer ON status.components FOR ALL TO thyron_owner
  USING (current_setting('thyron.status', true) = 'on') WITH CHECK (current_setting('thyron.status', true) = 'on');
REVOKE ALL ON status.components FROM PUBLIC, thyron_app, thyron_worker;
GRANT SELECT ON status.components TO thyron_platform_admin;

-- The worker sets each component's health from its journeys' latest results (last 30 minutes).
CREATE OR REPLACE FUNCTION status.refresh_component_health() RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE n integer;
BEGIN
  IF NOT security.worker_session() THEN
    RAISE EXCEPTION 'component health is set by the worker' USING ERRCODE = 'insufficient_privilege', HINT = 'status.not_permitted';
  END IF;
  PERFORM set_config('thyron.status', 'on', true);
  PERFORM set_config('thyron.reliability', 'on', true);
  WITH latest AS (
    SELECT DISTINCT ON (r.check_name) r.check_name, r.result
      FROM operations.reliability_runs r
     WHERE r.kind = 'synthetic' AND r.result <> 'aborted' AND r.finished_at > now() - interval '30 minutes'
     ORDER BY r.check_name, r.finished_at DESC),
  health AS (
    SELECT c.code,
           CASE WHEN count(l.check_name) = 0 THEN 'unknown'
                WHEN bool_and(l.result = 'passed') THEN 'operational'
                WHEN bool_or(l.result = 'passed') THEN 'degraded'
                ELSE 'outage' END AS s
      FROM status.components c LEFT JOIN latest l ON l.check_name = ANY (c.journeys)
     GROUP BY c.code)
  UPDATE status.components c SET automated_status = h.s, automated_at = now() FROM health h WHERE h.code = c.code;
  GET DIAGNOSTICS n = ROW_COUNT;
  PERFORM set_config('thyron.reliability', '', true);
  PERFORM set_config('thyron.status', '', true);
  RETURN n;
END
$$;

-- Staff override (or clear, with NULL) a component's shown status.
CREATE OR REPLACE FUNCTION status.override_component(p_code text, p_status text, p_reason text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NOT (global.actor_is_operator('platform_super_admin') OR global.actor_is_operator('platform_operator')) THEN
    RAISE EXCEPTION 'only THYRON platform staff change the status page' USING ERRCODE = 'insufficient_privilege', HINT = 'global.not_permitted';
  END IF;
  IF p_reason IS NULL OR length(btrim(p_reason)) < 5 THEN
    RAISE EXCEPTION 'an override gives its reason' USING ERRCODE = 'check_violation', HINT = 'status.reason_required';
  END IF;
  PERFORM set_config('thyron.status', 'on', true);
  UPDATE status.components SET override_status = p_status, override_reason = CASE WHEN p_status IS NULL THEN NULL ELSE btrim(p_reason) END,
         override_by = NULLIF(current_setting('app.actor_id', true), '')::uuid, override_at = now()
   WHERE code = p_code;
  IF NOT FOUND THEN
    PERFORM set_config('thyron.status', '', true);
    RAISE EXCEPTION 'no such component' USING ERRCODE = 'no_data_found', HINT = 'global.not_found';
  END IF;
  PERFORM set_config('thyron.status', '', true);
END
$$;

-- ======================================================================
-- 2. Incidents and updates
-- ======================================================================
CREATE SEQUENCE status.incident_number;
CREATE TABLE status.incidents (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    number       bigint NOT NULL UNIQUE DEFAULT nextval('status.incident_number'),
    impact       text NOT NULL CHECK (impact IN ('none', 'minor', 'major', 'critical', 'maintenance')),
    status       text NOT NULL CHECK (status IN ('investigating', 'identified', 'monitoring', 'resolved', 'scheduled', 'in_progress', 'completed')),
    components   text[] NOT NULL CHECK (cardinality(components) BETWEEN 1 AND 20),
    title        jsonb NOT NULL CHECK (status.valid_text(title)),
    started_at   timestamptz NOT NULL DEFAULT now(),
    resolved_at  timestamptz,
    published_at timestamptz,
    created_by   uuid NOT NULL REFERENCES global.platform_operators(id),
    created_at   timestamptz NOT NULL DEFAULT now(),
    updated_at   timestamptz NOT NULL DEFAULT now(),
    CHECK ((status IN ('resolved', 'completed')) = (resolved_at IS NOT NULL))
);
CREATE INDEX status_incidents_published ON status.incidents (published_at DESC) WHERE published_at IS NOT NULL;
CREATE TABLE status.incident_updates (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    incident_id uuid NOT NULL REFERENCES status.incidents(id),
    status      text NOT NULL CHECK (status IN ('investigating', 'identified', 'monitoring', 'resolved', 'scheduled', 'in_progress', 'completed')),
    message     jsonb NOT NULL CHECK (status.valid_text(message)),
    created_by  uuid NOT NULL REFERENCES global.platform_operators(id),
    created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX status_incident_updates_incident ON status.incident_updates (incident_id, created_at);
CREATE TRIGGER incident_updates_append_only BEFORE UPDATE OR DELETE ON status.incident_updates
  FOR EACH ROW EXECUTE FUNCTION security.forbid_change();
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['incidents', 'incident_updates'] LOOP
    EXECUTE format('ALTER TABLE status.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE status.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON status.%I FROM PUBLIC, thyron_app, thyron_worker', t);
    EXECUTE format('CREATE POLICY staff_read ON status.%I FOR SELECT TO thyron_platform_admin USING (true)', t);
    EXECUTE format($p$CREATE POLICY definer ON status.%I FOR ALL TO thyron_owner
                      USING (current_setting('thyron.status', true) = 'on') WITH CHECK (current_setting('thyron.status', true) = 'on')$p$, t);
    EXECUTE format('GRANT SELECT ON status.%I TO thyron_platform_admin', t);
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION status.require_staff() RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NOT (global.actor_is_operator('platform_super_admin') OR global.actor_is_operator('platform_operator')) THEN
    RAISE EXCEPTION 'only THYRON platform staff change the status page' USING ERRCODE = 'insufficient_privilege', HINT = 'global.not_permitted';
  END IF;
  RETURN NULLIF(current_setting('app.actor_id', true), '')::uuid;
END
$$;

CREATE OR REPLACE FUNCTION status.check_components(p text[]) RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF p IS NULL OR cardinality(p) = 0 OR EXISTS (SELECT 1 FROM unnest(p) c WHERE NOT EXISTS (SELECT 1 FROM status.components x WHERE x.code = c)) THEN
    RAISE EXCEPTION 'an incident names known components' USING ERRCODE = 'check_violation', HINT = 'status.component_unknown';
  END IF;
END
$$;

-- Queues an e-mail to each confirmed subscriber of the incident's components (published incidents only).
CREATE OR REPLACE FUNCTION status.queue_update_emails(p_update uuid) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE n integer;
BEGIN
  INSERT INTO status.emails (subscriber_id, kind, update_id)
  SELECT s.id, 'status.incident_update', u.id
    FROM status.incident_updates u JOIN status.incidents i ON i.id = u.incident_id
    JOIN status.subscribers s ON s.confirmed_at IS NOT NULL AND s.unsubscribed_at IS NULL AND (s.components IS NULL OR s.components && i.components)
   WHERE u.id = p_update AND i.published_at IS NOT NULL
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END
$$;

-- Opens an incident with its first update (a draft unless p_publish).
CREATE OR REPLACE FUNCTION status.open_incident(p_impact text, p_status text, p_components text[], p_title jsonb, p_message jsonb, p_publish boolean) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE actor uuid := status.require_staff(); id uuid; u uuid;
BEGIN
  PERFORM status.check_components(p_components);
  PERFORM set_config('thyron.status', 'on', true);
  INSERT INTO status.incidents (impact, status, components, title, created_by, published_at, resolved_at)
  VALUES (p_impact, p_status, ARRAY(SELECT DISTINCT unnest(p_components) ORDER BY 1), p_title, actor, CASE WHEN p_publish THEN now() END,
          CASE WHEN p_status IN ('resolved', 'completed') THEN now() END)
  RETURNING incidents.id INTO id;
  INSERT INTO status.incident_updates (incident_id, status, message, created_by) VALUES (id, p_status, p_message, actor) RETURNING incident_updates.id INTO u;
  PERFORM status.queue_update_emails(u);
  PERFORM set_config('thyron.status', '', true);
  RETURN id;
END
$$;

-- Posts an update (it sets the incident's status; resolved or completed ends it).
CREATE OR REPLACE FUNCTION status.post_update(p_incident uuid, p_status text, p_message jsonb) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE actor uuid := status.require_staff(); i status.incidents; u uuid;
BEGIN
  PERFORM set_config('thyron.status', 'on', true);
  SELECT * INTO i FROM status.incidents x WHERE x.id = p_incident FOR UPDATE;
  IF i.id IS NULL THEN
    PERFORM set_config('thyron.status', '', true);
    RAISE EXCEPTION 'no such incident' USING ERRCODE = 'no_data_found', HINT = 'global.not_found';
  END IF;
  IF i.resolved_at IS NOT NULL THEN
    PERFORM set_config('thyron.status', '', true);
    RAISE EXCEPTION 'the incident has ended' USING ERRCODE = 'check_violation', HINT = 'status.incident_closed';
  END IF;
  UPDATE status.incidents SET status = p_status, updated_at = now(),
         resolved_at = CASE WHEN p_status IN ('resolved', 'completed') THEN now() END WHERE id = p_incident;
  INSERT INTO status.incident_updates (incident_id, status, message, created_by) VALUES (p_incident, p_status, p_message, actor) RETURNING incident_updates.id INTO u;
  PERFORM status.queue_update_emails(u);
  PERFORM set_config('thyron.status', '', true);
  RETURN u;
END
$$;

-- Publishes a draft: its latest update goes to the subscribers.
CREATE OR REPLACE FUNCTION status.publish_incident(p_incident uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE actor uuid := status.require_staff(); u uuid;
BEGIN
  PERFORM set_config('thyron.status', 'on', true);
  UPDATE status.incidents SET published_at = now(), updated_at = now() WHERE id = p_incident AND published_at IS NULL;
  IF NOT FOUND THEN
    PERFORM set_config('thyron.status', '', true);
    RAISE EXCEPTION 'no such draft incident' USING ERRCODE = 'check_violation', HINT = 'status.not_draft';
  END IF;
  SELECT x.id INTO u FROM status.incident_updates x WHERE x.incident_id = p_incident ORDER BY x.created_at DESC LIMIT 1;
  PERFORM status.queue_update_emails(u);
  PERFORM set_config('thyron.status', '', true);
END
$$;

-- ======================================================================
-- 3. Subscribers (double opt-in) and their e-mails
-- ======================================================================
CREATE TABLE status.subscribers (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    email           text NOT NULL CHECK (length(email) BETWEEN 3 AND 254 AND email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' AND email = lower(email)),
    language        text NOT NULL CHECK (language IN ('en', 'fr', 'ar')),
    components      text[] CHECK (components IS NULL OR cardinality(components) BETWEEN 1 AND 20),
    token_sha256    text NOT NULL UNIQUE CHECK (token_sha256 ~ '^[0-9a-f]{64}$'),
    created_at      timestamptz NOT NULL DEFAULT now(),
    confirmed_at    timestamptz,
    unsubscribed_at timestamptz
);
CREATE UNIQUE INDEX status_subscribers_live ON status.subscribers (email) WHERE unsubscribed_at IS NULL;
CREATE TABLE status.emails (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    subscriber_id   uuid NOT NULL REFERENCES status.subscribers(id) ON DELETE CASCADE ON UPDATE CASCADE,
    kind            text NOT NULL CHECK (kind IN ('status.subscription_confirm', 'status.incident_update')),
    update_id       uuid REFERENCES status.incident_updates(id),
    status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed')),
    attempts        integer NOT NULL DEFAULT 0,
    last_error      text CHECK (length(last_error) <= 1000),
    next_attempt_at timestamptz NOT NULL DEFAULT now(),
    created_at      timestamptz NOT NULL DEFAULT now(),
    sent_at         timestamptz,
    CHECK ((kind = 'status.incident_update') = (update_id IS NOT NULL)),
    UNIQUE (subscriber_id, update_id)
);
CREATE INDEX status_emails_due ON status.emails (next_attempt_at) WHERE status = 'pending';
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['subscribers', 'emails'] LOOP
    EXECUTE format('ALTER TABLE status.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE status.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON status.%I FROM PUBLIC, thyron_app, thyron_worker, thyron_platform_admin', t);
    EXECUTE format($p$CREATE POLICY definer ON status.%I FOR ALL TO thyron_owner
                      USING (current_setting('thyron.status', true) = 'on') WITH CHECK (current_setting('thyron.status', true) = 'on')$p$, t);
  END LOOP;
END $$;
-- Staff see how many people subscribe, never who (status.subscriber_counts).

-- A new subscription (the public form, through the worker's login): a
-- confirmation e-mail is queued. The API chooses the subscription's id and
-- derives its link secret from it with a key only the API holds
-- (STATUS_LINK_SECRET): the database keeps the secret's SHA-256 only, and
-- the worker derives the same link again for each e-mail. The same address subscribing again replaces
-- its unconfirmed subscription; a confirmed one keeps its settings until the
-- person unsubscribes. At most 3 unconfirmed attempts per address a day.
CREATE OR REPLACE FUNCTION status.subscribe(p_id uuid, p_email text, p_language text, p_components text[], p_token_sha256 text) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE e text := lower(btrim(p_email)); s status.subscribers; id uuid; recent integer;
BEGIN
  IF NOT security.worker_session() THEN
    RAISE EXCEPTION 'subscriptions are taken by the status service' USING ERRCODE = 'insufficient_privilege', HINT = 'status.not_permitted';
  END IF;
  IF p_components IS NOT NULL THEN PERFORM status.check_components(p_components); END IF;
  PERFORM set_config('thyron.status', 'on', true);
  SELECT * INTO s FROM status.subscribers x WHERE x.email = e AND x.unsubscribed_at IS NULL FOR UPDATE;
  IF s.id IS NOT NULL AND s.confirmed_at IS NOT NULL THEN
    PERFORM set_config('thyron.status', '', true);
    RETURN 'already_subscribed';   -- answered like a new subscription by the API, so it reveals nothing
  END IF;
  SELECT count(*) INTO recent FROM status.emails m JOIN status.subscribers x ON x.id = m.subscriber_id
   WHERE x.email = e AND m.kind = 'status.subscription_confirm' AND m.created_at > now() - interval '1 day';
  IF recent >= 3 THEN
    PERFORM set_config('thyron.status', '', true);
    RETURN 'throttled';
  END IF;
  IF s.id IS NOT NULL THEN
    -- A new link replaces the old one: the earlier confirmation e-mails' links stop working.
    UPDATE status.subscribers SET id = p_id, language = p_language, components = p_components, token_sha256 = p_token_sha256, created_at = now()
     WHERE subscribers.id = s.id;
    id := p_id;
  ELSE
    INSERT INTO status.subscribers (id, email, language, components, token_sha256) VALUES (p_id, e, p_language, p_components, p_token_sha256) RETURNING subscribers.id INTO id;
  END IF;
  INSERT INTO status.emails (subscriber_id, kind) VALUES (id, 'status.subscription_confirm');
  PERFORM set_config('thyron.status', '', true);
  RETURN 'pending_confirmation';
END
$$;

CREATE OR REPLACE FUNCTION status.confirm_subscription(p_token_sha256 text) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE ok boolean;
BEGIN
  IF NOT security.worker_session() THEN
    RAISE EXCEPTION 'subscriptions are confirmed by the status service' USING ERRCODE = 'insufficient_privilege', HINT = 'status.not_permitted';
  END IF;
  PERFORM set_config('thyron.status', 'on', true);
  UPDATE status.subscribers SET confirmed_at = COALESCE(confirmed_at, now())
   WHERE token_sha256 = p_token_sha256 AND unsubscribed_at IS NULL AND created_at > now() - interval '7 days';
  ok := FOUND;
  PERFORM set_config('thyron.status', '', true);
  RETURN ok;
END
$$;

CREATE OR REPLACE FUNCTION status.unsubscribe(p_token_sha256 text) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE ok boolean;
BEGIN
  IF NOT security.worker_session() THEN
    RAISE EXCEPTION 'subscriptions are ended by the status service' USING ERRCODE = 'insufficient_privilege', HINT = 'status.not_permitted';
  END IF;
  PERFORM set_config('thyron.status', 'on', true);
  UPDATE status.subscribers SET unsubscribed_at = now() WHERE token_sha256 = p_token_sha256 AND unsubscribed_at IS NULL;
  ok := FOUND;
  PERFORM set_config('thyron.status', '', true);
  RETURN ok;
END
$$;

-- The worker's e-mail queue: claim (with a 10-minute lease) and record.
CREATE OR REPLACE FUNCTION status.claim_emails(p_limit integer)
RETURNS TABLE (email_id uuid, subscriber_id uuid, kind text, email text, language text, incident_id uuid, incident_number bigint, impact text, incident_status text,
               title jsonb, message jsonb, components text[], created_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NOT security.worker_session() THEN
    RAISE EXCEPTION 'status e-mails are sent by the worker' USING ERRCODE = 'insufficient_privilege', HINT = 'status.not_permitted';
  END IF;
  PERFORM set_config('thyron.status', 'on', true);
  RETURN QUERY
  WITH due AS (
    SELECT m.id FROM status.emails m WHERE m.status = 'pending' AND m.next_attempt_at <= now()
     ORDER BY m.next_attempt_at LIMIT LEAST(GREATEST(COALESCE(p_limit, 20), 1), 200) FOR UPDATE SKIP LOCKED),
  taken AS (
    UPDATE status.emails m SET attempts = m.attempts + 1, next_attempt_at = now() + interval '10 minutes'
      FROM due WHERE m.id = due.id RETURNING m.id, m.kind, m.subscriber_id, m.update_id, m.created_at)
  SELECT t.id, s.id, t.kind, s.email, s.language, i.id, i.number, i.impact, u.status, i.title, u.message, i.components, t.created_at
    FROM taken t JOIN status.subscribers s ON s.id = t.subscriber_id
    LEFT JOIN status.incident_updates u ON u.id = t.update_id LEFT JOIN status.incidents i ON i.id = u.incident_id
   WHERE s.unsubscribed_at IS NULL;
  PERFORM set_config('thyron.status', '', true);
END
$$;

CREATE OR REPLACE FUNCTION status.record_email(p_email uuid, p_ok boolean, p_error text) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE m status.emails; s text;
BEGIN
  IF NOT security.worker_session() THEN
    RAISE EXCEPTION 'status e-mails are sent by the worker' USING ERRCODE = 'insufficient_privilege', HINT = 'status.not_permitted';
  END IF;
  PERFORM set_config('thyron.status', 'on', true);
  SELECT * INTO m FROM status.emails x WHERE x.id = p_email FOR UPDATE;
  IF m.id IS NULL THEN PERFORM set_config('thyron.status', '', true); RETURN NULL; END IF;
  s := CASE WHEN p_ok THEN 'sent' WHEN m.attempts >= 5 THEN 'failed' ELSE 'pending' END;
  UPDATE status.emails SET status = s, sent_at = CASE WHEN p_ok THEN now() END, last_error = CASE WHEN p_ok THEN NULL ELSE left(p_error, 1000) END,
         next_attempt_at = CASE WHEN s = 'pending' THEN now() + make_interval(secs => 30 * power(2, m.attempts)) ELSE next_attempt_at END
   WHERE id = p_email;
  PERFORM set_config('thyron.status', '', true);
  RETURN s;
END
$$;

-- Personal data minimised: unconfirmed subscriptions go after 7 days, ended ones 30 days after.
CREATE OR REPLACE FUNCTION status.prune_subscribers() RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE n integer;
BEGIN
  IF NOT security.worker_session() THEN
    RAISE EXCEPTION 'worker only' USING ERRCODE = 'insufficient_privilege', HINT = 'status.not_permitted';
  END IF;
  PERFORM set_config('thyron.status', 'on', true);
  DELETE FROM status.subscribers WHERE (confirmed_at IS NULL AND created_at < now() - interval '7 days')
                                   OR (unsubscribed_at IS NOT NULL AND unsubscribed_at < now() - interval '30 days');
  GET DIAGNOSTICS n = ROW_COUNT;
  PERFORM set_config('thyron.status', '', true);
  RETURN n;
END
$$;

-- How many people subscribe (staff console), never who.
CREATE OR REPLACE FUNCTION status.subscriber_counts(OUT confirmed bigint, OUT pending bigint, OUT emails_pending bigint, OUT emails_failed_24h bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NOT (security.worker_session() OR global.actor_is_operator('platform_super_admin') OR global.actor_is_operator('platform_operator')) THEN
    RAISE EXCEPTION 'worker or platform staff only' USING ERRCODE = 'insufficient_privilege', HINT = 'global.not_permitted';
  END IF;
  PERFORM set_config('thyron.status', 'on', true);
  SELECT count(*) FILTER (WHERE s.confirmed_at IS NOT NULL AND s.unsubscribed_at IS NULL),
         count(*) FILTER (WHERE s.confirmed_at IS NULL AND s.unsubscribed_at IS NULL) INTO confirmed, pending FROM status.subscribers s;
  SELECT count(*) FILTER (WHERE m.status = 'pending'), count(*) FILTER (WHERE m.status = 'failed' AND m.created_at > now() - interval '24 hours')
    INTO emails_pending, emails_failed_24h FROM status.emails m;
  PERFORM set_config('thyron.status', '', true);
END
$$;

-- ======================================================================
-- 4. The page's content
-- ======================================================================
CREATE OR REPLACE FUNCTION status.feed() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE r jsonb;
BEGIN
  IF NOT (security.worker_session() OR global.actor_is_operator('platform_super_admin') OR global.actor_is_operator('platform_operator')) THEN
    RAISE EXCEPTION 'worker or platform staff only' USING ERRCODE = 'insufficient_privilege', HINT = 'global.not_permitted';
  END IF;
  PERFORM set_config('thyron.status', 'on', true);
  SELECT jsonb_build_object(
    'generated_at', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
    'components', COALESCE((SELECT jsonb_agg(jsonb_build_object(
        'code', c.code,
        'status', COALESCE(c.override_status,
                   CASE WHEN EXISTS (SELECT 1 FROM status.incidents i WHERE i.published_at IS NOT NULL AND i.resolved_at IS NULL
                                       AND c.code = ANY (i.components) AND i.impact = 'critical') THEN 'outage'
                        WHEN EXISTS (SELECT 1 FROM status.incidents i WHERE i.published_at IS NOT NULL AND i.resolved_at IS NULL
                                       AND c.code = ANY (i.components) AND i.impact = 'maintenance' AND i.status = 'in_progress') THEN 'maintenance'
                        WHEN c.automated_status <> 'outage' AND EXISTS (SELECT 1 FROM status.incidents i WHERE i.published_at IS NOT NULL
                                       AND i.resolved_at IS NULL AND c.code = ANY (i.components) AND i.impact IN ('minor', 'major')) THEN 'degraded'
                        ELSE c.automated_status END),
        'automated_status', c.automated_status,
        'checked_at', c.automated_at) ORDER BY c.display_order) FROM status.components c), '[]'),
    'incidents', COALESCE((SELECT jsonb_agg(jsonb_build_object(
        'id', i.id, 'reference', 'THY-' || lpad(i.number::text, 5, '0'), 'impact', i.impact, 'status', i.status, 'components', to_jsonb(i.components),
        'title', i.title, 'started_at', i.started_at, 'resolved_at', i.resolved_at, 'published_at', i.published_at,
        'updates', COALESCE((SELECT jsonb_agg(jsonb_build_object('status', u.status, 'message', u.message, 'at', u.created_at) ORDER BY u.created_at DESC)
                               FROM status.incident_updates u WHERE u.incident_id = i.id), '[]'))
        ORDER BY i.started_at DESC)
      FROM status.incidents i WHERE i.published_at IS NOT NULL AND (i.resolved_at IS NULL OR i.resolved_at > now() - interval '90 days')), '[]')
  ) INTO r;
  PERFORM set_config('thyron.status', '', true);
  RETURN r;
END
$$;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['status.valid_text(jsonb)', 'status.refresh_component_health()', 'status.override_component(text, text, text)', 'status.require_staff()',
                           'status.check_components(text[])', 'status.queue_update_emails(uuid)',
                           'status.open_incident(text, text, text[], jsonb, jsonb, boolean)', 'status.post_update(uuid, text, jsonb)', 'status.publish_incident(uuid)',
                           'status.subscribe(uuid, text, text, text[], text)', 'status.confirm_subscription(text)', 'status.unsubscribe(text)', 'status.claim_emails(integer)',
                           'status.record_email(uuid, boolean, text)', 'status.prune_subscribers()', 'status.subscriber_counts()', 'status.feed()'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION status.valid_text(jsonb) TO PUBLIC;
GRANT EXECUTE ON FUNCTION status.override_component(text, text, text), status.open_incident(text, text, text[], jsonb, jsonb, boolean),
  status.post_update(uuid, text, jsonb), status.publish_incident(uuid), status.subscriber_counts(), status.feed() TO thyron_platform_admin;
GRANT EXECUTE ON FUNCTION status.refresh_component_health(), status.subscribe(uuid, text, text, text[], text), status.confirm_subscription(text),
  status.unsubscribe(text), status.claim_emails(integer), status.record_email(uuid, boolean, text), status.prune_subscribers(),
  status.subscriber_counts(), status.feed() TO thyron_worker;
