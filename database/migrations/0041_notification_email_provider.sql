-- THYRON database migration 0041: what the e-mail provider says about a
-- notification e-mail (milestone M19, workstream "FlyttMail e-mail", D-37,
-- D-38; extends the e-mail queue of migration 0038).
--
-- Migration 0038 queued notification e-mails and retried them five times;
-- the adapter could only succeed or fail. A real provider answers in more
-- ways, and later reports what became of the message. Nothing here names a
-- provider: the adapter the deployment configures supplies its name.
--
--   * notifications.record_email_attempt: the outcome of one hand-over.
--     `sent` (the provider accepted it; its own message id is kept),
--     `retry` (a network error or a fault at the provider: counted, retried
--     with back-off, at most five times), `deferred` (the provider asked us
--     to wait, a rate limit or quota: not counted, tried again after the wait
--     it named, at most a day) and `rejected` (the provider refused this
--     message for good, a validation or sending-domain error: given up at
--     once with the reason). A retry or a deferral of an e-mail queued more
--     than 23 hours ago gives up instead: providers keep idempotency keys
--     for 24 hours, and a later retry could send the message twice.
--     notifications.record_email (0038) now records through it.
--   * Delivery status reported by the provider's signed webhooks:
--     notifications.record_email_event records delivered, bounced,
--     complained, failed and so on on the queued e-mail, newest report
--     wins (an older report arriving late changes nothing). Each provider
--     event id is recorded once (notifications.email_provider_events), so a
--     replayed or retried webhook is not applied twice; the record keeps
--     only the id, the status and when it came, and is pruned after 30 days.
--   * notifications.email_health also counts e-mails the provider reported
--     undelivered (bounced, failed, suppressed, canceled) in 24 hours.
SET ROLE thyron_owner;

ALTER TABLE notifications.email_deliveries
  ADD COLUMN provider            text CHECK (provider ~ '^[a-z][a-z0-9_]{1,40}$'),
  ADD COLUMN provider_message_id text CHECK (length(provider_message_id) BETWEEN 1 AND 200),
  ADD COLUMN delivery_status     text CHECK (delivery_status IN ('sent', 'delivered', 'delayed', 'uncertain', 'bounced', 'complained', 'failed', 'suppressed', 'canceled')),
  ADD COLUMN delivery_status_at  timestamptz,
  ADD COLUMN delivery_detail     text CHECK (length(delivery_detail) <= 1000),
  ADD CONSTRAINT email_deliveries_status_reported CHECK ((delivery_status IS NULL) = (delivery_status_at IS NULL));
CREATE INDEX email_deliveries_reported ON notifications.email_deliveries (delivery_status_at) WHERE delivery_status IS NOT NULL;

-- One row per provider event received: the replay record of the webhook receiver.
CREATE TABLE notifications.email_provider_events (
    provider    text NOT NULL CHECK (provider ~ '^[a-z][a-z0-9_]{1,40}$'),
    event_id    text NOT NULL CHECK (length(event_id) BETWEEN 1 AND 200),
    status      text CHECK (length(status) <= 40),
    received_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (provider, event_id)
);
CREATE INDEX email_provider_events_age ON notifications.email_provider_events (received_at);
ALTER TABLE notifications.email_provider_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE notifications.email_provider_events FORCE ROW LEVEL SECURITY;
REVOKE ALL ON notifications.email_provider_events FROM PUBLIC, thyron_app, thyron_worker;
CREATE POLICY email_events ON notifications.email_provider_events FOR ALL TO thyron_owner
  USING (security.worker_session() AND current_setting('thyron.notify', true) = 'on')
  WITH CHECK (security.worker_session() AND current_setting('thyron.notify', true) = 'on');

CREATE OR REPLACE FUNCTION notifications.record_email_attempt(p_delivery uuid, p_outcome text, p_error text, p_retry_after integer, p_provider text, p_provider_message_id text)
RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE d record; s text; wait_s integer; err text := left(p_error, 1000);
BEGIN
  IF NOT security.worker_session() THEN
    RAISE EXCEPTION 'e-mails are sent by the worker' USING ERRCODE = 'insufficient_privilege', HINT = 'notifications.not_permitted';
  END IF;
  IF p_outcome IS NULL OR p_outcome NOT IN ('sent', 'retry', 'deferred', 'rejected') THEN
    RAISE EXCEPTION 'unknown outcome' USING ERRCODE = 'check_violation', HINT = 'notifications.outcome_unknown';
  END IF;
  PERFORM set_config('thyron.notify', 'on', true);
  SELECT x.id, x.attempts, x.created_at INTO d FROM notifications.email_deliveries x WHERE x.id = p_delivery FOR UPDATE;
  IF d.id IS NULL THEN PERFORM set_config('thyron.notify', '', true); RETURN NULL; END IF;
  IF p_outcome = 'sent' THEN
    UPDATE notifications.email_deliveries SET status = 'sent', sent_at = now(), last_error = NULL,
           provider = COALESCE(p_provider, provider), provider_message_id = COALESCE(left(p_provider_message_id, 200), provider_message_id)
     WHERE id = p_delivery;
    s := 'sent';
  ELSIF p_outcome = 'rejected' THEN
    UPDATE notifications.email_deliveries SET status = 'failed', last_error = COALESCE(err, 'rejected by the provider'), provider = COALESCE(p_provider, provider)
     WHERE id = p_delivery;
    s := 'failed';
  ELSIF d.created_at < now() - interval '23 hours' THEN
    -- Past the provider's idempotency window: a retry might send it twice.
    UPDATE notifications.email_deliveries SET status = 'failed', provider = COALESCE(p_provider, provider),
           last_error = left('given up: queued more than 23 hours ago; last answer: ' || COALESCE(err, 'none'), 1000)
     WHERE id = p_delivery;
    s := 'failed';
  ELSIF p_outcome = 'deferred' THEN
    wait_s := LEAST(GREATEST(COALESCE(p_retry_after, 60), 1), 86400);
    UPDATE notifications.email_deliveries SET status = 'pending', attempts = GREATEST(attempts - 1, 0), last_error = err,
           next_attempt_at = now() + make_interval(secs => wait_s), provider = COALESCE(p_provider, provider)
     WHERE id = p_delivery;
    s := 'pending';
  ELSE
    s := CASE WHEN d.attempts >= 5 THEN 'failed' ELSE 'pending' END;
    wait_s := GREATEST((30 * power(2, d.attempts))::integer, LEAST(GREATEST(COALESCE(p_retry_after, 0), 0), 86400));
    UPDATE notifications.email_deliveries SET status = s, last_error = err, provider = COALESCE(p_provider, provider),
           next_attempt_at = CASE WHEN s = 'pending' THEN now() + make_interval(secs => wait_s) ELSE next_attempt_at END
     WHERE id = p_delivery;
  END IF;
  PERFORM set_config('thyron.notify', '', true);
  RETURN s;
END
$$;

-- 0038's two-outcome form, kept for adapters that only succeed or fail.
CREATE OR REPLACE FUNCTION notifications.record_email(p_delivery uuid, p_ok boolean, p_error text) RETURNS text
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT notifications.record_email_attempt(p_delivery, CASE WHEN p_ok THEN 'sent' ELSE 'retry' END, p_error, NULL, NULL, NULL)
$$;

CREATE OR REPLACE FUNCTION notifications.record_email_event(p_provider text, p_event_id text, p_delivery uuid, p_provider_message_id text,
                                                            p_status text, p_occurred_at timestamptz, p_detail text)
RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE d record; fresh integer;
BEGIN
  IF NOT security.worker_session() THEN
    RAISE EXCEPTION 'delivery reports are recorded by the worker' USING ERRCODE = 'insufficient_privilege', HINT = 'notifications.not_permitted';
  END IF;
  IF p_status IS NULL OR p_status NOT IN ('sent', 'delivered', 'delayed', 'uncertain', 'bounced', 'complained', 'failed', 'suppressed', 'canceled') THEN
    RAISE EXCEPTION 'unknown delivery status' USING ERRCODE = 'check_violation', HINT = 'notifications.status_unknown';
  END IF;
  PERFORM set_config('thyron.notify', 'on', true);
  INSERT INTO notifications.email_provider_events (provider, event_id, status) VALUES (p_provider, p_event_id, p_status) ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS fresh = ROW_COUNT;
  IF fresh = 0 THEN PERFORM set_config('thyron.notify', '', true); RETURN 'duplicate'; END IF;
  DELETE FROM notifications.email_provider_events e WHERE e.ctid IN (
    SELECT x.ctid FROM notifications.email_provider_events x WHERE x.received_at < now() - interval '30 days' LIMIT 100);
  SELECT x.id, x.provider, x.provider_message_id, x.delivery_status_at INTO d
    FROM notifications.email_deliveries x WHERE x.id = p_delivery FOR UPDATE;
  IF d.id IS NULL OR (d.provider IS NOT NULL AND d.provider <> p_provider)
     OR (d.provider_message_id IS NOT NULL AND p_provider_message_id IS NOT NULL AND d.provider_message_id <> p_provider_message_id) THEN
    PERFORM set_config('thyron.notify', '', true);
    RETURN 'unknown';
  END IF;
  IF d.delivery_status_at IS NOT NULL AND COALESCE(p_occurred_at, now()) < d.delivery_status_at THEN
    PERFORM set_config('thyron.notify', '', true);
    RETURN 'stale';
  END IF;
  UPDATE notifications.email_deliveries SET delivery_status = p_status, delivery_status_at = COALESCE(p_occurred_at, now()),
         delivery_detail = left(p_detail, 1000), provider = COALESCE(provider, p_provider),
         provider_message_id = COALESCE(provider_message_id, left(p_provider_message_id, 200))
   WHERE id = p_delivery;
  PERFORM set_config('thyron.notify', '', true);
  RETURN 'recorded';
END
$$;

REVOKE ALL ON FUNCTION notifications.record_email_attempt(uuid, text, text, integer, text, text),
  notifications.record_email(uuid, boolean, text),
  notifications.record_email_event(text, text, uuid, text, text, timestamptz, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION notifications.record_email_attempt(uuid, text, text, integer, text, text),
  notifications.record_email(uuid, boolean, text),
  notifications.record_email_event(text, text, uuid, text, text, timestamptz, text) TO thyron_worker;

-- E-mail queue health (THY-MON-45), now with what the provider reported undelivered.
DROP FUNCTION notifications.email_health();
CREATE FUNCTION notifications.email_health() RETURNS TABLE (pending bigint, failed_24h bigint, undelivered_24h bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NOT security.worker_session() THEN RAISE EXCEPTION 'worker only' USING ERRCODE = 'insufficient_privilege'; END IF;
  PERFORM set_config('thyron.notify', 'on', true);
  RETURN QUERY SELECT count(*) FILTER (WHERE d.status = 'pending'),
                      count(*) FILTER (WHERE d.status = 'failed' AND d.created_at > now() - interval '24 hours'),
                      count(*) FILTER (WHERE d.delivery_status IN ('bounced', 'failed', 'suppressed', 'canceled') AND d.delivery_status_at > now() - interval '24 hours')
    FROM notifications.email_deliveries d;
END
$$;
REVOKE ALL ON FUNCTION notifications.email_health() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION notifications.email_health() TO thyron_worker;
RESET ROLE;

-- The replay record holds no customer data: excluded from the export with its reason.
ALTER TABLE compliance.export_exclusions DISABLE TRIGGER USER;
INSERT INTO compliance.export_exclusions (table_name, column_name, reason) VALUES
  ('notifications.email_provider_events', NULL, 'The e-mail provider''s event ids already received (webhook replay protection); no customer data, pruned after 30 days');
ALTER TABLE compliance.export_exclusions ENABLE TRIGGER USER;
