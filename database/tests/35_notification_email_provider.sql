-- Acceptance (migration 0041; M19 "FlyttMail e-mail", D-37, D-38): the
-- outcome of each hand-over to the e-mail provider (sent with its message
-- id, retried, deferred without counting, rejected for good, given up past
-- the idempotency window) and the delivery status its signed webhooks
-- report (recorded once per provider event, newest wins, only on the
-- e-mail it names), in a worker session only.
BEGIN;
-- ---------------------------------------------------------------- fixtures (as the superuser)
INSERT INTO identity.users (id, external_identity_id, email, display_name) VALUES
  ('11111111-0000-0000-0000-000000003501', 'idp|mail35', 'mail35@a.test', 'Mail 35');
INSERT INTO notifications.notifications (id, tenant_id, user_id, kind, severity, subject_type, subject_id, event_id) VALUES
  ('35000000-0000-0000-0000-0000000000a1', 'a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000003501', 'incident.declared', 'critical', 'incident', '35000000-0000-0000-0000-0000000000c1', '35000000-0000-0000-0000-0000000000e1'),
  ('35000000-0000-0000-0000-0000000000a2', 'a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000003501', 'incident.declared', 'critical', 'incident', '35000000-0000-0000-0000-0000000000c2', '35000000-0000-0000-0000-0000000000e2'),
  ('35000000-0000-0000-0000-0000000000a3', 'a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000003501', 'incident.declared', 'critical', 'incident', '35000000-0000-0000-0000-0000000000c3', '35000000-0000-0000-0000-0000000000e3'),
  ('35000000-0000-0000-0000-0000000000a4', 'a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000003501', 'incident.declared', 'critical', 'incident', '35000000-0000-0000-0000-0000000000c4', '35000000-0000-0000-0000-0000000000e4'),
  ('35000000-0000-0000-0000-0000000000a5', 'a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000003501', 'incident.declared', 'critical', 'incident', '35000000-0000-0000-0000-0000000000c5', '35000000-0000-0000-0000-0000000000e5');
INSERT INTO notifications.email_deliveries (id, tenant_id, notification_id, attempts, created_at) VALUES
  ('35000000-0000-0000-0000-0000000000d1', 'a0000000-0000-0000-0000-000000000000', '35000000-0000-0000-0000-0000000000a1', 1, now()),
  ('35000000-0000-0000-0000-0000000000d2', 'a0000000-0000-0000-0000-000000000000', '35000000-0000-0000-0000-0000000000a2', 1, now()),
  ('35000000-0000-0000-0000-0000000000d3', 'a0000000-0000-0000-0000-000000000000', '35000000-0000-0000-0000-0000000000a3', 1, now()),
  ('35000000-0000-0000-0000-0000000000d4', 'a0000000-0000-0000-0000-000000000000', '35000000-0000-0000-0000-0000000000a4', 5, now()),
  ('35000000-0000-0000-0000-0000000000d5', 'a0000000-0000-0000-0000-000000000000', '35000000-0000-0000-0000-0000000000a5', 1, now() - interval '1 day');

-- ================================================================ 1. only in a worker session
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000003501', 'tenant');
SELECT test.fails($$SELECT notifications.record_email_attempt('35000000-0000-0000-0000-0000000000d1', 'sent', NULL, NULL, 'flyttmail', 'm-1')$$, '42501',
  'the application cannot record a hand-over');
SELECT test.fails($$SELECT notifications.record_email_event('flyttmail', 'ev-0', '35000000-0000-0000-0000-0000000000d1', 'm-1', 'delivered', now(), NULL)$$, '42501',
  'nor a delivery report');
SELECT test.fails($$SELECT * FROM notifications.email_provider_events$$, '42501', 'nor read the replay record');
RESET ROLE;
SELECT test.as_actor('thyron_worker', 'a0000000-0000-0000-0000-000000000000', NULL, NULL, 'tenant');
SELECT test.fails($$SELECT notifications.record_email_event('flyttmail', 'ev-0', '35000000-0000-0000-0000-0000000000d1', 'm-1', 'delivered', now(), NULL)$$, '42501',
  'reports are recorded outside any tenant context');
RESET ROLE;

-- ================================================================ 2. the outcome of a hand-over
SELECT test.as_actor('thyron_worker', NULL, NULL, NULL);
SELECT test.fails($$SELECT notifications.record_email_attempt('35000000-0000-0000-0000-0000000000d1', 'lost', NULL, NULL, 'flyttmail', NULL)$$, '23514',
  'an unknown outcome is refused');
SELECT test.ok(notifications.record_email_attempt('35000000-0000-0000-0000-0000000000d1', 'sent', NULL, NULL, 'flyttmail', 'm-1') = 'sent',
  'an accepted e-mail is sent');
SELECT test.ok(notifications.record_email_attempt('35000000-0000-0000-0000-0000000000d2', 'deferred', 'flyttmail 429 rate_limited', 120, 'flyttmail', NULL) = 'pending',
  'a rate-limited e-mail waits');
SELECT test.ok(notifications.record_email_attempt('35000000-0000-0000-0000-0000000000d3', 'rejected', 'flyttmail 403 forbidden: domain_not_verified', NULL, 'flyttmail', NULL) = 'failed',
  'a rejected e-mail is given up at once');
SELECT test.ok(notifications.record_email_attempt('35000000-0000-0000-0000-0000000000d4', 'retry', 'flyttmail 503', NULL, 'flyttmail', NULL) = 'failed',
  'a fifth failed attempt gives up');
SELECT test.ok(notifications.record_email_attempt('35000000-0000-0000-0000-0000000000d5', 'retry', 'network', NULL, 'flyttmail', NULL) = 'failed',
  'an e-mail queued more than 23 hours ago is not retried (the provider''s idempotency window)');
RESET ROLE;
SELECT test.ok((SELECT provider = 'flyttmail' AND provider_message_id = 'm-1' AND sent_at IS NOT NULL AND last_error IS NULL
                  FROM notifications.email_deliveries WHERE id = '35000000-0000-0000-0000-0000000000d1'), 'the provider and its message id are kept');
SELECT test.ok((SELECT attempts = 0 AND next_attempt_at BETWEEN now() + interval '119 seconds' AND now() + interval '121 seconds'
                  FROM notifications.email_deliveries WHERE id = '35000000-0000-0000-0000-0000000000d2'), 'a deferral is not counted and honours the wait asked for');
SELECT test.ok((SELECT last_error LIKE '%domain_not_verified%' FROM notifications.email_deliveries WHERE id = '35000000-0000-0000-0000-0000000000d3'),
  'the reason for a rejection is recorded');
SELECT test.ok((SELECT last_error LIKE 'given up: queued more than 23 hours ago%' FROM notifications.email_deliveries WHERE id = '35000000-0000-0000-0000-0000000000d5'),
  'and says why');
UPDATE notifications.email_deliveries SET status = 'pending', attempts = 1, created_at = now() WHERE id = '35000000-0000-0000-0000-0000000000d4';
SELECT test.as_actor('thyron_worker', NULL, NULL, NULL);
SELECT test.ok(notifications.record_email('35000000-0000-0000-0000-0000000000d4', false, 'adapter refused') = 'pending', '0038''s form still retries');
RESET ROLE;
SELECT test.ok((SELECT next_attempt_at > now() + interval '59 seconds' FROM notifications.email_deliveries WHERE id = '35000000-0000-0000-0000-0000000000d4'),
  'with back-off');

-- ================================================================ 3. delivery reports
SELECT test.as_actor('thyron_worker', NULL, NULL, NULL);
SELECT test.fails($$SELECT notifications.record_email_event('flyttmail', 'ev-x', '35000000-0000-0000-0000-0000000000d1', 'm-1', 'read', now(), NULL)$$, '23514',
  'an unknown status is refused');
SELECT test.ok(notifications.record_email_event('flyttmail', 'ev-1', '35000000-0000-0000-0000-0000000000d1', 'm-1', 'delivered', now() - interval '1 minute', '250 ok') = 'recorded',
  'a delivery report is recorded');
SELECT test.ok(notifications.record_email_event('flyttmail', 'ev-1', '35000000-0000-0000-0000-0000000000d1', 'm-1', 'delivered', now() - interval '1 minute', '250 ok') = 'duplicate',
  'the same provider event is applied once (replay protection)');
SELECT test.ok(notifications.record_email_event('flyttmail', 'ev-2', '35000000-0000-0000-0000-0000000000d1', 'm-1', 'delayed', now() - interval '10 minutes', NULL) = 'stale',
  'an older report arriving late changes nothing');
SELECT test.ok(notifications.record_email_event('flyttmail', 'ev-3', '35000000-0000-0000-0000-0000000000d1', 'm-other', 'bounced', now(), NULL) = 'unknown',
  'a report naming another provider message is not applied');
SELECT test.ok(notifications.record_email_event('other_mail', 'ev-4', '35000000-0000-0000-0000-0000000000d1', 'm-1', 'bounced', now(), NULL) = 'unknown',
  'nor one from another provider');
SELECT test.ok(notifications.record_email_event('flyttmail', 'ev-5', '35000000-0000-0000-0000-0000000000ff', 'm-9', 'bounced', now(), NULL) = 'unknown',
  'nor one for an e-mail THYRON never queued');
SELECT test.ok(notifications.record_email_event('flyttmail', 'ev-6', '35000000-0000-0000-0000-0000000000d1', 'm-1', 'complained', now(), 'abuse') = 'recorded',
  'a later report wins');
SELECT test.ok(notifications.record_email_event('flyttmail', 'ev-7', '35000000-0000-0000-0000-0000000000d3', 'm-3', 'failed', now(), 'domain_not_verified') = 'recorded',
  'a report may come before the provider''s id was known, and fills it in');
SELECT test.ok((SELECT pending = 2 AND failed_24h = 1 AND undelivered_24h = 1 FROM notifications.email_health()), 'the health counts what the provider reported undelivered');
RESET ROLE;
SELECT test.ok((SELECT delivery_status = 'complained' AND delivery_detail = 'abuse' FROM notifications.email_deliveries WHERE id = '35000000-0000-0000-0000-0000000000d1'),
  'the queued e-mail shows the newest report');
SELECT test.ok((SELECT provider_message_id = 'm-3' FROM notifications.email_deliveries WHERE id = '35000000-0000-0000-0000-0000000000d3'), 'the id is filled in');
SELECT test.ok((SELECT count(*) FROM notifications.email_provider_events) = 7, 'every event id received is in the replay record');
INSERT INTO notifications.email_provider_events (provider, event_id, received_at) VALUES ('flyttmail', 'ev-old', now() - interval '31 days');
SELECT test.as_actor('thyron_worker', NULL, NULL, NULL);
SELECT test.ok(notifications.record_email_event('flyttmail', 'ev-8', '35000000-0000-0000-0000-0000000000d1', 'm-1', 'complained', now(), NULL) = 'recorded', 'another report');
RESET ROLE;
SELECT test.ok(NOT EXISTS (SELECT 1 FROM notifications.email_provider_events WHERE event_id = 'ev-old'), 'prunes the replay record after 30 days');
SELECT test.ok((SELECT count(*) FROM compliance.export_exclusions WHERE table_name = 'notifications.email_provider_events') = 1,
  'the replay record is excluded from the export with its reason');
ROLLBACK;
