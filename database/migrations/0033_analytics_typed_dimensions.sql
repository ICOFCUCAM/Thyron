-- THYRON database migration 0033: analytics per account and per content item
-- that row-level security and the indexes can serve (milestone M17,
-- workstream "analytics under load"; NFR-PF-04; tests/load/README.md).
--
-- The load runs of 2026-12-22 failed NFR-PF-04: GET /analytics/accounts p95
-- 14.5 s and GET /analytics/content p95 6.1 s at 10 users. The expression
-- indexes of migration 0026 did not help, because under row-level security
-- PostgreSQL applies a user condition before the table's policy only when
-- every function in it is leakproof. `dimension ->> 'account_id'` (and
-- `dimension ? 'account_id'`) are not, so the account condition was evaluated
-- as a filter after the policy, on every metric row of the tenant: 30,000
-- rows read for each of the 50 accounts of a page and each metric.
--
--   * analytics.metrics gains two generated, typed columns: account_id and
--     asset_id (uuid), taken from `dimension`. A value that is not a
--     lower-case canonical UUID gives NULL; such a value never matched the
--     old text comparison with `id::text` either, so the same rows match
--     and the sums do not change. `uuid = uuid` is leakproof, so the planner can use it in an
--     index condition alongside the policy.
--   * Two partial indexes lead on tenant and workspace (the policy's own
--     columns) and then the account or item, the metric and the time:
--     metrics_account and metrics_asset. They replace metrics_by_account and
--     metrics_by_asset (0026), which the application role could never use.
--     They and metrics_lookup (0007, recreated) carry the value, so the sums
--     are read from the index alone.
--   * publishing.jobs gets an index on version_id: the publications of a
--     content item are counted through its versions' jobs, which otherwise
--     read every job of the tenant per item.
--   * analytics.record_metric (0020) refuses a dimension whose account or
--     content item is not one of the current workspace's: a metric is
--     recorded in the workspace of what it measures, so the per-account and
--     per-item sums can be limited to that workspace without losing a row.
--
-- Tenant isolation is unchanged: no policy, grant or function owner changes;
-- the new columns are covered by the existing tenant_isolation policy of
-- analytics.metrics. Adding a stored generated column rewrites the table
-- under an exclusive lock: on a database with many metric rows, apply it in
-- a maintenance window.
SET ROLE thyron_owner;

ALTER TABLE analytics.metrics
  ADD COLUMN account_id uuid GENERATED ALWAYS AS (
    CASE WHEN dimension->>'account_id' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
         THEN (dimension->>'account_id')::uuid END) STORED,
  ADD COLUMN asset_id uuid GENERATED ALWAYS AS (
    CASE WHEN dimension->>'asset_id' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
         THEN (dimension->>'asset_id')::uuid END) STORED;

COMMENT ON COLUMN analytics.metrics.account_id IS 'The official account the metric is for (dimension account_id), typed so that the per-account sums can use metrics_account under row-level security';
COMMENT ON COLUMN analytics.metrics.asset_id IS 'The content item the metric is for (dimension asset_id), typed so that the per-item sums can use metrics_asset under row-level security';

DROP INDEX analytics.metrics_by_account;
DROP INDEX analytics.metrics_by_asset;
CREATE INDEX metrics_account ON analytics.metrics (tenant_id, workspace_id, account_id, metric_code, measured_at DESC) INCLUDE (value)
  WHERE account_id IS NOT NULL;
CREATE INDEX metrics_asset ON analytics.metrics (tenant_id, workspace_id, asset_id, metric_code, measured_at DESC) INCLUDE (value)
  WHERE asset_id IS NOT NULL;
-- The workspace totals (GET /analytics/overview, analytics.build_report) read every metric row of the period: with the value in
-- the index they are read from it alone.
DROP INDEX analytics.metrics_lookup;
CREATE INDEX metrics_lookup ON analytics.metrics (tenant_id, workspace_id, metric_code, measured_at DESC) INCLUDE (value);

CREATE INDEX jobs_version ON publishing.jobs (version_id);

CREATE OR REPLACE FUNCTION analytics.record_metric(p_metric text, p_dimension jsonb, p_value numeric, p_measured_at timestamptz) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  uuid_text constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  ws uuid := security.current_workspace_id();
BEGIN
  IF p_metric NOT IN ('impressions', 'engagements', 'followers', 'reach') THEN
    RAISE EXCEPTION 'unknown metric %', p_metric USING ERRCODE = 'check_violation', HINT = 'analytics.metric_invalid';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_object_keys(p_dimension) k WHERE k NOT IN ('account_id', 'asset_id', 'platform')) THEN
    RAISE EXCEPTION 'metrics are aggregates by account, content item or platform' USING ERRCODE = 'check_violation', HINT = 'analytics.metric_invalid';
  END IF;
  -- The policies of the tables read below limit them to the current tenant; the workspace is checked here.
  IF p_dimension ? 'account_id' AND NOT (COALESCE(p_dimension->>'account_id' ~ uuid_text, false) AND EXISTS (
       SELECT 1 FROM accounts.social_accounts s WHERE s.id = (p_dimension->>'account_id')::uuid AND s.workspace_id = ws)) THEN
    RAISE EXCEPTION 'a metric''s account must be one of the workspace''s accounts' USING ERRCODE = 'check_violation', HINT = 'analytics.metric_invalid';
  END IF;
  IF p_dimension ? 'asset_id' AND NOT (COALESCE(p_dimension->>'asset_id' ~ uuid_text, false) AND EXISTS (
       SELECT 1 FROM content.assets a WHERE a.id = (p_dimension->>'asset_id')::uuid AND a.workspace_id = ws)) THEN
    RAISE EXCEPTION 'a metric''s content item must be one of the workspace''s items' USING ERRCODE = 'check_violation', HINT = 'analytics.metric_invalid';
  END IF;
  INSERT INTO analytics.metrics (tenant_id, workspace_id, metric_code, dimension, value, measured_at)
  VALUES (security.current_tenant_id(), ws, p_metric, p_dimension, p_value, p_measured_at);
END
$$;
REVOKE ALL ON FUNCTION analytics.record_metric(text, jsonb, numeric, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION analytics.record_metric(text, jsonb, numeric, timestamptz) TO thyron_worker;

RESET ROLE;

-- The rewritten table has no statistics on the new columns, and nothing else would gather them before the
-- next large change: without them the planner can prefer metrics_lookup and read the workspace's rows again.
ANALYZE analytics.metrics;
ANALYZE publishing.jobs;

-- Metrics recorded before this migration in another workspace than their account's or item's are not
-- counted by the workspace-limited sums. Report them, so an operator can see whether any exist.
DO $$
DECLARE n bigint;
BEGIN
  SELECT count(*) INTO n FROM analytics.metrics m
   WHERE (m.account_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM accounts.social_accounts s WHERE s.id = m.account_id AND s.workspace_id = m.workspace_id))
      OR (m.asset_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM content.assets a WHERE a.id = m.asset_id AND a.workspace_id = m.workspace_id));
  IF n > 0 THEN
    RAISE NOTICE 'analytics.metrics: % metric rows name an account or content item of another workspace (or none); the per-account and per-item sums do not count them', n;
  END IF;
END
$$;
