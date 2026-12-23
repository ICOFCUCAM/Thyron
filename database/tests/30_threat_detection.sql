-- Milestone M18 workstream F (migration 0037): minimum digital threat
-- detection (specification 19 §3). Rules as data (keywords, a pattern,
-- volume within a window, a credibility threshold), drafted and activated
-- by analysts or the workspace's administrators and never edited;
-- indicators unique per workspace and type, raised by the worker's round
-- and kept by analysts (false positives stay so); sightings append-only and
-- surviving retention; alerts escalated to an incident or a case once.
BEGIN;
INSERT INTO identity.users (id, external_identity_id, email, display_name) VALUES
  ('11111111-0000-0000-0000-0000000037a1', 'idp|td-analyst',   'td-an@a.test',  'Threat analyst A'),
  ('11111111-0000-0000-0000-0000000037a2', 'idp|td-admin',     'td-ad@a.test',  'Intelligence admin A'),
  ('11111111-0000-0000-0000-0000000037a3', 'idp|td-ic',        'td-ic@a.test',  'Incident coordinator A'),
  ('11111111-0000-0000-0000-0000000037a4', 'idp|td-comms',     'td-cm@a.test',  'Analyst A (Communications)');
INSERT INTO identity.memberships (tenant_id, user_id, workspace_id, role_code) VALUES
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-0000000037a1', 'a0000000-0000-0000-0000-00000000a002', 'analyst'),
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-0000000037a2', 'a0000000-0000-0000-0000-00000000a002', 'client_admin'),
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-0000000037a3', 'a0000000-0000-0000-0000-00000000a002', 'incident_coordinator'),
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-0000000037a4', 'a0000000-0000-0000-0000-00000000a001', 'analyst');
INSERT INTO commercial.module_entitlements (tenant_id, licence_id, module_code)
SELECT 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-0000000e0001', m FROM unnest(ARRAY['psi']) AS m;

-- A source and two topic-level tasks and one person-level task, active, in the Intelligence workspace.
INSERT INTO intelligence.sources (id, tenant_id, workspace_id, source_type, name, access_terms, reliability)
VALUES ('a0000000-0000-0000-0000-0000003700b1', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'news_media',
        'Testland News', 'Licensed feed, internal use', 'B');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-000000000003');
INSERT INTO intelligence.collection_tasks (id, tenant_id, workspace_id, module_code, purpose, query_definition, ends_at, created_by)
VALUES ('a0000000-0000-0000-0000-0000003700d1', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'psi',
        'Water supply rumours', '{"topics": ["water"]}', now() + interval '7 days', '11111111-0000-0000-0000-000000000003');
UPDATE intelligence.collection_tasks SET status = 'active' WHERE id = 'a0000000-0000-0000-0000-0000003700d1';
RESET ROLE;

-- ---------------------------------------------------------------- rules need the module
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-0000000037a1');
SELECT test.fails($$INSERT INTO intelligence.threat_rules (tenant_id, workspace_id, rule_code, name, indicator_type, match_kind, keywords, confidence, severity)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'TDR-01', 'Poisoned water narrative',
          'disinformation_narrative', 'keywords', '{poisoned water}', 60, 'high')$$,
  '42501', 'no rule without the threat_detection module');
RESET ROLE;
INSERT INTO commercial.module_entitlements (tenant_id, licence_id, module_code)
VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-0000000e0001', 'threat_detection');

-- ---------------------------------------------------------------- rules
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-000000000004');
SELECT test.fails($$INSERT INTO intelligence.threat_rules (tenant_id, workspace_id, rule_code, name, indicator_type, match_kind, keywords, confidence, severity)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'TDR-01', 'Poisoned water narrative',
          'disinformation_narrative', 'keywords', '{poisoned water}', 60, 'high')$$,
  '42501', 'an evidence custodian does not write detection rules');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-0000000037a1');
SELECT test.fails($$INSERT INTO intelligence.threat_rules (tenant_id, workspace_id, rule_code, name, indicator_type, match_kind, keywords, pattern, confidence, severity)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'TDR-01', 'Both', 'other', 'keywords', '{a}', 'a', 60, 'high')$$,
  '23514', 'a rule matches keywords or a pattern, not both');
SELECT test.fails($$INSERT INTO intelligence.threat_rules (tenant_id, workspace_id, rule_code, name, indicator_type, match_kind, pattern, confidence, severity)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'TDR-09', 'Broken', 'other', 'pattern', '([a-z', 60, 'high')$$,
  '23514', 'a pattern must be a valid regular expression');
SELECT test.fails($$INSERT INTO intelligence.threat_rules (tenant_id, workspace_id, rule_code, name, indicator_type, match_kind, keywords, confidence, severity)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'tdr-1', 'Bad code', 'other', 'keywords', '{a}', 60, 'high')$$,
  '23514', 'a rule code has the alert rule-code form');
SELECT test.fails($$INSERT INTO intelligence.threat_rules (tenant_id, workspace_id, rule_code, name, indicator_type, match_kind, keywords, confidence, severity,
    status, created_by)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'TDR-01', 'Poisoned water narrative', 'disinformation_narrative',
          'keywords', '{poisoned water}', 60, 'high', 'active', '11111111-0000-0000-0000-000000000003')$$,
  '42501', 'nobody writes a rule as active or in another person''s name');
SELECT test.succeeds($$INSERT INTO intelligence.threat_rules (tenant_id, workspace_id, rule_code, name, indicator_type, match_kind, keywords, min_sightings,
    window_minutes, confidence, severity)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'TDR-01',
          'Poisoned water narrative', 'disinformation_narrative', 'keywords', '{"Poisoned Water", " contaminated reservoir "}', 2, 60, 60, 'high')$$,
  'an analyst drafts a keyword rule with a volume threshold');
SELECT test.ok((SELECT status = 'draft' AND created_by = '11111111-0000-0000-0000-0000000037a1' AND keywords = '{"contaminated reservoir","poisoned water"}'
                  FROM intelligence.threat_rules WHERE rule_code = 'TDR-01'),
  'as a draft, by the analyst, with its keywords normalised, whatever the request said');
RESET ROLE;
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-0000000037a2');
SELECT test.succeeds($$INSERT INTO intelligence.threat_rules (tenant_id, workspace_id, rule_code, name, indicator_type, match_kind, pattern, max_credibility,
    confidence, severity)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'TDR-02',
          'Look-alike ministry domains', 'phishing_domain', 'pattern', '(ministry-[a-z0-9-]+\.[a-z]{2,})', 3, 80, 'critical')$$,
  'a workspace administrator drafts a pattern rule with a credibility threshold');
SELECT test.fails($$UPDATE intelligence.threat_rules SET status = 'active', pattern = '.*' WHERE rule_code = 'TDR-02'$$,
  '42501', 'a rule''s definition cannot be changed (no privilege on it)');
SELECT test.succeeds($$UPDATE intelligence.threat_rules SET status = 'active' WHERE rule_code IN ('TDR-01', 'TDR-02')$$, 'the administrator activates both');
SELECT test.ok((SELECT bool_and(activated_by = '11111111-0000-0000-0000-0000000037a2' AND activated_at IS NOT NULL) FROM intelligence.threat_rules
                 WHERE rule_code IN ('TDR-01', 'TDR-02')), 'naming who activated them');
SELECT test.fails($$UPDATE intelligence.threat_rules SET status = 'draft' WHERE rule_code = 'TDR-01'$$,
  '23514', 'an active rule does not go back to draft');
SELECT test.fails($$DELETE FROM intelligence.threat_rules WHERE rule_code = 'TDR-01'$$,
  '42501', 'a rule is never deleted');
RESET ROLE;

-- ---------------------------------------------------------------- the worker's round
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-0000000037a1');
SELECT test.fails($$SELECT intelligence.evaluate_threat_rules('a0000000-0000-0000-0000-0000003700f1', 'x')$$,
  '42501', 'the application cannot run the worker''s rule round');
RESET ROLE;
SELECT test.as_actor('thyron_worker', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', NULL);
CREATE TEMP TABLE obs (n int, id uuid) ON COMMIT DROP;
GRANT ALL ON obs TO PUBLIC;
INSERT INTO obs SELECT g, (SELECT observation_id FROM intelligence.record_observation('a0000000-0000-0000-0000-0000003700d1',
  'a0000000-0000-0000-0000-0000003700b1', now(), 'en', 'obj://td/' || g, repeat(to_hex(g), 64 / length(to_hex(g))), 'Water notice ' || g,
  (CASE WHEN g = 4 THEN 5 ELSE 2 END)::smallint, false)) FROM generate_series(1, 5) g;
SELECT test.ok((SELECT count(*) = 0 FROM obs o, LATERAL intelligence.evaluate_threat_rules(o.id, 'The weather is fine today') WHERE o.n = 1),
  'text that matches no rule raises nothing');
SELECT test.ok((SELECT count(*) = 0 FROM obs o, LATERAL intelligence.evaluate_threat_rules(o.id, 'unpoisoned waters are fine') WHERE o.n = 1),
  'keywords match whole words only');
SELECT test.ok((SELECT count(*) = 1 AND bool_and(alert_id IS NULL AND new_indicator AND rule_code = 'TDR-01') FROM obs o,
                  LATERAL intelligence.evaluate_threat_rules(o.id, 'Rumour: POISONED WATER in the eastern district!') WHERE o.n = 2),
  'the first sighting of the narrative records an indicator, below the volume threshold of 2');
SELECT test.ok((SELECT value = 'poisoned water' AND indicator_type = 'disinformation_narrative' AND sightings = 1 AND origin = 'rule' AND confidence = 60
                  AND rule_id = (SELECT id FROM intelligence.threat_rules WHERE rule_code = 'TDR-01') FROM intelligence.threat_indicators), 'the indicator is the matched keyword');
SELECT test.ok((SELECT count(*) = 1 AND bool_and(alert_id IS NOT NULL AND NOT new_indicator) FROM obs o,
                  LATERAL intelligence.evaluate_threat_rules(o.id, 'They say the water is poisoned water from the reservoir') WHERE o.n = 3),
  'the second sighting within the window crosses the threshold and raises an alert');
SELECT test.ok((SELECT module_code = 'threat_detection' AND severity = 'high' AND generated_by = 'rule' AND rule_code = 'TDR-01' AND status = 'open'
                  AND indicator_id IS NOT NULL AND title LIKE 'TDR-01: Poisoned water narrative%' AND collection_task_id = 'a0000000-0000-0000-0000-0000003700d1'
                  FROM intelligence.alerts WHERE rule_code = 'TDR-01'), 'the alert names its rule, indicator, task and module');
SELECT test.ok((SELECT count(*) = 1 AND bool_and(alert_id IS NULL) FROM obs o,
                  LATERAL intelligence.evaluate_threat_rules(o.id, 'poisoned water again') WHERE o.n = 5),
  'while the alert is open, more sightings do not raise another');
SELECT test.ok((SELECT sightings = 3 FROM intelligence.threat_indicators WHERE value = 'poisoned water'), 'repeat sightings update one indicator');
SELECT test.ok((SELECT count(*) = 0 FROM obs o, LATERAL intelligence.evaluate_threat_rules(o.id, 'Pay at ministry-water-payments.example now') WHERE o.n = 4),
  'a pattern rule with a credibility threshold ignores less credible observations');
SELECT test.ok((SELECT count(*) = 1 AND bool_and(alert_id IS NOT NULL) FROM obs o,
                  LATERAL intelligence.evaluate_threat_rules(o.id, 'Pay at https://Ministry-Water-Payments.example/now') WHERE o.n = 1),
  'and raises at once on a credible one (one sighting needed)');
SELECT test.ok((SELECT value = 'ministry-water-payments.example' AND confidence = 80 FROM intelligence.threat_indicators WHERE indicator_type = 'phishing_domain'),
  'the indicator is the pattern''s match, in lower case');
SELECT test.fails($$INSERT INTO intelligence.threat_indicators (tenant_id, workspace_id, indicator_type, value, confidence)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'other', 'x', 1)$$,
  '42501', 'the worker writes indicators only through its round');
RESET ROLE;

-- Person-level tasks are not evaluated (G-3: indicators about individuals belong in a case).
SET session_replication_role = replica;
INSERT INTO intelligence.collection_tasks (id, tenant_id, workspace_id, module_code, purpose, query_definition, targets_individuals, authorisation_id, ends_at, created_by, status)
VALUES ('a0000000-0000-0000-0000-0000003700d2', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'psi',
        'Named people (fixture)', '{"subjects": ["Someone"]}', true, 'a0000000-0000-0000-0000-0000003700a1', now() + interval '7 days', '11111111-0000-0000-0000-000000000003', 'active');
INSERT INTO intelligence.observations (id, tenant_id, workspace_id, collection_task_id, source_id, observed_at, content_ref, content_sha256, retention_until)
VALUES ('a0000000-0000-0000-0000-0000003700f9', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002',
        'a0000000-0000-0000-0000-0000003700d2', 'a0000000-0000-0000-0000-0000003700b1', now(), 'obj://td/p', repeat('f', 64), current_date + 1);
SET session_replication_role = DEFAULT;
SELECT test.as_actor('thyron_worker', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', NULL);
SELECT test.ok((SELECT count(*) = 0 FROM intelligence.evaluate_threat_rules('a0000000-0000-0000-0000-0000003700f9', 'poisoned water')),
  'observations of a person-level task are never turned into indicators');
RESET ROLE;

-- ---------------------------------------------------------------- analysts keep indicators
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-0000000037a1');
SELECT test.succeeds($$INSERT INTO intelligence.threat_indicators (tenant_id, workspace_id, indicator_type, value, confidence, description)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'malicious_url', 'https://bad.example/login', 90,
          'Reported by the national CERT')$$, 'an analyst adds an indicator by hand');
SELECT test.ok((SELECT origin = 'analyst' AND created_by = '11111111-0000-0000-0000-0000000037a1' AND sightings = 0 AND status = 'active'
                  FROM intelligence.threat_indicators WHERE value = 'https://bad.example/login'), 'as the analyst''s, active');
SELECT test.fails($$INSERT INTO intelligence.threat_indicators (tenant_id, workspace_id, indicator_type, value, confidence)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'malicious_url', 'https://bad.example/login', 50)$$,
  '23505', 'values are unique per workspace and type');
SELECT test.fails($$UPDATE intelligence.threat_indicators SET status = 'false_positive' WHERE value = 'poisoned water'$$,
  '23514', 'marking a false positive gives a reason');
SELECT test.succeeds($$UPDATE intelligence.threat_indicators SET status = 'false_positive', status_reason = 'A recipe site, not a narrative'
  WHERE value = 'poisoned water'$$, 'an analyst marks an indicator a false positive with a reason');
SELECT test.ok((SELECT status_changed_by = '11111111-0000-0000-0000-0000000037a1' FROM intelligence.threat_indicators WHERE value = 'poisoned water'),
  'naming who decided');
SELECT test.fails($$UPDATE intelligence.threat_indicators SET status = 'active', status_reason = 'Changed my mind again' WHERE value = 'poisoned water'$$,
  '23514', 'a false positive stays a false positive');
SELECT test.fails($$UPDATE intelligence.threat_indicators SET value = 'other' WHERE value = 'https://bad.example/login'$$,
  '42501', 'an indicator''s value never changes');
SELECT test.fails($$DELETE FROM intelligence.threat_indicators WHERE value = 'https://bad.example/login'$$, '42501', 'nor is it deleted');
RESET ROLE;
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-0000000037a4');
SELECT test.ok((SELECT count(*) = 0 FROM intelligence.threat_indicators) AND (SELECT count(*) = 0 FROM intelligence.threat_rules),
  'another workspace sees none of the Intelligence workspace''s rules or indicators');
RESET ROLE;
SELECT test.as_actor('thyron_worker', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', NULL);
SELECT test.ok((SELECT count(*) = 0 FROM obs o, LATERAL intelligence.evaluate_threat_rules(o.id, 'poisoned water') WHERE o.n = 2),
  'a false positive is not sighted again');
SELECT test.ok((SELECT sightings = 3 FROM intelligence.threat_indicators WHERE value = 'poisoned water'), 'and its count is unchanged');
RESET ROLE;

-- ---------------------------------------------------------------- retirement and retention
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-0000000037a1');
SELECT test.fails($$UPDATE intelligence.threat_rules SET status = 'retired' WHERE rule_code = 'TDR-02'$$,
  '23514', 'retiring a rule gives a reason');
SELECT test.succeeds($$UPDATE intelligence.threat_rules SET status = 'retired', retire_reason = 'Replaced by TDR-03' WHERE rule_code = 'TDR-02'$$,
  'an analyst retires a rule with a reason');
SELECT test.fails($$UPDATE intelligence.indicator_sightings SET seen_at = now() - interval '1 day'$$, '42501', 'sightings are append-only');
RESET ROLE;
SELECT test.as_actor('thyron_worker', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', NULL);
SELECT test.ok((SELECT count(*) = 0 FROM obs o, LATERAL intelligence.evaluate_threat_rules(o.id, 'ministry-other.example') WHERE o.n = 1),
  'a retired rule no longer evaluates');
RESET ROLE;
SET LOCAL thyron.intel_maintenance = on;
UPDATE intelligence.alerts SET observation_id = NULL WHERE observation_id = (SELECT id FROM obs WHERE n = 3);
SELECT test.succeeds($$DELETE FROM intelligence.observations WHERE id = (SELECT id FROM obs WHERE n = 3)$$,
  'an observation can still be deleted under its retention policy');
RESET thyron.intel_maintenance;
SELECT test.ok((SELECT count(*) = 1 FROM intelligence.indicator_sightings WHERE observation_id IS NULL), 'its sighting stays, without the observation');

-- ---------------------------------------------------------------- escalation
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-0000000037a3');
INSERT INTO intelligence.incidents (id, tenant_id, workspace_id, incident_number, title, severity, category, commander_id)
VALUES ('a0000000-0000-0000-0000-000000370011', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'INC-37',
        'Phishing domain impersonating the ministry', 'SEV2', 'disinformation', '11111111-0000-0000-0000-0000000037a3');
SELECT test.fails($$UPDATE intelligence.alerts SET escalated_incident_id = 'a0000000-0000-0000-0000-000000370011' WHERE rule_code = 'TDR-02'$$,
  '23514', 'only an escalation links an alert to an incident');
SELECT test.succeeds($$UPDATE intelligence.alerts SET status = 'escalated', escalated_incident_id = 'a0000000-0000-0000-0000-000000370011',
  note = 'Declared INC-37' WHERE rule_code = 'TDR-02'$$, 'an incident coordinator escalates the alert to the incident');
SELECT test.ok((SELECT status = 'escalated' AND escalated_incident_id = 'a0000000-0000-0000-0000-000000370011' AND triaged_by = '11111111-0000-0000-0000-0000000037a3'
                  FROM intelligence.alerts WHERE rule_code = 'TDR-02'), 'the alert records the incident');
SELECT test.fails($$UPDATE intelligence.alerts SET escalated_incident_id = NULL WHERE rule_code = 'TDR-02'$$,
  '23514', 'what it was escalated to is recorded once');
SELECT test.succeeds($$UPDATE intelligence.alerts SET status = 'closed', note = 'Domain taken down' WHERE rule_code = 'TDR-02'$$,
  'the escalated alert is closed later, keeping its link');
RESET ROLE;
ROLLBACK;
