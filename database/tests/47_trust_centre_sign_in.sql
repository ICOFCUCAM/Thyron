-- Acceptance (migration 0057; M22 workstream A, D-45; review items 201 and
-- 203): the customer security centre's sign-in history, devices and
-- sessions; revocation by the person or by who oversees them; risk-based
-- sign-in off by default per national environment, and when switched on a
-- new device or an unusual country needs a step-up and notifies the person.
-- Every new table: own rows, oversight, cross-tenant denial, no direct writes.
BEGIN;
INSERT INTO identity.users (id, external_identity_id, email, display_name) VALUES
  ('11111111-0000-0000-0000-000000004701', 'idp|own47', 'own47@a.test', 'Owner 47'),
  ('11111111-0000-0000-0000-000000004702', 'idp|adm47', 'adm47@a.test', 'Admin 47'),
  ('11111111-0000-0000-0000-000000004703', 'idp|an47',  'an47@a.test',  'Analyst 47'),
  ('11111111-0000-0000-0000-000000004704', 'idp|oth47', 'oth47@a.test', 'Other workspace 47'),
  ('22222222-0000-0000-0000-000000004701', 'idp|ownb47', 'ownb47@b.test', 'Owner B 47');
INSERT INTO identity.memberships (tenant_id, user_id, workspace_id, role_code) VALUES
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000004701', NULL, 'tenant_owner'),
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000004702', 'a0000000-0000-0000-0000-00000000a002', 'client_admin'),
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000004703', 'a0000000-0000-0000-0000-00000000a002', 'analyst'),
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000004704', 'a0000000-0000-0000-0000-00000000a001', 'analyst'),
  ('b0000000-0000-0000-0000-000000000000', '22222222-0000-0000-0000-000000004701', NULL, 'tenant_owner');
CREATE TEMP TABLE h47 (k text PRIMARY KEY, v text);
GRANT ALL ON h47 TO PUBLIC;
INSERT INTO h47 VALUES ('s1', encode(sha256('session-1'), 'hex')), ('s2', encode(sha256('session-2'), 'hex')), ('s3', encode(sha256('session-3'), 'hex')),
  ('s4', encode(sha256('session-4'), 'hex')), ('s5', encode(sha256('session-5'), 'hex')), ('d1', encode(sha256('laptop'), 'hex')),
  ('d2', encode(sha256('phone'), 'hex')), ('d3', encode(sha256('tablet'), 'hex'));

-- ================================================================ 1. history, off by default
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-000000004703');
SELECT test.fails($$INSERT INTO identity.sign_in_events (tenant_id, user_id, session_sha256, device_id, multi_factor)
  VALUES ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000004703', repeat('a', 64), gen_random_uuid(), true)$$,
  '42501', 'nobody writes a sign-in directly');
SELECT test.fails($$SELECT * FROM identity.record_sign_in('not-a-hash', NULL, repeat('b', 64), 'Firefox on Linux', NULL, '{pwd,otp}', true, now(), true)$$,
  '23514', 'the session is recorded as its hash only');
SELECT test.ok((SELECT created AND cardinality(risk) = 0 AND NOT step_up_required
                  FROM identity.record_sign_in((SELECT v FROM h47 WHERE k = 's1'), 'kc-session-1', (SELECT v FROM h47 WHERE k = 'd1'), 'Firefox on Linux', 'ZZ',
                                               '{pwd,otp}', true, now(), true)), 'a first sign-in is recorded as the baseline');
SELECT test.ok((SELECT NOT created FROM identity.record_sign_in((SELECT v FROM h47 WHERE k = 's1'), 'kc-session-1', (SELECT v FROM h47 WHERE k = 'd1'),
                                                               'Firefox on Linux', NULL, '{pwd,otp}', true, now(), true)), 'the same session is recorded once');
SELECT test.ok((SELECT country IS NULL FROM identity.sign_in_events), 'an unknown-country marker counts as no country');
SELECT test.ok((SELECT created AND cardinality(risk) = 0 AND NOT step_up_required
                  FROM identity.record_sign_in((SELECT v FROM h47 WHERE k = 's2'), 'kc-session-2', (SELECT v FROM h47 WHERE k = 'd2'), 'Safari on iOS', 'FR',
                                               '{pwd}', false, now(), false)),
  'risk-based sign-in is off by default: a new device needs no step-up');
SELECT test.ok((SELECT count(*) FROM notifications.notifications WHERE kind = 'security.sign_in_risk') = 0, 'and no notice is sent');
SELECT test.ok((SELECT count(*) FROM identity.known_devices WHERE trusted_at IS NOT NULL) = 2, 'both devices are now known');
RESET ROLE;

-- ================================================================ 2. switched on for the national environment
UPDATE national.environments SET configuration = configuration || '{"feature_switches": {"risk_based_sign_in": true}}' WHERE id = 'e0000000-0000-0000-0000-000000000001';
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-000000004703');
SELECT set_config('test.ev3', event_id::text, true) FROM identity.record_sign_in((SELECT v FROM h47 WHERE k = 's3'), 'kc-session-3', (SELECT v FROM h47 WHERE k = 'd3'),
  'Chrome on Android', 'DE', '{pwd}', false, now(), false);
SELECT test.ok((SELECT risk = '{new_device,unusual_country}' AND step_up_required AND step_up_satisfied_at IS NULL FROM identity.sign_in_events
                 WHERE id = current_setting('test.ev3')::uuid), 'a new device from a country not seen before needs a step-up');
SELECT test.ok((SELECT count(*) = 1 FROM notifications.notifications WHERE kind = 'security.sign_in_risk' AND user_id = '11111111-0000-0000-0000-000000004703'
                   AND subject_id = current_setting('test.ev3')::uuid AND params ->> 'country' = 'DE'), 'the person is notified');
SELECT test.ok((SELECT trusted_at IS NULL FROM identity.known_devices WHERE device_sha256 = (SELECT v FROM h47 WHERE k = 'd3')),
  'the device is not trusted before the step-up');
SELECT test.ok((SELECT step_up_satisfied FROM identity.record_sign_in((SELECT v FROM h47 WHERE k = 's3'), 'kc-session-3', (SELECT v FROM h47 WHERE k = 'd3'),
  'Chrome on Android', 'DE', '{pwd,otp}', true, now(), true)), 'a fresh multi-factor sign-in satisfies it');
SELECT test.ok((SELECT trusted_at IS NOT NULL FROM identity.known_devices WHERE device_sha256 = (SELECT v FROM h47 WHERE k = 'd3')),
  'and the device becomes trusted');
SELECT test.ok((SELECT cardinality(risk) = 0 FROM identity.record_sign_in((SELECT v FROM h47 WHERE k = 's4'), 'kc-session-4', (SELECT v FROM h47 WHERE k = 'd1'),
  'Firefox on Linux', 'FR', '{pwd,otp}', true, now(), false)), 'a known device from a known country needs nothing');
SELECT test.ok((SELECT risk = '{unusual_country}' FROM identity.record_sign_in((SELECT v FROM h47 WHERE k = 's5'), NULL, (SELECT v FROM h47 WHERE k = 'd1'),
  'Firefox on Linux', 'BR', '{pwd,otp}', true, now(), true)), 'a known device from an unusual country is flagged');
SELECT test.ok((SELECT step_up_satisfied_at IS NOT NULL FROM identity.sign_in_events WHERE session_sha256 = (SELECT v FROM h47 WHERE k = 's5')),
  'and a sign-in that is already fresh and multi-factor satisfies it at once');
RESET ROLE;

-- ================================================================ 3. who sees and revokes what
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000004704');
SELECT test.ok((SELECT count(*) FROM identity.sign_in_events) = 0 AND (SELECT count(*) FROM identity.known_devices) = 0,
  'another member sees none of a colleague''s sign-ins');
SELECT test.fails($$SELECT * FROM identity.revoke_sign_in(current_setting('test.ev3')::uuid, 'Not mine to revoke')$$, 'P0002', 'nor revokes them');
SELECT test.ok(identity.overseen_subject('11111111-0000-0000-0000-000000004703') IS NULL, 'nor may list their sessions at the identity provider');
RESET ROLE;
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-000000004702');
SELECT test.ok((SELECT count(*) FROM identity.sign_in_events WHERE user_id = '11111111-0000-0000-0000-000000004703') = 5,
  'a client admin sees the sign-ins of the people of the workspace they administer');
SELECT test.ok(identity.overseen_subject('11111111-0000-0000-0000-000000004703') = 'idp|an47', 'and may list their sessions');
SELECT test.ok(identity.overseen_subject('11111111-0000-0000-0000-000000004701') IS NULL, 'but never a tenant owner''s');
SELECT test.fails($$SELECT * FROM identity.revoke_sign_in(current_setting('test.ev3')::uuid, 'x')$$, '23514', 'a revocation gives its reason');
SELECT test.ok((SELECT broker_session_id = 'kc-session-3' AND subject = 'idp|an47' AND NOT already_revoked
                  FROM identity.revoke_sign_in(current_setting('test.ev3')::uuid, 'Lost phone reported to the helpdesk')),
  'the admin revokes it and learns which identity-provider session to end');
RESET ROLE;
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-000000004703');
SELECT test.ok((SELECT revoked FROM identity.record_sign_in((SELECT v FROM h47 WHERE k = 's3'), 'kc-session-3', (SELECT v FROM h47 WHERE k = 'd3'),
  'Chrome on Android', 'DE', '{pwd,otp}', true, now(), true)), 'the revoked session is refused from then on');
SELECT test.ok((SELECT sessions = 3 AND broker_session_ids @> '{kc-session-1,kc-session-4}' AND cardinality(broker_session_ids) = 2 FROM identity.revoke_device(
  (SELECT id FROM identity.known_devices WHERE device_sha256 = (SELECT v FROM h47 WHERE k = 'd1')), 'I no longer use this laptop')),
  'the person revokes their own device, and its open sessions with it');
SELECT test.ok((SELECT 'new_device' = ANY (risk) FROM identity.record_sign_in(encode(sha256('session-6'), 'hex'), NULL, (SELECT v FROM h47 WHERE k = 'd1'),
  'Firefox on Linux', 'FR', '{pwd}', false, now(), false)), 'a revoked device signing in again is a new device');
RESET ROLE;
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000004701', 'tenant');
SELECT test.ok((SELECT count(DISTINCT user_id) FROM identity.sign_in_events) = 1 AND (SELECT count(*) FROM identity.sign_in_events) = 6,
  'the tenant owner sees the tenant''s sign-ins');
RESET ROLE;
SELECT test.as_actor('thyron_app', 'b0000000-0000-0000-0000-000000000000', NULL, '22222222-0000-0000-0000-000000004701', 'tenant');
SELECT test.ok((SELECT count(*) FROM identity.sign_in_events) = 0 AND (SELECT count(*) FROM identity.known_devices) = 0,
  'another customer''s owner sees nothing');
SELECT test.fails($$SELECT * FROM identity.revoke_sign_in(current_setting('test.ev3')::uuid, 'Across tenants')$$, 'P0002', 'nor revokes across tenants');
SELECT test.ok(identity.overseen_subject('11111111-0000-0000-0000-000000004703') IS NULL, 'nor reaches another tenant''s people');
RESET ROLE;
SET LOCAL ROLE thyron_worker;
SELECT test.fails($$SELECT count(*) FROM identity.sign_in_events$$, '42501', 'the worker has no access to sign-ins');
RESET ROLE;
ROLLBACK;
