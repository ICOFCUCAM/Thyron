-- Milestone M22, workstream E (migration 0069): customer success. Pilot
-- success criteria measured from the customer's own records; the customer
-- reads its pilot and not another's; the health score's components with
-- their inputs and rules, for commercial administration only; renewal and
-- expansion insights; business review figures with no benchmark; the
-- onboarding wizard's skipped steps under row-level security.
BEGIN;
-- ---------------------------------------------------------------- fixtures (as the superuser)
INSERT INTO global.platform_operators (id, external_identity_id, display_name, kind, role_code, status) VALUES
  ('99999999-0000-0000-0000-000000005501', 'staff|cs55', 'Casey Success', 'human', 'commercial_admin', 'active');
INSERT INTO identity.users (id, external_identity_id, email, display_name) VALUES
  ('11111111-0000-0000-0000-000000005501', 'idp|owner55', 'owner55@a.test', 'Owner A55'),
  ('11111111-0000-0000-0000-000000005502', 'idp|coord55', 'coord55@a.test', 'Coordinator A55'),
  ('22222222-0000-0000-0000-000000005501', 'idp|owner55b', 'owner55@b.test', 'Owner B55');
INSERT INTO identity.memberships (tenant_id, user_id, workspace_id, role_code) VALUES
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000005501', NULL, 'tenant_owner'),
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000005502', 'a0000000-0000-0000-0000-00000000a002', 'incident_coordinator'),
  ('b0000000-0000-0000-0000-000000000000', '22222222-0000-0000-0000-000000005501', NULL, 'tenant_owner');
SELECT set_config('app.tenant_id', 'a0000000-0000-0000-0000-000000000000', true), set_config('app.workspace_id', 'a0000000-0000-0000-0000-00000000a002', true);
-- Three alerts triaged in the last days (2, 4 and 6 hours after they were raised), one untriaged.
INSERT INTO intelligence.alerts (id, tenant_id, workspace_id, module_code, severity, title, generated_by, created_at, triaged_at, status) VALUES
  ('a5500000-0000-0000-0000-0000000000a1', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'media_monitoring', 'low', 'A55 one', 'rule',
   now() - interval '3 days', now() - interval '3 days' + interval '2 hours', 'acknowledged'),
  ('a5500000-0000-0000-0000-0000000000a2', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'media_monitoring', 'low', 'A55 two', 'rule',
   now() - interval '2 days', now() - interval '2 days' + interval '4 hours', 'acknowledged'),
  ('a5500000-0000-0000-0000-0000000000a3', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'media_monitoring', 'high', 'A55 three', 'rule',
   now() - interval '1 day', now() - interval '1 day' + interval '6 hours', 'dismissed'),
  ('a5500000-0000-0000-0000-0000000000a4', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'media_monitoring', 'low', 'A55 four', 'rule',
   now() - interval '1 hour', NULL, 'open');
-- A pilot under a pilot contract, with two measured criteria and one manual one.
INSERT INTO commercial.contracts (id, tenant_id, reference, contract_type, approval_authority, currency)
VALUES ('a0000000-0000-0000-0000-0000005501c1', 'a0000000-0000-0000-0000-000000000000', 'A-PILOT-55', 'pilot', 'commercial_management', 'USD');
INSERT INTO commercial.pilots (id, tenant_id, contract_id, use_cases, data_access_limits, modules, period_start, period_end, procurement_route, no_commitment_statement)
VALUES ('a0000000-0000-0000-0000-0000005501d1', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-0000005501c1', '{Media monitoring}',
        'Public sources only', '{media_monitoring}', current_date - 10, current_date + 80, 'Open tender after evaluation', 'This pilot implies no commitment');
RESET ROLE;

-- ---------------------------------------------------------------- the metric catalogue
SELECT test.ok((SELECT count(*) FROM global.success_metrics) = 9
  AND (SELECT better FROM global.success_metrics WHERE code = 'approval_hours_median') = 'lower', 'nine metrics, each with the direction that counts as better');

-- ---------------------------------------------------------------- pilot criteria with metric, target, owner and due date
SET LOCAL ROLE thyron_commercial_admin;
SELECT set_config('app.actor_id', '99999999-0000-0000-0000-000000005501', true);
SELECT test.fails($$INSERT INTO commercial.pilot_criteria (tenant_id, pilot_id, criterion, measure, target, metric)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-0000005501d1', 'Alerts are triaged', 'Alerts triaged', '3', 'alerts_triaged')$$,
  '23514', 'a criterion with a metric has a numeric target');
SELECT test.succeeds($$INSERT INTO commercial.pilot_criteria (id, tenant_id, pilot_id, criterion, measure, target, metric, target_value, owner_party, owner_name, due_on) VALUES
  ('a0000000-0000-0000-0000-0000005501e1', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-0000005501d1', 'Alerts are triaged',
   'Alerts triaged during the pilot', 'at least 3', 'alerts_triaged', 3, 'customer', 'Head of media monitoring', current_date + 30),
  ('a0000000-0000-0000-0000-0000005501e2', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-0000005501d1', 'Alerts are triaged quickly',
   'Median hours to triage', 'at most 3 hours', 'alert_triage_hours_median', 3, 'thyron', 'THYRON customer success lead', current_date + 30),
  ('a0000000-0000-0000-0000-0000005501e3', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-0000005501d1', 'Staff find it useful',
   'Survey of the pilot team', 'at least 4 of 5', NULL, NULL, 'customer', 'Pilot sponsor', current_date + 60)$$,
  'criteria name their metric, target, owner and due date');
SELECT test.fails($$UPDATE commercial.pilot_criteria SET measured_result = '99', met = true, measured_value = 99, measured_from = 'product_data', measured_at = now()
  WHERE id = 'a0000000-0000-0000-0000-0000005501e1'$$, '23514', 'a measurement from product data is taken by THYRON, never typed [commercial.pilot_measurement_from_data]');
SELECT test.fails($$UPDATE commercial.pilot_criteria SET measured_result = '99', met = true, measured_at = now() WHERE id = 'a0000000-0000-0000-0000-0000005501e1'$$,
  '23514', 'nor is a measured criterion recorded by hand');
SELECT test.ok(commercial.measure_pilot('a0000000-0000-0000-0000-0000005501d1') = 2, 'both metric criteria are measured from the records');
SELECT test.ok((SELECT measured_value = 3 AND met AND measured_from = 'product_data' FROM commercial.pilot_criteria WHERE id = 'a0000000-0000-0000-0000-0000005501e1'),
  'three alerts were triaged: the target of at least 3 is met');
SELECT test.ok((SELECT measured_value = 4 AND NOT met FROM commercial.pilot_criteria WHERE id = 'a0000000-0000-0000-0000-0000005501e2'),
  'the median time to triage is 4 hours: the target of at most 3 is not met');
SELECT test.ok((SELECT met IS NULL FROM commercial.pilot_criteria WHERE id = 'a0000000-0000-0000-0000-0000005501e3'), 'a manual criterion is left to people');
SELECT test.succeeds($$UPDATE commercial.pilot_criteria SET measured_result = '4.3 of 5', met = true, measured_at = now() WHERE id = 'a0000000-0000-0000-0000-0000005501e3'$$,
  'and a person records it, as a manual measurement');
SELECT test.ok((SELECT measured_from FROM commercial.pilot_criteria WHERE id = 'a0000000-0000-0000-0000-0000005501e3') = 'manual', 'marked manual');
SELECT test.ok(commercial.measure_success('a0000000-0000-0000-0000-000000000000', 'alerts_triaged', now() - interval '30 days', now()) = 3,
  'commercial administration measures any customer');
SELECT test.fails($$SELECT commercial.measure_success('a0000000-0000-0000-0000-000000000000', 'invented_metric', now() - interval '1 day', now())$$, '23514',
  'an unknown metric is refused');

-- ---------------------------------------------------------------- the customer reads its own pilot, without the internal notes
RESET ROLE;
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000005501', 'tenant');
SELECT test.ok((SELECT count(*) FROM commercial.pilot_criteria WHERE pilot_id = 'a0000000-0000-0000-0000-0000005501d1') = 3
  AND (SELECT status FROM commercial.pilots WHERE id = 'a0000000-0000-0000-0000-0000005501d1') = 'planned', 'the customer reads its pilot and its criteria');
SELECT test.fails($$SELECT decision_reason FROM commercial.pilots$$, '42501', 'but not THYRON''s decision notes');
SELECT test.fails($$UPDATE commercial.pilot_criteria SET target_value = 1$$, '42501', 'and changes nothing');
SELECT test.ok(commercial.measure_own('alerts_triaged', now() - interval '30 days', now()) = 3, 'a customer measures itself');
SELECT test.fails($$SELECT commercial.measure_success('b0000000-0000-0000-0000-000000000000', 'alerts_triaged', now() - interval '30 days', now())$$, '42501',
  'and only itself');
RESET ROLE;
SELECT test.as_actor('thyron_app', 'b0000000-0000-0000-0000-000000000000', NULL, '22222222-0000-0000-0000-000000005501', 'tenant');
SELECT test.ok((SELECT count(*) FROM commercial.pilot_criteria) = 0 AND (SELECT count(*) FROM commercial.pilots) = 0, 'another customer sees no pilot of A');
SELECT test.ok(commercial.measure_own('alerts_triaged', now() - interval '30 days', now()) = 0, 'and measures its own records only');

-- ---------------------------------------------------------------- health score: explained, staff with commercial access only
SELECT test.fails($$SELECT commercial.customer_health('a0000000-0000-0000-0000-000000000000')$$, '42501', 'a customer cannot read health scores');
RESET ROLE;
SET LOCAL ROLE thyron_platform_admin;
SELECT test.fails($$SELECT commercial.customer_health('a0000000-0000-0000-0000-000000000000')$$, '42501', 'nor can platform staff without commercial access');
RESET ROLE;
SET LOCAL ROLE thyron_commercial_admin;
SELECT set_config('app.actor_id', '99999999-0000-0000-0000-000000005501', true);
CREATE TEMP TABLE h55 AS SELECT commercial.customer_health('a0000000-0000-0000-0000-000000000000') AS h;
SELECT test.ok((SELECT jsonb_array_length(h -> 'components') = 4 FROM h55)
  AND (SELECT bool_and(c ? 'inputs' AND c ? 'rule' AND c ? 'weight') FROM h55, jsonb_array_elements(h -> 'components') c),
  'four components, each with its inputs, its rule and its weight');
SELECT test.ok((SELECT (c -> 'inputs' ->> 'alerts_triaged')::numeric = 3 FROM h55, jsonb_array_elements(h -> 'components') c WHERE c ->> 'code' = 'usage'),
  'usage counts the alerts triaged from the records');
SELECT test.ok((SELECT (c ->> 'score')::int = 100 AND (c -> 'inputs' ->> 'overdue_invoices')::int = 0 FROM h55, jsonb_array_elements(h -> 'components') c WHERE c ->> 'code' = 'issues'),
  'no issues: full score, with the counts shown');
SELECT test.ok((SELECT (c -> 'inputs' ->> 'days_to_end')::int BETWEEN 300 AND 366 AND (c ->> 'score')::int = 100
                  FROM h55, jsonb_array_elements(h -> 'components') c WHERE c ->> 'code' = 'renewal'),
  'renewal proximity from the licence term: about a year away scores 100');
SELECT test.ok((SELECT (h ->> 'score') IS NOT NULL AND h ->> 'band' IN ('healthy', 'watch', 'at_risk') AND h ->> 'method' LIKE 'Weighted mean%' FROM h55),
  'an overall score, its band and the method');
SELECT test.ok((SELECT score IS NULL FROM (SELECT (c ->> 'score') AS score FROM jsonb_array_elements(commercial.customer_health('b0000000-0000-0000-0000-000000000000') -> 'components') c
                 WHERE c ->> 'code' = 'renewal') x), 'a customer without a licence in force has no renewal score (no data, not zero)');
SELECT test.ok((SELECT count(*) FROM commercial.renewal_insights() WHERE tenant_id IN ('a0000000-0000-0000-0000-000000000000', 'b0000000-0000-0000-0000-000000000000')) = 2
  AND (SELECT days_to_end BETWEEN 300 AND 366 AND modules = 4 FROM commercial.renewal_insights() WHERE tenant_id = 'a0000000-0000-0000-0000-000000000000'),
  'renewal and expansion insights list every customer with its nearest term end and modules');

-- ---------------------------------------------------------------- business review: the customer's own figures, no benchmark
CREATE TEMP TABLE qbr55 AS SELECT commercial.business_review('a0000000-0000-0000-0000-000000000000', current_date - 89, current_date + 1) AS r;
SELECT test.ok((SELECT (r -> 'totals' ->> 'alerts_triaged')::numeric = 3 AND jsonb_array_length(r -> 'months') BETWEEN 3 AND 5 AND r -> 'benchmarks' = 'null'::jsonb FROM qbr55),
  'a review totals the period month by month, and has no benchmarks');
SELECT test.ok((SELECT r -> 'previous_period' -> 'totals' ? 'alerts_triaged' FROM qbr55), 'it compares the customer only with its own previous period');
SELECT test.fails($$SELECT commercial.business_review('a0000000-0000-0000-0000-000000000000', current_date, current_date - 1)$$, '23514', 'a period ends after it starts');
RESET ROLE;
SELECT test.as_actor('thyron_app', 'b0000000-0000-0000-0000-000000000000', NULL, '22222222-0000-0000-0000-000000005501', 'tenant');
SELECT test.ok((SELECT (commercial.business_review_own(current_date - 89, current_date + 1) -> 'totals' ->> 'alerts_triaged')::numeric = 0),
  'a customer''s review covers its own records only');
SELECT test.fails($$SELECT commercial.business_review('a0000000-0000-0000-0000-000000000000', current_date - 89, current_date + 1)$$, '42501',
  'and never another customer''s');

-- ---------------------------------------------------------------- onboarding wizard: skipped steps
RESET ROLE;
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000001', 'workspace');
SELECT test.fails($$INSERT INTO organisation.onboarding_skips (tenant_id, step, skipped_by) VALUES ('a0000000-0000-0000-0000-000000000000', 'sources', '11111111-0000-0000-0000-000000000001')$$,
  '42501', 'a content creator does not guide onboarding');
RESET ROLE;
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000005501', 'tenant');
SELECT test.succeeds($$INSERT INTO organisation.onboarding_skips (tenant_id, step, skipped_by) VALUES ('a0000000-0000-0000-0000-000000000000', 'sources', '11111111-0000-0000-0000-000000000001')$$,
  'the tenant owner skips a step');
SELECT test.ok((SELECT skipped_by FROM organisation.onboarding_skips WHERE step = 'sources') = '11111111-0000-0000-0000-000000005501', 'recorded as the owner''s, whatever was sent');
SELECT test.fails($$INSERT INTO organisation.onboarding_skips (tenant_id, step, skipped_by) VALUES ('a0000000-0000-0000-0000-000000000000', 'payroll', '11111111-0000-0000-0000-000000005501')$$,
  '23514', 'only the wizard''s steps');
SELECT test.fails($$INSERT INTO organisation.onboarding_skips (tenant_id, step, skipped_by) VALUES ('b0000000-0000-0000-0000-000000000000', 'people', '11111111-0000-0000-0000-000000005501')$$,
  '42501', 'never for another customer');
RESET ROLE;
SELECT test.as_actor('thyron_app', 'b0000000-0000-0000-0000-000000000000', NULL, '22222222-0000-0000-0000-000000005501', 'tenant');
SELECT test.ok((SELECT count(*) FROM organisation.onboarding_skips) = 0, 'another customer does not see A''s skipped steps');
RESET ROLE;
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000001', 'workspace');
SELECT test.ok((SELECT (p ->> 'organisation')::boolean AND (p ->> 'people')::boolean AND (p ->> 'accounts')::boolean FROM organisation.onboarding_progress() p),
  'onboarding progress comes from the records: an organisation, several people, a connected account');
SELECT test.ok((SELECT p ?& ARRAY['organisation', 'people', 'accounts', 'sources', 'alert_rule'] FROM organisation.onboarding_progress() p), 'for each of the five steps');
RESET ROLE;
ROLLBACK;
