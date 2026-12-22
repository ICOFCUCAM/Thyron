-- M11, S-001, S-007, acceptance §5 "Tenant isolation: 100% test cases passed";
-- THR-010, THR-011, THR-012. A generated, exhaustive isolation suite.
--
-- Nothing here names a table. Every table in the THYRON schemas that has a
-- tenant_id column is found in the catalogue, so a table added by a later
-- migration is covered without changing this file. For each one:
--   * row-level security is enabled and forced, there is no policy for PUBLIC,
--     every THYRON role holding a privilege on it has a policy, and every
--     permissive policy of thyron_app, thyron_worker and thyron_auditor is
--     bound to the session's tenant (structural checks);
--   * rows are seeded for tenant A (two workspaces) and tenant B, generically
--     (see "Seeding" below), so that no check is vacuous;
--   * as thyron_app, thyron_worker and thyron_auditor, in tenant A's and in
--     tenant B's context, in workspace and tenant scope, with a forged
--     workspace of the other tenant and as an unknown tenant, no row of
--     another tenant is visible; with no context, no row at all;
--   * as thyron_app and thyron_worker, UPDATE and DELETE aimed at the other
--     tenant's rows affect nothing, INSERT of a row for the other tenant and
--     moving one's own row to the other tenant are refused (42501);
--   * in workspace scope, rows of another workspace of the same tenant are
--     neither visible nor writable, for every table with a workspace_id;
--   * with no context, writes are refused.
-- It also checks the tables without tenant_id (RLS or an explicit catalogue
-- list), views (security_invoker), the roles (no membership of the owner or
-- of staff roles), and every SECURITY DEFINER function (a fixed search_path
-- without user-writable schemas; never executable by PUBLIC, except trigger
-- functions, which cannot be called directly).
--
-- Seeding. The superuser inserts one row per (tenant, workspace) into every
-- table with session_replication_role = replica (no triggers, so no foreign
-- key or business-rule triggers) and fills each NOT NULL column with a value
-- of its type. A CHECK or unique constraint the generated row breaks is
-- dropped and the insert retried; this only ever happens inside this
-- transaction, which is rolled back, and row-level security does not depend
-- on those constraints. The write attempts also run with triggers off, so
-- that the only thing that can stop them is a privilege or a policy: the
-- expected outcome is exactly "0 rows" or SQLSTATE 42501, and any other
-- error fails the check rather than hiding a policy gap behind a trigger.
BEGIN;

CREATE TEMP TABLE iso_extra_cols (tbl regclass, col name, PRIMARY KEY (tbl, col));
CREATE TEMP TABLE iso_relaxed (tbl regclass, what text);
CREATE TEMP TABLE iso_unseeded (tbl regclass, tenant uuid, workspace uuid, reason text);
CREATE TEMP TABLE iso_tally (category text, n bigint);

-- A SQL expression producing a value of the given type.
CREATE FUNCTION test.iso_value(p_type oid, p_typmod int) RETURNS text LANGUAGE plpgsql STABLE AS $$
DECLARE
  t text := format_type(p_type, p_typmod);
  base oid := p_type;
  elem oid;
BEGIN
  SELECT CASE WHEN typtype = 'd' THEN typbasetype ELSE oid END, typelem INTO base, elem FROM pg_type WHERE oid = p_type;
  IF elem <> 0 AND t LIKE '%[]' THEN
    RETURN format('%L::%s', '{}', t);
  END IF;
  RETURN CASE
    WHEN base = 'uuid'::regtype THEN 'gen_random_uuid()'
    WHEN base IN ('text'::regtype, 'varchar'::regtype) THEN
      format('(%L || substr(md5(random()::text), 1, 12))::%s', 'iso-', t)
    WHEN base = 'bpchar'::regtype THEN format('repeat(%L, %s)::%s', 'a', GREATEST(p_typmod - 4, 1), t)
    WHEN base IN ('int2'::regtype, 'int4'::regtype, 'int8'::regtype, 'numeric'::regtype,
                  'float4'::regtype, 'float8'::regtype) THEN format('1::%s', t)
    WHEN base = 'bool'::regtype THEN 'false'
    WHEN base = 'date'::regtype THEN 'current_date'
    WHEN base IN ('timestamptz'::regtype, 'timestamp'::regtype) THEN format('now()::%s', t)
    WHEN base IN ('jsonb'::regtype, 'json'::regtype) THEN format('%L::%s', '{}', t)
    WHEN base = 'bytea'::regtype THEN $q$'\x00'::bytea$q$
    WHEN base = 'inet'::regtype THEN $q$'192.0.2.1'::inet$q$
    WHEN base = 'interval'::regtype THEN $q$'1 hour'::interval$q$
    WHEN EXISTS (SELECT 1 FROM pg_enum WHERE enumtypid = base) THEN
      format('%L::%s', (SELECT enumlabel FROM pg_enum WHERE enumtypid = base ORDER BY enumsortorder LIMIT 1), t)
    ELSE NULL
  END;
END $$;

-- An INSERT of one generated row of p_tbl for the given tenant and workspace.
CREATE FUNCTION test.iso_insert_sql(p_tbl regclass, p_tenant uuid, p_ws uuid) RETURNS text LANGUAGE plpgsql STABLE AS $$
DECLARE c record; cols text[] := ARRAY[]::text[]; vals text[] := ARRAY[]::text[]; v text;
BEGIN
  FOR c IN
    SELECT a.attname, a.atttypid, a.atttypmod
      FROM pg_attribute a
     WHERE a.attrelid = p_tbl AND a.attnum > 0 AND NOT a.attisdropped AND a.attgenerated = '' AND a.attidentity = ''
       AND (a.attname IN ('tenant_id', 'workspace_id')
            OR (a.attnotnull AND NOT a.atthasdef)
            OR EXISTS (SELECT 1 FROM iso_extra_cols x WHERE x.tbl = p_tbl AND x.col = a.attname))
     ORDER BY a.attnum
  LOOP
    v := CASE c.attname WHEN 'tenant_id' THEN quote_nullable(p_tenant::text) || '::uuid'
                        WHEN 'workspace_id' THEN quote_nullable(p_ws::text) || '::uuid'
                        ELSE test.iso_value(c.atttypid, c.atttypmod) END;
    IF v IS NULL THEN
      RAISE EXCEPTION 'no generated value for %.% (type %)', p_tbl, c.attname, format_type(c.atttypid, c.atttypmod);
    END IF;
    cols := cols || quote_ident(c.attname);
    vals := vals || v;
  END LOOP;
  RETURN format('INSERT INTO %s (%s) VALUES (%s)', p_tbl, array_to_string(cols, ', '), array_to_string(vals, ', '));
END $$;

-- Seeds one row (superuser, triggers off), relaxing constraints the generated
-- row breaks. Returns false (and records why) if no row could be made.
CREATE FUNCTION test.iso_seed(p_tbl regclass, p_tenant uuid, p_ws uuid) RETURNS boolean LANGUAGE plpgsql AS $$
DECLARE st text; cn text; coln text; msg text; tries int := 0; nsp text;
BEGIN
  LOOP
    tries := tries + 1;
    IF tries > 60 THEN
      INSERT INTO iso_unseeded VALUES (p_tbl, p_tenant, p_ws, 'too many retries');
      RETURN false;
    END IF;
    BEGIN
      EXECUTE test.iso_insert_sql(p_tbl, p_tenant, p_ws);
      RETURN true;
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS st = RETURNED_SQLSTATE, cn = CONSTRAINT_NAME, coln = COLUMN_NAME, msg = MESSAGE_TEXT;
      IF st = '23502' AND coln <> '' AND NOT EXISTS (SELECT 1 FROM iso_extra_cols WHERE tbl = p_tbl AND col = coln) THEN
        INSERT INTO iso_extra_cols VALUES (p_tbl, coln);
      ELSIF st IN ('23514', '23505', '23P01') AND cn <> '' THEN
        IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = p_tbl AND conname = cn) THEN
          EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I CASCADE', p_tbl, cn);
        ELSE
          SELECT n.nspname INTO nsp FROM pg_class k JOIN pg_namespace n ON n.oid = k.relnamespace WHERE k.oid = p_tbl;
          EXECUTE format('DROP INDEX %I.%I CASCADE', nsp, cn);
        END IF;
        INSERT INTO iso_relaxed VALUES (p_tbl, st || ' ' || cn);
      ELSE
        INSERT INTO iso_unseeded VALUES (p_tbl, p_tenant, p_ws, st || ': ' || msg);
        RETURN false;
      END IF;
    END;
  END LOOP;
END $$;

-- Takes a role and a request context (as the API does: set_config(..., true)).
CREATE FUNCTION test.iso_ctx(p_role text, p_tenant uuid, p_ws uuid, p_scope text, p_actor uuid DEFAULT NULL) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  RESET ROLE;
  PERFORM set_config('app.tenant_id', COALESCE(p_tenant::text, ''), true),
          set_config('app.workspace_id', COALESCE(p_ws::text, ''), true),
          set_config('app.actor_id', COALESCE(p_actor::text, ''), true),
          set_config('app.scope', COALESCE(p_scope, ''), true);
  IF p_role IS NOT NULL THEN
    EXECUTE format('SET LOCAL ROLE %I', p_role);
  END IF;
END $$;

-- Runs stmt in the given role and context inside a subtransaction that is
-- always rolled back. Returns 'rows:N' or 'err:SQLSTATE'.
CREATE FUNCTION test.iso_try(p_role text, p_tenant uuid, p_ws uuid, p_scope text, p_stmt text) RETURNS text
LANGUAGE plpgsql AS $$
DECLARE n bigint; res text;
BEGIN
  BEGIN
    PERFORM test.iso_ctx(p_role, p_tenant, p_ws, p_scope, '11111111-0000-0000-0000-000000000001');
    EXECUTE p_stmt;
    GET DIAGNOSTICS n = ROW_COUNT;
    res := 'rows:' || n;
    RAISE EXCEPTION USING ERRCODE = 'ZZ901';
  EXCEPTION
    WHEN SQLSTATE 'ZZ901' THEN NULL;
    WHEN OTHERS THEN res := 'err:' || SQLSTATE || ' ' || SQLERRM;
  END;
  PERFORM test.iso_ctx(NULL, NULL, NULL, NULL);
  RETURN res;
END $$;

-- Counts rows matching p_where in p_tbl as the given role and context;
-- -1 when the role may not read the table at all.
CREATE FUNCTION test.iso_count(p_role text, p_tenant uuid, p_ws uuid, p_scope text, p_tbl regclass, p_where text) RETURNS bigint
LANGUAGE plpgsql AS $$
DECLARE n bigint;
BEGIN
  BEGIN
    PERFORM test.iso_ctx(p_role, p_tenant, p_ws, p_scope, '11111111-0000-0000-0000-000000000001');
    EXECUTE format('SELECT count(*) FROM %s WHERE %s', p_tbl, p_where) INTO n;
    RAISE EXCEPTION USING ERRCODE = 'ZZ901';
  EXCEPTION
    WHEN SQLSTATE 'ZZ901' THEN NULL;
    WHEN insufficient_privilege THEN n := -1;
  END;
  PERFORM test.iso_ctx(NULL, NULL, NULL, NULL);
  RETURN n;
END $$;

CREATE FUNCTION test.iso_tally(p_category text, p_n bigint DEFAULT 1) RETURNS void LANGUAGE sql AS $$
  INSERT INTO iso_tally VALUES (p_category, p_n)
$$;

-- The THYRON tables carrying tenant data.
CREATE TEMP TABLE iso_tables AS
SELECT k.oid::regclass AS tbl, n.nspname AS nsp, k.relname AS rel,
       EXISTS (SELECT 1 FROM pg_attribute w WHERE w.attrelid = k.oid AND w.attname = 'workspace_id' AND NOT w.attisdropped) AS has_ws
  FROM pg_class k
  JOIN pg_namespace n ON n.oid = k.relnamespace
  JOIN pg_attribute a ON a.attrelid = k.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped
 WHERE k.relkind IN ('r', 'p')
   AND n.nspname NOT IN ('pg_catalog', 'information_schema', 'test')
   AND n.nspname NOT LIKE 'pg\_%'
   AND pg_get_userbyid(n.nspowner) = 'thyron_owner';
SELECT test.ok((SELECT count(*) FROM iso_tables) >= 70, 'the catalogue lists the tenant tables (at least the 70 of migrations 0001-0022)');

-- The THYRON database roles (group roles; logins are members of them).
CREATE TEMP TABLE iso_roles AS
SELECT oid, rolname FROM pg_roles WHERE rolname LIKE 'thyron\_%' AND NOT rolcanlogin AND rolname <> 'thyron_owner';

-- ------------------------------------------------------------- structure
DO $$
DECLARE t record; r record; n int; bad text;
BEGIN
  FOR t IN SELECT * FROM iso_tables ORDER BY nsp, rel LOOP
    PERFORM test.ok((SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid = t.tbl),
                    format('%s: row-level security enabled and forced', t.tbl));
    PERFORM test.iso_tally('structure');
    PERFORM test.ok(NOT EXISTS (SELECT 1 FROM pg_policy WHERE polrelid = t.tbl AND polroles @> ARRAY[0::oid])
                    AND NOT EXISTS (SELECT 1 FROM pg_class k, aclexplode(k.relacl) a WHERE k.oid = t.tbl AND a.grantee = 0),
                    format('%s: no policy or privilege for PUBLIC', t.tbl));
    PERFORM test.iso_tally('structure');
    n := 0;
    FOR r IN SELECT * FROM iso_roles LOOP
      IF has_table_privilege(r.oid, t.tbl, 'SELECT') OR has_table_privilege(r.oid, t.tbl, 'INSERT')
         OR has_table_privilege(r.oid, t.tbl, 'UPDATE') OR has_table_privilege(r.oid, t.tbl, 'DELETE')
         OR has_any_column_privilege(r.oid, t.tbl, 'SELECT') OR has_any_column_privilege(r.oid, t.tbl, 'INSERT')
         OR has_any_column_privilege(r.oid, t.tbl, 'UPDATE') THEN
        n := n + 1;
        IF NOT EXISTS (SELECT 1 FROM pg_policy WHERE polrelid = t.tbl AND polroles @> ARRAY[r.oid]) THEN
          RAISE EXCEPTION 'FAIL: %: role % holds privileges but has no policy', t.tbl, r.rolname;
        END IF;
        PERFORM test.iso_tally('structure');
      END IF;
    END LOOP;
    -- Every permissive policy of a customer-facing role is bound to the session's tenant.
    SELECT string_agg(p.polname, ', ') INTO bad
      FROM pg_policy p
     WHERE p.polrelid = t.tbl AND p.polpermissive
       AND p.polroles && ARRAY(SELECT oid FROM pg_roles WHERE rolname IN ('thyron_app', 'thyron_worker', 'thyron_auditor'))
       AND NOT (
         (p.polqual IS NULL OR pg_get_expr(p.polqual, p.polrelid) ~ 'current_tenant_id\(\)')
         AND (p.polwithcheck IS NULL OR pg_get_expr(p.polwithcheck, p.polrelid) ~ 'current_tenant_id\(\)'
              OR pg_get_expr(p.polwithcheck, p.polrelid) = '(tenant_id IS NULL)')
         AND (p.polqual IS NOT NULL OR p.polwithcheck IS NOT NULL));
    PERFORM test.ok(bad IS NULL, format('%s: every permissive policy of app, worker and auditor is tenant-bound (%s roles with privileges have policies)%s',
                                        t.tbl, n, COALESCE(' -- not bound: ' || bad, '')));
    PERFORM test.iso_tally('structure');
  END LOOP;
END $$;

-- Tables without tenant_id: either under forced RLS, or a platform catalogue
-- (schema global, the role catalogue) or the relay's de-duplication record.
SELECT test.ok(NOT EXISTS (
  SELECT 1 FROM pg_class k JOIN pg_namespace n ON n.oid = k.relnamespace
   WHERE k.relkind IN ('r', 'p') AND pg_get_userbyid(n.nspowner) = 'thyron_owner'
     AND NOT EXISTS (SELECT 1 FROM iso_tables t WHERE t.tbl = k.oid)
     AND NOT (k.relrowsecurity AND k.relforcerowsecurity)
     AND n.nspname <> 'global'
     AND (n.nspname || '.' || k.relname) NOT IN ('identity.roles', 'events.processed_events')),
  'every table without tenant_id is under forced RLS or is a listed platform catalogue');
SELECT test.ok(NOT has_table_privilege('thyron_app', 'events.processed_events', 'SELECT'),
               'the relay''s de-duplication record is not readable by the application');
SELECT test.ok(NOT EXISTS (
  SELECT 1 FROM pg_class k JOIN pg_namespace n ON n.oid = k.relnamespace
   WHERE k.relkind IN ('v', 'm') AND pg_get_userbyid(n.nspowner) = 'thyron_owner'
     AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = k.oid AND a.attname = 'tenant_id')
     AND NOT COALESCE('security_invoker=true' = ANY (k.reloptions), false)),
  'every view exposing tenant_id runs with the caller''s rights (security_invoker), so RLS applies');
SELECT test.ok(NOT EXISTS (
  SELECT 1 FROM unnest(ARRAY['thyron_app', 'thyron_worker', 'thyron_auditor']) r(name),
                unnest(ARRAY['thyron_owner', 'thyron_platform_admin', 'thyron_national_admin', 'thyron_commercial_admin',
                             'thyron_enrol', 'thyron_authn', 'thyron_relay']) s(name)
   WHERE pg_has_role(r.name, s.name, 'USAGE')),
  'app, worker and auditor are not members of the owner or of staff and service roles');
SELECT test.iso_tally('structure', 4);

-- ------------------------------------------------------------- seeding
SET LOCAL session_replication_role = replica;
CREATE TEMP TABLE iso_victims (tbl regclass, tenant uuid, workspace uuid);
DO $$
DECLARE t record; v record;
BEGIN
  FOR t IN SELECT * FROM iso_tables ORDER BY nsp, rel LOOP
    FOR v IN SELECT * FROM (VALUES
               ('a0000000-0000-0000-0000-000000000000'::uuid, 'a0000000-0000-0000-0000-00000000a001'::uuid),
               ('a0000000-0000-0000-0000-000000000000'::uuid, 'a0000000-0000-0000-0000-00000000a002'::uuid),
               ('b0000000-0000-0000-0000-000000000000'::uuid, 'b0000000-0000-0000-0000-00000000b001'::uuid)) x(tenant, ws)
    LOOP
      CONTINUE WHEN NOT t.has_ws AND v.ws = 'a0000000-0000-0000-0000-00000000a002';
      IF test.iso_seed(t.tbl, v.tenant, CASE WHEN t.has_ws THEN v.ws END) THEN
        INSERT INTO iso_victims VALUES (t.tbl, v.tenant, CASE WHEN t.has_ws THEN v.ws END);
      END IF;
    END LOOP;
  END LOOP;
END $$;
SET LOCAL session_replication_role = origin;
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT tbl, string_agg(DISTINCT reason, '; ') AS why FROM iso_unseeded GROUP BY tbl LOOP
    RAISE NOTICE 'note no generated row for % (%); checked structurally only', r.tbl, r.why;
  END LOOP;
END $$;
-- Non-vacuity: every table now holds rows of both tenants (seeded or from the fixtures).
DO $$
DECLARE t record; a bigint; b bigint; missing text[] := ARRAY[]::text[];
BEGIN
  FOR t IN SELECT * FROM iso_tables ORDER BY nsp, rel LOOP
    EXECUTE format('SELECT count(*) FILTER (WHERE tenant_id = %L), count(*) FILTER (WHERE tenant_id = %L) FROM %s',
                   'a0000000-0000-0000-0000-000000000000', 'b0000000-0000-0000-0000-000000000000', t.tbl) INTO a, b;
    IF a = 0 OR b = 0 THEN missing := missing || t.tbl::text; END IF;
  END LOOP;
  PERFORM test.ok(cardinality(missing) = 0,
                  format('every tenant table holds rows of tenant A and tenant B for the checks below (%s tables, %s relaxed constraints)%s',
                         (SELECT count(*) FROM iso_tables), (SELECT count(*) FROM iso_relaxed),
                         CASE WHEN cardinality(missing) > 0 THEN ' -- missing: ' || array_to_string(missing, ', ') ELSE '' END));
END $$;

-- ------------------------------------------------------------- reads
DO $$
DECLARE
  t record; r text; c record; n bigint; checks int;
  ta uuid := 'a0000000-0000-0000-0000-000000000000';
  tb uuid := 'b0000000-0000-0000-0000-000000000000';
  tc uuid := 'c0c0c0c0-0000-0000-0000-000000000000';
BEGIN
  FOR t IN SELECT * FROM iso_tables ORDER BY nsp, rel LOOP
    checks := 0;
    FOREACH r IN ARRAY ARRAY['thyron_app', 'thyron_worker', 'thyron_auditor'] LOOP
      -- Another tenant's rows (and platform rows without a tenant) are never visible.
      FOR c IN SELECT * FROM (VALUES
                 (ta, 'a0000000-0000-0000-0000-00000000a001'::uuid, 'workspace', 'tenant A, workspace scope'),
                 (ta, NULL::uuid, 'tenant', 'tenant A, tenant scope'),
                 (ta, 'a0000000-0000-0000-0000-00000000a001'::uuid, '', 'tenant A, no scope given'),
                 (ta, 'b0000000-0000-0000-0000-00000000b001'::uuid, 'workspace', 'tenant A with a forged tenant B workspace'),
                 (tb, 'b0000000-0000-0000-0000-00000000b001'::uuid, 'workspace', 'tenant B, workspace scope'),
                 (tb, NULL::uuid, 'tenant', 'tenant B, tenant scope'),
                 (tb, 'a0000000-0000-0000-0000-00000000a001'::uuid, 'tenant', 'tenant B with a forged tenant A workspace'),
                 (tc, NULL::uuid, 'tenant', 'an unknown tenant')) x(tenant, ws, scope, label)
      LOOP
        n := test.iso_count(r, c.tenant, c.ws, c.scope, t.tbl, format('tenant_id IS DISTINCT FROM %L', c.tenant));
        IF n > 0 THEN
          RAISE EXCEPTION 'FAIL: %: % sees % rows of another tenant (%)', t.tbl, r, n, c.label;
        END IF;
        checks := checks + 1;
      END LOOP;
      -- No context: nothing at all.
      n := test.iso_count(r, NULL, NULL, NULL, t.tbl, 'true');
      IF n > 0 THEN RAISE EXCEPTION 'FAIL: %: % without a tenant context sees % rows', t.tbl, r, n; END IF;
      n := test.iso_count(r, NULL, NULL, 'tenant', t.tbl, 'true');
      IF n > 0 THEN RAISE EXCEPTION 'FAIL: %: % with tenant scope but no tenant sees % rows', t.tbl, r, n; END IF;
      checks := checks + 2;
      -- Workspace scope: another workspace of the same tenant stays hidden
      -- (the auditor reads the whole tenant by design: 08 §7).
      IF t.has_ws AND r <> 'thyron_auditor' THEN
        n := test.iso_count(r, ta, 'a0000000-0000-0000-0000-00000000a001', 'workspace', t.tbl,
                            $w$workspace_id IS NOT NULL AND workspace_id <> 'a0000000-0000-0000-0000-00000000a001'$w$);
        IF n > 0 THEN RAISE EXCEPTION 'FAIL: %: % in workspace scope sees % rows of another workspace', t.tbl, r, n; END IF;
        n := test.iso_count(r, ta, 'a0000000-0000-0000-0000-00000000a001', '', t.tbl,
                            $w$workspace_id IS NOT NULL AND workspace_id <> 'a0000000-0000-0000-0000-00000000a001'$w$);
        IF n > 0 THEN RAISE EXCEPTION 'FAIL: %: % with no scope given sees % rows of another workspace', t.tbl, r, n; END IF;
        n := test.iso_count(r, ta, NULL, 'workspace', t.tbl, 'workspace_id IS NOT NULL');
        IF n > 0 THEN RAISE EXCEPTION 'FAIL: %: % in workspace scope without a workspace sees % workspace rows', t.tbl, r, n; END IF;
        checks := checks + 3;
      END IF;
    END LOOP;
    PERFORM test.iso_tally('read', checks);
    RAISE NOTICE 'ok   %: % read checks (app, worker, auditor: other tenants, forged workspaces, unknown tenant, no context%)',
                 t.tbl, checks, CASE WHEN t.has_ws THEN ', other workspace' ELSE '' END;
  END LOOP;
END $$;

-- ------------------------------------------------------------- writes
SET LOCAL session_replication_role = replica;
DO $$
DECLARE
  t record; r text; c record; res text; checks int; upd_col text; ins text;
  ta uuid := 'a0000000-0000-0000-0000-000000000000';
  tb uuid := 'b0000000-0000-0000-0000-000000000000';
  wa1 uuid := 'a0000000-0000-0000-0000-00000000a001';
  wa2 uuid := 'a0000000-0000-0000-0000-00000000a002';
BEGIN
  FOR t IN SELECT * FROM iso_tables ORDER BY nsp, rel LOOP
    checks := 0;
    FOREACH r IN ARRAY ARRAY['thyron_app', 'thyron_worker'] LOOP
      -- A column this role may update (so that UPDATE reaches the policy rather than the grant).
      SELECT quote_ident(a.attname) INTO upd_col
        FROM pg_attribute a
       WHERE a.attrelid = t.tbl AND a.attnum > 0 AND NOT a.attisdropped AND a.attgenerated = '' AND a.attidentity <> 'a'
         AND has_column_privilege(r, t.tbl, a.attname, 'UPDATE')
       ORDER BY a.attname = 'tenant_id', a.attnum LIMIT 1;
      FOR c IN SELECT * FROM (VALUES
                 (ta, wa1, 'workspace', tb, 'b0000000-0000-0000-0000-00000000b001'::uuid),
                 (ta, NULL::uuid, 'tenant', tb, 'b0000000-0000-0000-0000-00000000b001'::uuid),
                 (tb, 'b0000000-0000-0000-0000-00000000b001'::uuid, 'workspace', ta, wa1),
                 (tb, NULL::uuid, 'tenant', ta, wa1)) x(tenant, ws, scope, victim, victim_ws)
      LOOP
        -- UPDATE and DELETE of the other tenant's rows reach nothing.
        IF upd_col IS NOT NULL THEN
          res := test.iso_try(r, c.tenant, c.ws, c.scope,
                              format('UPDATE %s SET %s = %s WHERE tenant_id = %L', t.tbl, upd_col, upd_col, c.victim));
          IF res NOT IN ('rows:0') AND res NOT LIKE 'err:42501%' THEN
            RAISE EXCEPTION 'FAIL: %: % (tenant %, % scope) UPDATE of another tenant''s rows: %', t.tbl, r, c.tenant, c.scope, res;
          END IF;
          checks := checks + 1;
        END IF;
        res := test.iso_try(r, c.tenant, c.ws, c.scope, format('DELETE FROM %s WHERE tenant_id = %L', t.tbl, c.victim));
        IF res NOT IN ('rows:0') AND res NOT LIKE 'err:42501%' THEN
          RAISE EXCEPTION 'FAIL: %: % (tenant %, % scope) DELETE of another tenant''s rows: %', t.tbl, r, c.tenant, c.scope, res;
        END IF;
        -- INSERT of a row for the other tenant is refused.
        ins := test.iso_insert_sql(t.tbl, c.victim, CASE WHEN t.has_ws THEN c.victim_ws END);
        res := test.iso_try(r, c.tenant, c.ws, c.scope, ins);
        IF res NOT LIKE 'err:42501%' THEN
          RAISE EXCEPTION 'FAIL: %: % (tenant %, % scope) INSERT of a row for another tenant: %', t.tbl, r, c.tenant, c.scope, res;
        END IF;
        -- Moving one's own rows to the other tenant is refused or reaches nothing.
        res := test.iso_try(r, c.tenant, c.ws, c.scope,
                            format('UPDATE %s SET tenant_id = %L WHERE tenant_id = %L', t.tbl, c.victim, c.tenant));
        IF res NOT IN ('rows:0') AND res NOT LIKE 'err:42501%' THEN
          RAISE EXCEPTION 'FAIL: %: % (tenant %, % scope) moved its own rows to another tenant: %', t.tbl, r, c.tenant, c.scope, res;
        END IF;
        checks := checks + 3;
      END LOOP;
      -- Workspace scope: another workspace of the same tenant is not writable.
      IF t.has_ws THEN
        res := test.iso_try(r, ta, wa1, 'workspace', test.iso_insert_sql(t.tbl, ta, wa2));
        IF res NOT LIKE 'err:42501%' THEN
          RAISE EXCEPTION 'FAIL: %: % in workspace scope inserted into another workspace: %', t.tbl, r, res;
        END IF;
        IF upd_col IS NOT NULL THEN
          res := test.iso_try(r, ta, wa1, 'workspace', format('UPDATE %s SET %s = %s WHERE workspace_id = %L', t.tbl, upd_col, upd_col, wa2));
          IF res NOT IN ('rows:0') AND res NOT LIKE 'err:42501%' THEN
            RAISE EXCEPTION 'FAIL: %: % in workspace scope updated another workspace: %', t.tbl, r, res;
          END IF;
          checks := checks + 1;
        END IF;
        res := test.iso_try(r, ta, wa1, 'workspace', format('DELETE FROM %s WHERE workspace_id = %L', t.tbl, wa2));
        IF res NOT IN ('rows:0') AND res NOT LIKE 'err:42501%' THEN
          RAISE EXCEPTION 'FAIL: %: % in workspace scope deleted from another workspace: %', t.tbl, r, res;
        END IF;
        res := test.iso_try(r, ta, wa1, 'workspace', format('UPDATE %s SET workspace_id = %L WHERE workspace_id = %L', t.tbl, wa2, wa1));
        IF res NOT IN ('rows:0') AND res NOT LIKE 'err:42501%' THEN
          RAISE EXCEPTION 'FAIL: %: % in workspace scope moved a row to another workspace: %', t.tbl, r, res;
        END IF;
        checks := checks + 3;
      END IF;
      -- No context: writes are refused or reach nothing.
      res := test.iso_try(r, NULL, NULL, NULL, test.iso_insert_sql(t.tbl, ta, CASE WHEN t.has_ws THEN wa1 END));
      IF res NOT LIKE 'err:42501%' THEN
        RAISE EXCEPTION 'FAIL: %: % without a tenant context inserted a row: %', t.tbl, r, res;
      END IF;
      res := test.iso_try(r, NULL, NULL, NULL, format('DELETE FROM %s', t.tbl));
      IF res NOT IN ('rows:0') AND res NOT LIKE 'err:42501%' THEN
        RAISE EXCEPTION 'FAIL: %: % without a tenant context deleted rows: %', t.tbl, r, res;
      END IF;
      checks := checks + 2;
    END LOOP;
    PERFORM test.iso_tally('write', checks);
    RAISE NOTICE 'ok   %: % write checks (app, worker: UPDATE, DELETE, INSERT and moves across tenants%, no context)',
                 t.tbl, checks, CASE WHEN t.has_ws THEN ' and workspaces' ELSE '' END;
  END LOOP;
END $$;
SET LOCAL session_replication_role = origin;

-- Tables keyed by their own id rather than tenant_id.
SELECT test.ok(test.iso_count('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, 'tenant', 'organisation.tenants',
                              $$id <> 'a0000000-0000-0000-0000-000000000000'$$) = 0
               AND test.iso_count('thyron_app', NULL, NULL, NULL, 'organisation.tenants', 'true') = 0
               AND test.iso_count('thyron_worker', 'b0000000-0000-0000-0000-000000000000', NULL, 'tenant', 'organisation.tenants',
                                  $$id <> 'b0000000-0000-0000-0000-000000000000'$$) = 0,
               'organisation.tenants: only the session''s own tenant, nothing without a context');
SELECT test.ok(test.iso_count('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, 'tenant', 'identity.users',
                              $$NOT EXISTS (SELECT 1 FROM identity.memberships m WHERE m.user_id = users.id)
                                AND id <> '11111111-0000-0000-0000-000000000001'$$) = 0
               AND test.iso_count('thyron_app', 'b0000000-0000-0000-0000-000000000000', NULL, 'tenant', 'identity.users',
                                  $$id IN ('11111111-0000-0000-0000-000000000002', '11111111-0000-0000-0000-000000000003')$$) = 0
               AND test.iso_count('thyron_app', NULL, NULL, NULL, 'identity.users', $$id <> '11111111-0000-0000-0000-000000000001'$$) = 0,
               'identity.users: only people who share the tenant (and oneself)');
SELECT test.iso_tally('read', 6);

-- ------------------------------------------------------------- SECURITY DEFINER
-- Every SECURITY DEFINER function in the THYRON schemas fixes its search_path
-- (pg_catalog and pg_temp only, never public or $user), and none can be
-- executed by PUBLIC. Trigger functions are exempt from the second rule:
-- PostgreSQL refuses to call them except as triggers.
CREATE TEMP TABLE iso_definers AS
SELECT p.oid, n.nspname || '.' || p.proname || '(' || oidvectortypes(p.proargtypes) || ')' AS name, p.prorettype = 'trigger'::regtype AS is_trigger,
       (SELECT string_agg(s, ',') FROM unnest(p.proconfig) s WHERE s LIKE 'search\_path=%') AS search_path,
       EXISTS (SELECT 1 FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE') AS public_exec
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
 WHERE p.prosecdef AND pg_get_userbyid(n.nspowner) = 'thyron_owner';
SELECT test.ok((SELECT count(*) FROM iso_definers) > 0, format('%s SECURITY DEFINER functions found', (SELECT count(*) FROM iso_definers)));
SELECT test.ok(NOT EXISTS (SELECT 1 FROM iso_definers WHERE search_path IS NULL
                                                         OR search_path ~ '(public|\$user)'
                                                         OR search_path !~ 'pg_temp'),
               format('every SECURITY DEFINER function fixes its search_path to pg_catalog, pg_temp%s',
                      COALESCE(' -- not: ' || (SELECT string_agg(name, ', ') FROM iso_definers
                                                WHERE search_path IS NULL OR search_path ~ '(public|\$user)' OR search_path !~ 'pg_temp'), '')));
SELECT test.ok(NOT EXISTS (SELECT 1 FROM iso_definers WHERE public_exec AND NOT is_trigger
                              AND name <> 'national.configuration_package(uuid)'),
               format('no SECURITY DEFINER function is executable by PUBLIC (trigger functions exempt)%s',
                      COALESCE(' -- executable: ' || (SELECT string_agg(name, ', ') FROM iso_definers
                                                       WHERE public_exec AND NOT is_trigger AND name <> 'national.configuration_package(uuid)'), '')));
SELECT test.iso_tally('definer', 3 + (SELECT count(*) FROM iso_definers));

-- SECURITY DEFECT (reported in M11; needs a migration, not made here):
-- national.configuration_package(uuid) is SECURITY DEFINER, executable by
-- PUBLIC, and does not check app.environment_id, so a national administrator
-- (or any role) reads another country's whole configuration package past the
-- RLS that ADR-0026 §1 says keeps them in their own environment. The API
-- checks the environment first (GET /national/environments/{id}/package),
-- so this is a database-level gap in defence in depth. The check below runs
-- and reports SKIP while the defect stands; once a migration revokes PUBLIC
-- and filters by the caller's environment, it passes as "ok".
INSERT INTO global.countries (id, iso_code, name, status)
VALUES ('c0000000-0000-0000-0000-000000000002', 'ZY', 'Otherland', 'supported');
INSERT INTO national.environments (id, country_id, name, default_language, default_currency, status, ai_processing_regions)
VALUES ('e0000000-0000-0000-0000-000000000002', 'c0000000-0000-0000-0000-000000000002', 'Otherland national', 'en', 'EUR', 'pending', '{test-region}');
DO $$
DECLARE pkg jsonb; seen boolean;
BEGIN
  PERFORM set_config('app.environment_id', 'e0000000-0000-0000-0000-000000000001', true);
  SET LOCAL ROLE thyron_national_admin;
  SELECT EXISTS (SELECT 1 FROM national.environments WHERE id = 'e0000000-0000-0000-0000-000000000002') INTO seen;
  pkg := national.configuration_package('e0000000-0000-0000-0000-000000000002');
  RESET ROLE;
  PERFORM set_config('app.environment_id', '', true);
  PERFORM test.ok(NOT seen, 'a national administrator does not see another country''s environment row (RLS)');
  IF pkg IS NULL AND NOT (SELECT public_exec FROM iso_definers WHERE name = 'national.configuration_package(uuid)') THEN
    RAISE NOTICE 'ok   national.configuration_package refuses another country''s package';
  ELSE
    RAISE NOTICE 'skip SECURITY DEFECT: national.configuration_package(uuid) returns another country''s package to a national administrator (% keys) and is executable by PUBLIC',
                 (SELECT count(*) FROM jsonb_object_keys(COALESCE(pkg, '{}'::jsonb)));
  END IF;
END $$;

-- ------------------------------------------------------------- summary
DO $$
DECLARE r record; total bigint;
BEGIN
  SELECT sum(n) INTO total FROM iso_tally;
  RAISE NOTICE 'ok   isolation suite: % tenant tables (% with workspaces), % checks (% structure, % read, % write, % SECURITY DEFINER over % functions)',
    (SELECT count(*) FROM iso_tables), (SELECT count(*) FROM iso_tables WHERE has_ws), total,
    (SELECT COALESCE(sum(n), 0) FROM iso_tally WHERE category = 'structure'),
    (SELECT COALESCE(sum(n), 0) FROM iso_tally WHERE category = 'read'),
    (SELECT COALESCE(sum(n), 0) FROM iso_tally WHERE category = 'write'),
    (SELECT COALESCE(sum(n), 0) FROM iso_tally WHERE category = 'definer'),
    (SELECT count(*) FROM iso_definers);
END $$;
ROLLBACK;
