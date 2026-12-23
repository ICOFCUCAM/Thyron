-- Milestone M17 workstream B (migration 0034): public-information collectors.
-- The national registry of public sources (two-person approval, terms that
-- permit automated collection, reviewed entries never edited, limits only
-- stricter), the collection switch of a workspace source (off by default,
-- turned on by the workspace's administrators for an approved entry of the
-- tenant's own environment), the worker's queue across tenants, de-duplicated
-- observations and the append-only run record.
BEGIN;
INSERT INTO global.platform_operators (id, external_identity_id, display_name, kind, role_code, status, environment_id) VALUES
  ('99999999-0000-0000-0000-0000000034a1', 'staff|ps-super-1', 'Super 1', 'human', 'platform_super_admin', 'active', NULL),
  ('99999999-0000-0000-0000-0000000034a2', 'staff|ps-super-2', 'Super 2', 'human', 'platform_super_admin', 'active', NULL),
  ('99999999-0000-0000-0000-0000000034b1', 'staff|ps-zz-admin', 'Testland admin', 'human', 'national_admin', 'active', 'e0000000-0000-0000-0000-000000000001');
INSERT INTO global.countries (id, iso_code, name, status) VALUES ('c0000000-0000-0000-0000-000000000034', 'XY', 'Otherland', 'supported');
INSERT INTO national.environments (id, country_id, name, default_language, status)
VALUES ('e0000000-0000-0000-0000-000000000034', 'c0000000-0000-0000-0000-000000000034', 'Otherland national', 'fr', 'pending');
INSERT INTO identity.users (id, external_identity_id, email, display_name) VALUES
  ('11111111-0000-0000-0000-0000000034d1', 'idp|ps-admin', 'psadmin@a.test', 'Administrator A2');
INSERT INTO identity.memberships (tenant_id, user_id, workspace_id, role_code) VALUES
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-0000000034d1', 'a0000000-0000-0000-0000-00000000a002', 'client_admin');
INSERT INTO commercial.module_entitlements (tenant_id, licence_id, module_code)
VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-0000000e0001', 'psi');

CREATE FUNCTION test.as_staff(p_role text, p_actor uuid, p_env uuid) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('app.tenant_id', '', true);
  PERFORM set_config('app.workspace_id', '', true);
  PERFORM set_config('app.actor_id', p_actor::text, true);
  PERFORM set_config('app.environment_id', COALESCE(p_env::text, ''), true);
  EXECUTE format('SET LOCAL ROLE %I', p_role);
END $$;
GRANT EXECUTE ON FUNCTION test.as_staff(text, uuid, uuid) TO PUBLIC;

-- ---------------------------------------------------------------- the registry
SELECT test.as_staff('thyron_national_admin', '99999999-0000-0000-0000-0000000034b1', 'e0000000-0000-0000-0000-000000000001');
SELECT test.fails($$INSERT INTO national.public_sources (environment_id, code, name, publisher, source_type, collector_type, endpoint_url, allowed_hosts,
    legal_basis, terms_reference, terms_permit_automated, terms_reviewed_on, reliability, credibility_baseline, min_interval_seconds, max_requests_per_hour)
  VALUES ('e0000000-0000-0000-0000-000000000034', 'other-gazette', 'Gazette', 'Otherland', 'public_web', 'web_page', 'https://gazette.xy.test/',
          '{gazette.xy.test}', 'Public information act s.3', 'https://gazette.xy.test/terms', true, current_date, 'A', 2, 3600, 10)$$,
  '42501', 'a national administrator drafts only in their own environment');
SELECT test.fails($$INSERT INTO national.public_sources (environment_id, code, name, publisher, source_type, collector_type, endpoint_url, allowed_hosts,
    legal_basis, terms_reference, terms_permit_automated, terms_reviewed_on, reliability, credibility_baseline, min_interval_seconds, max_requests_per_hour)
  VALUES ('e0000000-0000-0000-0000-000000000001', 'news-feed', 'News feed', 'Testland News', 'news_media', 'feed', 'https://feeds.news.zz.test/rss',
          '{news.zz.test}', 'Public information act s.3', 'https://news.zz.test/terms', true, current_date, 'B', 3, 3600, 10)$$,
  '23514', 'the endpoint''s host must be one of the allowed hosts');
SELECT test.fails($$INSERT INTO national.public_sources (environment_id, code, name, publisher, source_type, collector_type, endpoint_url, allowed_hosts,
    legal_basis, terms_reference, terms_permit_automated, terms_reviewed_on, reliability, credibility_baseline, min_interval_seconds, max_requests_per_hour)
  VALUES ('e0000000-0000-0000-0000-000000000001', 'news-api', 'News API', 'Testland News', 'news_media', 'platform_api', 'https://api.news.zz.test/',
          '{api.news.zz.test}', 'Public information act s.3', 'https://news.zz.test/terms', true, current_date, 'B', 3, 3600, 10)$$,
  '23514', 'a platform API collector is only for an official platform API source with its platform');
SELECT test.succeeds($$INSERT INTO national.public_sources (id, environment_id, code, name, publisher, source_type, collector_type, endpoint_url, allowed_hosts,
    legal_basis, terms_reference, terms_permit_automated, terms_reviewed_on, language, reliability, credibility_baseline, min_interval_seconds, max_requests_per_hour)
  VALUES ('f0000000-0000-0000-0000-0000000034f1', 'e0000000-0000-0000-0000-000000000001', 'news-feed', 'News feed', 'Testland News', 'news_media', 'feed',
          'https://feeds.news.zz.test/rss', '{FEEDS.news.zz.test}', 'Public information act s.3', 'https://news.zz.test/terms', true, current_date, 'en', 'B', 3,
          3600, 10)$$, 'a national administrator drafts a feed with its legal basis and terms');
SELECT test.ok((SELECT created_by = '99999999-0000-0000-0000-0000000034b1' AND allowed_hosts = '{feeds.news.zz.test}' AND status = 'draft'
                  FROM national.public_sources WHERE id = 'f0000000-0000-0000-0000-0000000034f1'), 'it records its author, with hosts in lower case');
SELECT test.succeeds($$INSERT INTO national.public_sources (id, environment_id, code, name, publisher, source_type, collector_type, endpoint_url, allowed_hosts,
    legal_basis, terms_reference, terms_permit_automated, terms_reviewed_on, reliability, credibility_baseline, min_interval_seconds, max_requests_per_hour)
  VALUES ('f0000000-0000-0000-0000-0000000034f2', 'e0000000-0000-0000-0000-000000000001', 'portal', 'Portal pages', 'Testland Portal', 'public_web', 'web_page',
          'https://portal.zz.test/notices', '{portal.zz.test}', 'Public information act s.3', 'https://portal.zz.test/terms (forbids automated access)', false,
          current_date, 'C', 3, 3600, 10)$$, 'an entry whose terms forbid automated collection can be recorded as such');
SELECT test.fails($$UPDATE national.public_sources SET status = 'approved' WHERE id = 'f0000000-0000-0000-0000-0000000034f1'$$,
  '42501', 'a national administrator cannot approve automated collection');
RESET ROLE;
SELECT test.as_staff('thyron_platform_admin', '99999999-0000-0000-0000-0000000034b1', NULL);
SELECT test.fails($$UPDATE national.public_sources SET status = 'approved' WHERE id = 'f0000000-0000-0000-0000-0000000034f1'$$,
  '23514', 'the author never approves their own entry');
RESET ROLE;
SELECT test.as_staff('thyron_platform_admin', '99999999-0000-0000-0000-0000000034a1', NULL);
SELECT test.fails($$UPDATE national.public_sources SET status = 'approved' WHERE id = 'f0000000-0000-0000-0000-0000000034f2'$$,
  '23514', 'no entry whose terms forbid automated collection is approved (no scraping where terms forbid it)');
SELECT test.succeeds($$UPDATE national.public_sources SET status = 'approved' WHERE id = 'f0000000-0000-0000-0000-0000000034f1'$$,
  'a THYRON super administrator who did not draft it approves it');
SELECT test.ok((SELECT approved_by = '99999999-0000-0000-0000-0000000034a1' AND approved_at IS NOT NULL FROM national.public_sources
                 WHERE id = 'f0000000-0000-0000-0000-0000000034f1'), 'the approval names the approver');
SELECT test.fails($$UPDATE national.public_sources SET endpoint_url = 'https://feeds.news.zz.test/all' WHERE id = 'f0000000-0000-0000-0000-0000000034f1'$$,
  '23514', 'a reviewed entry is never edited: a change is a new entry');
SELECT test.fails($$UPDATE national.public_sources SET terms_permit_automated = false WHERE id = 'f0000000-0000-0000-0000-0000000034f1'$$,
  '23514', 'nor its terms review');
SELECT test.fails($$UPDATE national.public_sources SET max_requests_per_hour = 100 WHERE id = 'f0000000-0000-0000-0000-0000000034f1'$$,
  '23514', 'its limits are never relaxed');
SELECT test.succeeds($$UPDATE national.public_sources SET min_interval_seconds = 60 * 60 * 2, max_requests_per_hour = 5
  WHERE id = 'f0000000-0000-0000-0000-0000000034f1'$$, 'but can be made stricter');
SELECT test.fails($$DELETE FROM national.public_sources WHERE id = 'f0000000-0000-0000-0000-0000000034f1'$$, '42501', 'an entry is never deleted');
RESET ROLE;
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-0000000034d1');
SELECT test.ok((SELECT count(*) FROM national.public_sources WHERE environment_id = 'e0000000-0000-0000-0000-000000000001') = 1,
  'customers see reviewed entries, never drafts');
SELECT test.fails($$INSERT INTO national.public_sources (environment_id, code, name, publisher, source_type, collector_type, endpoint_url, allowed_hosts,
    legal_basis, terms_reference, terms_permit_automated, terms_reviewed_on, reliability, credibility_baseline, min_interval_seconds, max_requests_per_hour)
  VALUES ('e0000000-0000-0000-0000-000000000001', 'own', 'Own', 'Own', 'public_web', 'web_page', 'https://own.zz.test/', '{own.zz.test}', 'None given at all',
          'None given at all', true, current_date, 'A', 1, 3600, 10)$$, '42501', 'customers cannot write the registry');

-- ---------------------------------------------------------------- the collection switch
SELECT test.fails($$INSERT INTO intelligence.sources (tenant_id, workspace_id, source_type, name, access_terms, reliability, public_source_id, collection_enabled)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'news_media', 'News', 'Registry entry news-feed', 'B',
          'f0000000-0000-0000-0000-0000000034f1', true)$$, '23514', 'a source is registered with collection off');
SELECT test.fails($$INSERT INTO intelligence.sources (tenant_id, workspace_id, source_type, name, access_terms, reliability, public_source_id)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'public_web', 'News', 'Registry entry news-feed', 'B',
          'f0000000-0000-0000-0000-0000000034f1')$$, '23514', 'its type must match the registry entry''s');
SELECT test.fails($$INSERT INTO intelligence.sources (tenant_id, workspace_id, source_type, name, access_terms, reliability, public_source_id)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'public_web', 'Portal', 'Registry entry portal', 'C',
          'f0000000-0000-0000-0000-0000000034f2')$$, '23514', 'an entry that is not approved cannot be linked');
INSERT INTO intelligence.sources (id, tenant_id, workspace_id, source_type, name, access_terms, reliability, public_source_id)
VALUES ('a0000000-0000-0000-0000-000000340051', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'news_media',
        'News', 'Registry entry news-feed', 'B', 'f0000000-0000-0000-0000-0000000034f1');
SELECT test.ok((SELECT NOT collection_enabled FROM intelligence.sources WHERE id = 'a0000000-0000-0000-0000-000000340051'), 'collection is off by default');
RESET ROLE;
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-000000000003');
SELECT test.fails($$UPDATE intelligence.sources SET collection_enabled = true WHERE id = 'a0000000-0000-0000-0000-000000340051'$$,
  '42501', 'an investigator cannot turn collection on');
SELECT test.fails($$SELECT set_config('thyron.collector_follow', 'on', true); UPDATE intelligence.sources SET collection_enabled = true
  WHERE id = 'a0000000-0000-0000-0000-000000340051'$$, '42501', 'nor by setting the registry''s follow-up flag');
RESET ROLE;
SELECT set_config('thyron.collector_follow', '', true);
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-0000000034d1');
SELECT test.succeeds($$UPDATE intelligence.sources SET collection_enabled = true WHERE id = 'a0000000-0000-0000-0000-000000340051'$$,
  'the workspace''s administrator turns collection on');
SELECT test.ok((SELECT collection_enabled AND collection_enabled_by = '11111111-0000-0000-0000-0000000034d1' FROM intelligence.sources
                 WHERE id = 'a0000000-0000-0000-0000-000000340051'), 'and is recorded as having done so');
SELECT test.fails($$UPDATE intelligence.sources SET public_source_id = NULL WHERE id = 'a0000000-0000-0000-0000-000000340051'$$,
  '23514', 'the registry entry of a source never changes');
SELECT test.fails($$INSERT INTO intelligence.collection_runs (tenant_id, workspace_id, source_id, public_source_id, collector_type, started_at, outcome)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-000000340051',
          'f0000000-0000-0000-0000-0000000034f1', 'feed', now(), 'collected')$$, '42501', 'people never write collection runs');
-- An active task for the source's workspace.
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-000000000003');
INSERT INTO intelligence.collection_tasks (id, tenant_id, workspace_id, module_code, purpose, query_definition, ends_at, created_by)
VALUES ('a0000000-0000-0000-0000-0000003400c1', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'psi',
        'Flood information in public news', '{"topics": ["flood"]}', now() + interval '7 days', '11111111-0000-0000-0000-000000000003');
RESET ROLE;

-- ---------------------------------------------------------------- the worker's queue
SET LOCAL ROLE thyron_worker;
SELECT set_config('app.tenant_id', '', true), set_config('app.workspace_id', '', true);
SELECT test.ok((SELECT count(*) FROM intelligence.claim_due_sources(10)) = 0, 'a source whose workspace has no active task is not due');
RESET ROLE;
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-000000000003');
UPDATE intelligence.collection_tasks SET status = 'active' WHERE id = 'a0000000-0000-0000-0000-0000003400c1';
RESET ROLE;
SET LOCAL ROLE thyron_worker;
SELECT set_config('app.tenant_id', '', true), set_config('app.workspace_id', '', true), set_config('app.actor_id', '', true);
SELECT test.ok((SELECT count(*) FROM intelligence.claim_due_sources(10)) = 1, 'once a task is active the source is due, and claimed');
SELECT test.ok((SELECT count(*) FROM intelligence.claim_due_sources(10)) = 0, 'a claimed source is not handed out again before it is due');
SELECT test.ok((SELECT count(*) FROM intelligence.collecting_tasks('a0000000-0000-0000-0000-000000340051')) = 0, 'without tenant context a source serves no task');
SELECT set_config('app.tenant_id', 'a0000000-0000-0000-0000-000000000000', true), set_config('app.workspace_id', 'a0000000-0000-0000-0000-00000000a002', true),
       set_config('app.scope', 'workspace', true);
SELECT test.fails($$SELECT * FROM intelligence.claim_due_sources(10)$$, '42501', 'the queue is read only without tenant context');
SELECT test.ok((SELECT array_agg(task_id) FROM intelligence.collecting_tasks('a0000000-0000-0000-0000-000000340051')) = '{a0000000-0000-0000-0000-0000003400c1}',
  'in the tenant''s context, the source serves the workspace''s active task');
SELECT test.ok((SELECT NOT duplicate AND observation_id IS NOT NULL FROM intelligence.record_collected_item('a0000000-0000-0000-0000-0000003400c1',
  'a0000000-0000-0000-0000-000000340051', now(), 'en', 'worm://evidence/a0000000-0000-0000-0000-000000000000/' || repeat('a', 64), repeat('a', 64),
  'Flood warning issued', 3::smallint, false)), 'a collected item becomes an observation');
SELECT test.ok((SELECT duplicate AND observation_id IS NULL FROM intelligence.record_collected_item('a0000000-0000-0000-0000-0000003400c1',
  'a0000000-0000-0000-0000-000000340051', now(), 'en', 'worm://evidence/a0000000-0000-0000-0000-000000000000/' || repeat('a', 64), repeat('a', 64),
  'Flood warning issued', 3::smallint, false)), 'the same content again is a duplicate and records nothing');
SELECT test.ok((SELECT count(*) FROM intelligence.observations WHERE collection_task_id = 'a0000000-0000-0000-0000-0000003400c1') = 1, 'one observation');
SELECT test.ok(intelligence.record_collection_run('a0000000-0000-0000-0000-000000340051', now() - interval '2 seconds', 'collected', NULL, 200, 1200, 2, 2, 1, 1, 0, 0,
  NULL, '"v1"', NULL) IS NOT NULL, 'the worker records the run');
SELECT test.ok((SELECT consecutive_failures = 0 AND etag = '"v1"' AND last_outcome = 'collected' AND next_due_at > now() + interval '59 minutes'
                  FROM intelligence.collector_state WHERE source_id = 'a0000000-0000-0000-0000-000000340051'),
  'a success keeps the validators and the source is next due after its minimum interval');
SELECT intelligence.record_collection_run('a0000000-0000-0000-0000-000000340051', now(), 'failed', 'http_error', 503, 0, 1, 0, 0, 0, 0, 0, 'Service unavailable', NULL, NULL);
SELECT intelligence.record_collection_run('a0000000-0000-0000-0000-000000340051', now(), 'refused', 'robots_disallowed', 200, 0, 1, 0, 0, 0, 0, 0, NULL, NULL, NULL);
SELECT test.ok((SELECT consecutive_failures = 2 AND etag = '"v1"' AND last_reason_code = 'robots_disallowed' AND next_due_at > now() + interval '3 hours 59 minutes'
                  FROM intelligence.collector_state WHERE source_id = 'a0000000-0000-0000-0000-000000340051'),
  'failures and refusals back off, doubling the interval each time');
SELECT test.fails($$SELECT intelligence.record_collection_run('a0000000-0000-0000-0000-000000340051', now(), 'failed', NULL, NULL, 0, 0, 0, 0, 0, 0, 0, NULL, NULL, NULL)$$,
  '23514', 'a failed run names its reason');
SELECT test.fails($$UPDATE intelligence.collection_runs SET outcome = 'collected'$$, '42501', 'runs are append-only, even for the worker');
SELECT test.ok((SELECT count(*) FROM intelligence.collection_runs WHERE source_id = 'a0000000-0000-0000-0000-000000340051') = 3, 'three runs recorded');
RESET ROLE;

-- ---------------------------------------------------------------- suspension stops collection
SELECT test.as_staff('thyron_national_admin', '99999999-0000-0000-0000-0000000034b1', 'e0000000-0000-0000-0000-000000000001');
SELECT test.fails($$UPDATE national.public_sources SET status = 'suspended' WHERE id = 'f0000000-0000-0000-0000-0000000034f1'$$,
  '23514', 'a suspension gives its reason');
SELECT test.succeeds($$UPDATE national.public_sources SET status = 'suspended', status_reason = 'The publisher changed its terms of use'
  WHERE id = 'f0000000-0000-0000-0000-0000000034f1'$$, 'a national administrator suspends an entry at once');
RESET ROLE;
SELECT test.ok((SELECT NOT collection_enabled FROM intelligence.sources WHERE id = 'a0000000-0000-0000-0000-000000340051'),
  'and every workspace source linked to it stops collecting');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-0000000034d1');
SELECT test.fails($$UPDATE intelligence.sources SET collection_enabled = true WHERE id = 'a0000000-0000-0000-0000-000000340051'$$,
  '23514', 'collection cannot be turned on again while the entry is suspended');
SELECT test.succeeds($$UPDATE intelligence.sources SET status = 'paused' WHERE id = 'a0000000-0000-0000-0000-000000340051'$$, 'the source can still be paused');
RESET ROLE;
SELECT test.as_staff('thyron_platform_admin', '99999999-0000-0000-0000-0000000034a2', NULL);
SELECT test.succeeds($$UPDATE national.public_sources SET status = 'withdrawn', status_reason = 'Replaced by a new entry under the new terms'
  WHERE id = 'f0000000-0000-0000-0000-0000000034f1'$$, 'an entry is withdrawn');
SELECT test.fails($$UPDATE national.public_sources SET status = 'approved' WHERE id = 'f0000000-0000-0000-0000-0000000034f1'$$,
  '23514', 'a withdrawn entry is final');
RESET ROLE;
ROLLBACK;
