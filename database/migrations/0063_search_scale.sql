-- THYRON database migration 0063: search and observations at national volume
-- (milestone M22 workstream C, D-45; review item 219; specification 20 §15.4).
--
-- Finding (M22, database test 51): under row-level security PostgreSQL lets a
-- query's own condition reach an index ahead of the table's policy only if
-- every function in it is leakproof (the same rule as migration 0033). The
-- full-text match operator `@@` is not leakproof, so M21's search
-- (core-api runSearch, migration 0042) never used the GIN index
-- search_documents_text for the API's roles: it read every search document of
-- the tenant through search_documents_scope and tested each one. That is
-- milliseconds for a pilot and seconds to minutes for a country.
--
--   * thyron_search: a group role with no login and no other privilege than
--     reading intelligence.search_documents through its own policy. That
--     policy is the tenant policy of migration 0042 (tenant and workspace of
--     the session) AND a match of the session's own query, set by
--     intelligence.search_matches in the same transaction. A policy's
--     condition is applied first, so the match reaches the GIN index. It is
--     strictly narrower than what thyron_app may already read: it never shows
--     a document of another tenant or workspace, and without a query it shows
--     nothing. Row-level security stays forced; no role bypasses it;
--   * intelligence.search_matches: the matching and ranking step of the M21
--     search, run with thyron_search's rights (SECURITY DEFINER, owned by
--     thyron_search). The same documents, the same order (rank, then the
--     newest), the same language rules (the reader's configuration and the
--     language-neutral `simple` beside it), the same filters; core-api still
--     reads each hit back from its own table under the reader's rights;
--   * an index for the observation list and summary under the tenant policy,
--     (tenant_id, observed_at): the policy's tenant and the date filters
--     (leakproof uuid and timestamp comparisons) both reach it, so a tenant
--     reads its own rows of the period, never every tenant's.
--
-- The search API (GET /search) is unchanged. Partitioning of observations by
-- retention period is planned, not done here: specification 20 §15.4.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'thyron_search') THEN
    CREATE ROLE thyron_search NOLOGIN;
  END IF;
END
$$;
SET ROLE thyron_owner;

GRANT USAGE ON SCHEMA intelligence, security TO thyron_search;
GRANT EXECUTE ON FUNCTION security.current_tenant_id(), security.current_workspace_id(), security.tenant_scope() TO thyron_search;
GRANT SELECT ON intelligence.search_documents TO thyron_search;

-- The tenant policy of 0042, and a match of the query intelligence.search_matches set for this transaction.
CREATE POLICY search_match ON intelligence.search_documents FOR SELECT TO thyron_search
  USING (tenant_id = security.current_tenant_id() AND (security.tenant_scope() OR workspace_id = security.current_workspace_id())
         AND document @@ NULLIF(current_setting('app.search_query', true), '')::tsquery);

-- The documents of the reader's tenant and workspace that match p_query in
-- text search configuration p_config (intelligence.ts_config_for's choice;
-- `simple` for a name PostgreSQL does not have) or in `simple`, of the kinds asked, in the period,
-- best first: exactly runSearch's matching step of M21, using the GIN index.
CREATE OR REPLACE FUNCTION intelligence.search_matches(p_query text, p_config text, p_kinds text[], p_from timestamptz, p_to timestamptz, p_limit integer)
RETURNS TABLE (kind text, object_id uuid, title text, language text, occurred_at timestamptz, workspace_id uuid, rank double precision)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE q tsquery; cfg text;
BEGIN
  IF security.current_tenant_id() IS NULL THEN
    RAISE EXCEPTION 'a search runs in a tenant''s context' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 500 OR p_query IS NULL OR length(p_query) > 500 THEN
    RAISE EXCEPTION 'the search is not valid' USING ERRCODE = 'check_violation';
  END IF;
  cfg := COALESCE((SELECT c.cfgname::text FROM pg_catalog.pg_ts_config c WHERE c.cfgname = p_config), 'simple');
  q := websearch_to_tsquery(cfg::regconfig, p_query) || websearch_to_tsquery('simple', p_query);
  IF numnode(q) = 0 THEN
    RETURN;
  END IF;
  PERFORM set_config('app.search_query', q::text, true);
  RETURN QUERY
    SELECT d.kind, d.object_id, d.title, d.language, d.occurred_at, d.workspace_id, ts_rank_cd(d.document, q)::double precision
      FROM intelligence.search_documents d
     WHERE d.kind = ANY (p_kinds) AND (p_from IS NULL OR d.occurred_at >= p_from) AND (p_to IS NULL OR d.occurred_at < p_to)
     ORDER BY 7 DESC, d.occurred_at DESC NULLS LAST
     LIMIT p_limit;
  PERFORM set_config('app.search_query', '', true);
END
$$;
REVOKE ALL ON FUNCTION intelligence.search_matches(text, text, text[], timestamptz, timestamptz, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION intelligence.search_matches(text, text, text[], timestamptz, timestamptz, integer) TO thyron_app, thyron_worker;

-- The observation list and summary (date filters) under the tenant policy.
CREATE INDEX observations_tenant_observed ON intelligence.observations (tenant_id, observed_at);

RESET ROLE;
-- Runs with thyron_search's rights: its policy, never the owner's.
-- A new owner needs CREATE on the function's schema unless a superuser makes
-- the change; the migration login is not always one (a managed database), so
-- thyron_search holds that right only for this statement.
GRANT CREATE ON SCHEMA intelligence TO thyron_search;
ALTER FUNCTION intelligence.search_matches(text, text, text[], timestamptz, timestamptz, integer) OWNER TO thyron_search;
REVOKE CREATE ON SCHEMA intelligence FROM thyron_search;
