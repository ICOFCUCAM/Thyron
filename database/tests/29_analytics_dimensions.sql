-- Milestone M17 (migration 0033): analytics per account and per content item
-- on typed columns that row-level security and the indexes can serve
-- (NFR-PF-04). The typed columns match exactly the rows the old text
-- comparison matched; the application role's per-account and per-item sums
-- use the new indexes under its policy; tenant and workspace isolation hold
-- on the new paths; and the worker records a metric only for an account or
-- item of its own workspace.
BEGIN;
-- ---------------------------------------------------------------- fixtures (as the superuser, past the tables' own rules)
INSERT INTO commercial.module_entitlements (tenant_id, licence_id, module_code)
VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-0000000e0001', 'analytics') ON CONFLICT DO NOTHING;
INSERT INTO analytics.metrics (tenant_id, workspace_id, metric_code, dimension, value, measured_at) VALUES
  -- Tenant A, Communications (a001): its account ac01 and its item c001.
  ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'impressions', '{"account_id": "a0000000-0000-0000-0000-00000000ac01"}', 100, now() - interval '1 day'),
  ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'impressions', '{"account_id": "a0000000-0000-0000-0000-00000000ac01", "platform": "x"}', 20, now() - interval '2 days'),
  ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'impressions', '{"account_id": "a0000000-0000-0000-0000-00000000ac01"}', 7, now() - interval '40 days'),
  ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'engagements', '{"account_id": "a0000000-0000-0000-0000-00000000ac01"}', 5, now() - interval '1 day'),
  ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'impressions', '{"asset_id": "a0000000-0000-0000-0000-00000000c001"}', 300, now() - interval '3 days'),
  ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'engagements', '{"asset_id": "a0000000-0000-0000-0000-00000000c001", "account_id": "a0000000-0000-0000-0000-00000000ac01"}', 11, now() - interval '3 days'),
  -- Values the old comparison with id::text never matched: upper case, no hyphens, not a UUID, a number.
  ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'impressions', '{"account_id": "A0000000-0000-0000-0000-00000000AC01"}', 1000, now() - interval '1 day'),
  ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'impressions', '{"account_id": "a00000000000000000000000000ac01"}', 1000, now() - interval '1 day'),
  ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'impressions', '{"asset_id": "not-a-uuid"}', 1000, now() - interval '1 day'),
  ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'impressions', '{"asset_id": 42}', 1000, now() - interval '1 day'),
  -- Tenant A, Intelligence (a002): a row naming a001's account (only possible before 0033's check in record_metric).
  ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'impressions', '{"account_id": "a0000000-0000-0000-0000-00000000ac01"}', 5000, now() - interval '1 day'),
  -- Tenant B: its own account, and a row naming tenant A's account.
  ('b0000000-0000-0000-0000-000000000000', 'b0000000-0000-0000-0000-00000000b001', 'impressions', '{"account_id": "b0000000-0000-0000-0000-00000000bc01"}', 9, now() - interval '1 day'),
  ('b0000000-0000-0000-0000-000000000000', 'b0000000-0000-0000-0000-00000000b001', 'impressions', '{"account_id": "a0000000-0000-0000-0000-00000000ac01"}', 9000, now() - interval '1 day');

-- ---------------------------------------------------------------- the typed columns
SELECT test.ok((SELECT bool_and((account_id IS NOT NULL) = (dimension->>'account_id' IS NOT NULL AND dimension->>'account_id' = account_id::text))
                       AND bool_and((asset_id IS NOT NULL) = (dimension->>'asset_id' IS NOT NULL AND dimension->>'asset_id' = asset_id::text))
                  FROM analytics.metrics),
  'account_id and asset_id are set exactly where the dimension holds a UUID in its text form');
SELECT test.ok((SELECT count(*) = 0 FROM analytics.metrics WHERE dimension->>'account_id' IN ('A0000000-0000-0000-0000-00000000AC01', 'a00000000000000000000000000ac01')
                   AND account_id IS NOT NULL)
               AND (SELECT count(*) = 0 FROM analytics.metrics WHERE dimension ? 'asset_id' AND dimension->>'asset_id' IN ('not-a-uuid', '42') AND asset_id IS NOT NULL),
  'other spellings and non-UUID values give no account or item, as the old comparison matched none of them');
SELECT test.fails($$UPDATE analytics.metrics SET account_id = 'b0000000-0000-0000-0000-00000000bc01'$$, '428C9', 'the typed columns cannot be written');
SELECT test.ok(NOT EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'analytics' AND indexname IN ('metrics_by_account', 'metrics_by_asset'))
               AND EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'analytics' AND indexname = 'metrics_account')
               AND EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'analytics' AND indexname = 'metrics_asset')
               AND EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'publishing' AND indexname = 'jobs_version'),
  'the indexes the application role cannot use are replaced by ones it can');

-- The old and the new per-account and per-item sums, as an analyst of a001 runs them (the API's queries before and after 0033).
CREATE FUNCTION pg_temp.sums(p_new boolean) RETURNS TABLE (kind text, id uuid, impressions numeric, engagements numeric, measured_at timestamptz)
LANGUAGE plpgsql AS $$
BEGIN
  IF p_new THEN
    RETURN QUERY
      SELECT 'account', s.id,
             (SELECT sum(m.value) FROM analytics.metrics m WHERE m.tenant_id = s.tenant_id AND m.workspace_id = s.workspace_id AND m.account_id = s.id
                AND m.metric_code = 'impressions' AND m.measured_at >= now() - make_interval(days => 30)),
             (SELECT sum(m.value) FROM analytics.metrics m WHERE m.tenant_id = s.tenant_id AND m.workspace_id = s.workspace_id AND m.account_id = s.id
                AND m.metric_code = 'engagements' AND m.measured_at >= now() - make_interval(days => 30)),
             (SELECT max(m.measured_at) FROM analytics.metrics m WHERE m.tenant_id = s.tenant_id AND m.workspace_id = s.workspace_id AND m.account_id = s.id)
        FROM accounts.social_accounts s
      UNION ALL
      SELECT 'asset', a.id,
             (SELECT sum(m.value) FROM analytics.metrics m WHERE m.tenant_id = a.tenant_id AND m.workspace_id = a.workspace_id AND m.asset_id = a.id
                AND m.metric_code = 'impressions' AND m.measured_at >= now() - make_interval(days => 30)),
             (SELECT sum(m.value) FROM analytics.metrics m WHERE m.tenant_id = a.tenant_id AND m.workspace_id = a.workspace_id AND m.asset_id = a.id
                AND m.metric_code = 'engagements' AND m.measured_at >= now() - make_interval(days => 30)),
             NULL::timestamptz
        FROM content.assets a;
  ELSE
    RETURN QUERY
      SELECT 'account', s.id,
             (SELECT sum(m.value) FROM analytics.metrics m WHERE m.tenant_id = s.tenant_id AND m.dimension ? 'account_id' AND m.dimension->>'account_id' = s.id::text
                AND m.metric_code = 'impressions' AND m.measured_at >= now() - make_interval(days => 30)),
             (SELECT sum(m.value) FROM analytics.metrics m WHERE m.tenant_id = s.tenant_id AND m.dimension ? 'account_id' AND m.dimension->>'account_id' = s.id::text
                AND m.metric_code = 'engagements' AND m.measured_at >= now() - make_interval(days => 30)),
             (SELECT max(m.measured_at) FROM analytics.metrics m WHERE m.tenant_id = s.tenant_id AND m.dimension ? 'account_id' AND m.dimension->>'account_id' = s.id::text)
        FROM accounts.social_accounts s
      UNION ALL
      SELECT 'asset', a.id,
             (SELECT sum(m.value) FROM analytics.metrics m WHERE m.tenant_id = a.tenant_id AND m.dimension ? 'asset_id' AND m.dimension->>'asset_id' = a.id::text
                AND m.metric_code = 'impressions' AND m.measured_at >= now() - make_interval(days => 30)),
             (SELECT sum(m.value) FROM analytics.metrics m WHERE m.tenant_id = a.tenant_id AND m.dimension ? 'asset_id' AND m.dimension->>'asset_id' = a.id::text
                AND m.metric_code = 'engagements' AND m.measured_at >= now() - make_interval(days => 30)),
             NULL::timestamptz
        FROM content.assets a;
  END IF;
END $$;
-- The plan of a statement, as text.
CREATE FUNCTION pg_temp.plan(q text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE r text; o text := '';
BEGIN
  FOR r IN EXECUTE 'EXPLAIN (COSTS OFF) ' || q LOOP o := o || r || E'\n'; END LOOP;
  RETURN o;
END $$;

SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000002');
SELECT test.ok((SELECT count(*) > 0 FROM pg_temp.sums(true) WHERE impressions IS NOT NULL)
               AND NOT EXISTS ((SELECT * FROM pg_temp.sums(true) EXCEPT ALL SELECT * FROM pg_temp.sums(false))
                               UNION ALL (SELECT * FROM pg_temp.sums(false) EXCEPT ALL SELECT * FROM pg_temp.sums(true))),
  'in a workspace, the new sums equal the old ones for every account and item');
SELECT test.ok((SELECT impressions = 120 AND engagements = 16 FROM pg_temp.sums(true) WHERE kind = 'account' AND id = 'a0000000-0000-0000-0000-00000000ac01')
               AND (SELECT impressions = 300 AND engagements = 11 FROM pg_temp.sums(true) WHERE kind = 'asset' AND id = 'a0000000-0000-0000-0000-00000000c001'),
  'the sums count the period''s rows of the account and the item only: not other spellings, not other workspaces, not other tenants');
SELECT test.ok((SELECT count(*) = 0 FROM analytics.metrics WHERE account_id = 'b0000000-0000-0000-0000-00000000bc01' OR workspace_id <> 'a0000000-0000-0000-0000-00000000a001'),
  'by the typed column, a workspace sees neither another tenant''s account nor another workspace''s rows');
-- Whether a condition can be an index condition at all, not which index a planner picks for a handful of rows: the workspace
-- index (metrics_lookup) is taken away for this, and 0026's expression index is put back to show why it never served.
RESET ROLE;
DROP INDEX analytics.metrics_lookup;
CREATE INDEX metrics_by_account ON analytics.metrics (tenant_id, (dimension->>'account_id'), metric_code, measured_at DESC) WHERE dimension ? 'account_id';
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000002');
SET LOCAL enable_seqscan = off;
SELECT test.ok(pg_temp.plan($$SELECT s.id, (SELECT sum(m.value) FROM analytics.metrics m WHERE m.tenant_id = s.tenant_id AND m.workspace_id = s.workspace_id
                 AND m.account_id = s.id AND m.metric_code = 'impressions' AND m.measured_at >= now() - interval '30 days') FROM accounts.social_accounts s$$)
               ~ 'metrics_account[^\n]*\n[^\n]*Index Cond: [^\n]*account_id = s\.id',
  'under row-level security, the per-account sum is an index condition on metrics_account');
SELECT test.ok(pg_temp.plan($$SELECT a.id, (SELECT sum(m.value) FROM analytics.metrics m WHERE m.tenant_id = a.tenant_id AND m.workspace_id = a.workspace_id
                 AND m.asset_id = a.id AND m.metric_code = 'impressions' AND m.measured_at >= now() - interval '30 days') FROM content.assets a$$)
               ~ 'metrics_asset[^\n]*\n[^\n]*Index Cond: [^\n]*asset_id = a\.id',
  'and the per-item sum one on metrics_asset');
SELECT test.ok(pg_temp.plan($$SELECT s.id, (SELECT sum(m.value) FROM analytics.metrics m WHERE m.tenant_id = s.tenant_id AND m.dimension ? 'account_id'
                 AND m.dimension->>'account_id' = s.id::text AND m.metric_code = 'impressions') FROM accounts.social_accounts s$$) !~ 'Index Cond: [^\n]*account_id',
  '(the old text comparison never was one, even with its own index: the reason for 0033)');
RESET enable_seqscan;
RESET ROLE;
DROP INDEX analytics.metrics_by_account;
CREATE INDEX metrics_lookup ON analytics.metrics (tenant_id, workspace_id, metric_code, measured_at DESC) INCLUDE (value);

-- A tenant-wide session sees every workspace of its tenant and no other tenant.
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000000002', 'tenant');
SELECT test.ok((SELECT impressions = 120 FROM pg_temp.sums(true) WHERE kind = 'account' AND id = 'a0000000-0000-0000-0000-00000000ac01'),
  'tenant-wide, an account''s sums still count its own workspace''s rows only');
SELECT test.ok((SELECT count(*) = 0 FROM analytics.metrics WHERE tenant_id <> 'a0000000-0000-0000-0000-000000000000')
               AND (SELECT count(*) = 1 FROM analytics.metrics WHERE account_id = 'a0000000-0000-0000-0000-00000000ac01' AND workspace_id = 'a0000000-0000-0000-0000-00000000a002'),
  'and sees the other workspace''s rows of its own tenant, but none of tenant B''s rows naming the same account');
SELECT test.as_actor('thyron_app', 'b0000000-0000-0000-0000-000000000000', 'b0000000-0000-0000-0000-00000000b001', '22222222-0000-0000-0000-000000000001');
SELECT test.ok((SELECT count(*) = 0 FROM pg_temp.sums(true) WHERE id = 'a0000000-0000-0000-0000-00000000ac01')
               AND (SELECT sum(value) = 9 FROM analytics.metrics WHERE account_id = 'b0000000-0000-0000-0000-00000000bc01')
               AND (SELECT count(*) = 1 FROM analytics.metrics WHERE account_id = 'a0000000-0000-0000-0000-00000000ac01'),
  'tenant B sees only its own rows, and tenant A''s account is not one of its accounts');
SELECT test.as_actor('thyron_app', NULL, NULL, NULL);
SELECT test.ok((SELECT count(*) = 0 FROM analytics.metrics WHERE account_id IS NOT NULL OR asset_id IS NOT NULL), 'with no tenant context nothing is visible');

-- ---------------------------------------------------------------- the worker records within its workspace
SELECT test.as_actor('thyron_worker', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', NULL);
SELECT test.succeeds($$SELECT analytics.record_metric('reach', '{"account_id": "a0000000-0000-0000-0000-00000000ac01", "platform": "x"}', 10, now())$$,
  'the worker records an account''s metric in the account''s workspace');
SELECT test.succeeds($$SELECT analytics.record_metric('engagements', '{"asset_id": "a0000000-0000-0000-0000-00000000c001"}', 3, now())$$,
  'and an item''s metric in the item''s workspace');
SELECT test.succeeds($$SELECT analytics.record_metric('reach', '{"platform": "x"}', 10, now())$$, 'and a platform-wide metric');
SELECT test.fails($$SELECT analytics.record_metric('reach', '{"account_id": "b0000000-0000-0000-0000-00000000bc01"}', 1, now())$$, '23514',
  'not another tenant''s account');
SELECT test.fails($$SELECT analytics.record_metric('reach', '{"asset_id": "b0000000-0000-0000-0000-00000000c001"}', 1, now())$$, '23514',
  'nor another tenant''s item');
SELECT test.fails($$SELECT analytics.record_metric('reach', '{"account_id": "A0000000-0000-0000-0000-00000000AC01"}', 1, now())$$, '23514',
  'nor an account spelled otherwise');
SELECT test.fails($$SELECT analytics.record_metric('reach', '{"asset_id": 42}', 1, now())$$, '23514', 'nor a value that is not a UUID');
SELECT test.fails($$SELECT analytics.record_metric('reach', '{"account_id": "a0000000-0000-0000-0000-0000000000ff"}', 1, now())$$, '23514',
  'nor an account that does not exist');
SELECT test.as_actor('thyron_worker', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', NULL);
SELECT test.fails($$SELECT analytics.record_metric('reach', '{"account_id": "a0000000-0000-0000-0000-00000000ac01"}', 1, now())$$, '23514',
  'nor, from another workspace of the same tenant, that workspace''s account');
SELECT test.fails($$SELECT analytics.record_metric('reach', '{"asset_id": "a0000000-0000-0000-0000-00000000c001"}', 1, now())$$, '23514',
  'or item');
RESET ROLE;
SELECT test.ok((SELECT count(*) = 2 FROM analytics.metrics WHERE metric_code IN ('reach', 'engagements') AND measured_at > now() - interval '1 minute'
                   AND (account_id = 'a0000000-0000-0000-0000-00000000ac01' OR asset_id = 'a0000000-0000-0000-0000-00000000c001')),
  'what the worker recorded carries its typed account or item');
ROLLBACK;
