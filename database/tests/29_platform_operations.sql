-- Acceptance (migration 0038; 05 §4, NFR-RL-05, ALR-04, NFR-SE-09, THR-054,
-- RSK-027, 19 §8 rule 4, 22 §4–§5, NFR-PR-04): the outbox relay delivers
-- in order per aggregate, retries with back-off and sets poison events
-- aside; staff replay a customer's event only under an approved, time-boxed
-- grant decided by a second person; delivered events become notifications
-- for the right people, honouring preferences; authorisations are announced
-- 30 and 7 days before they expire; the tenant-wide publishing kill switch;
-- data subject requests are located, exported and erased; retention runs
-- for every data class and respects legal holds.
BEGIN;
-- ---------------------------------------------------------------- fixtures (as the superuser)
INSERT INTO global.platform_operators (id, external_identity_id, display_name, kind, role_code, status) VALUES
  ('99999999-0000-0000-0000-000000002901', 'staff|super29a', 'Super 29a',    'human', 'platform_super_admin', 'active'),
  ('99999999-0000-0000-0000-000000002902', 'staff|super29b', 'Super 29b',    'human', 'platform_super_admin', 'active'),
  ('99999999-0000-0000-0000-000000002903', 'staff|oper29',   'Operator 29',  'human', 'platform_operator',    'active'),
  ('99999999-0000-0000-0000-000000002904', 'staff|report29', 'Reporter 29',  'service', 'deployment_reporter',  'active');
INSERT INTO identity.users (id, external_identity_id, email, display_name) VALUES
  ('11111111-0000-0000-0000-000000002901', 'idp|owner29',      'owner29@a.test',      'Owner 29'),
  ('11111111-0000-0000-0000-000000002902', 'idp|compliance29', 'compliance29@a.test', 'Compliance 29'),
  ('11111111-0000-0000-0000-000000002903', 'idp|incident29',   'incident29@a.test',   'Incident 29'),
  ('11111111-0000-0000-0000-000000002904', 'idp|leaver29',     'leaver29@a.test',     'Leaver 29'),
  ('11111111-0000-0000-0000-000000002905', 'idp|subject29',    'subject29@a.test',    'Subject Twenty-Nine');
INSERT INTO identity.memberships (tenant_id, user_id, workspace_id, role_code) VALUES
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000002901', NULL, 'tenant_owner'),
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000002902', NULL, 'compliance_officer'),
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000002903', 'a0000000-0000-0000-0000-00000000a002', 'incident_coordinator'),
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000002905', 'a0000000-0000-0000-0000-00000000a001', 'content_creator');
SET LOCAL session_replication_role = replica;
INSERT INTO identity.memberships (tenant_id, user_id, workspace_id, role_code, status, revoked_at) VALUES
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000002904', 'a0000000-0000-0000-0000-00000000a001', 'analyst', 'revoked', now() - interval '200 days');
SET LOCAL session_replication_role = origin;
UPDATE events.outbox SET published_at = now() WHERE published_at IS NULL;

-- ================================================================ 1. relay
INSERT INTO events.outbox (id, tenant_id, workspace_id, event_type, aggregate_type, aggregate_id, actor_type, actor_id, payload) VALUES
  ('e2900000-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000000', NULL, 'test.relay.one',   'thing', 'e2900000-0000-0000-0000-0000000000a1', 'system', 't', '{"n": 1}'),
  ('e2900000-0000-0000-0000-000000000002', 'a0000000-0000-0000-0000-000000000000', NULL, 'test.relay.two',   'thing', 'e2900000-0000-0000-0000-0000000000a1', 'system', 't', '{"n": 2}'),
  ('e2900000-0000-0000-0000-000000000003', 'a0000000-0000-0000-0000-000000000000', NULL, 'test.relay.three', 'thing', 'e2900000-0000-0000-0000-0000000000a1', 'system', 't', '{"n": 3}'),
  ('e2900000-0000-0000-0000-000000000004', 'b0000000-0000-0000-0000-000000000000', NULL, 'test.relay.other', 'thing', 'e2900000-0000-0000-0000-0000000000b1', 'system', 't', '{"n": 4}');
SELECT test.as_actor('thyron_relay', NULL, NULL, NULL);
SELECT test.ok((SELECT array_agg(id ORDER BY seq) FROM events.claim_batch(10))
               = ARRAY['e2900000-0000-0000-0000-000000000001', 'e2900000-0000-0000-0000-000000000004']::uuid[],
  'the relay is handed the oldest pending event of each aggregate, in the order written');
SELECT test.ok(events.record_delivery('e2900000-0000-0000-0000-000000000001', true, NULL, 3, 2) = 'delivered', 'a delivered event is marked published');
SELECT test.ok(events.record_delivery('e2900000-0000-0000-0000-000000000004', true, NULL, 3, 2) = 'delivered', 'in each aggregate');
SELECT test.ok((SELECT array_agg(id) FROM events.claim_batch(10)) = ARRAY['e2900000-0000-0000-0000-000000000002']::uuid[],
  'then the next event of the aggregate');
SELECT test.ok(events.record_delivery('e2900000-0000-0000-0000-000000000002', false, 'subscriber unavailable', 3, 2) = 'retry', 'a failure is retried');
SELECT test.ok((SELECT next_attempt_at > clock_timestamp() + interval '1 second' AND next_attempt_at <= clock_timestamp() + interval '2 seconds' AND attempts = 1 AND last_error = 'subscriber unavailable'
                  FROM events.outbox WHERE id = 'e2900000-0000-0000-0000-000000000002'), 'after an exponential back-off (2 s × 2^(attempt − 1))');
SELECT test.ok(NOT EXISTS (SELECT 1 FROM events.claim_batch(10)), 'an event waiting for its retry holds back the later events of its aggregate (order per aggregate)');
SELECT test.fails($$UPDATE events.outbox SET payload = '{}'$$, '42501', 'the relay never changes what an event says');
RESET ROLE;
UPDATE events.outbox SET next_attempt_at = now() - interval '1 second' WHERE id = 'e2900000-0000-0000-0000-000000000002';
SELECT test.as_actor('thyron_relay', NULL, NULL, NULL);
SELECT test.ok(events.record_delivery('e2900000-0000-0000-0000-000000000002', false, 'subscriber unavailable', 3, 2) = 'retry', 'a second failure is retried');
SELECT test.ok(events.record_delivery('e2900000-0000-0000-0000-000000000002', false, 'poison', 3, 2) = 'dead_lettered',
  'at the retry limit the event is set aside (NFR-RL-05)');
SELECT test.ok((SELECT array_agg(id) FROM events.claim_batch(10)) = ARRAY['e2900000-0000-0000-0000-000000000003']::uuid[],
  'a poison event does not block its aggregate''s later events');
SELECT test.ok((SELECT pending = 1 AND dead_letters_open = 1 FROM events.relay_health()), 'the relay reports pending events and open dead letters (ALR-04)');
RESET ROLE;
SELECT test.ok((SELECT count(*) FROM global.staff_notifications WHERE kind = 'events.dead_lettered'
                   AND operator_id IN ('99999999-0000-0000-0000-000000002901', '99999999-0000-0000-0000-000000002902', '99999999-0000-0000-0000-000000002903')) = 3,
  'platform staff are told of the dead letter');
CREATE TEMP TABLE dl AS SELECT id FROM events.dead_letters WHERE event_id = 'e2900000-0000-0000-0000-000000000002';
GRANT SELECT ON dl TO PUBLIC;

-- ================================================================ 2. just-in-time staff access
SELECT test.as_actor('thyron_platform_admin', NULL, NULL, '99999999-0000-0000-0000-000000002903');
SELECT test.ok((SELECT status = 'open' AND attempts = 3 FROM events.dead_letters WHERE id = (SELECT id FROM dl)), 'staff list dead letters (metadata only)');
SELECT test.fails($$SELECT events.dead_letter_payload((SELECT id FROM dl))$$, '42501', 'a customer''s event payload needs a grant [global.access_grant_required]');
SELECT test.fails($$SELECT events.resolve_dead_letter((SELECT id FROM dl), 'replay', 'Subscriber fixed')$$, '42501', 'and so does its replay');
SELECT test.fails($$SELECT global.tenant_support_summary('a0000000-0000-0000-0000-000000000000')$$, '42501', 'and the support view of a customer');
SELECT test.fails($$SELECT global.request_staff_access('a0000000-0000-0000-0000-000000000000', ARRAY['event_replay'], 'Too long a grant', 300)$$,
  '23514', 'a grant lasts at most 4 hours (NFR-SE-09)');
SELECT test.fails($$SELECT global.request_staff_access('a0000000-0000-0000-0000-000000000000', ARRAY['everything'], 'Unknown purpose here', 60)$$,
  '23514', 'and names known purposes');
SELECT test.fails($$SELECT global.request_staff_access('a0000000-0000-0000-0000-000000000000', ARRAY['event_replay'], 'short', 60)$$,
  '23514', 'and states a reason');
CREATE TEMP TABLE g (id uuid);
GRANT ALL ON g TO PUBLIC;
INSERT INTO g SELECT global.request_staff_access('a0000000-0000-0000-0000-000000000000', ARRAY['support_read', 'event_replay'],
                                                 'Dead letter on tenant A relay stream', 60);
SELECT test.ok((SELECT status = 'requested' AND requested_by = '99999999-0000-0000-0000-000000002903' FROM compliance.staff_access_grants WHERE id = (SELECT id FROM g)),
  'an operator asks for access, with purposes, a reason and a duration');
SELECT test.fails($$SELECT global.decide_staff_access((SELECT id FROM g), true, 'Self approval')$$, '42501', 'an operator does not approve access');
SELECT test.ok(NOT global.staff_access_active('a0000000-0000-0000-0000-000000000000', 'event_replay'), 'a request is not access');
RESET ROLE;
SELECT test.ok((SELECT count(*) FROM global.staff_notifications WHERE kind = 'staff_access.requested' AND subject_id = (SELECT id FROM g)) = 2,
  'the super administrators are asked to decide');
SELECT test.as_actor('thyron_platform_admin', NULL, NULL, '99999999-0000-0000-0000-000000002901');
CREATE TEMP TABLE g2 (id uuid);
GRANT ALL ON g2 TO PUBLIC;
INSERT INTO g2 SELECT global.request_staff_access('a0000000-0000-0000-0000-000000000000', ARRAY['support_read'], 'Own request to test two-person rule', 30);
SELECT test.fails($$SELECT global.decide_staff_access((SELECT id FROM g2), true, 'Approving myself')$$, '42501',
  'a super administrator does not approve their own request (two people) [global.two_person_rule]');
SELECT test.succeeds($$SELECT global.decide_staff_access((SELECT id FROM g), true, 'Relay failure confirmed')$$, 'a second super administrator approves');
SELECT test.fails($$SELECT global.decide_staff_access((SELECT id FROM g), false, 'Changed my mind')$$, '23514', 'a decision is final');
SELECT test.ok(NOT global.staff_access_active('a0000000-0000-0000-0000-000000000000', 'event_replay'), 'the approver holds no access by approving');
RESET ROLE;
SELECT test.ok((SELECT status = 'approved' AND decided_by = '99999999-0000-0000-0000-000000002901' AND expires_at = starts_at + interval '60 minutes'
                  FROM compliance.staff_access_grants WHERE id = (SELECT id FROM g)), 'the grant ends by itself after its duration');
SELECT test.ok(EXISTS (SELECT 1 FROM events.outbox WHERE event_type = 'compliance.staff_access.granted' AND aggregate_id = (SELECT id FROM g)
                         AND tenant_id = 'a0000000-0000-0000-0000-000000000000'), 'the customer is told that staff were granted access');
SELECT test.as_actor('thyron_platform_admin', NULL, NULL, '99999999-0000-0000-0000-000000002903');
SELECT test.ok(global.staff_access_active('a0000000-0000-0000-0000-000000000000', 'event_replay'), 'the requester holds the grant');
SELECT test.ok(NOT global.staff_access_active('b0000000-0000-0000-0000-000000000000', 'event_replay'), 'for that customer only');
SELECT test.ok(NOT global.staff_access_active('a0000000-0000-0000-0000-000000000000', 'tenant_deletion'), 'and for the purposes approved only');
SELECT test.ok((SELECT global.tenant_support_summary('a0000000-0000-0000-0000-000000000000') ? 'publishing_jobs_7d'), 'the support view: counts and states');
SELECT test.ok((SELECT NOT (global.tenant_support_summary('a0000000-0000-0000-0000-000000000000')::text ILIKE '%@a.test%')), 'never people''s details');
SELECT test.ok(events.dead_letter_payload((SELECT id FROM dl)) = '{"n": 2}', 'the payload is read under the grant');
SELECT test.succeeds($$SELECT events.resolve_dead_letter((SELECT id FROM dl), 'replay', 'Subscriber fixed')$$, 'and the event replayed');
SELECT test.fails($$SELECT events.resolve_dead_letter((SELECT id FROM dl), 'discard', 'Again')$$, '23514', 'a dead letter is resolved once');
SELECT test.fails($$UPDATE events.dead_letters SET status = 'open'$$, '42501', 'staff change dead letters only through the functions');
RESET ROLE;
SELECT test.ok((SELECT dead_lettered_at IS NULL AND attempts = 0 AND published_at IS NULL FROM events.outbox WHERE id = 'e2900000-0000-0000-0000-000000000002'),
  'a replayed event is delivered again from the start');
SELECT test.as_actor('thyron_relay', NULL, NULL, NULL);
SELECT test.ok((SELECT array_agg(id) FROM events.claim_batch(10) WHERE aggregate_type = 'thing') = ARRAY['e2900000-0000-0000-0000-000000000002']::uuid[],
  'and, being the earliest of its aggregate, before the later ones again');
RESET ROLE;
SELECT test.as_actor('thyron_platform_admin', NULL, NULL, '99999999-0000-0000-0000-000000002904');
SELECT test.fails($$SELECT global.request_staff_access('a0000000-0000-0000-0000-000000000000', ARRAY['support_read'], 'Reporter wants a look', 30)$$,
  '42501', 'a deployment reporter does not ask for customer access');
RESET ROLE;
SELECT test.as_actor('thyron_platform_admin', NULL, NULL, '99999999-0000-0000-0000-000000002903');
SELECT test.succeeds($$SELECT global.revoke_staff_access((SELECT id FROM g), 'Work completed early')$$, 'the holder ends the grant early');
SELECT test.ok(NOT global.staff_access_active('a0000000-0000-0000-0000-000000000000', 'support_read'), 'and the access ends at once');
RESET ROLE;
UPDATE compliance.staff_access_grants SET status = 'approved', decided_by = '99999999-0000-0000-0000-000000002902', decided_at = now() - interval '5 hours',
       decision_reason = 'Approved earlier', starts_at = now() - interval '5 hours', expires_at = now() - interval '1 hour' WHERE id = (SELECT id FROM g2);
SELECT test.as_actor('thyron_platform_admin', NULL, NULL, '99999999-0000-0000-0000-000000002901');
SELECT test.ok(NOT global.staff_access_active('a0000000-0000-0000-0000-000000000000', 'support_read'), 'an expired grant gives no access');
RESET ROLE;
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000002901', 'tenant');
SELECT test.ok((SELECT count(*) FROM compliance.staff_access_grants) = 2, 'the customer sees every grant on its tenant, with reasons');
SELECT test.fails($$UPDATE compliance.staff_access_grants SET status = 'revoked'$$, '42501', 'and changes none');
RESET ROLE;
SELECT test.as_actor('thyron_app', 'b0000000-0000-0000-0000-000000000000', NULL, '22222222-0000-0000-0000-000000000001', 'tenant');
SELECT test.ok((SELECT count(*) FROM compliance.staff_access_grants) = 0, 'another customer sees none of them');
RESET ROLE;

-- ================================================================ 3. notifications
INSERT INTO events.outbox (id, tenant_id, workspace_id, event_type, aggregate_type, aggregate_id, actor_type, actor_id, payload) VALUES
  ('e2900000-0000-0000-0000-000000000101', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'content.review.requested',
   'content_asset', 'e2900000-0000-0000-0000-0000000001a1', 'user', '11111111-0000-0000-0000-000000000001',
   '{"review_request_id": "e2900000-0000-0000-0000-0000000001b1", "asset_id": "e2900000-0000-0000-0000-0000000001a1", "requested_by": "11111111-0000-0000-0000-000000000001", "note": "Please see the draft text"}'),
  ('e2900000-0000-0000-0000-000000000102', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'incident.declared',
   'incident', 'e2900000-0000-0000-0000-0000000001c1', 'user', '11111111-0000-0000-0000-000000002903',
   '{"incident_id": "e2900000-0000-0000-0000-0000000001c1", "severity": "SEV1", "category": "cyber"}'),
  ('e2900000-0000-0000-0000-000000000103', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'incident.declared',
   'incident', 'e2900000-0000-0000-0000-0000000001c2', 'user', '11111111-0000-0000-0000-000000002903',
   '{"incident_id": "e2900000-0000-0000-0000-0000000001c2", "severity": "SEV3", "category": "cyber"}'),
  ('e2900000-0000-0000-0000-000000000104', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'publishing.job.failed',
   'publishing_job', 'e2900000-0000-0000-0000-0000000001d1', 'system', 'publishing-runner',
   '{"job_id": "e2900000-0000-0000-0000-0000000001d1", "outcome": "failed", "will_retry": true}');
SELECT test.as_actor('thyron_worker', 'a0000000-0000-0000-0000-000000000000', NULL, NULL, 'tenant');
SELECT test.fails($$SELECT notifications.fan_out('e2900000-0000-0000-0000-000000000101', false)$$, '42501', 'notices are made outside any tenant context');
RESET ROLE;
SELECT test.as_actor('thyron_worker', NULL, NULL, NULL);
SELECT test.ok(notifications.fan_out('e2900000-0000-0000-0000-000000000101', false) = 1, 'a review request notifies the workspace''s deciders');
SELECT test.ok(notifications.fan_out('e2900000-0000-0000-0000-000000000101', false) = 0, 'once (idempotent delivery)');
SELECT test.ok(notifications.fan_out('e2900000-0000-0000-0000-000000000102', true) = 3,
  'a SEV1 incident notifies its coordinators, the tenant owner and the compliance officer');
SELECT test.ok(notifications.fan_out('e2900000-0000-0000-0000-000000000103', true) = 0, 'a SEV3 incident does not');
SELECT test.ok(notifications.fan_out('e2900000-0000-0000-0000-000000000104', true) = 0, 'a publishing failure that will be retried does not');
RESET ROLE;
SELECT test.ok((SELECT user_id = '11111111-0000-0000-0000-000000000002' AND NOT params ? 'note' AND params ->> 'asset_id' = 'e2900000-0000-0000-0000-0000000001a1'
                  FROM notifications.notifications WHERE event_id = 'e2900000-0000-0000-0000-000000000101'),
  'the notice keeps identifiers, never the event''s free text');
SELECT test.ok((SELECT count(*) FROM notifications.email_deliveries) = 3, 'critical notices are e-mailed by default when e-mail is configured');
SELECT test.ok((SELECT count(*) FROM notifications.email_deliveries d JOIN notifications.notifications n ON n.id = d.notification_id
                 WHERE n.event_id = 'e2900000-0000-0000-0000-000000000101') = 0, 'other notices are not, unless chosen');

SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000002');
SELECT test.ok((SELECT count(*) FROM notifications.notifications) = 1, 'a person sees their own notices');
SELECT test.succeeds($$UPDATE notifications.notifications SET read_at = now()$$, 'and marks them read');
SELECT test.fails($$UPDATE notifications.notifications SET kind = 'x.y'$$, '42501', 'and changes nothing else');
SELECT test.fails($$INSERT INTO notifications.preferences (tenant_id, user_id, kind, in_app) VALUES ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000000002', 'nothing.known', false)$$,
  '23514', 'a preference names a known kind');
SELECT test.succeeds($$INSERT INTO notifications.preferences (tenant_id, user_id, kind, in_app, email) VALUES ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000000002', 'review.requested', false, false)$$,
  'a person switches a kind off');
SELECT test.fails($$INSERT INTO notifications.preferences (tenant_id, user_id, kind, in_app, email) VALUES ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000000003', 'review.requested', false, false)$$,
  '42501', 'only for themselves');
RESET ROLE;
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000002903', 'tenant');
SELECT test.fails($$INSERT INTO notifications.preferences (tenant_id, user_id, kind, in_app) VALUES ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000002903', 'incident.declared', false)$$,
  '23514', 'a SEV1/SEV2 incident cannot be switched off in the application [notifications.mandatory]');
SELECT test.succeeds($$INSERT INTO notifications.preferences (tenant_id, user_id, kind, in_app, email) VALUES ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000002903', 'incident.declared', true, false)$$,
  'though its e-mail can');
RESET ROLE;
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000001');
SELECT test.ok((SELECT count(*) FROM notifications.notifications) = 0, 'nobody sees another person''s notices');
RESET ROLE;
INSERT INTO events.outbox (id, tenant_id, workspace_id, event_type, aggregate_type, aggregate_id, actor_type, actor_id, payload) VALUES
  ('e2900000-0000-0000-0000-000000000105', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'content.review.requested',
   'content_asset', 'e2900000-0000-0000-0000-0000000001a2', 'user', '11111111-0000-0000-0000-000000000001',
   '{"review_request_id": "e2900000-0000-0000-0000-0000000001b2", "asset_id": "e2900000-0000-0000-0000-0000000001a2", "requested_by": "11111111-0000-0000-0000-000000000001"}');
SELECT test.as_actor('thyron_worker', NULL, NULL, NULL);
SELECT test.ok(notifications.fan_out('e2900000-0000-0000-0000-000000000105', false) = 0, 'a kind switched off is not delivered');
CREATE TEMP TABLE em AS SELECT * FROM notifications.claim_emails(10);
SELECT test.ok((SELECT count(*) FILTER (WHERE email LIKE '%@a.test') FROM em) = 3, 'the worker claims due e-mails with the address read at sending time');
SELECT test.ok((SELECT count(*) FROM notifications.claim_emails(10)) = 0, 'a claimed e-mail is not claimed twice');
SELECT test.ok(notifications.record_email((SELECT delivery_id FROM em ORDER BY delivery_id LIMIT 1), true, NULL) = 'sent', 'and records it sent');
SELECT test.ok(notifications.record_email((SELECT delivery_id FROM em ORDER BY delivery_id OFFSET 1 LIMIT 1), false, 'adapter refused') = 'pending',
  'a failed e-mail is retried later');
SELECT test.ok((SELECT pending = 2 FROM notifications.email_health()), 'the queue reports what is pending');
SELECT test.ok((SELECT count(*) FROM notifications.notifications) = 0, 'the worker does not browse notices outside a tenant context');
RESET ROLE;

-- ================================================================ 4. authorisation expiry warnings
INSERT INTO intelligence.legal_authorisations (id, tenant_id, workspace_id, reference, legal_basis, issuing_authority, purpose,
  permitted_modules, permits_individuals, subject_scope, valid_from, valid_until, status, recorded_by, verified_by, document_ref)
VALUES ('a0000000-0000-0000-0000-0000002900f1', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002',
        'WARRANT-29', 'Statute 12 s.4', 'High Court', 'Investigate threats to staff', '{crime_intel}', false,
        'Public posts', current_date - 1, current_date + 20, 'active',
        '11111111-0000-0000-0000-000000000003', '11111111-0000-0000-0000-000000000004', 'vault://docs/warrant-29');
SELECT test.as_actor('thyron_worker', 'a0000000-0000-0000-0000-000000000000', NULL, NULL, 'tenant');
SELECT test.fails($$SELECT intelligence.check_authorisation_expiry()$$, '42501', 'the expiry check does not run in a tenant''s context');
RESET ROLE;
SELECT test.as_actor('thyron_worker', NULL, NULL, NULL);
SELECT test.ok((SELECT jsonb_path_exists(intelligence.check_authorisation_expiry(), '$[*] ? (@.threshold_days == 30)')), 'an authorisation is announced 30 days ahead');
SELECT test.ok(jsonb_array_length(intelligence.check_authorisation_expiry()) = 0, 'once per threshold');
RESET ROLE;
SET LOCAL session_replication_role = replica;
UPDATE intelligence.legal_authorisations SET valid_until = current_date + 5 WHERE id = 'a0000000-0000-0000-0000-0000002900f1';
SET LOCAL session_replication_role = origin;
SELECT test.as_actor('thyron_worker', NULL, NULL, NULL);
SELECT test.ok((SELECT jsonb_path_exists(intelligence.check_authorisation_expiry(), '$[*] ? (@.threshold_days == 7)')), 'and again 7 days ahead');
RESET ROLE;
CREATE TEMP TABLE ev AS SELECT id FROM events.outbox WHERE event_type = 'intelligence.authorisation.expiring' ORDER BY seq DESC LIMIT 1;
GRANT SELECT ON ev TO PUBLIC;
SELECT test.ok((SELECT payload ->> 'days_remaining' = '5' AND payload ->> 'reference' = 'WARRANT-29' FROM events.outbox WHERE id = (SELECT id FROM ev)),
  'the warning says how many days remain');
SELECT test.as_actor('thyron_worker', NULL, NULL, NULL);
SELECT test.ok(notifications.fan_out((SELECT id FROM ev), false) = 2,
  'the warning reaches who recorded and who verified it');
RESET ROLE;

-- ================================================================ 5. the tenant-wide publishing kill switch
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000002902', 'tenant');
SELECT test.fails($$SELECT organisation.set_publishing_suspension(true, 'Compliance stop')$$, '42501', 'only a tenant owner stops all publishing');
RESET ROLE;
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000002901', 'tenant');
SELECT test.fails($$SELECT organisation.set_publishing_suspension(true, 'no')$$, '23514', 'with a reason');
SELECT test.ok(organisation.set_publishing_suspension(true, 'Account compromise suspected'), 'the tenant owner stops all publishing');
SELECT test.ok(NOT organisation.set_publishing_suspension(false, 'Account secured again'), 'and resumes it');
RESET ROLE;
SELECT test.ok((SELECT count(*) FROM events.outbox WHERE event_type IN ('organisation.tenant.publishing_suspended', 'organisation.tenant.publishing_resumed')
                  AND tenant_id = 'a0000000-0000-0000-0000-000000000000') = 2, 'each change is announced');
SELECT test.as_actor('thyron_platform_admin', NULL, NULL, '99999999-0000-0000-0000-000000002904');
SELECT test.fails($$SELECT global.set_tenant_publishing_suspension('a0000000-0000-0000-0000-000000000000', true, 'Abuse report')$$, '42501',
  'a deployment reporter does not suspend a customer');
RESET ROLE;
SELECT test.as_actor('thyron_platform_admin', NULL, NULL, '99999999-0000-0000-0000-000000002903');
SELECT test.ok(global.set_tenant_publishing_suspension('a0000000-0000-0000-0000-000000000000', true, 'Abuse report under review'),
  'platform staff suspend a customer''s publishing at once (containment needs no grant)');
RESET ROLE;
SELECT test.ok((SELECT publishing_suspended AND publishing_suspended_by_staff FROM organisation.tenants WHERE id = 'a0000000-0000-0000-0000-000000000000'),
  'the suspension is recorded as THYRON''s');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000002901', 'tenant');
SELECT test.fails($$SELECT organisation.set_publishing_suspension(false, 'We disagree')$$, '42501', 'the customer does not lift THYRON''s suspension');
SELECT test.fails($$INSERT INTO publishing.jobs (tenant_id, workspace_id, version_id, account_id, approval_id, idempotency_key)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', gen_random_uuid(), 'a0000000-0000-0000-0000-00000000ac01', gen_random_uuid(), 'x29')$$,
  '42501', 'and nothing is queued while it holds');
RESET ROLE;
SELECT test.as_actor('thyron_platform_admin', NULL, NULL, '99999999-0000-0000-0000-000000002903');
SELECT test.ok(NOT global.set_tenant_publishing_suspension('a0000000-0000-0000-0000-000000000000', false, 'Review completed'), 'THYRON lifts it');
RESET ROLE;

-- ================================================================ 6. data subject requests
SELECT set_config('app.actor_id', '11111111-0000-0000-0000-000000002902', true), set_config('app.tenant_id', 'a0000000-0000-0000-0000-000000000000', true);
INSERT INTO compliance.compliance_cases (id, tenant_id, case_type, subject_ref, description, owner_id)
VALUES ('a0000000-0000-0000-0000-0000002900c1', 'a0000000-0000-0000-0000-000000000000', 'dsr', 'SUBJ-29', 'Erasure request', '11111111-0000-0000-0000-000000002902'),
       ('a0000000-0000-0000-0000-0000002900c2', 'a0000000-0000-0000-0000-000000000000', 'dsr', 'SUBJ-29', 'Access request', '11111111-0000-0000-0000-000000002902'),
       ('a0000000-0000-0000-0000-0000002900c3', 'a0000000-0000-0000-0000-000000000000', 'dsr', 'SUBJ-29', 'Unverified access request', '11111111-0000-0000-0000-000000002902');
SET LOCAL session_replication_role = replica;
INSERT INTO compliance.data_subject_requests (id, tenant_id, compliance_case_id, request_type, received_at, due_at, identity_verified, verified_at, status) VALUES
  ('a0000000-0000-0000-0000-0000002900d1', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-0000002900c1', 'erasure', now(), now() + interval '30 days', true, now(), 'in_progress'),
  ('a0000000-0000-0000-0000-0000002900d2', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-0000002900c2', 'access',  now(), now() + interval '30 days', true, now(), 'in_progress'),
  ('a0000000-0000-0000-0000-0000002900d3', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-0000002900c3', 'access',  now(), now() + interval '30 days', false, NULL, 'received');
SET LOCAL session_replication_role = origin;
INSERT INTO content.assets (id, tenant_id, workspace_id, content_type, responsible_organisation_id, created_by)
VALUES ('a0000000-0000-0000-0000-0000002900a1', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'faq',
        'a0000000-0000-0000-0000-0000000000a1', '11111111-0000-0000-0000-000000002905');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000001');
SELECT test.fails($$SELECT * FROM compliance.locate_subject('a0000000-0000-0000-0000-0000002900d2', 'subject29@a.test', NULL, NULL)$$, '42501',
  'only a compliance officer searches for a subject');
RESET ROLE;
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000002902', 'tenant');
SELECT test.fails($$SELECT * FROM compliance.locate_subject('a0000000-0000-0000-0000-0000002900d3', 'subject29@a.test', NULL, NULL)$$, '23514',
  'not before the subject''s identity is verified [compliance.identity_unverified]');
SELECT test.ok((SELECT records FROM compliance.locate_subject('a0000000-0000-0000-0000-0000002900d2', 'SUBJECT29@a.test', NULL, NULL)
                 WHERE table_name = 'content.assets') = 1, 'the subject is located across data classes (here, content they created)');
SELECT test.ok((SELECT records FROM compliance.locate_subject('a0000000-0000-0000-0000-0000002900d2', 'subject29@a.test', NULL, NULL)
                 WHERE table_name = 'identity.memberships') = 1, 'and their memberships');
SELECT test.ok(NOT EXISTS (SELECT 1 FROM compliance.locate_subject('a0000000-0000-0000-0000-0000002900d2', 'reviewer@b.test', NULL, NULL)),
  'a person of another customer is not found');
SELECT test.ok((SELECT count(*) FROM compliance.subject_records('a0000000-0000-0000-0000-0000002900d2', 'subject29@a.test', NULL)
                 WHERE table_name = 'identity.users' AND record ->> 'email' = 'subject29@a.test') = 1, 'an access request exports their records');
SELECT test.fails($$SELECT * FROM compliance.subject_records('a0000000-0000-0000-0000-0000002900d1', 'subject29@a.test', NULL)$$, '23514',
  'export is for access and portability requests');
SELECT test.fails($$SELECT compliance.erase_subject('a0000000-0000-0000-0000-0000002900d2', '11111111-0000-0000-0000-000000002905')$$, '23514',
  'erasure is for erasure requests');
SELECT test.ok((SELECT (compliance.erase_subject('a0000000-0000-0000-0000-0000002900d1', '11111111-0000-0000-0000-000000002905') ->> 'identity_anonymised')::boolean),
  'the erasure job removes the subject''s identity');
SELECT test.fails($$SELECT compliance.erase_subject('a0000000-0000-0000-0000-0000002900d1', '11111111-0000-0000-0000-000000002901')$$, '23514',
  'never the last tenant owner [organisation.last_owner]');
SELECT test.ok((SELECT count(*) FROM compliance.dsr_actions WHERE request_id = 'a0000000-0000-0000-0000-0000002900d1' AND action = 'erased') = 1,
  'the erasure is recorded on the request');
SELECT test.fails($$DELETE FROM compliance.dsr_actions$$, '42501', 'and the record is kept');
RESET ROLE;
SELECT test.ok((SELECT email = 'erased-11111111-0000-0000-0000-000000002905@erased.invalid' AND display_name IS NULL AND status = 'deactivated'
                  FROM identity.users WHERE id = '11111111-0000-0000-0000-000000002905'), 'their name and address are gone');
SELECT test.ok((SELECT bool_and(status = 'revoked') FROM identity.memberships WHERE user_id = '11111111-0000-0000-0000-000000002905'), 'their memberships revoked');
SELECT test.ok((SELECT created_by = '11111111-0000-0000-0000-000000002905' FROM content.assets WHERE id = 'a0000000-0000-0000-0000-0000002900a1'),
  'accountability records keep the pseudonymous id');

-- ================================================================ 7. retention for every data class
INSERT INTO compliance.legal_holds (id, tenant_id, scope, reason, placed_by)
VALUES ('a0000000-0000-0000-0000-0000002900b1', 'a0000000-0000-0000-0000-000000000000', '{"workspace_id": "a0000000-0000-0000-0000-00000000a002"}',
        'Litigation hold on the intelligence workspace', '11111111-0000-0000-0000-000000002902');
SET LOCAL session_replication_role = replica;
INSERT INTO ai.tasks (id, tenant_id, workspace_id, task_type, agent_code, status, requested_by, input, output, created_at, finished_at)
SELECT 'a0000000-0000-0000-0000-0000002900e1', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'draft', code, 'completed',
       '11111111-0000-0000-0000-000000000001', '{"prompt": "old"}', '{"text": "old"}', now() - interval '100 days', now() - interval '100 days'
  FROM global.ai_agents LIMIT 1;
INSERT INTO ai.tasks (id, tenant_id, workspace_id, task_type, agent_code, status, requested_by, input, output, created_at, finished_at)
SELECT 'a0000000-0000-0000-0000-0000002900e2', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'draft', code, 'completed',
       '11111111-0000-0000-0000-000000000003', '{"prompt": "held"}', '{"text": "held"}', now() - interval '100 days', now() - interval '100 days'
  FROM global.ai_agents LIMIT 1;
INSERT INTO ai.execution_logs (tenant_id, workspace_id, task_id, step, outcome, detail, created_at) VALUES
  ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'a0000000-0000-0000-0000-0000002900e1', 'draft', 'ok', '{"prompt": "old"}', now() - interval '100 days'),
  ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-0000002900e2', 'draft', 'ok', '{"prompt": "held"}', now() - interval '100 days'),
  ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'a0000000-0000-0000-0000-0000002900e1', 'review', 'ok', '{"prompt": "recent"}', now() - interval '10 days');
SET LOCAL session_replication_role = origin;
SELECT test.as_actor('thyron_worker', 'a0000000-0000-0000-0000-000000000000', NULL, NULL, 'tenant');
SELECT test.fails($$SELECT compliance.run_retention(100)$$, '42501', 'retention does not run in a tenant''s context');
RESET ROLE;
SELECT test.as_actor('thyron_worker', NULL, NULL, NULL);
CREATE TEMP TABLE rr AS SELECT compliance.run_retention(1000) AS out;
RESET ROLE;
SELECT test.ok((SELECT count(DISTINCT data_class) FROM compliance.retention_runs WHERE tenant_id = 'a0000000-0000-0000-0000-000000000000') = 14,
  'every data class of 22 §4 is considered for every customer');
SELECT test.ok((SELECT external_identity_id = 'erased:11111111-0000-0000-0000-000000002904' FROM identity.users WHERE id = '11111111-0000-0000-0000-000000002904'),
  'a person whose membership ended past the period is anonymised');
SELECT test.ok((SELECT display_name = 'Owner 29' FROM identity.users WHERE id = '11111111-0000-0000-0000-000000002901'), 'members are not');
SELECT test.ok((SELECT detail = '{}' FROM ai.execution_logs WHERE task_id = 'a0000000-0000-0000-0000-0000002900e1' AND step = 'draft'),
  'AI execution logs past 90 days keep usage metadata only');
SELECT test.ok((SELECT input = '{}' AND output IS NULL FROM ai.tasks WHERE id = 'a0000000-0000-0000-0000-0000002900e1'), 'and the task''s prompt and output go');
SELECT test.ok((SELECT detail = '{"prompt": "recent"}' FROM ai.execution_logs WHERE task_id = 'a0000000-0000-0000-0000-0000002900e1' AND step = 'review'),
  'recent logs are kept');
SELECT test.ok((SELECT detail = '{"prompt": "held"}' FROM ai.execution_logs WHERE task_id = 'a0000000-0000-0000-0000-0000002900e2'),
  'nothing under a legal hold is touched');
SELECT test.ok((SELECT held = 1 FROM compliance.retention_runs WHERE tenant_id = 'a0000000-0000-0000-0000-000000000000' AND data_class = 'ai_execution_logs'),
  'and what was held is counted');
SELECT test.ok((SELECT action = 'delegated' FROM compliance.retention_runs WHERE tenant_id = 'a0000000-0000-0000-0000-000000000000' AND data_class = 'observations'),
  'observations stay with the intelligence maintenance round');
SELECT test.ok((SELECT action = 'review' FROM compliance.retention_runs WHERE tenant_id = 'a0000000-0000-0000-0000-000000000000' AND data_class = 'intelligence_cases'),
  'cases are deleted only after review (22 §4)');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000002902', 'tenant');
SELECT test.ok((SELECT count(*) FROM compliance.retention_runs) >= 14, 'the compliance officer sees the record of each run');
SELECT test.fails($$DELETE FROM compliance.retention_runs$$, '42501', 'which is kept');
RESET ROLE;
SELECT test.as_actor('thyron_app', 'b0000000-0000-0000-0000-000000000000', NULL, '22222222-0000-0000-0000-000000000001', 'tenant');
SELECT test.ok((SELECT count(*) FROM compliance.retention_runs WHERE tenant_id = 'a0000000-0000-0000-0000-000000000000') = 0, 'another customer sees none of it');
RESET ROLE;
ROLLBACK;
