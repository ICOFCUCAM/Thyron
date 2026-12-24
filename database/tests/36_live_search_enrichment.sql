-- Milestone M21 workstream A (migrations 0042 and 0043): the live change
-- feed and server-side search, and the enrichment of observations
-- (entities, fingerprints, narrative clusters, coordination signals,
-- machine translation, source credibility, watchlists), with the feature
-- switches that keep coordination signals and translation off by default.
-- Every new table: cross-tenant and cross-workspace denial.
BEGIN;
-- Migration 0058 (M22): the sensitive use cases of M21 also need an approved ethics review; these tests are about each capability's own rules.
INSERT INTO compliance.ethics_reviews (tenant_id, use_case, purpose, safeguards, reviewers, requested_by, status, decided_at)
SELECT 'a0000000-0000-0000-0000-000000000000', u, 'Approved before this test file runs (fixture)', 'Recorded by the fixture of this test file',
       '{11111111-0000-0000-0000-000000000002}', '11111111-0000-0000-0000-000000000001', 'approved', now()
  FROM unnest(ARRAY['coordinated_activity', 'forensic_web_capture', 'individual_watchlists', 'guest_access']) u;
INSERT INTO identity.users (id, external_identity_id, email, display_name) VALUES
  ('11111111-0000-0000-0000-0000000036a1', 'idp|m21-analyst',  'm21-an@a.test', 'Analyst A (Intelligence)'),
  ('11111111-0000-0000-0000-0000000036a2', 'idp|m21-owner',    'm21-ow@a.test', 'Tenant owner A'),
  ('11111111-0000-0000-0000-0000000036a3', 'idp|m21-admin',    'm21-ad@a.test', 'Administrator A (Intelligence)'),
  ('11111111-0000-0000-0000-0000000036a4', 'idp|m21-comms',    'm21-cm@a.test', 'Analyst A (Communications)');
INSERT INTO identity.memberships (tenant_id, user_id, workspace_id, role_code) VALUES
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-0000000036a1', 'a0000000-0000-0000-0000-00000000a002', 'analyst'),
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-0000000036a2', NULL, 'tenant_owner'),
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-0000000036a3', 'a0000000-0000-0000-0000-00000000a002', 'client_admin'),
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-0000000036a4', 'a0000000-0000-0000-0000-00000000a001', 'analyst');
INSERT INTO commercial.module_entitlements (tenant_id, licence_id, module_code)
SELECT 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-0000000e0001', m FROM unnest(ARRAY['psi']) AS m;
INSERT INTO intelligence.sources (id, tenant_id, workspace_id, source_type, name, access_terms, reliability) VALUES
  ('a0000000-0000-0000-0000-0000003600b1', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'news_media',
   'Testland Courier', 'Licensed feed, internal use', 'B'),
  ('a0000000-0000-0000-0000-0000003600b2', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'official_platform_api',
   'Ministry of Water account', 'Platform terms', 'A');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-000000000003');
INSERT INTO intelligence.collection_tasks (id, tenant_id, workspace_id, module_code, purpose, query_definition, ends_at, created_by)
VALUES ('a0000000-0000-0000-0000-0000003600d1', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'psi',
        'Water supply narratives', '{"topics": ["water"]}', now() + interval '7 days', '11111111-0000-0000-0000-000000000003');
UPDATE intelligence.collection_tasks SET status = 'active' WHERE id = 'a0000000-0000-0000-0000-0000003600d1';
RESET ROLE;

-- The worker records three observations: two about the reservoir narrative, one with personal data.
SELECT test.as_actor('thyron_worker', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', NULL);
CREATE TEMP TABLE m21 (n int, id uuid) ON COMMIT DROP;
GRANT ALL ON m21 TO PUBLIC;
INSERT INTO m21 SELECT g, (SELECT observation_id FROM intelligence.record_observation('a0000000-0000-0000-0000-0000003600d1',
  CASE WHEN g = 2 THEN 'a0000000-0000-0000-0000-0000003600b2'::uuid ELSE 'a0000000-0000-0000-0000-0000003600b1'::uuid END, now(), 'en',
  'obj://m21/' || g, repeat(to_hex(g + 20), 32),
  CASE g WHEN 1 THEN 'Reservoir contamination rumours spread in Testland' WHEN 2 THEN 'Ministry denies reservoir contamination rumours'
         ELSE 'A named resident complains about the water' END, 2::smallint, g = 3)) FROM generate_series(1, 3) g;
RESET ROLE;

-- ---------------------------------------------------------------- the live change feed (0042)
SELECT test.ok((SELECT count(*) = 3 FROM events.outbox WHERE event_type = 'intelligence.live.changed' AND payload ->> 'kind' = 'observation'
                  AND payload ->> 'change' = 'created' AND payload ? 'object_id' AND (SELECT count(*) FROM jsonb_object_keys(payload)) = 3),
  'each new observation announces a live change carrying its kind, change and identifier only');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-0000000036a1');
SELECT test.fails($$SELECT intelligence.record_live_change(gen_random_uuid(), 'a0000000-0000-0000-0000-00000000a002', 'alert', 'created', gen_random_uuid())$$,
  '42501', 'the application does not write the live feed');
SELECT test.fails($$INSERT INTO intelligence.live_changes (tenant_id, workspace_id, event_id, kind, change, object_id)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', gen_random_uuid(), 'alert', 'created', gen_random_uuid())$$,
  '42501', 'nor inserts into it');
RESET ROLE;
CREATE TEMP TABLE m21_live ON COMMIT DROP AS
  SELECT id, workspace_id, (payload ->> 'object_id')::uuid AS object_id FROM events.outbox WHERE event_type = 'intelligence.live.changed';
GRANT ALL ON m21_live TO PUBLIC;
SELECT test.as_actor('thyron_worker', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', NULL);
SELECT test.ok((SELECT count(*) = 3 FROM (SELECT intelligence.record_live_change(o.id, o.workspace_id, 'observation', 'created', o.object_id)
                  FROM m21_live o) x),
  'the relay''s subscriber records each change for every replica');
SELECT test.ok((SELECT intelligence.record_live_change(o.id, o.workspace_id, 'observation', 'created', o.object_id) IS NULL
                  FROM m21_live o LIMIT 1),
  'a change delivered twice is recorded once');
RESET ROLE;
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-0000000036a1');
SELECT test.ok((SELECT count(*) = 3 FROM intelligence.live_changes), 'the workspace reads its own changes');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-0000000036a4');
SELECT test.ok((SELECT count(*) = 0 FROM intelligence.live_changes), 'another workspace of the tenant does not');
SELECT test.as_actor('thyron_app', 'b0000000-0000-0000-0000-000000000000', 'b0000000-0000-0000-0000-00000000b001', '22222222-0000-0000-0000-000000000001');
SELECT test.ok((SELECT count(*) = 0 FROM intelligence.live_changes), 'another tenant does not');
RESET ROLE;

-- ---------------------------------------------------------------- search (0042)
SELECT test.ok(intelligence.ts_config_for('en') = 'english' AND intelligence.ts_config_for('fr-CA') = 'french'
               AND intelligence.ts_config_for('lg') = 'simple' AND intelligence.ts_config_for(NULL) = 'simple',
  'the text search configuration follows the language''s primary subtag, and is simple where none is installed (never a default language)');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-0000000036a1');
SELECT test.ok((SELECT count(*) = 2 AND bool_and(language = 'en' AND config = 'english') FROM intelligence.search_documents WHERE kind = 'observation'),
  'observations are indexed in their own language');
SELECT test.ok((SELECT count(*) = 2 FROM intelligence.search_documents WHERE kind = 'observation'
                  AND document @@ websearch_to_tsquery('english', 'contaminated reservoirs')),
  'a search finds both by stem');
SELECT test.ok(NOT EXISTS (SELECT 1 FROM intelligence.search_documents d JOIN m21 ON m21.id = d.object_id WHERE m21.n = 3),
  'an observation with personal data is not indexed');
SELECT test.ok((SELECT count(*) = 2 FROM intelligence.search_documents WHERE kind = 'source'), 'sources are indexed by name');
SELECT test.fails($$INSERT INTO intelligence.search_documents (tenant_id, workspace_id, kind, object_id, title, config, document)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'alert', gen_random_uuid(), 'x', 'simple', 'x')$$,
  '42501', 'the application does not write the index');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-0000000036a4');
SELECT test.ok((SELECT count(*) = 0 FROM intelligence.search_documents WHERE kind IN ('observation', 'source')), 'another workspace finds nothing of it');
SELECT test.as_actor('thyron_app', 'b0000000-0000-0000-0000-000000000000', 'b0000000-0000-0000-0000-00000000b001', '22222222-0000-0000-0000-000000000001');
SELECT test.ok((SELECT count(*) = 0 FROM intelligence.search_documents WHERE document @@ websearch_to_tsquery('simple', 'reservoir')),
  'another tenant finds nothing of it');
RESET ROLE;

-- ---------------------------------------------------------------- the enrichment queue (0043)
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-0000000036a1');
SELECT test.ok((SELECT count(*) = 3 FROM intelligence.enrichment_queue), 'every new observation is queued for enrichment');
SELECT test.fails($$SELECT * FROM intelligence.claim_enrichment(10)$$, '42501', 'the application cannot claim enrichment work');
RESET ROLE;
SELECT test.as_actor('thyron_worker', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', NULL);
SELECT test.fails($$SELECT * FROM intelligence.claim_enrichment(10)$$, '42501', 'nor can the worker inside a tenant''s context');
RESET ROLE;
SELECT test.as_actor('thyron_worker', NULL, NULL, NULL);
SELECT test.ok((SELECT count(*) = 3 AND bool_and(attempts = 1) FROM intelligence.claim_enrichment(10)), 'the worker claims the due items across tenants');
SELECT test.ok((SELECT count(*) = 0 FROM intelligence.claim_enrichment(10)), 'a claimed item is leased, not claimed again at once');
SELECT test.ok((SELECT pending = 3 AND failed = 0 FROM intelligence.enrichment_health()), 'the queue''s health counts what waits');
RESET ROLE;

-- ---------------------------------------------------------------- entities: people are personal data
SELECT test.as_actor('thyron_worker', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', NULL);
SELECT test.ok((SELECT count(*) >= 1 FROM intelligence.place_gazetteer() WHERE country_code = 'ZZ'), 'the gazetteer holds the country''s names');
SELECT test.fails($$INSERT INTO intelligence.observation_entities (tenant_id, workspace_id, observation_id, entity_type, value, personal_data, method)
  SELECT 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', id, 'person', 'Jane Citizen', false, 'rules' FROM m21 WHERE n = 3$$,
  '23514', 'a person is always personal data');
SELECT test.fails($$INSERT INTO intelligence.observation_entities (tenant_id, workspace_id, observation_id, entity_type, value, country_code, personal_data, method)
  SELECT 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', id, 'organisation', 'Ministry of Water', 'ZZ', false, 'rules' FROM m21 WHERE n = 2$$,
  '23514', 'only a place names a country');
SELECT test.succeeds($$INSERT INTO intelligence.observation_entities (tenant_id, workspace_id, observation_id, entity_type, value, country_code, personal_data, method)
  SELECT 'a0000000-0000-0000-0000-000000000000'::uuid, 'a0000000-0000-0000-0000-00000000a002'::uuid, id, e.t, e.v, e.c, e.p, 'rules' FROM m21,
    (VALUES ('place', 'Testland', 'ZZ', false), ('organisation', 'Ministry of Water', NULL, false)) e(t, v, c, p) WHERE n = 2
  UNION ALL
  SELECT 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', id, 'person', 'Jane Citizen', NULL, true, 'rules' FROM m21 WHERE n = 3$$,
  'the worker records a place, an organisation and a person');
RESET ROLE;
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-0000000036a1');
SELECT test.ok((SELECT count(*) = 3 FROM intelligence.observation_entities), 'an analyst sees people, organisations and places');
SELECT test.fails($$INSERT INTO intelligence.observation_entities (tenant_id, workspace_id, observation_id, entity_type, value, personal_data, method)
  SELECT 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', id, 'place', 'Elsewhere', false, 'rules' FROM m21 WHERE n = 1$$,
  '42501', 'people do not write entities');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-0000000036a3');
SELECT test.ok((SELECT count(*) = 2 AND bool_and(entity_type <> 'person') FROM intelligence.observation_entities),
  'a role that may not read personal data does not see the person');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-0000000036a4');
SELECT test.ok((SELECT count(*) = 0 FROM intelligence.observation_entities), 'another workspace sees none');
SELECT test.as_actor('thyron_app', 'b0000000-0000-0000-0000-000000000000', 'b0000000-0000-0000-0000-00000000b001', '22222222-0000-0000-0000-000000000001');
SELECT test.ok((SELECT count(*) = 0 FROM intelligence.observation_entities), 'another tenant sees none');
RESET ROLE;

-- ---------------------------------------------------------------- fingerprints and narrative clusters
SELECT test.as_actor('thyron_worker', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', NULL);
SELECT test.succeeds($$INSERT INTO intelligence.observation_fingerprints (tenant_id, workspace_id, observation_id, source_id, observed_at, simhash, terms,
    duplicate_of, distance)
  SELECT 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', o.id, o.source_id, o.observed_at, 42 + m21.n,
         CASE WHEN m21.n = 3 THEN '{}'::text[] ELSE '{reservoir,contamination,rumours}' END,
         CASE WHEN m21.n = 2 THEN (SELECT id FROM m21 WHERE n = 1) END, CASE WHEN m21.n = 2 THEN 3 END
    FROM m21 JOIN intelligence.observations o ON o.id = m21.id$$, 'the worker fingerprints every observation');
SELECT test.fails($$INSERT INTO intelligence.observation_fingerprints (tenant_id, workspace_id, observation_id, source_id, observed_at, simhash, duplicate_of)
  SELECT 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', gen_random_uuid(), source_id, now(), 1, id
    FROM intelligence.observations LIMIT 1$$, '23514', 'a duplicate names its distance');
INSERT INTO intelligence.narrative_clusters (id, tenant_id, workspace_id, label, shared_terms, first_seen, last_seen)
VALUES ('a0000000-0000-0000-0000-0000003600c1', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'reservoir contamination',
        '{reservoir,contamination}', now(), now());
INSERT INTO intelligence.cluster_members (tenant_id, workspace_id, observation_id, cluster_id, similarity)
SELECT 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', id, 'a0000000-0000-0000-0000-0000003600c1', 0.8 FROM m21 WHERE n IN (1, 2);
SELECT intelligence.recount_cluster('a0000000-0000-0000-0000-0000003600c1');
INSERT INTO intelligence.cluster_changes (tenant_id, workspace_id, cluster_id, change, detail)
VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-0000003600c1', 'created', '{"observations": 2}');
SELECT test.ok((SELECT observation_count = 2 AND source_count = 2 AND status = 'proposed' AND created_by = 'worker' FROM intelligence.narrative_clusters),
  'the worker proposes a cluster explained by its terms and its two sources');
RESET ROLE;
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-0000000036a3');
SELECT test.fails($$UPDATE intelligence.narrative_clusters SET label = 'Other' WHERE id = 'a0000000-0000-0000-0000-0000003600c1'$$,
  '42501', 'an administrator does not review narratives');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-0000000036a1');
SELECT test.succeeds($$UPDATE intelligence.narrative_clusters SET label = 'Reservoir contamination rumour', status = 'confirmed'
  WHERE id = 'a0000000-0000-0000-0000-0000003600c1'$$, 'an analyst confirms and renames a cluster');
SELECT test.ok((SELECT reviewed_by = '11111111-0000-0000-0000-0000000036a1' FROM intelligence.narrative_clusters), 'recorded as the analyst');
SELECT test.succeeds($$INSERT INTO intelligence.cluster_changes (tenant_id, workspace_id, cluster_id, change, detail, reason)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-0000003600c1', 'renamed',
          '{"label": "Reservoir contamination rumour"}', 'Clearer name for the briefing')$$, 'and the change is recorded');
SELECT test.ok((SELECT actor_id = '11111111-0000-0000-0000-0000000036a1' FROM intelligence.cluster_changes WHERE change = 'renamed'), 'in the analyst''s name');
SELECT test.fails($$INSERT INTO intelligence.cluster_members (tenant_id, workspace_id, observation_id, cluster_id, similarity)
  SELECT 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', id, 'a0000000-0000-0000-0000-0000003600c1', 1 FROM m21 WHERE n = 3$$,
  '42501', 'people do not add observations to clusters');
SELECT test.succeeds($$INSERT INTO intelligence.narrative_clusters (id, tenant_id, workspace_id, label, first_seen, last_seen)
  VALUES ('a0000000-0000-0000-0000-0000003600c2', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'Official denial', now(), now())$$,
  'an analyst splits off a cluster');
SELECT test.succeeds($$UPDATE intelligence.cluster_members SET cluster_id = 'a0000000-0000-0000-0000-0000003600c2'
  WHERE observation_id = (SELECT id FROM m21 WHERE n = 2)$$, 'and moves an observation into it');
SELECT test.succeeds($$UPDATE intelligence.narrative_clusters SET status = 'merged', merged_into = 'a0000000-0000-0000-0000-0000003600c1'
  WHERE id = 'a0000000-0000-0000-0000-0000003600c2'$$, 'then merges it back');
SELECT test.fails($$UPDATE intelligence.cluster_members SET cluster_id = 'a0000000-0000-0000-0000-0000003600c2'
  WHERE observation_id = (SELECT id FROM m21 WHERE n = 1)$$, '23514', 'nothing moves into a merged cluster');
SELECT test.fails($$UPDATE intelligence.narrative_clusters SET label = 'Again' WHERE id = 'a0000000-0000-0000-0000-0000003600c2'$$,
  '23514', 'a merged cluster is final');
SELECT test.fails($$DELETE FROM intelligence.cluster_changes$$, '42501', 'the review history is never deleted');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-0000000036a4');
SELECT test.ok((SELECT count(*) FROM intelligence.narrative_clusters) + (SELECT count(*) FROM intelligence.cluster_members)
               + (SELECT count(*) FROM intelligence.cluster_changes) + (SELECT count(*) FROM intelligence.observation_fingerprints) = 0,
  'another workspace sees no clusters, members, changes or fingerprints');
SELECT test.as_actor('thyron_app', 'b0000000-0000-0000-0000-000000000000', 'b0000000-0000-0000-0000-00000000b001', '22222222-0000-0000-0000-000000000001');
SELECT test.ok((SELECT count(*) FROM intelligence.narrative_clusters) + (SELECT count(*) FROM intelligence.cluster_members)
               + (SELECT count(*) FROM intelligence.cluster_changes) + (SELECT count(*) FROM intelligence.observation_fingerprints) = 0,
  'another tenant sees none');
RESET ROLE;

-- ---------------------------------------------------------------- feature switches: both off by default
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-0000000036a1');
SELECT test.ok(NOT intelligence.feature_enabled('coordinated_activity') AND NOT intelligence.feature_enabled('machine_translation'),
  'coordinated-activity detection and machine translation are off by default');
SELECT test.fails($$SELECT intelligence.set_feature('machine_translation', true, 'Analyst wants it')$$, '42501', 'only a tenant owner switches a feature');
RESET ROLE;
SELECT test.as_actor('thyron_worker', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', NULL);
SELECT test.fails($$INSERT INTO intelligence.coordination_signals (tenant_id, workspace_id, signal_type, source_ids, observation_ids, window_start, window_end, explanation)
  SELECT 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'same_narrative',
         '{a0000000-0000-0000-0000-0000003600b1,a0000000-0000-0000-0000-0000003600b2}', array_agg(id), now() - interval '1 hour', now(), '{}'
    FROM m21 WHERE n IN (1, 2)$$, '42501', 'no coordination signal while the feature is off');
RESET ROLE;
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-0000000036a2', 'tenant');
SELECT test.fails($$SELECT intelligence.set_feature('coordinated_activity', true, 'Monitoring a coordinated campaign')$$,
  '42501', 'a tenant owner cannot switch on coordinated-activity detection where the country''s legal pack does not permit it');
RESET ROLE;
-- Counsel approves a new version of the intelligence-law profile that permits it (superseding version 1).
UPDATE national.jurisdiction_profiles SET review_status = 'superseded'
 WHERE jurisdiction_id = 'd0000000-0000-0000-0000-000000000001' AND profile_type = 'intelligence_law' AND version = 1;
INSERT INTO national.jurisdiction_profiles (jurisdiction_id, profile_type, version, rules, review_status, reviewed_by, reviewed_at, effective_from)
VALUES ('d0000000-0000-0000-0000-000000000001', 'intelligence_law', 2, '{"capabilities": {"coordinated_activity_detection": "permitted"}}', 'approved',
        'Counsel of record', now(), current_date);
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-0000000036a2', 'tenant');
SELECT test.ok((intelligence.set_feature('coordinated_activity', true, 'Monitoring a coordinated campaign') ->> 'enabled')::boolean,
  'where it permits it, the tenant owner switches it on, with a reason');
SELECT test.ok((SELECT changed_by = '11111111-0000-0000-0000-0000000036a2' FROM intelligence.feature_settings WHERE feature = 'coordinated_activity'),
  'the switch is recorded as the owner');
SELECT test.fails($$SELECT intelligence.set_feature('machine_translation', true, 'x')$$, '23514', 'a switch needs a reason');
SELECT test.ok((intelligence.set_feature('machine_translation', true, 'Sources in several languages') ->> 'enabled')::boolean,
  'the owner switches machine translation on');
SELECT test.fails($$UPDATE intelligence.feature_settings SET enabled = false$$, '42501', 'the switches'' history is append-only');
RESET ROLE;
SELECT test.as_actor('thyron_worker', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', NULL);
SELECT test.fails($$INSERT INTO intelligence.coordination_signals (tenant_id, workspace_id, signal_type, source_ids, observation_ids, window_start, window_end, explanation)
  SELECT 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'same_text',
         '{a0000000-0000-0000-0000-0000003600b1,a0000000-0000-0000-0000-0000003600b2}', array_agg(id), now() - interval '1 hour', now(), '{}'
    FROM m21 WHERE n IN (1, 3)$$, '23514', 'a signal is never built from personal data');
SELECT test.succeeds($$INSERT INTO intelligence.coordination_signals (tenant_id, workspace_id, cluster_id, signal_type, source_ids, observation_ids,
    window_start, window_end, explanation)
  SELECT 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-0000003600c1', 'same_narrative',
         '{a0000000-0000-0000-0000-0000003600b1,a0000000-0000-0000-0000-0000003600b2}', array_agg(id), now() - interval '1 hour', now(),
         '{"shared_terms": ["reservoir"], "sources": 2, "window_minutes": 60}'
    FROM m21 WHERE n IN (1, 2)$$, 'with the feature on, a signal about two sources on one narrative is recorded, explained');
RESET ROLE;
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-0000000036a1');
SELECT test.fails($$UPDATE intelligence.coordination_signals SET status = 'dismissed'$$, '23514', 'dismissing a signal needs a note');
SELECT test.succeeds($$UPDATE intelligence.coordination_signals SET status = 'dismissed', review_note = 'An official denial, not coordination'$$,
  'an analyst dismisses it with a note');
SELECT test.ok((SELECT reviewed_by = '11111111-0000-0000-0000-0000000036a1' FROM intelligence.coordination_signals), 'recorded as the analyst');

-- ---------------------------------------------------------------- machine translation
SELECT test.succeeds($$INSERT INTO intelligence.observation_translations (tenant_id, workspace_id, observation_id, target_language)
  SELECT 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', id, 'fr' FROM m21 WHERE n = 1$$,
  'with translation on, an analyst asks for a translation');
SELECT test.fails($$INSERT INTO intelligence.observation_translations (tenant_id, workspace_id, observation_id, target_language)
  SELECT 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', id, 'fr' FROM m21 WHERE n = 3$$,
  '23514', 'an observation holding personal data is never sent for translation');
SELECT test.fails($$UPDATE intelligence.observation_translations SET status = 'done', text = 'x', provider = 'p', region = 'r'$$,
  '42501', 'people do not write the translation');
RESET ROLE;
SELECT test.as_actor('thyron_worker', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', NULL);
SELECT test.fails($$UPDATE intelligence.observation_translations SET status = 'done', text = 'Rumeurs'$$, '23514', 'a translation names its provider and region');
SELECT test.succeeds($$UPDATE intelligence.observation_translations SET status = 'done', text = 'Rumeurs de contamination du réservoir',
  provider = 'simulator', region = 'test-region'$$, 'the worker writes it through the provider chain');
SELECT test.fails($$UPDATE intelligence.observation_translations SET text = 'Autre'$$, '23514', 'once');
SELECT test.ok((SELECT machine AND completed_at IS NOT NULL FROM intelligence.observation_translations), 'marked as machine-made');
SELECT test.ok((SELECT summary = 'Reservoir contamination rumours spread in Testland' FROM intelligence.observations o JOIN m21 ON m21.id = o.id WHERE n = 1),
  'the original is kept');
RESET ROLE;

-- ---------------------------------------------------------------- source credibility
SELECT test.as_actor('thyron_worker', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', NULL);
SELECT test.succeeds($$INSERT INTO intelligence.source_credibility (tenant_id, workspace_id, source_id, method, score, reasons)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-0000003600b1', 'computed', 62,
          '[{"code": "reliability", "value": "B"}]')$$, 'the worker computes a score with its reasons');
SELECT test.fails($$INSERT INTO intelligence.source_credibility (tenant_id, workspace_id, source_id, method, score, reason)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-0000003600b1', 'override', 90, 'Known good')$$,
  '42501', 'the worker does not override');
RESET ROLE;
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-0000000036a1');
SELECT test.fails($$INSERT INTO intelligence.source_credibility (tenant_id, workspace_id, source_id, method, score)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-0000003600b1', 'override', 90)$$,
  '23514', 'an override needs a reason');
SELECT test.fails($$INSERT INTO intelligence.source_credibility (tenant_id, workspace_id, source_id, method, score, reason)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-0000003600b1', 'computed', 90, 'Mine')$$,
  '42501', 'people do not write computed scores');
SELECT test.succeeds($$INSERT INTO intelligence.source_credibility (tenant_id, workspace_id, source_id, method, score, reason)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-0000003600b1', 'override', 85,
          'Verified by the desk over six months')$$, 'an analyst overrides with a reason');
SELECT test.ok((SELECT score = 85 AND method = 'override' AND computed_score = 62 AND actor_id = '11111111-0000-0000-0000-0000000036a1'
                  FROM intelligence.current_credibility('a0000000-0000-0000-0000-0000003600b1')), 'the override is in force, the computed score kept beside it');
SELECT test.succeeds($$INSERT INTO intelligence.source_credibility (tenant_id, workspace_id, source_id, method, reason)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-0000003600b1', 'override_cleared',
          'Back to the computed score')$$, 'and clears it');
SELECT test.ok((SELECT score = 62 AND method = 'computed' FROM intelligence.current_credibility('a0000000-0000-0000-0000-0000003600b1')),
  'the computed score is in force again');
SELECT test.fails($$DELETE FROM intelligence.source_credibility$$, '42501', 'the history is kept');

-- ---------------------------------------------------------------- watchlists
SELECT test.succeeds($$INSERT INTO intelligence.watchlists (id, tenant_id, workspace_id, name, alert_severity)
  VALUES ('a0000000-0000-0000-0000-0000003600e1', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'Water supply', 'medium')$$,
  'an analyst keeps a watchlist');
SELECT test.succeeds($$INSERT INTO intelligence.watchlist_entries (tenant_id, workspace_id, watchlist_id, entry_type, value)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-0000003600e1', 'term', 'reservoir')$$,
  'of terms');
SELECT test.succeeds($$INSERT INTO intelligence.watchlist_entries (tenant_id, workspace_id, watchlist_id, entry_type, value, source_id)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-0000003600e1', 'official_account',
          'Ministry of Water account', 'a0000000-0000-0000-0000-0000003600b2')$$, 'and official accounts');
SELECT test.fails($$INSERT INTO intelligence.watchlist_entries (tenant_id, workspace_id, watchlist_id, entry_type, value)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-0000003600e1', 'individual', 'Jane Citizen')$$,
  '42501', 'a private individual is never added without a legal authorisation');
RESET ROLE;
SET session_replication_role = replica;
INSERT INTO intelligence.legal_authorisations (id, tenant_id, workspace_id, reference, legal_basis, issuing_authority, purpose, permitted_modules,
    permits_individuals, subject_scope, valid_from, valid_until, recorded_by, document_ref, status, verified_by) VALUES
  ('a0000000-0000-0000-0000-0000003600a1', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'W-36', 'Act s.5', 'High Court',
   'Fraud inquiry', '{psi}', true, 'Named suspects', current_date, current_date + 30, '11111111-0000-0000-0000-000000000003', 'dms://w-36', 'active',
   '11111111-0000-0000-0000-000000000004'),
  ('a0000000-0000-0000-0000-0000003600a2', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'W-37', 'Act s.5', 'High Court',
   'Topics only', '{psi}', false, 'Topics', current_date, current_date + 30, '11111111-0000-0000-0000-000000000003', 'dms://w-37', 'active',
   '11111111-0000-0000-0000-000000000004');
SET session_replication_role = DEFAULT;
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-0000000036a1');
SELECT test.fails($$INSERT INTO intelligence.watchlist_entries (tenant_id, workspace_id, watchlist_id, entry_type, value, authorisation_id)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-0000003600e1', 'individual', 'Jane Citizen',
          'a0000000-0000-0000-0000-0000003600a1')$$, '42501', 'an analyst does not add a private individual, even under an authorisation');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-000000000003');
SELECT test.fails($$INSERT INTO intelligence.watchlist_entries (tenant_id, workspace_id, watchlist_id, entry_type, value, authorisation_id)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-0000003600e1', 'individual', 'Jane Citizen',
          'a0000000-0000-0000-0000-0000003600a2')$$, '42501', 'nor does an investigator under an authorisation that does not permit individuals');
SELECT test.succeeds($$INSERT INTO intelligence.watchlist_entries (tenant_id, workspace_id, watchlist_id, entry_type, value, authorisation_id)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-0000003600e1', 'individual', 'Jane Citizen',
          'a0000000-0000-0000-0000-0000003600a1')$$, 'an investigator adds one under an active authorisation that permits it');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-0000000036a1');
SELECT test.fails($$UPDATE intelligence.watchlist_entries SET removed_at = now() WHERE entry_type = 'individual'$$, '42501',
  'only an investigator removes an individual');
SELECT test.succeeds($$UPDATE intelligence.watchlist_entries SET removed_at = now() WHERE entry_type = 'term'$$, 'an analyst removes a term');
SELECT test.fails($$UPDATE intelligence.watchlists SET status = 'retired'$$, '23514', 'retiring a watchlist needs a reason');
SELECT test.fails($$DELETE FROM intelligence.watchlists$$, '42501', 'watchlists are never deleted');
RESET ROLE;
SELECT test.as_actor('thyron_worker', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', NULL);
SELECT test.succeeds($$INSERT INTO intelligence.watchlist_hits (tenant_id, workspace_id, watchlist_id, entry_id, observation_id)
  SELECT 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', e.watchlist_id, e.id, m21.id
    FROM intelligence.watchlist_entries e, m21 WHERE e.entry_type = 'official_account' AND m21.n = 2$$, 'the worker records a hit');
RESET ROLE;

-- ---------------------------------------------------------------- isolation of the rest
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-0000000036a4');
SELECT test.ok((SELECT count(*) FROM intelligence.enrichment_queue) + (SELECT count(*) FROM intelligence.coordination_signals)
               + (SELECT count(*) FROM intelligence.observation_translations) + (SELECT count(*) FROM intelligence.source_credibility)
               + (SELECT count(*) FROM intelligence.watchlists) + (SELECT count(*) FROM intelligence.watchlist_entries)
               + (SELECT count(*) FROM intelligence.watchlist_hits) = 0,
  'another workspace of the tenant sees no queue, signals, translations, scores or watchlists');
SELECT test.fails($$INSERT INTO intelligence.watchlists (tenant_id, workspace_id, name)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'Not mine')$$, '42501', 'nor writes into the other workspace');
SELECT test.as_actor('thyron_app', 'b0000000-0000-0000-0000-000000000000', 'b0000000-0000-0000-0000-00000000b001', '22222222-0000-0000-0000-000000000001');
SELECT test.ok((SELECT count(*) FROM intelligence.enrichment_queue) + (SELECT count(*) FROM intelligence.coordination_signals)
               + (SELECT count(*) FROM intelligence.observation_translations) + (SELECT count(*) FROM intelligence.source_credibility)
               + (SELECT count(*) FROM intelligence.watchlists) + (SELECT count(*) FROM intelligence.watchlist_entries)
               + (SELECT count(*) FROM intelligence.watchlist_hits) + (SELECT count(*) FROM intelligence.feature_settings) = 0,
  'another tenant sees none of them, nor tenant A''s switches');
SELECT test.ok(NOT intelligence.feature_enabled('machine_translation'), 'and its own features are still off');
RESET ROLE;

-- ---------------------------------------------------------------- retention: derived records follow the observation
SELECT test.as_actor('thyron_owner', NULL, NULL, NULL);
SELECT set_config('thyron.intel_maintenance', 'on', true);
UPDATE intelligence.observations SET content_ref = 'erased', summary = NULL, language = NULL, contains_personal_data = false, anonymised_at = now()
 WHERE id IN (SELECT id FROM m21 WHERE n = 1);
SELECT set_config('thyron.intel_maintenance', '', true);
RESET ROLE;
SELECT test.ok(NOT EXISTS (SELECT 1 FROM intelligence.observation_translations t JOIN m21 ON m21.id = t.observation_id WHERE n = 1)
               AND NOT EXISTS (SELECT 1 FROM intelligence.cluster_members t JOIN m21 ON m21.id = t.observation_id WHERE n = 1)
               AND (SELECT terms = '{}' FROM intelligence.observation_fingerprints t JOIN m21 ON m21.id = t.observation_id WHERE n = 1),
  'an anonymised observation keeps no translation, cluster membership or terms');
SELECT test.ok(NOT EXISTS (SELECT 1 FROM intelligence.search_documents t JOIN m21 ON m21.id = t.object_id WHERE n = 1), 'and leaves the search index');
SELECT test.ok((SELECT observation_count = 0 FROM intelligence.narrative_clusters WHERE id = 'a0000000-0000-0000-0000-0000003600c1'), 'its cluster is recounted');
SET session_replication_role = replica;
DELETE FROM intelligence.alerts WHERE observation_id IN (SELECT id FROM m21 WHERE n = 3);
SET session_replication_role = DEFAULT;
SELECT test.as_actor('thyron_owner', NULL, NULL, NULL);
SELECT set_config('thyron.intel_maintenance', 'on', true);
DELETE FROM intelligence.observations WHERE id IN (SELECT id FROM m21 WHERE n = 3);
SELECT set_config('thyron.intel_maintenance', '', true);
RESET ROLE;
SELECT test.ok(NOT EXISTS (SELECT 1 FROM intelligence.observation_entities e WHERE e.value = 'Jane Citizen')
               AND NOT EXISTS (SELECT 1 FROM intelligence.enrichment_queue q JOIN m21 ON m21.id = q.observation_id WHERE n = 3),
  'a deleted observation takes its entities and queue item with it');
ROLLBACK;
