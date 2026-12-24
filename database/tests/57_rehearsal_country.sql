-- The launch rehearsal's country XT (tests/rehearsal/fixtures/xt.sql,
-- docs/pilot/rehearsal-country.md): it loads on the test fixtures, loads a
-- second time without changing anything, and holds what the checklist relies
-- on. The fixture has its own transaction, so this file has none around it.
\set ON_ERROR_STOP on
-- On the test site the staff fixture has released a product version, which the XT deployment runs; here, the same.
INSERT INTO global.product_versions (version, channel, released_at, notes)
SELECT '1.0.0', 'stable', now() - interval '10 days', 'First release (as tests/e2e/fixtures/staff/staff.sql)'
 WHERE NOT EXISTS (SELECT 1 FROM global.product_versions WHERE released_at IS NOT NULL AND (end_of_support IS NULL OR end_of_support >= current_date))
   AND NOT EXISTS (SELECT 1 FROM global.product_versions WHERE version = '1.0.0');
\ir ../../tests/rehearsal/fixtures/xt.sql
CREATE TEMP TABLE rh_counts AS
SELECT (SELECT count(*) FROM national.environments e JOIN global.countries c ON c.id = e.country_id WHERE c.iso_code = 'XT') AS envs,
       (SELECT count(*) FROM identity.memberships WHERE tenant_id = 'a7e50000-0000-4000-8000-000000000000') AS memberships,
       (SELECT count(*) FROM intelligence.observations WHERE tenant_id = 'a7e50000-0000-4000-8000-000000000000') AS observations,
       (SELECT count(*) FROM compliance.ethics_reviews WHERE tenant_id = 'a7e50000-0000-4000-8000-000000000000') AS reviews,
       (SELECT count(*) FROM global.policy_documents) AS policies,
       (SELECT count(*) FROM commercial.contracts WHERE tenant_id = 'a7e50000-0000-4000-8000-000000000000') AS contracts;
\ir ../../tests/rehearsal/fixtures/xt.sql

BEGIN;
SELECT test.ok((SELECT envs = 1 AND memberships = 12 AND observations = 6 AND reviews = 2 AND contracts = 2 FROM rh_counts),
  'the fixture made one environment, 12 memberships, 6 observations, 2 ethics reviews and 2 contracts');
SELECT test.ok((SELECT r.envs = 1 AND r.memberships = (SELECT count(*) FROM identity.memberships WHERE tenant_id = 'a7e50000-0000-4000-8000-000000000000')
    AND r.observations = (SELECT count(*) FROM intelligence.observations WHERE tenant_id = 'a7e50000-0000-4000-8000-000000000000')
    AND r.reviews = (SELECT count(*) FROM compliance.ethics_reviews WHERE tenant_id = 'a7e50000-0000-4000-8000-000000000000')
    AND r.policies = (SELECT count(*) FROM global.policy_documents)
    AND r.contracts = (SELECT count(*) FROM commercial.contracts WHERE tenant_id = 'a7e50000-0000-4000-8000-000000000000') FROM rh_counts r),
  'loaded a second time, it changes nothing');

-- The environment: active, its languages, currency, time zone and region; the switches as recorded, each with its reason.
SELECT test.ok((SELECT e.status = 'active' AND e.default_language = 'en' AND e.additional_languages = '{fr,ar}' AND e.default_currency = 'XTS'
    AND e.time_zones = '{Pacific/Chatham}' AND e.data_region = 'test-region' AND e.cross_border_transfers = 'prohibited'
  FROM national.environments e WHERE e.id = 'e7e50000-0000-4000-8000-000000000001'), 'XT: active, en+fr+ar, XTS, Pacific/Chatham, test-region, no transfers');
SELECT test.ok((SELECT bool_and(national.feature_switch('a7e50000-0000-4000-8000-000000000000', s)) FROM unnest(ARRAY['risk_based_sign_in', 'customer_managed_keys',
  'training_sandbox', 'training_academy', 'public_api', 'briefing_links', 'guest_access']) s), 'the switches that work on the test site are on');
SELECT test.ok(NOT national.feature_switch('a7e50000-0000-4000-8000-000000000000', 'web_push') AND NOT national.feature_switch('a7e50000-0000-4000-8000-000000000000', 'passkeys'),
  'web push and passkeys stay off (they need providers the test site does not have)');
SELECT test.ok((SELECT (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(configuration -> 'feature_switches') k)
                   = (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(configuration -> 'feature_switch_reasons') k)
  FROM national.environments WHERE id = 'e7e50000-0000-4000-8000-000000000001'), 'every switch has its recorded reason');
SELECT test.ok((SELECT count(*) = 7 AND bool_and(review_status = 'approved') FROM national.jurisdiction_profiles WHERE jurisdiction_id = 'd7e50000-0000-4000-8000-000000000001'),
  'seven country rule profiles, approved');
SELECT test.ok(NOT national.feature_switch('a0000000-0000-0000-0000-000000000000', 'risk_based_sign_in'), 'another country is untouched (switches stay off there)');

-- Two-person records: the invoicing configuration, the ethics reviews, the registry entry.
SELECT test.ok((SELECT status = 'approved' AND recorded_by IS DISTINCT FROM approved_by AND currencies = '{XTS}' AND number_prefix = 'XT-RH'
  FROM global.invoice_country_configs WHERE id = 'f7e50000-0000-4000-8000-0000000000a1'), 'the XT invoicing configuration: approved by a second commercial administrator, XTS only');
SELECT test.ok((SELECT count(*) = 2 AND bool_and(status = 'approved') FROM compliance.ethics_reviews WHERE tenant_id = 'a7e50000-0000-4000-8000-000000000000'),
  'guest access and coordinated activity have approved ethics reviews');
SELECT test.ok((SELECT count(DISTINCT v.reviewer_id) = 2 FROM compliance.ethics_review_votes v JOIN compliance.ethics_reviews r ON r.id = v.review_id
  WHERE r.tenant_id = 'a7e50000-0000-4000-8000-000000000000' AND r.use_case = 'guest_access'), 'each decided by two reviewers');

-- Isolation: the rehearsal customer's records are its own.
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000000001', 'tenant');
SELECT test.ok((SELECT count(*) = 0 FROM intelligence.observations WHERE tenant_id = 'a7e50000-0000-4000-8000-000000000000'), 'another tenant sees none of XT''s observations');
RESET ROLE;
SELECT test.as_actor('thyron_app', 'a7e50000-0000-4000-8000-000000000000', 'a7e50000-0000-4000-8000-00000000a001', '17e50000-0000-4000-8000-000000000003', 'workspace');
SELECT test.ok((SELECT count(*) = 6 FROM intelligence.observations), 'the rehearsal analyst sees the six observations');
RESET ROLE;
ROLLBACK;
