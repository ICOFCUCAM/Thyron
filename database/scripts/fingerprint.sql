-- A fingerprint of a THYRON database, one fact per line (tab-separated), for
-- comparing a database with its restored backup (acceptance test S-009).
-- Run as a superuser, so that row-level security does not hide rows:
--   psql -X -q -At -v ON_ERROR_STOP=1 -d DB -f database/scripts/fingerprint.sql
-- Used by database/scripts/db-fingerprint.sh, which adds the migration level
-- and the schema hash and sorts the lines.

-- Fixed output settings, so that row text is the same in any session.
SET TimeZone = 'UTC';
SET DateStyle = 'ISO, YMD';
SET IntervalStyle = 'postgres';
SET extra_float_digits = 3;
SET bytea_output = 'hex';
SET row_security = off;

-- Every table: its row count and an order-independent hash of its rows (the
-- sum of the two halves of each row's MD5), so that any changed, missing or
-- added row shows. ONLY, so that an inheritance parent counts its own rows.
SELECT format(
  $q$SELECT %L || E'\t' || count(*) || E'\t' || coalesce(sum(('x' || substr(h, 1, 16))::bit(64)::bigint::numeric), 0)
            || ':' || coalesce(sum(('x' || substr(h, 17, 16))::bit(64)::bigint::numeric), 0)
       FROM (SELECT md5(t::text) AS h FROM ONLY %I.%I t) s$q$,
  'table' || E'\t' || n.nspname || '.' || c.relname, n.nspname, c.relname)
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE c.relkind = 'r' AND n.nspname NOT IN ('pg_catalog', 'information_schema')
   AND n.nspname NOT LIKE 'pg\_toast%' AND n.nspname NOT LIKE 'pg\_temp%'
 ORDER BY 1
\gexec

-- Sequences and where they stand.
SELECT 'sequence' || E'\t' || schemaname || '.' || sequencename || E'\t' || coalesce(last_value::text, 'unused')
  FROM pg_sequences WHERE schemaname NOT IN ('pg_catalog', 'information_schema');

-- Row-level security on every table: enabled and forced.
SELECT 'rls' || E'\t' || n.nspname || '.' || c.relname || E'\t'
       || CASE WHEN c.relrowsecurity THEN 'enabled' ELSE 'disabled' END || E'\t'
       || CASE WHEN c.relforcerowsecurity THEN 'forced' ELSE 'not-forced' END
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE c.relkind IN ('r', 'p') AND n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg\_%';

-- Every policy, with a hash of its expressions.
SELECT 'policy' || E'\t' || schemaname || '.' || tablename || E'\t' || policyname || E'\t' || cmd || E'\t' || permissive
       || E'\t' || array_to_string(ARRAY(SELECT unnest(roles) ORDER BY 1), ',')
       || E'\t' || md5(coalesce(qual, '') || '|' || coalesce(with_check, ''))
  FROM pg_policies;

-- Triggers and whether they are enabled (the audit and custody logs depend on them).
SELECT 'trigger' || E'\t' || n.nspname || '.' || c.relname || E'\t' || t.tgname || E'\t' || t.tgenabled::text
  FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE NOT t.tgisinternal AND n.nspname NOT IN ('pg_catalog', 'information_schema');

-- Extensions.
SELECT 'extension' || E'\t' || extname || E'\t' || extversion FROM pg_extension;

-- The roles the database refers to (owners, grantees, policy roles) and
-- their security attributes. Roles live in the cluster, not in a dump: the
-- restoring cluster must have them, with the same attributes.
WITH user_ns AS (
  SELECT oid, nspowner, nspacl FROM pg_namespace
   WHERE nspname NOT IN ('pg_catalog', 'information_schema') AND nspname NOT LIKE 'pg\_%'
), refs(r) AS (
  SELECT nspowner FROM user_ns
  UNION SELECT (aclexplode(nspacl)).grantee FROM user_ns
  UNION SELECT relowner FROM pg_class WHERE relnamespace IN (SELECT oid FROM user_ns)
  UNION SELECT (aclexplode(relacl)).grantee FROM pg_class WHERE relnamespace IN (SELECT oid FROM user_ns)
  UNION SELECT proowner FROM pg_proc WHERE pronamespace IN (SELECT oid FROM user_ns)
  UNION SELECT (aclexplode(proacl)).grantee FROM pg_proc WHERE pronamespace IN (SELECT oid FROM user_ns)
  UNION SELECT typowner FROM pg_type WHERE typnamespace IN (SELECT oid FROM user_ns)
  UNION SELECT unnest(polroles) FROM pg_policy
  UNION SELECT defaclrole FROM pg_default_acl
  UNION SELECT (aclexplode(defaclacl)).grantee FROM pg_default_acl
  UNION SELECT (aclexplode(datacl)).grantee FROM pg_database WHERE datname = current_database()
)
SELECT 'role' || E'\t' || rolname || E'\t' || coalesce(nullif(concat_ws(',',
         CASE WHEN rolsuper THEN 'superuser' END, CASE WHEN rolbypassrls THEN 'bypassrls' END,
         CASE WHEN rolcanlogin THEN 'login' END, CASE WHEN rolcreaterole THEN 'createrole' END,
         CASE WHEN rolcreatedb THEN 'createdb' END, CASE WHEN NOT rolinherit THEN 'noinherit' END), ''), '-')
  FROM pg_roles WHERE oid IN (SELECT r FROM refs)
UNION ALL
-- Memberships between those roles (login roles of each environment are left out).
SELECT 'member' || E'\t' || m.rolname || E'\t' || g.rolname || CASE WHEN am.admin_option THEN E'\tadmin' ELSE '' END
  FROM pg_auth_members am JOIN pg_roles m ON m.oid = am.member JOIN pg_roles g ON g.oid = am.roleid
 WHERE am.member IN (SELECT r FROM refs) AND am.roleid IN (SELECT r FROM refs);

-- Database-level privileges and settings, which pg_dump keeps only with --create.
SELECT 'database_acl' || E'\t' || coalesce(g.rolname, 'PUBLIC') || E'\t' || a.privilege_type || CASE WHEN a.is_grantable THEN '*' ELSE '' END
  FROM pg_database d CROSS JOIN LATERAL aclexplode(d.datacl) a LEFT JOIN pg_roles g ON g.oid = a.grantee
 WHERE d.datname = current_database();
SELECT 'database_owner' || E'\t' || pg_get_userbyid(datdba) FROM pg_database WHERE datname = current_database();
SELECT 'database_setting' || E'\t' || coalesce(r.rolname, '*') || E'\t' || c
  FROM pg_db_role_setting s CROSS JOIN LATERAL unnest(s.setconfig) c LEFT JOIN pg_roles r ON r.oid = s.setrole
 WHERE s.setdatabase = (SELECT oid FROM pg_database WHERE datname = current_database());
SELECT 'database_encoding' || E'\t' || pg_encoding_to_char(encoding) || E'\t' || datcollate || E'\t' || datctype
  FROM pg_database WHERE datname = current_database();
