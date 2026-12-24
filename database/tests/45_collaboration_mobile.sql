-- Acceptance (migration 0054; M21 workstream E "Mobile, collaboration and
-- integrations", D-43): Web Push off by default per country and carrying no
-- content, quiet hours with the person's own time zone, the recorded team
-- channel of an incident and of a case (need to know, never changed,
-- mentions), meeting links and minutes, revocable calendar feeds whose
-- secret is stored hashed, briefing share links (approved content only,
-- expiring, revocable), watermark records, and guest access for external
-- counsel on one case (approved by a second person, time-boxed, expiring).
BEGIN;
-- Migration 0058 (M22): the sensitive use cases of M21 also need an approved ethics review; these tests are about each capability's own rules.
INSERT INTO compliance.ethics_reviews (tenant_id, use_case, purpose, safeguards, reviewers, requested_by, status, decided_at)
SELECT 'a0000000-0000-0000-0000-000000000000', u, 'Approved before this test file runs (fixture)', 'Recorded by the fixture of this test file',
       '{11111111-0000-0000-0000-000000000002}', '11111111-0000-0000-0000-000000000001', 'approved', now()
  FROM unnest(ARRAY['coordinated_activity', 'forensic_web_capture', 'individual_watchlists', 'guest_access']) u;
-- ---------------------------------------------------------------- fixtures (as the superuser)
INSERT INTO identity.users (id, external_identity_id, email, display_name) VALUES
  ('11111111-0000-0000-0000-000000004501', 'idp|own45', 'owner45@a.test', 'Owner 45'),
  ('11111111-0000-0000-0000-000000004502', 'idp|ic45', 'ic45@a.test', 'Coordinator 45'),
  ('11111111-0000-0000-0000-000000004503', 'idp|co45', 'co45@a.test', 'Compliance 45'),
  ('11111111-0000-0000-0000-000000004504', 'idp|an45', 'an45@a.test', 'Analyst 45'),
  ('11111111-0000-0000-0000-000000004505', 'idp|out45', 'out45@a.test', 'Outsider 45');
INSERT INTO identity.memberships (tenant_id, user_id, workspace_id, role_code) VALUES
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000004501', NULL, 'tenant_owner'),
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000004502', 'a0000000-0000-0000-0000-00000000a002', 'incident_coordinator'),
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000004503', NULL, 'compliance_officer'),
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000004504', 'a0000000-0000-0000-0000-00000000a002', 'analyst'),
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000004505', 'a0000000-0000-0000-0000-00000000a001', 'content_creator');
SELECT set_config('app.tenant_id', 'a0000000-0000-0000-0000-000000000000', true), set_config('app.workspace_id', 'a0000000-0000-0000-0000-00000000a002', true);
INSERT INTO intelligence.incidents (id, tenant_id, workspace_id, incident_number, title, severity, category, commander_id)
VALUES ('45000000-0000-0000-0000-0000000000a1', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'INC-45',
        'Coordinated rumours about a ministry', 'SEV2', 'disinformation', '11111111-0000-0000-0000-000000004502');
INSERT INTO intelligence.cases (id, tenant_id, workspace_id, case_number, case_type, title, lead_investigator)
VALUES ('45000000-0000-0000-0000-0000000000c1', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '2026-45',
        'disinformation', 'Rumour network', '11111111-0000-0000-0000-000000000003');
SELECT set_config('app.tenant_id', '', true), set_config('app.workspace_id', '', true);

-- ================================================================ 1. switches are off by default
SELECT test.ok(NOT national.feature_switch('a0000000-0000-0000-0000-000000000000', 'web_push')
           AND NOT national.feature_switch('a0000000-0000-0000-0000-000000000000', 'guest_access')
           AND NOT national.feature_switch('a0000000-0000-0000-0000-000000000000', 'briefing_links')
           AND NOT national.feature_switch('a0000000-0000-0000-0000-000000000000', 'public_api'),
  'push, guest access, briefing links and the public API are off until a country switches them on (D-43)');
SELECT test.ok(NOT EXISTS (SELECT 1 FROM organisation.external_access_settings), 'no customer has external access limits until its owner sets them');

SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000004502', 'tenant');
SELECT test.fails($$INSERT INTO notifications.push_subscriptions (tenant_id, user_id, endpoint, p256dh, auth_secret)
  VALUES ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000004502', 'https://push.example.test/d/1', repeat('B', 87), repeat('a', 22))$$,
  '42501', 'no device subscribes while the country has push off');
RESET ROLE;
SELECT set_config('app.change_reason', 'Push, guests and briefing links agreed for the pilot', true);
UPDATE national.environments SET configuration = configuration || '{"feature_switches": {"web_push": true, "guest_access": true, "briefing_links": true}}'
 WHERE id = 'e0000000-0000-0000-0000-000000000001';
SELECT test.ok(national.feature_switch('a0000000-0000-0000-0000-000000000000', 'web_push')
           AND NOT national.feature_switch('a0000000-0000-0000-0000-000000000000', 'public_api'),
  'a switch is read from the country''s versioned configuration, one feature at a time');
SELECT test.ok(NOT national.feature_switch('a0000000-0000-0000-0000-000000000000', 'Robert''); DROP TABLE x; --'), 'an odd feature name is simply off');

-- ================================================================ 2. push devices and what is queued
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000004502', 'tenant');
SELECT test.fails($$INSERT INTO notifications.push_subscriptions (tenant_id, user_id, endpoint, p256dh, auth_secret)
  VALUES ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000004503', 'https://push.example.test/d/x', repeat('B', 87), repeat('a', 22))$$,
  '42501', 'a person subscribes only their own devices');
SELECT test.fails($$INSERT INTO notifications.push_subscriptions (tenant_id, user_id, endpoint, p256dh, auth_secret)
  VALUES ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000004502', 'http://push.example.test/d/1', repeat('B', 87), repeat('a', 22))$$,
  '23514', 'a push service address is https');
SELECT test.succeeds($$INSERT INTO notifications.push_subscriptions (tenant_id, user_id, endpoint, p256dh, auth_secret, device_label)
  VALUES ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000004502',
          'https://push.example.test/d/1', repeat('B', 87), repeat('a', 22), 'Work phone')$$, 'the coordinator subscribes a phone');
SELECT test.succeeds($$INSERT INTO notifications.push_subscriptions (tenant_id, user_id, endpoint, p256dh, auth_secret)
  SELECT 'a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000004502', 'https://push.example.test/d/x' || g, repeat('B', 87), repeat('a', 22)
    FROM generate_series(2, 10) g$$, 'up to ten devices');
SELECT test.fails($$INSERT INTO notifications.push_subscriptions (tenant_id, user_id, endpoint, p256dh, auth_secret)
  VALUES ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000004502', 'https://push.example.test/d/11', repeat('B', 87), repeat('a', 22))$$,
  '23514', 'but not an eleventh');
SELECT test.succeeds($$UPDATE notifications.push_subscriptions SET revoked_at = now() WHERE endpoint LIKE 'https://push.example.test/d/x%'$$,
  'the person removes devices');
SELECT test.fails($$UPDATE notifications.push_subscriptions SET revoked_at = NULL WHERE endpoint = 'https://push.example.test/d/x2'$$,
  '23514', 'a removed device stays removed');
RESET ROLE;
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000004503', 'tenant');
SELECT test.ok((SELECT count(*) FROM notifications.push_subscriptions) = 0, 'nobody else sees a person''s devices');
SELECT test.fails($$SELECT * FROM notifications.push_deliveries$$, '42501', 'and the application never reads the push queue');
RESET ROLE;
SELECT test.as_actor('thyron_app', 'b0000000-0000-0000-0000-000000000000', NULL, '22222222-0000-0000-0000-000000000001', 'tenant');
SELECT test.ok((SELECT count(*) FROM notifications.push_subscriptions) = 0, 'nor does another tenant');
RESET ROLE;

INSERT INTO notifications.notifications (id, tenant_id, workspace_id, user_id, kind, severity, subject_type, subject_id, params, event_id) VALUES
  ('45000000-0000-0000-0000-0000000000f1', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-000000004502',
   'incident.declared', 'critical', 'incident', '45000000-0000-0000-0000-0000000000a1', '{"severity": "SEV2"}', '45000000-0000-0000-0000-0000000000e1'),
  ('45000000-0000-0000-0000-0000000000f2', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-000000004502',
   'approval.approved', 'info', 'content', '45000000-0000-0000-0000-0000000000a1', '{}', '45000000-0000-0000-0000-0000000000e2');
SELECT test.ok((SELECT count(*) FROM notifications.push_deliveries WHERE notification_id = '45000000-0000-0000-0000-0000000000f1') = 1,
  'a critical notice is pushed by default, to the one live device');
SELECT test.ok(NOT EXISTS (SELECT 1 FROM notifications.push_deliveries WHERE notification_id = '45000000-0000-0000-0000-0000000000f2'),
  'an informational one is not, unless the person asks for it');
INSERT INTO notifications.preferences (tenant_id, user_id, kind, push) VALUES
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000004502', 'approval.approved', true);
INSERT INTO notifications.notifications (id, tenant_id, workspace_id, user_id, kind, severity, subject_type, subject_id, params, event_id) VALUES
  ('45000000-0000-0000-0000-0000000000f3', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-000000004502',
   'approval.approved', 'info', 'content', '45000000-0000-0000-0000-0000000000a2', '{}', '45000000-0000-0000-0000-0000000000e3');
SELECT test.ok((SELECT count(*) FROM notifications.push_deliveries WHERE notification_id = '45000000-0000-0000-0000-0000000000f3') = 1,
  'a person''s per-kind choice is honoured');

-- What the sender receives: identifiers and the device's keys, never the notice's content.
SELECT test.ok((SELECT array_agg(attname::text ORDER BY attnum) FROM pg_attribute a
                 WHERE attrelid = (SELECT prorettype FROM pg_proc WHERE proname = 'claim_pushes')::regclass) IS NULL
           AND (SELECT proargnames FROM pg_proc WHERE proname = 'claim_pushes') = ARRAY['p_limit', 'delivery_id', 'tenant_id', 'notification_id', 'endpoint', 'p256dh', 'auth_secret', 'attempts'],
  'the push queue hands the sender identifiers and keys only: no kind, subject, parameters or text');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000004502', 'tenant');
SELECT test.fails($$SELECT * FROM notifications.claim_pushes(10)$$, '42501', 'the application cannot claim pushes');
RESET ROLE;
SELECT set_config('test.p1', (SELECT id::text FROM notifications.push_deliveries WHERE notification_id = '45000000-0000-0000-0000-0000000000f1'), true),
       set_config('test.p3', (SELECT id::text FROM notifications.push_deliveries WHERE notification_id = '45000000-0000-0000-0000-0000000000f3'), true);
SELECT test.as_actor('thyron_worker', NULL, NULL, NULL);
SELECT test.ok((SELECT count(*) FROM notifications.claim_pushes(10)) = 2, 'the worker claims the due pushes');
SELECT test.ok(notifications.record_push_attempt(current_setting('test.p1')::uuid, 'sent', NULL) = 'sent',
  'a push accepted by the push service is sent');
SELECT test.ok(notifications.record_push_attempt(current_setting('test.p3')::uuid, 'gone', 'push service 410') = 'dropped',
  'a device the push service no longer knows');
SELECT test.ok((SELECT pending = 0 FROM notifications.push_health()), 'and the queue is empty');
RESET ROLE;
SELECT test.ok((SELECT revoked_at IS NOT NULL AND revoke_reason = 'gone' FROM notifications.push_subscriptions WHERE endpoint = 'https://push.example.test/d/1'),
  'is removed, so it is not tried again');

-- ================================================================ 3. quiet hours in the person's own time zone
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000004502', 'tenant');
SELECT test.fails($$INSERT INTO notifications.push_settings (tenant_id, user_id, quiet_start, quiet_end)
  VALUES ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000004502', '22:00', '07:00')$$,
  '23514', 'quiet hours name their time zone: there is no default');
SELECT test.fails($$INSERT INTO notifications.push_settings (tenant_id, user_id, quiet_start, quiet_end, time_zone)
  VALUES ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000004502', '22:00', '07:00', 'Mars/Olympus')$$,
  '23514', 'and a real one');
SELECT test.succeeds($$INSERT INTO notifications.push_settings (tenant_id, user_id, quiet_start, quiet_end, time_zone, mandatory_breaks_quiet)
  VALUES ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000004502', '22:00', '07:00', 'Africa/Kampala', true)$$,
  'quiet hours across midnight');
SELECT test.ok(notifications.quiet_until('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000004502', false,
                 '2026-12-24 23:30:00+03') = '2026-12-25 07:00:00+03', 'a push at 23:30 waits until 07:00 local time');
SELECT test.ok(notifications.quiet_until('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000004502', false,
                 '2026-12-24 12:00:00+03') IS NULL, 'at noon it goes now');
SELECT test.ok(notifications.quiet_until('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000004502', true,
                 '2026-12-24 23:30:00+03') IS NULL, 'a mandatory notice breaks the quiet hours when the person allows it');
RESET ROLE;

-- ================================================================ 4. the incident's and the case's team channel
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-000000004502');
SELECT test.succeeds($$INSERT INTO intelligence.channel_messages (tenant_id, workspace_id, incident_id, body, mentions)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002',
          '45000000-0000-0000-0000-0000000000a1', 'Please check the second wave of posts', '{11111111-0000-0000-0000-000000004504}')$$,
  'the commander writes in the incident''s channel, mentioning an analyst');
SELECT test.ok((SELECT author_id = '11111111-0000-0000-0000-000000004502' AND author_kind = 'person' FROM intelligence.channel_messages
                 WHERE body = 'Please check the second wave of posts'), 'the author is the signed-in person');
SELECT test.fails($$INSERT INTO intelligence.channel_messages (tenant_id, workspace_id, incident_id, body, mentions)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '45000000-0000-0000-0000-0000000000a1', 'Look',
          '{11111111-0000-0000-0000-000000004505}')$$, '23514', 'a mention names a member who can see the incident');
SELECT test.fails($$UPDATE intelligence.channel_messages SET body = 'Changed' WHERE body = 'Please check the second wave of posts'$$, '42501',
  'a message is a record: never changed');
SELECT test.fails($$DELETE FROM intelligence.channel_messages WHERE body = 'Please check the second wave of posts'$$, '42501', 'nor deleted');
SELECT test.ok((SELECT count(*) FROM intelligence.channel_messages WHERE case_id = '45000000-0000-0000-0000-0000000000c1') = 0, 'case channel empty so far');
SELECT test.fails($$INSERT INTO intelligence.channel_messages (tenant_id, workspace_id, case_id, body)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '45000000-0000-0000-0000-0000000000c1', 'Hello')$$,
  '23514', 'someone without access to the case cannot write in its channel: to them the case does not exist');
RESET ROLE;
SELECT test.ok((SELECT count(*) FROM notifications.notifications WHERE kind = 'channel.mentioned' AND user_id = '11111111-0000-0000-0000-000000004504'
                   AND subject_id = '45000000-0000-0000-0000-0000000000a1') = 1, 'the person mentioned is notified');
SELECT test.ok(EXISTS (SELECT 1 FROM events.outbox WHERE event_type = 'collaboration.channel.message_posted' AND aggregate_id = '45000000-0000-0000-0000-0000000000a1'
                         AND NOT payload ? 'body'), 'and an event names the message without its text');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-000000000003');
SELECT test.succeeds($$INSERT INTO intelligence.channel_messages (tenant_id, workspace_id, case_id, body)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '45000000-0000-0000-0000-0000000000c1', 'Evidence logged')$$,
  'the case''s lead writes in the case''s channel');
RESET ROLE;
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-000000004504');
SELECT test.ok((SELECT count(*) FROM intelligence.channel_messages WHERE case_id = '45000000-0000-0000-0000-0000000000c1') = 0
           AND (SELECT count(*) FROM intelligence.channel_messages WHERE incident_id = '45000000-0000-0000-0000-0000000000a1') = 1,
  'an analyst sees the incident''s channel but not a case they have no access to');
RESET ROLE;

-- ================================================================ 5. meetings (links only) and minutes
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-000000004504');
SELECT test.fails($$INSERT INTO intelligence.incident_meetings (tenant_id, workspace_id, incident_id, title, join_url, starts_at)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '45000000-0000-0000-0000-0000000000a1', 'Stand-up',
          'https://meet.example.test/abc', now() + interval '1 hour')$$, '42501', 'an analyst does not call the incident''s meetings');
RESET ROLE;
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-000000004502');
SELECT test.fails($$INSERT INTO intelligence.incident_meetings (tenant_id, workspace_id, incident_id, title, join_url, starts_at)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '45000000-0000-0000-0000-0000000000a1', 'Stand-up',
          'http://meet.example.test/abc', now() + interval '1 hour')$$, '23514', 'a meeting link is https');
SELECT test.succeeds($$INSERT INTO intelligence.incident_meetings (tenant_id, workspace_id, incident_id, title, join_url, starts_at)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '45000000-0000-0000-0000-0000000000a1',
          'Stand-up', 'https://meet.example.test/abc', now() + interval '1 hour')$$, 'the commander adds a meeting link');
SELECT test.fails($$UPDATE intelligence.incident_meetings SET join_url = 'https://meet.example.test/other'$$,
  '42501', 'a meeting''s link is not changed afterwards');
SELECT test.succeeds($$INSERT INTO intelligence.meeting_minutes (tenant_id, workspace_id, meeting_id, body)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', (SELECT id FROM intelligence.incident_meetings WHERE title = 'Stand-up'), 'Agreed to report the accounts.')$$,
  'minutes are written');
SELECT test.succeeds($$INSERT INTO intelligence.meeting_minutes (tenant_id, workspace_id, meeting_id, body)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', (SELECT id FROM intelligence.incident_meetings WHERE title = 'Stand-up'), 'Agreed to report both accounts.')$$,
  'and corrected as a new version');
SELECT test.ok((SELECT array_agg(version ORDER BY version) FROM intelligence.meeting_minutes WHERE meeting_id = (SELECT id FROM intelligence.incident_meetings WHERE title = 'Stand-up')) = '{1,2}',
  'every version of the minutes is kept');
SELECT test.fails($$UPDATE intelligence.meeting_minutes SET body = 'x' WHERE meeting_id = (SELECT id FROM intelligence.incident_meetings WHERE title = 'Stand-up')$$, '42501', 'minutes are never edited in place');
RESET ROLE;

-- ================================================================ 6. calendar feeds
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000004505', 'tenant');
SELECT test.succeeds($$INSERT INTO organisation.calendar_feeds (tenant_id, user_id, name, kinds, secret_sha256)
  VALUES ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000004505', 'My calendar',
          '{publications,authorisation_expiries}', encode(sha256('feed-secret-45'), 'hex'))$$, 'a person makes a calendar feed');
SELECT test.fails($$SELECT secret_sha256 FROM organisation.calendar_feeds$$, '42501', 'the secret''s hash is never read back');
SELECT test.fails($$INSERT INTO organisation.calendar_feeds (tenant_id, user_id, name, kinds, secret_sha256)
  VALUES ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000004505', 'Bad', '{everything}', encode(sha256('feed-x'), 'hex'))$$,
  '23514', 'a feed lists publications and authorisation expiries only');
SELECT test.ok((SELECT user_id = '11111111-0000-0000-0000-000000004505' FROM organisation.resolve_calendar_feed(encode(sha256('feed-secret-45'), 'hex'))),
  'the secret in the address resolves to its person');
SELECT test.succeeds($$UPDATE organisation.calendar_feeds SET secret_sha256 = encode(sha256('feed-secret-45b'), 'hex'), rotated_at = now()
  WHERE name = 'My calendar'$$, 'the person rotates the address');
SELECT test.ok(NOT EXISTS (SELECT 1 FROM organisation.resolve_calendar_feed(encode(sha256('feed-secret-45'), 'hex'))), 'the old address stops working');
RESET ROLE;
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000004501', 'tenant');
SELECT test.ok((SELECT count(*) FROM organisation.calendar_feeds) = 0, 'feeds are personal: not even the tenant owner sees another''s');
RESET ROLE;
UPDATE identity.memberships SET status = 'revoked' WHERE user_id = '11111111-0000-0000-0000-000000004505';
SELECT test.ok((SELECT revoked_at IS NOT NULL FROM organisation.calendar_feeds WHERE name = 'My calendar'),
  'a person who leaves the customer loses their feeds');
SELECT test.ok(NOT EXISTS (SELECT 1 FROM organisation.resolve_calendar_feed(encode(sha256('feed-secret-45b'), 'hex'))), 'and the address stops working');

-- ================================================================ 7. the customer's limits and briefing share links
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000004503', 'tenant');
SELECT test.fails($$INSERT INTO organisation.external_access_settings (tenant_id, guest_access_enabled, guest_max_days)
  VALUES ('a0000000-0000-0000-0000-000000000000', true, 30)$$, '42501', 'only the tenant owner sets the external access limits');
RESET ROLE;
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000004501', 'tenant');
SELECT test.fails($$INSERT INTO organisation.external_access_settings (tenant_id, guest_access_enabled)
  VALUES ('a0000000-0000-0000-0000-000000000000', true)$$, '23514', 'switching guests on names the longest period');
SELECT test.succeeds($$INSERT INTO organisation.external_access_settings (tenant_id, guest_access_enabled, guest_max_days, share_links_enabled, share_link_max_days)
  VALUES ('a0000000-0000-0000-0000-000000000000', true, 14, true, 7)$$, 'the owner allows guests for 14 days and links for 7');
RESET ROLE;

-- An approved briefing (version 1 of the seed item, approved by a second person).
SELECT set_config('thyron.moving_item', 'a0000000-0000-0000-0000-00000000c001', true);
UPDATE content.assets SET status = 'approved' WHERE id = 'a0000000-0000-0000-0000-00000000c001';
SELECT set_config('thyron.moving_item', '', true);
INSERT INTO editorial.approvals (tenant_id, workspace_id, version_id, version_sha256, reviewer_id, decision)
SELECT tenant_id, workspace_id, id, content_sha256, '11111111-0000-0000-0000-000000000002', 'approved' FROM content.versions
 WHERE asset_id = 'a0000000-0000-0000-0000-00000000c001' ORDER BY version_number DESC LIMIT 1;
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000001');
SELECT test.fails($$INSERT INTO content.share_links (tenant_id, workspace_id, asset_id, version_id, token_sha256, recipient_label, expires_at)
  SELECT tenant_id, workspace_id, asset_id, id, encode(sha256('share-45'), 'hex'), 'Partner ministry', now() + interval '3 days'
    FROM content.versions WHERE asset_id = 'a0000000-0000-0000-0000-00000000c001' ORDER BY version_number DESC LIMIT 1$$,
  '42501', 'an author does not share a briefing outside');
RESET ROLE;
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000002');
SELECT test.fails($$INSERT INTO content.share_links (tenant_id, workspace_id, asset_id, version_id, token_sha256, recipient_label, expires_at)
  SELECT tenant_id, workspace_id, asset_id, id, encode(sha256('share-45'), 'hex'), 'Partner ministry', now() + interval '8 days'
    FROM content.versions WHERE asset_id = 'a0000000-0000-0000-0000-00000000c001' ORDER BY version_number DESC LIMIT 1$$,
  '23514', 'a link expires within the customer''s limit');
SELECT test.succeeds($$INSERT INTO content.share_links (tenant_id, workspace_id, asset_id, version_id, token_sha256, recipient_label, expires_at)
  SELECT tenant_id, workspace_id, asset_id, id, encode(sha256('share-45'), 'hex'), 'Partner ministry', now() + interval '3 days'
    FROM content.versions WHERE asset_id = 'a0000000-0000-0000-0000-00000000c001' ORDER BY version_number DESC LIMIT 1$$,
  'an editorial decider shares the approved briefing for three days');
SELECT test.fails($$SELECT token_sha256 FROM content.share_links$$, '42501', 'the token''s hash is never read back');
SELECT test.ok((SELECT recipient_label = 'Partner ministry' AND title IS NOT NULL FROM content.view_share_link(encode(sha256('share-45'), 'hex'))),
  'the link shows the briefing read-only, with whom it was shared with for the watermark');
SELECT test.ok(NOT EXISTS (SELECT 1 FROM content.view_share_link(encode(sha256('share-unknown'), 'hex'))), 'an unknown token shows nothing');
SELECT test.succeeds($$UPDATE content.share_links SET revoked_at = now(), revoke_reason = 'Shared with the wrong desk' WHERE recipient_label = 'Partner ministry'$$,
  'the sharer revokes the link');
SELECT test.ok(NOT EXISTS (SELECT 1 FROM content.view_share_link(encode(sha256('share-45'), 'hex'))), 'a revoked link shows nothing');
RESET ROLE;
SELECT test.ok((SELECT view_count = 1 FROM content.share_links WHERE recipient_label = 'Partner ministry'), 'views are counted');

-- ================================================================ 8. watermark records
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000004501', 'tenant');
SELECT test.succeeds($$INSERT INTO compliance.export_watermarks (id, tenant_id, recipient_kind, recipient_id, object_type, format, sha256)
  VALUES ('45000000-0000-0000-0000-0000000000d7', 'a0000000-0000-0000-0000-000000000000', 'person', '11111111-0000-0000-0000-000000004501', 'threat_indicators', 'stix',
          encode(sha256('doc'), 'hex'))$$, 'an export records who received it and its hash');
SELECT test.fails($$UPDATE compliance.export_watermarks SET recipient_id = '11111111-0000-0000-0000-000000004502' WHERE id = '45000000-0000-0000-0000-0000000000d7'$$,
  '42501', 'and the record is never changed');
RESET ROLE;

-- ================================================================ 9. guest access for external counsel on one case
-- The case's lead (seed user 3, case_investigator) asks; a compliance officer approves.
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-000000004504');
SELECT test.fails($$SELECT intelligence.request_guest_access('45000000-0000-0000-0000-0000000000c1', 'counsel@law.test', 'Counsel', 'Review of the evidence bundle', 7)$$,
  '42501', 'someone without manage access to the case cannot invite a guest');
RESET ROLE;
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-000000000003');
SELECT test.fails($$INSERT INTO identity.invitations (tenant_id, workspace_id, email, role_code, token_sha256, expires_at)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'counsel@law.test', 'external_counsel', repeat('d', 64), now() + interval '1 day')$$,
  '42501', 'the guest role is never granted by an ordinary invitation');
SELECT test.fails($$SELECT intelligence.request_guest_access('45000000-0000-0000-0000-0000000000c1', 'counsel@law.test', 'Counsel', 'Review of the evidence bundle', 15)$$,
  '23514', 'a guest period stays within the customer''s limit');
SELECT test.fails($$SELECT intelligence.request_guest_access('45000000-0000-0000-0000-0000000000c1', 'an45@a.test', 'Analyst', 'Review of the evidence bundle', 5)$$,
  '23514', 'a member is not a guest');
SELECT set_config('test.grant', intelligence.request_guest_access('45000000-0000-0000-0000-0000000000c1', 'Counsel@Law.test', 'Counsel K', 'Review of the evidence bundle', 5)::text, true);
SELECT test.ok(current_setting('test.grant') <> '', 'the lead asks for five days of guest access');
SELECT test.fails($$INSERT INTO intelligence.case_guest_grants (tenant_id, workspace_id, case_id, guest_email, guest_name, purpose, days, requested_by)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '45000000-0000-0000-0000-0000000000c1', 'x@law.test', 'X',
          'Direct write attempt here', 5, '11111111-0000-0000-0000-000000000003')$$, '42501', 'grants are written only through the governed functions');
RESET ROLE;
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000004503', 'tenant');
SELECT test.fails($$SELECT intelligence.decide_guest_access(current_setting('test.grant')::uuid, true, 'Ok', repeat('e', 64))$$, '23514', 'a decision gives its reason');
SELECT test.succeeds($$SELECT intelligence.decide_guest_access(current_setting('test.grant')::uuid, true, 'Counsel instructed by the ministry', encode(sha256('guest-45'), 'hex'))$$,
  'a compliance officer approves');
SELECT test.fails($$SELECT intelligence.decide_guest_access(current_setting('test.grant')::uuid, true, 'Approve again please', encode(sha256('guest-45x'), 'hex'))$$,
  '23514', 'a request is decided once');
RESET ROLE;
SELECT test.ok((SELECT status = 'approved' AND expires_at BETWEEN now() + interval '5 days' - interval '1 minute' AND now() + interval '5 days'
                  FROM intelligence.case_guest_grants WHERE id = current_setting('test.grant')::uuid), 'the period of five days starts at approval');
SELECT test.ok((SELECT role_code = 'external_counsel' AND email = 'counsel@law.test' AND expires_at <= now() + interval '5 days'
                  FROM identity.invitations WHERE token_sha256 = encode(sha256('guest-45'), 'hex')), 'the guest is invited to the case''s workspace');

SET LOCAL ROLE thyron_enrol;
SELECT test.succeeds($$SELECT * FROM identity.accept_invitation(encode(sha256('guest-45'), 'hex'), 'idp|counsel45', 'counsel@law.test', 'Counsel K')$$,
  'the guest accepts with their own sign-in');
RESET ROLE;
SELECT set_config('test.guest', (SELECT id::text FROM identity.users WHERE external_identity_id = 'idp|counsel45'), true);
SELECT test.ok((SELECT status = 'active' AND access_grant_id IS NOT NULL FROM intelligence.case_guest_grants WHERE id = current_setting('test.grant')::uuid),
  'the grant is active');
SELECT test.ok((SELECT access_level = 'read' AND expires_at IS NOT NULL FROM intelligence.case_access_grants
                 WHERE user_id = current_setting('test.guest')::uuid), 'with read access to that one case, ending with the guest access');
SELECT test.ok((SELECT expires_at IS NOT NULL FROM identity.memberships WHERE user_id = current_setting('test.guest')::uuid AND role_code = 'external_counsel'),
  'and a membership that ends then too');

SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', current_setting('test.guest')::uuid);
SELECT test.ok(security.has_case_access('45000000-0000-0000-0000-0000000000c1'), 'the guest reads the case');
SELECT test.ok((SELECT count(*) FROM intelligence.channel_messages) = 0, 'but never the team''s channels');
SELECT test.ok((SELECT count(*) FROM intelligence.incident_meetings) = 0, 'nor its meetings');
SELECT test.fails($$SELECT intelligence.request_guest_access('45000000-0000-0000-0000-0000000000c1', 'friend@law.test', 'Friend', 'Bring a friend along', 2)$$,
  '42501', 'a guest invites nobody');
RESET ROLE;

-- Expiry: the database refuses the expired grant at once; the round makes the record say so.
-- (the clock is moved by editing the stored ends, with the triggers that forbid such edits set aside)
SET LOCAL session_replication_role = replica;
UPDATE intelligence.case_access_grants SET expires_at = now() - interval '1 second' WHERE user_id = current_setting('test.guest')::uuid;
UPDATE intelligence.case_guest_grants SET expires_at = now() - interval '1 second' WHERE id = current_setting('test.grant')::uuid;
SET LOCAL session_replication_role = origin;
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', current_setting('test.guest')::uuid);
SELECT test.ok(NOT security.has_case_access('45000000-0000-0000-0000-0000000000c1'), 'expired guest access reads nothing');
RESET ROLE;
SELECT test.as_actor('thyron_worker', NULL, NULL, NULL);
SELECT test.ok(intelligence.expire_guest_access() = 1, 'the maintenance round closes the expired grant');
RESET ROLE;
SELECT test.ok((SELECT status = 'expired' FROM intelligence.case_guest_grants WHERE id = current_setting('test.grant')::uuid), 'which is now recorded as expired');

-- Another request is refused by the owner; a revocation ends a live one.
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-000000000003');
SELECT set_config('test.grant2', intelligence.request_guest_access('45000000-0000-0000-0000-0000000000c1', 'other@law.test', 'Other Counsel', 'Second opinion on the bundle', 3)::text, true);
SELECT test.succeeds($$SELECT intelligence.revoke_guest_access(current_setting('test.grant2')::uuid, 'No longer needed')$$, 'the requester withdraws a request');
SELECT test.fails($$SELECT intelligence.revoke_guest_access(current_setting('test.grant2')::uuid, 'No longer needed')$$, '23514', 'once');
RESET ROLE;

-- Turning the country's switch off stops new devices and new requests.
SELECT set_config('app.change_reason', 'Pilot ended', true);
UPDATE national.environments SET configuration = configuration || '{"feature_switches": {"web_push": false, "guest_access": false, "briefing_links": false}}'
 WHERE id = 'e0000000-0000-0000-0000-000000000001';
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-000000000003');
SELECT test.fails($$SELECT intelligence.request_guest_access('45000000-0000-0000-0000-0000000000c1', 'late@law.test', 'Late Counsel', 'Review of the evidence bundle', 3)$$,
  '42501', 'no guest is asked for once the country switches guests off');
RESET ROLE;
ROLLBACK;
