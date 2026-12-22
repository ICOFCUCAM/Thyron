-- Integrity checks of a restored THYRON database (acceptance test S-009).
-- Prints one line per finding: "ok<TAB>...", "FAIL<TAB>..." or "note<TAB>...".
-- Run as a superuser: psql -X -q -At -v ON_ERROR_STOP=1 -d DB -f restore-integrity.sql
-- (row_security is left on: compliance.verify_audit_chain runs as
-- thyron_owner, whose forced policies let it read the whole log, and
-- row_security = off would make that an error.)
SET TimeZone = 'UTC';

-- The verifiers the checks rely on (0006, 0007).
SELECT CASE WHEN to_regprocedure('compliance.verify_audit_chain(uuid)') IS NULL THEN 'FAIL' ELSE 'ok' END
       || E'\tthe audit chain verifier compliance.verify_audit_chain is present';
SELECT CASE WHEN to_regprocedure('intelligence.verify_custody_chain(uuid)') IS NULL THEN 'FAIL' ELSE 'ok' END
       || E'\tthe custody chain verifier intelligence.verify_custody_chain is present';

-- Every audit hash chain verifies end to end, including its head
-- (compliance.verify_audit_chain; verify_tenant_audit_chain (0022) is the
-- tenant-scoped form of the same check).
SELECT CASE WHEN to_regprocedure('compliance.verify_audit_chain(uuid)') IS NOT NULL THEN 'true' ELSE 'false' END AS have_audit,
       CASE WHEN to_regprocedure('intelligence.verify_custody_chain(uuid)') IS NOT NULL THEN 'true' ELSE 'false' END AS have_custody \gset
\if :have_audit
WITH chains AS (
  SELECT DISTINCT chain_id FROM compliance.audit_events UNION SELECT chain_id FROM compliance.audit_chain_heads
), r AS (
  SELECT chain_id, compliance.verify_audit_chain(chain_id) AS broken,
         (SELECT count(*) FROM compliance.audit_events e WHERE e.chain_id = c.chain_id) AS events
    FROM chains c
)
SELECT 'FAIL' || E'\t' || 'audit chain ' || chain_id
       || CASE WHEN broken = -1 THEN ' has lost rows at its end (its head does not match)' ELSE ' breaks at sequence ' || broken END
  FROM r WHERE broken IS NOT NULL
UNION ALL
SELECT CASE WHEN count(*) FILTER (WHERE broken IS NOT NULL) = 0 THEN 'ok' ELSE 'FAIL' END || E'\t'
       || count(*) FILTER (WHERE broken IS NULL) || ' of ' || count(*) || ' audit chains verify ('
       || coalesce(sum(events), 0) || ' events)'
  FROM r;
\endif

-- Every evidence item has a custody log, the log verifies, and every custody
-- event observed the item's hash.
\if :have_custody
WITH items AS (
  SELECT i.id, i.evidence_number, i.sha256, intelligence.verify_custody_chain(i.id) AS broken,
         (SELECT count(*) FROM intelligence.custody_events e WHERE e.evidence_id = i.id) AS events,
         (SELECT count(*) FROM intelligence.custody_events e WHERE e.evidence_id = i.id AND e.observed_sha256 <> i.sha256) AS mismatched
    FROM intelligence.evidence_items i
)
SELECT 'FAIL' || E'\t' || 'evidence ' || evidence_number || ' (' || id || ')'
       || CASE WHEN events = 0 THEN ' has no custody log'
               WHEN broken IS NOT NULL THEN ' custody chain breaks at sequence ' || broken
               ELSE ' has ' || mismatched || ' custody events whose hash differs from the item' END
  FROM items WHERE events = 0 OR broken IS NOT NULL OR mismatched > 0
UNION ALL
SELECT CASE WHEN count(*) FILTER (WHERE events = 0 OR broken IS NOT NULL OR mismatched > 0) = 0 THEN 'ok' ELSE 'FAIL' END || E'\t'
       || count(*) FILTER (WHERE events > 0 AND broken IS NULL AND mismatched = 0) || ' of ' || count(*)
       || ' evidence custody chains verify (' || coalesce(sum(events), 0) || ' events)'
  FROM items;
SELECT CASE WHEN count(*) = 0 THEN 'ok' ELSE 'FAIL' END || E'\t'
       || CASE WHEN count(*) = 0 THEN 'no custody events without an evidence item' ELSE count(*) || ' custody events refer to no evidence item' END
  FROM intelligence.custody_events e WHERE NOT EXISTS (SELECT 1 FROM intelligence.evidence_items i WHERE i.id = e.evidence_id);
\endif

-- Row-level security: every table with a tenant_id column has it enabled and
-- forced (the rule of 0008), and every table with RLS has a policy.
WITH t AS (
  SELECT n.nspname || '.' || c.relname AS tbl, c.relrowsecurity AS enabled, c.relforcerowsecurity AS forced,
         EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped) AS tenant,
         EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid) AS has_policy
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE c.relkind IN ('r', 'p') AND n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg\_%'
)
SELECT 'FAIL' || E'\t' || 'tenant table ' || tbl || ' has row-level security '
       || CASE WHEN NOT enabled THEN 'disabled' ELSE 'not forced' END
  FROM t WHERE tenant AND NOT (enabled AND forced)
UNION ALL
SELECT 'note' || E'\t' || 'table ' || tbl || ' has row-level security but no policy, so it denies every row to non-owners'
  FROM t WHERE enabled AND NOT has_policy
UNION ALL
SELECT CASE WHEN count(*) FILTER (WHERE tenant AND NOT (enabled AND forced)) = 0 THEN 'ok' ELSE 'FAIL' END || E'\t'
       || count(*) FILTER (WHERE tenant AND enabled AND forced) || ' of ' || count(*) FILTER (WHERE tenant)
       || ' tenant tables have row-level security enabled and forced; '
       || (SELECT count(*) FROM pg_policy) || ' policies'
  FROM t;

-- The append-only and chaining triggers of the audit and custody logs are enabled.
WITH wanted(tbl, name) AS (VALUES
  ('compliance.audit_events', 'audit_events_chain'), ('compliance.audit_events', 'audit_events_append_only'),
  ('compliance.audit_events', 'audit_events_no_truncate'),
  ('intelligence.custody_events', 'custody_events_chain'), ('intelligence.custody_events', 'custody_events_append_only'))
SELECT CASE WHEN t.tgenabled IS NULL THEN 'FAIL' || E'\t' || w.name || ' on ' || w.tbl || ' is missing'
            WHEN t.tgenabled = 'D' THEN 'FAIL' || E'\t' || w.name || ' on ' || w.tbl || ' is disabled'
            ELSE 'ok' || E'\t' || w.name || ' on ' || w.tbl || ' is enabled' END
  FROM wanted w LEFT JOIN pg_trigger t ON t.tgrelid = to_regclass(w.tbl) AND t.tgname = w.name
 WHERE to_regclass(w.tbl) IS NOT NULL;

-- The THYRON roles exist and none can bypass row-level security.
WITH wanted(name) AS (VALUES ('thyron_owner'), ('thyron_app'), ('thyron_worker'), ('thyron_auditor'), ('thyron_relay'))
SELECT CASE WHEN r.rolname IS NULL THEN 'FAIL' || E'\t' || 'role ' || w.name || ' does not exist in this cluster'
            WHEN r.rolsuper OR r.rolbypassrls THEN 'FAIL' || E'\t' || 'role ' || w.name || ' is a superuser or bypasses row-level security'
            ELSE 'ok' || E'\t' || 'role ' || w.name || ' exists and does not bypass row-level security' END
  FROM wanted w LEFT JOIN pg_roles r ON r.rolname = w.name;
SELECT 'FAIL' || E'\t' || 'role ' || rolname || ' is a superuser or bypasses row-level security'
  FROM pg_roles WHERE rolname LIKE 'thyron\_%' AND rolname NOT IN ('thyron_owner', 'thyron_app', 'thyron_worker', 'thyron_auditor', 'thyron_relay')
   AND (rolsuper OR rolbypassrls);
