-- Milestone M22 workstream C (migration 0063): search and observations at
-- national volume. On generated volumes (search documents and observations of
-- two tenants), the query plans of the API's roles use the indexes, and the
-- new search function returns exactly what M21's query returned, in the same
-- order, without crossing a tenant or workspace.
BEGIN;
-- ---------------------------------------------------------------- volume
-- 40,000 search documents: 90% tenant A (both workspaces), 10% tenant B; words w1..w5000, skewed so that
-- low numbers are common and high numbers rare. 'rarezz' is in 3 of 400 documents (each workspace has some).
INSERT INTO intelligence.search_documents (tenant_id, workspace_id, kind, object_id, title, language, config, document, occurred_at)
SELECT CASE WHEN g % 10 = 0 THEN 'b0000000-0000-0000-0000-000000000000'::uuid ELSE 'a0000000-0000-0000-0000-000000000000'::uuid END,
       CASE WHEN g % 10 = 0 THEN 'b0000000-0000-0000-0000-00000000b001'::uuid WHEN g % 2 = 0 THEN 'a0000000-0000-0000-0000-00000000a001'::uuid
            ELSE 'a0000000-0000-0000-0000-00000000a002'::uuid END,
       CASE WHEN g % 3 = 0 THEN 'alert' ELSE 'observation' END, gen_random_uuid(), 'generated ' || g, 'en', 'english',
       setweight(to_tsvector('simple', 'generated ' || g), 'A') ||
       to_tsvector('simple', array_to_string(ARRAY(SELECT 'w' || (1 + floor(random() * random() * 5000))::int FROM generate_series(1, 20) WHERE g > 0), ' ')
                              || CASE WHEN g % 400 IN (0, 1, 2) THEN ' rarezz' ELSE '' END),
       now() - make_interval(mins => g)
  FROM generate_series(1, 40000) g;
-- 44,000 observations without their triggers (volume only): 40,000 of tenant B over 400 days, 4,000 of tenant A.
INSERT INTO intelligence.sources (id, tenant_id, workspace_id, source_type, name, access_terms, reliability) VALUES
  ('a0000000-0000-0000-0000-0000005100b1', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'news_media', 'Volume A', 'Test terms', 'B'),
  ('b0000000-0000-0000-0000-0000005100b1', 'b0000000-0000-0000-0000-000000000000', 'b0000000-0000-0000-0000-00000000b001', 'news_media', 'Volume B', 'Test terms', 'B');
SET LOCAL session_replication_role = replica;
INSERT INTO intelligence.observations (tenant_id, workspace_id, source_id, observed_at, language, content_ref, content_sha256, summary, retention_until)
SELECT t, w, s, now() - make_interval(hours => g % 9600), 'en', 'obj://volume/' || g, repeat('a', 64), 'volume ' || g, current_date + 365
  FROM generate_series(1, 44000) g,
       LATERAL (SELECT CASE WHEN g <= 40000 THEN 'b0000000-0000-0000-0000-000000000000'::uuid ELSE 'a0000000-0000-0000-0000-000000000000'::uuid END AS t,
                       CASE WHEN g <= 40000 THEN 'b0000000-0000-0000-0000-00000000b001'::uuid ELSE 'a0000000-0000-0000-0000-00000000a001'::uuid END AS w,
                       CASE WHEN g <= 40000 THEN 'b0000000-0000-0000-0000-0000005100b1'::uuid ELSE 'a0000000-0000-0000-0000-0000005100b1'::uuid END AS s) x;
SET LOCAL session_replication_role = origin;
ANALYZE intelligence.search_documents;
ANALYZE intelligence.observations;
SELECT test.ok((SELECT count(*) FROM intelligence.search_documents) >= 40000 AND (SELECT count(*) FROM intelligence.observations) >= 44000,
  'representative volumes generated: 40,000 search documents and 44,000 observations of two tenants');

-- A plan as JSON text, run with the current role and context.
CREATE FUNCTION pg_temp.plan_of(stmt text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE j json;
BEGIN
  EXECUTE 'EXPLAIN (FORMAT JSON) ' || stmt INTO j;
  RETURN j::text;
END $$;

-- ---------------------------------------------------------------- the search plan
-- The search role's policy carries the match, so the GIN index is used under row-level security.
SELECT test.as_actor('thyron_search', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', NULL, 'workspace');
SELECT set_config('app.search_query', (websearch_to_tsquery('english', 'rarezz') || websearch_to_tsquery('simple', 'rarezz'))::text, true);
SELECT test.ok(pg_temp.plan_of($$SELECT d.object_id FROM intelligence.search_documents d WHERE d.kind = ANY ('{alert,observation}')
                                  ORDER BY ts_rank_cd(d.document, 'rarezz'::tsquery) DESC LIMIT 60$$) ~ 'search_documents_text',
  'the search role''s query reaches the full-text index (search_documents_text) under forced row-level security');
SELECT set_config('app.search_query', '', true);
SELECT test.ok(NOT EXISTS (SELECT 1 FROM intelligence.search_documents), 'without a query of its own, the search role reads no document');
RESET ROLE;
SELECT test.ok(NOT has_table_privilege('thyron_search', 'intelligence.observations', 'SELECT')
               AND NOT has_table_privilege('thyron_search', 'intelligence.search_documents', 'INSERT')
               AND NOT pg_has_role('thyron_app', 'thyron_search', 'USAGE') AND NOT pg_has_role('thyron_worker', 'thyron_search', 'USAGE')
               AND NOT (SELECT rolcanlogin OR rolbypassrls FROM pg_roles WHERE rolname = 'thyron_search'),
  'thyron_search reads the search documents only, cannot log in, bypasses nothing and has no member among the API''s roles');
SELECT test.ok((SELECT pg_get_userbyid(proowner) = 'thyron_search' AND prosecdef FROM pg_proc
                 WHERE oid = 'intelligence.search_matches(text, text, text[], timestamptz, timestamptz, integer)'::regprocedure),
  'intelligence.search_matches runs with the search role''s rights, not the owner''s');

-- ---------------------------------------------------------------- same results as M21's query
-- M21's matching step (core-api runSearch before 0063), as the reader.
CREATE FUNCTION pg_temp.m21_search(p_query text, p_config text, p_kinds text[], p_from timestamptz, p_to timestamptz, p_limit int) RETURNS uuid[]
LANGUAGE sql SET client_min_messages = warning AS $$
  WITH q AS (SELECT websearch_to_tsquery(p_config::regconfig, p_query) AS a, websearch_to_tsquery('simple', p_query) AS b)
  SELECT COALESCE(array_agg(object_id ORDER BY n), '{}') FROM (
    SELECT d.object_id, row_number() OVER (ORDER BY ts_rank_cd(d.document, q.a || q.b) DESC, d.occurred_at DESC NULLS LAST) AS n
      FROM intelligence.search_documents d, q
     WHERE d.kind = ANY (p_kinds) AND (d.document @@ q.a OR d.document @@ q.b) AND (numnode(q.a) > 0 OR numnode(q.b) > 0)
       AND (p_from IS NULL OR d.occurred_at >= p_from) AND (p_to IS NULL OR d.occurred_at < p_to)
     ORDER BY 2 LIMIT p_limit) x
$$;
CREATE FUNCTION pg_temp.m22_search(p_query text, p_config text, p_kinds text[], p_from timestamptz, p_to timestamptz, p_limit int) RETURNS uuid[]
LANGUAGE sql AS $$
  SELECT COALESCE(array_agg(object_id), '{}') FROM intelligence.search_matches(p_query, p_config, p_kinds, p_from, p_to, p_limit)
$$;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pg_temp TO PUBLIC;
DO $$
DECLARE c record; same int := 0; ws record;
BEGIN
  FOR ws IN SELECT * FROM (VALUES ('a0000000-0000-0000-0000-000000000000'::uuid, 'a0000000-0000-0000-0000-00000000a001'::uuid, 'workspace'),
                                  ('a0000000-0000-0000-0000-000000000000'::uuid, NULL::uuid, 'tenant'),
                                  ('b0000000-0000-0000-0000-000000000000'::uuid, 'b0000000-0000-0000-0000-00000000b001'::uuid, 'workspace')) v(t, w, s) LOOP
    PERFORM test.as_actor('thyron_app', ws.t, ws.w, NULL, ws.s);
    FOR c IN SELECT * FROM (VALUES ('rarezz', 'english', '{alert,observation}'::text[], NULL::timestamptz, NULL::timestamptz, 60),
                                   ('w4000 or w4999', 'english', '{observation}', NULL, NULL, 30),
                                   ('w1 w2', 'simple', '{alert,observation}', now() - interval '10 days', now() - interval '1 day', 60),
                                   ('"w3 w4" -w5', 'english', '{alert}', NULL, NULL, 15),
                                   ('the and', 'english', '{alert,observation}', NULL, NULL, 60)) q(query, cfg, kinds, f, t, lim) LOOP
      IF pg_temp.m21_search(c.query, c.cfg, c.kinds, c.f, c.t, c.lim) IS DISTINCT FROM pg_temp.m22_search(c.query, c.cfg, c.kinds, c.f, c.t, c.lim) THEN
        RAISE EXCEPTION 'FAIL: search_matches differs from M21''s query for "%" in %/%', c.query, ws.t, ws.s;
      END IF;
      same := same + 1;
    END LOOP;
    RESET ROLE;
  END LOOP;
  PERFORM test.ok(same = 15, 'search_matches returns exactly M21''s results in M21''s order (5 queries, 3 contexts: workspace, tenant-wide, another tenant)');
END $$;

-- ---------------------------------------------------------------- isolation
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', NULL, 'workspace');
SELECT test.ok((SELECT count(*) > 0 AND bool_and(workspace_id = 'a0000000-0000-0000-0000-00000000a001')
                  FROM intelligence.search_matches('rarezz', 'english', '{alert,observation}', NULL, NULL, 500)),
  'a workspace reader finds only its workspace''s documents');
SELECT test.ok(current_setting('app.search_query', true) = '', 'the query is cleared at the end of the search');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, NULL, 'tenant');
SELECT test.ok((SELECT count(DISTINCT workspace_id) = 2 FROM intelligence.search_matches('rarezz', 'english', '{alert,observation}', NULL, NULL, 500)),
  'a tenant-wide reader finds both workspaces');
SELECT test.as_actor('thyron_app', 'b0000000-0000-0000-0000-000000000000', 'b0000000-0000-0000-0000-00000000b001', NULL, 'workspace');
SELECT test.ok((SELECT count(*) > 0 AND bool_and(workspace_id = 'b0000000-0000-0000-0000-00000000b001')
                  FROM intelligence.search_matches('rarezz', 'english', '{alert,observation}', NULL, NULL, 500)),
  'another tenant never sees tenant A''s documents');
-- A reader who sets the search role's query directly still reads only its own tenant.
SELECT set_config('app.search_query', 'rarezz', true);
SELECT test.ok((SELECT count(*) = 0 FROM intelligence.search_matches('rarezz', 'english', '{alert,observation}', NULL, NULL, 500)
                 WHERE workspace_id <> 'b0000000-0000-0000-0000-00000000b001'),
  'a query set beforehand changes nothing: the function sets its own, inside the tenant policy');
SELECT test.as_actor('thyron_app', NULL, NULL, NULL);
SELECT test.fails($$SELECT * FROM intelligence.search_matches('rarezz', 'english', '{alert}', NULL, NULL, 10)$$, '42501', 'no search without a tenant context');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, NULL, 'tenant');
SELECT test.fails($$SELECT * FROM intelligence.search_matches('rarezz', 'english', '{alert}', NULL, NULL, 100000)$$, '23514', 'the result size is bounded');
SELECT test.ok((SELECT count(*) = 0 FROM intelligence.search_matches('the', 'english', '{alert,observation}', NULL, NULL, 10))
               AND (SELECT count(*) > 0 FROM intelligence.search_matches('rarezz', 'no-such-configuration', '{alert,observation}', NULL, NULL, 10)),
  'a query of stop words alone finds nothing; an unknown configuration falls back to simple');
RESET ROLE;

-- ---------------------------------------------------------------- observations
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, NULL, 'tenant');
SELECT test.ok(pg_temp.plan_of($$SELECT o.id FROM intelligence.observations o ORDER BY o.id LIMIT 51$$) ~ 'observations_tenant_observed'
               AND pg_temp.plan_of($$SELECT o.id FROM intelligence.observations o ORDER BY o.id LIMIT 51$$) !~ 'Seq Scan',
  'the observation list of a small tenant reads its own rows (observations_tenant_observed), not every tenant''s');
RESET ROLE;
SELECT test.as_actor('thyron_app', 'b0000000-0000-0000-0000-000000000000', NULL, NULL, 'tenant');
SELECT test.ok(pg_temp.plan_of($$SELECT count(*) FROM intelligence.observations WHERE observed_at >= now() - interval '2 days'$$) ~ 'observations_tenant_observed',
  'the observation summary of a period reads the tenant''s rows of that period (observations_tenant_observed)');
RESET ROLE;
ROLLBACK;
