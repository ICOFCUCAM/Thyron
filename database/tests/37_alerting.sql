-- Milestone M21 workstream A (migration 0044): alerting. Grouping and
-- deduplication, snooze, on-call schedules and escalation policies (paging
-- the person on call through the notifications service), saved searches that
-- raise alerts, and the 30-day dry run of a detection rule. Every new table:
-- cross-tenant and cross-workspace denial.
BEGIN;
INSERT INTO identity.users (id, external_identity_id, email, display_name) VALUES
  ('11111111-0000-0000-0000-0000000037b1', 'idp|al-analyst', 'al-an@a.test', 'Analyst A (Intelligence)'),
  ('11111111-0000-0000-0000-0000000037b2', 'idp|al-ic',      'al-ic@a.test', 'Incident coordinator A'),
  ('11111111-0000-0000-0000-0000000037b4', 'idp|al-comms',   'al-cm@a.test', 'Analyst A (Communications)');
INSERT INTO identity.memberships (tenant_id, user_id, workspace_id, role_code) VALUES
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-0000000037b1', 'a0000000-0000-0000-0000-00000000a002', 'analyst'),
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-0000000037b2', 'a0000000-0000-0000-0000-00000000a002', 'incident_coordinator'),
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-0000000037b4', 'a0000000-0000-0000-0000-00000000a001', 'analyst');
INSERT INTO commercial.module_entitlements (tenant_id, licence_id, module_code)
SELECT 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-0000000e0001', m FROM unnest(ARRAY['psi']) AS m;
INSERT INTO intelligence.sources (id, tenant_id, workspace_id, source_type, name, access_terms, reliability) VALUES
  ('a0000000-0000-0000-0000-0000003700b9', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'news_media',
   'Testland Courier', 'Licensed feed, internal use', 'B');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-000000000003');
INSERT INTO intelligence.collection_tasks (id, tenant_id, workspace_id, module_code, purpose, query_definition, ends_at, created_by)
VALUES ('a0000000-0000-0000-0000-0000003700d9', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'psi',
        'Water supply narratives', '{"topics": ["water"]}', now() + interval '7 days', '11111111-0000-0000-0000-000000000003');
UPDATE intelligence.collection_tasks SET status = 'active' WHERE id = 'a0000000-0000-0000-0000-0000003700d9';
RESET ROLE;
SELECT test.as_actor('thyron_worker', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', NULL);
CREATE TEMP TABLE al (n int, id uuid) ON COMMIT DROP;
GRANT ALL ON al TO PUBLIC;
INSERT INTO al SELECT g, (SELECT observation_id FROM intelligence.record_observation('a0000000-0000-0000-0000-0000003700d9',
  'a0000000-0000-0000-0000-0000003700b9', now() - make_interval(mins => g), 'en', 'obj://al/' || g, repeat(to_hex(g + 40), 32),
  CASE WHEN g = 4 THEN 'A named resident and the reservoir' ELSE 'Reservoir contamination rumour number ' || g END, 2::smallint, g = 4))
  FROM generate_series(1, 4) g;
RESET ROLE;

-- ---------------------------------------------------------------- grouping and deduplication
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-0000000037b1');
SELECT test.fails($$SELECT intelligence.raise_enrichment_alert((SELECT id FROM al WHERE n = 1), 'WCH-01', 'medium', 'x', 'k')$$,
  '42501', 'the application does not raise enrichment alerts');
RESET ROLE;
SELECT test.as_actor('thyron_worker', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', NULL);
SELECT test.fails($$SELECT intelligence.raise_enrichment_alert((SELECT id FROM al WHERE n = 1), 'TDR-01', 'medium', 'x', 'k')$$,
  '23514', 'the enrichment worker raises watchlist and saved-search alerts only');
SELECT test.ok(intelligence.raise_enrichment_alert((SELECT id FROM al WHERE n = 1), 'WCH-01', 'medium', 'Watchlist: Water supply', 'watchlist:w1:e1') IS NOT NULL,
  'a watchlist match raises an alert');
SELECT test.ok(intelligence.raise_enrichment_alert((SELECT id FROM al WHERE n = 2), 'WCH-01', 'medium', 'Watchlist: Water supply', 'watchlist:w1:e1') IS NULL,
  'the same match while that alert is open is not raised again');
SELECT test.ok(intelligence.raise_enrichment_alert((SELECT id FROM al WHERE n = 2), 'WCH-01', 'medium', 'Watchlist: Water supply', 'watchlist:w1:e2') IS NOT NULL,
  'another entry''s match is');
SELECT test.ok((SELECT alert_count = 1 AND suppressed_count = 1 FROM intelligence.alert_groups WHERE group_key = 'WCH-01|watchlist:w1:e1'),
  'the group counts the suppressed duplicate');
SELECT test.ok((SELECT count(*) = 2 AND bool_and(group_id IS NOT NULL) FROM intelligence.alerts WHERE rule_code = 'WCH-01'), 'each alert names its group');
SELECT test.ok((SELECT count(*) = 2 FROM (SELECT intelligence.raise_alert('a0000000-0000-0000-0000-0000003700d9', 'low', 'Plain rule alert', NULL, 'rule', NULL)
                  FROM generate_series(1, 2)) x WHERE raise_alert IS NOT NULL), 'alerts without a subject are grouped, never suppressed');
RESET ROLE;
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-0000000037b1');
SELECT test.fails($$UPDATE intelligence.alerts SET dedup_key = 'other' WHERE rule_code = 'WCH-01'$$, '42501', 'the grouping cannot be changed (no privilege)');
SELECT test.succeeds($$UPDATE intelligence.alerts SET status = 'closed', note = 'Handled' WHERE dedup_key = 'watchlist:w1:e1'$$, 'the analyst closes the alert');
RESET ROLE;
SELECT test.as_actor('thyron_worker', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', NULL);
SELECT test.ok(intelligence.raise_enrichment_alert((SELECT id FROM al WHERE n = 3), 'WCH-01', 'medium', 'Watchlist: Water supply', 'watchlist:w1:e1') IS NOT NULL,
  'once it is closed, the next match raises a new alert');
SELECT test.ok((SELECT alert_count = 2 AND suppressed_count = 1 FROM intelligence.alert_groups WHERE group_key = 'WCH-01|watchlist:w1:e1'), 'in the same group');
RESET ROLE;

-- ---------------------------------------------------------------- snooze
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-000000000004');
SELECT test.fails($$UPDATE intelligence.alerts SET snoozed_until = now() + interval '1 hour', snooze_reason = 'Waiting for the desk'
  WHERE dedup_key = 'watchlist:w1:e2'$$, '42501', 'an evidence custodian does not snooze alerts');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-0000000037b1');
SELECT test.fails($$UPDATE intelligence.alerts SET snoozed_until = now() + interval '1 hour' WHERE dedup_key = 'watchlist:w1:e2'$$,
  '23514', 'a snooze needs a reason');
SELECT test.fails($$UPDATE intelligence.alerts SET snoozed_until = now() + interval '31 days', snooze_reason = 'Much later' WHERE dedup_key = 'watchlist:w1:e2'$$,
  '23514', 'at most 30 days ahead');
SELECT test.fails($$UPDATE intelligence.alerts SET snoozed_until = now() + interval '1 hour', snooze_reason = 'Closed one' WHERE status = 'closed'$$,
  '23514', 'a closed alert is not snoozed');
SELECT test.succeeds($$UPDATE intelligence.alerts SET snoozed_until = now() + interval '2 hours', snooze_reason = 'Waiting for the desk'
  WHERE dedup_key = 'watchlist:w1:e2'$$, 'an analyst snoozes an open alert with a reason');
SELECT test.ok((SELECT snoozed_by = '11111111-0000-0000-0000-0000000037b1' AND status = 'open' FROM intelligence.alerts WHERE dedup_key = 'watchlist:w1:e2'),
  'recorded as the analyst; the alert stays open');
SELECT test.succeeds($$UPDATE intelligence.alerts SET snoozed_until = NULL WHERE dedup_key = 'watchlist:w1:e2'$$, 'and wakes it');
SELECT test.ok((SELECT snoozed_by IS NULL AND snooze_reason IS NULL FROM intelligence.alerts WHERE dedup_key = 'watchlist:w1:e2'), 'clearing the snooze');

-- ---------------------------------------------------------------- on call and escalation
SELECT test.fails($$INSERT INTO intelligence.on_call_schedules (tenant_id, workspace_id, name, time_zone)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'Monitoring desk', 'Etc/UTC')$$,
  '42501', 'an analyst does not plan on-call duty');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-0000000037b2');
SELECT test.fails($$INSERT INTO intelligence.on_call_schedules (tenant_id, workspace_id, name, time_zone)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'Monitoring desk', 'Mars/Olympus')$$,
  '23514', 'a schedule names a known time zone');
SELECT test.fails($$INSERT INTO intelligence.on_call_schedules (tenant_id, workspace_id, name)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'Monitoring desk')$$,
  '23502', 'and never goes without one');
CREATE TEMP TABLE sch (id uuid) ON COMMIT DROP;
GRANT ALL ON sch TO PUBLIC;
WITH s AS (INSERT INTO intelligence.on_call_schedules (tenant_id, workspace_id, name, time_zone)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'Monitoring desk', 'Etc/UTC') RETURNING id)
INSERT INTO sch SELECT id FROM s;
SELECT test.ok((SELECT created_by = '11111111-0000-0000-0000-0000000037b2' FROM intelligence.on_call_schedules), 'an incident coordinator plans a schedule');
SELECT test.fails($$INSERT INTO intelligence.on_call_shifts (tenant_id, workspace_id, schedule_id, user_id, starts_at, ends_at)
  SELECT 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', id, '11111111-0000-0000-0000-000000000004', now() - interval '1 hour',
         now() + interval '8 hours' FROM sch$$, '23514', 'the person on call holds a monitoring role');
SELECT test.fails($$INSERT INTO intelligence.on_call_shifts (tenant_id, workspace_id, schedule_id, user_id, starts_at, ends_at)
  SELECT 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', id, '11111111-0000-0000-0000-0000000037b4', now() - interval '1 hour',
         now() + interval '8 hours' FROM sch$$, '23514', 'in this workspace');
SELECT test.succeeds($$INSERT INTO intelligence.on_call_shifts (tenant_id, workspace_id, schedule_id, user_id, starts_at, ends_at)
  SELECT 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', id, '11111111-0000-0000-0000-0000000037b1', now() - interval '1 hour',
         now() + interval '8 hours' FROM sch$$, 'the analyst is on call now');
SELECT test.ok((SELECT intelligence.on_call_now(id) = '11111111-0000-0000-0000-0000000037b1' FROM sch), 'who is on call');
SELECT test.fails($$INSERT INTO intelligence.escalation_policies (tenant_id, workspace_id, name, min_severity, steps)
  SELECT 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'Desk policy', 'medium',
         jsonb_build_array(jsonb_build_object('after_minutes', 30, 'schedule_id', id), jsonb_build_object('after_minutes', 5, 'schedule_id', id)) FROM sch$$,
  '23514', 'each step waits longer than the one before');
SELECT test.fails($$INSERT INTO intelligence.escalation_policies (tenant_id, workspace_id, name, min_severity, steps)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'Desk policy', 'medium',
          jsonb_build_array(jsonb_build_object('after_minutes', 5, 'schedule_id', gen_random_uuid())))$$,
  '23514', 'a step pages a schedule of the workspace');
SELECT test.succeeds($$INSERT INTO intelligence.escalation_policies (tenant_id, workspace_id, name, min_severity, steps)
  SELECT 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'Desk policy', 'medium',
         jsonb_build_array(jsonb_build_object('after_minutes', 5, 'schedule_id', id), jsonb_build_object('after_minutes', 30, 'schedule_id', id)) FROM sch$$,
  'an escalation policy of two steps');
SELECT test.fails($$INSERT INTO intelligence.escalation_policies (tenant_id, workspace_id, name, min_severity, steps)
  SELECT 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'Second policy', 'low',
         jsonb_build_array(jsonb_build_object('after_minutes', 5, 'schedule_id', id)) FROM sch$$, '23505', 'one active policy per workspace');
SELECT test.fails($$UPDATE intelligence.escalation_policies SET status = 'retired', min_severity = 'low'$$, '42501', 'a policy is never edited (no privilege)');
SELECT test.fails($$SELECT * FROM intelligence.run_escalations()$$, '42501', 'the application does not run the escalation round');
RESET ROLE;
-- Alerts raised 10 minutes ago: high (due for step 1), low (below the policy), high snoozed.
SET session_replication_role = replica;
INSERT INTO intelligence.alerts (id, tenant_id, workspace_id, module_code, severity, title, generated_by, rule_code, collection_task_id, created_at, snoozed_until)
VALUES ('a0000000-0000-0000-0000-0000003700e1', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'psi', 'high', 'Due',
        'rule', 'TDR-07', 'a0000000-0000-0000-0000-0000003700d9', now() - interval '10 minutes', NULL),
       ('a0000000-0000-0000-0000-0000003700e2', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'psi', 'low', 'Low',
        'rule', 'TDR-07', 'a0000000-0000-0000-0000-0000003700d9', now() - interval '10 minutes', NULL),
       ('a0000000-0000-0000-0000-0000003700e3', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'psi', 'critical', 'Snoozed',
        'rule', 'TDR-07', 'a0000000-0000-0000-0000-0000003700d9', now() - interval '10 minutes', now() + interval '1 hour');
SET session_replication_role = DEFAULT;
SELECT test.as_actor('thyron_worker', NULL, NULL, NULL);
SELECT test.ok((SELECT array_agg(tenant_id) = '{a0000000-0000-0000-0000-000000000000}' FROM intelligence.escalation_tenants()),
  'the worker finds the tenants with a policy');
RESET ROLE;
SELECT test.as_actor('thyron_worker', 'a0000000-0000-0000-0000-000000000000', NULL, NULL, 'tenant');
SELECT test.ok((SELECT count(*) = 1 AND bool_and(alert_id = 'a0000000-0000-0000-0000-0000003700e1' AND step_no = 1
                                                 AND user_id = '11111111-0000-0000-0000-0000000037b1') FROM intelligence.run_escalations()),
  'the round pages the person on call for the due, unacknowledged, unsnoozed alert at or above the policy''s severity');
SELECT test.ok((SELECT count(*) = 0 FROM intelligence.run_escalations()), 'each step pages once');
SELECT test.fails($$UPDATE intelligence.alert_escalations SET user_id = NULL$$, '42501', 'pages are kept as they were');
RESET ROLE;
SELECT test.ok((SELECT count(*) = 1 FROM events.outbox WHERE event_type = 'intelligence.alert.escalation_due'
                  AND payload @> '{"alert_id": "a0000000-0000-0000-0000-0000003700e1", "step_no": 1, "on_call": true}'),
  'the page is announced for the notifications service');
CREATE TEMP TABLE page ON COMMIT DROP AS SELECT id FROM events.outbox WHERE event_type = 'intelligence.alert.escalation_due';
GRANT ALL ON page TO PUBLIC;
SELECT test.as_actor('thyron_worker', NULL, NULL, NULL);
SELECT test.ok((SELECT notifications.fan_out((SELECT id FROM page), true) = 1),
  'which notifies one person');
RESET ROLE;
SELECT test.ok((SELECT user_id = '11111111-0000-0000-0000-0000000037b1' AND kind = 'alert.on_call' AND severity = 'critical'
                       AND params = '{"alert_id": "a0000000-0000-0000-0000-0000003700e1", "step_no": 1, "severity": "high"}'
                  FROM notifications.notifications WHERE kind = 'alert.on_call'),
  'the person on call, with a critical notice that carries only identifiers');

-- ---------------------------------------------------------------- saved searches
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-000000000004');
SELECT test.fails($$INSERT INTO intelligence.saved_searches (tenant_id, workspace_id, name, query, language, kinds, alert_severity)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'Reservoir', 'reservoir', 'en', '{observation}', 'medium')$$,
  '42501', 'only analysts and case investigators make a saved search raise alerts');
SELECT test.succeeds($$INSERT INTO intelligence.saved_searches (tenant_id, workspace_id, name, query, language, kinds)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'My reservoir search', 'reservoir', 'en', '{observation,alert}')$$,
  'anyone keeps a saved search');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-0000000037b1');
SELECT test.fails($$INSERT INTO intelligence.saved_searches (tenant_id, workspace_id, name, query, language, kinds)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'Bad', 'x', 'english', '{observation}')$$,
  '23514', 'the language is a language tag');
SELECT test.fails($$INSERT INTO intelligence.saved_searches (tenant_id, workspace_id, name, query, kinds)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'Bad', 'x', '{people}')$$,
  '23514', 'the kinds are the searchable ones');
SELECT test.fails($$UPDATE intelligence.saved_searches SET name = 'Mine now'$$, '42501', 'a saved search is changed by the person who saved it');
SELECT test.succeeds($$INSERT INTO intelligence.saved_searches (tenant_id, workspace_id, name, query, language, kinds, alert_severity)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'Reservoir rumours', 'contaminated reservoir', 'en', '{observation}',
          'medium')$$, 'an analyst saves a search that raises alerts');
SELECT test.ok((SELECT owner_id = '11111111-0000-0000-0000-0000000037b1' AND status = 'active' FROM intelligence.saved_searches WHERE name = 'Reservoir rumours'),
  'owned by the analyst');
RESET ROLE;
SELECT test.as_actor('thyron_worker', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', NULL);
SELECT test.ok((SELECT count(*) = 1 AND bool_and(name = 'Reservoir rumours') FROM intelligence.matching_saved_searches((SELECT id FROM al WHERE n = 1))),
  'a new observation matches the alerting saved search, by stem');
SELECT test.ok((SELECT count(*) = 0 FROM intelligence.matching_saved_searches((SELECT id FROM al WHERE n = 4))),
  'an observation with personal data matches nothing (it is not indexed)');
RESET ROLE;

-- ---------------------------------------------------------------- the 30-day dry run
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-0000000037b1');
SELECT test.fails($$SELECT intelligence.dry_run_threat_rule('keywords', NULL, NULL, NULL, 1, 60)$$, '23514', 'the dry run needs a valid rule');
SELECT test.fails($$SELECT intelligence.dry_run_threat_rule('pattern', NULL, '([a-', NULL, 1, 60)$$, '23514', 'and a valid pattern');
SELECT test.ok((SELECT r ->> 'observations_scanned' = '3' AND r ->> 'observations_matched' = '3' AND r ->> 'alerts' = '1' AND r ->> 'distinct_values' = '1'
                  FROM intelligence.dry_run_threat_rule('keywords', '{Reservoir}', NULL, NULL, 2, 60) r),
  'a keyword rule over the last 30 days: three topic-level observations scanned and matched, one alert when two sightings fall within the hour');
SELECT test.ok((SELECT r ->> 'observations_matched' = '0' AND r ->> 'alerts' = '0' FROM intelligence.dry_run_threat_rule('pattern', NULL, 'ministry-[a-z]+\.example',
                  NULL, 1, 60) r), 'a pattern that matches nothing raises nothing');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-0000000037b4');
SELECT test.ok((SELECT r ->> 'observations_scanned' = '0' FROM intelligence.dry_run_threat_rule('keywords', '{Reservoir}', NULL, NULL, 1, 60) r),
  'another workspace''s dry run sees none of it');

-- ---------------------------------------------------------------- isolation
SELECT test.ok((SELECT count(*) FROM intelligence.alert_groups) + (SELECT count(*) FROM intelligence.on_call_schedules)
               + (SELECT count(*) FROM intelligence.on_call_shifts) + (SELECT count(*) FROM intelligence.escalation_policies)
               + (SELECT count(*) FROM intelligence.alert_escalations) + (SELECT count(*) FROM intelligence.saved_searches) = 0,
  'another workspace of the tenant sees no groups, schedules, shifts, policies, pages or saved searches');
SELECT test.fails($$INSERT INTO intelligence.saved_searches (tenant_id, workspace_id, name, query, kinds)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'Theirs', 'x', '{alert}')$$, '42501',
  'nor writes into it');
SELECT test.as_actor('thyron_app', 'b0000000-0000-0000-0000-000000000000', 'b0000000-0000-0000-0000-00000000b001', '22222222-0000-0000-0000-000000000001');
SELECT test.ok((SELECT count(*) FROM intelligence.alert_groups) + (SELECT count(*) FROM intelligence.on_call_schedules)
               + (SELECT count(*) FROM intelligence.on_call_shifts) + (SELECT count(*) FROM intelligence.escalation_policies)
               + (SELECT count(*) FROM intelligence.alert_escalations) + (SELECT count(*) FROM intelligence.saved_searches) = 0,
  'another tenant sees none of them');
RESET ROLE;
SELECT test.as_actor('thyron_worker', 'b0000000-0000-0000-0000-000000000000', NULL, NULL, 'tenant');
SELECT test.ok((SELECT count(*) = 0 FROM intelligence.run_escalations()), 'another tenant''s round pages nobody of tenant A');
RESET ROLE;
ROLLBACK;
