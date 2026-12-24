#!/usr/bin/env bash
# Prints the fingerprint of a THYRON database: one fact per line, sorted, for
# comparing a database with a restore of its backup (acceptance test S-009).
#   database/scripts/db-fingerprint.sh DATABASE > fingerprint.tsv
# Record one when a backup is taken; verify-restore.sh compares a restore
# with it. Uses the libpq variables (PGHOST, PGPORT, PGUSER, PGPASSWORD); the
# user must be a superuser, so that row-level security hides no rows.
#
# Lines (tab-separated):
#   table <schema.table> <rows> <row hash>   every table
#   sequence, rls, policy, trigger, extension, role, member,
#   database_acl, database_owner, database_setting, database_encoding
#   migration <NNNN>                         inferred migration level
#   migration_gap <NNNN>                     a later migration's objects exist although an earlier one's do not
#   schema <md5>                             hash of the schema-only dump, normalised (see schema_hash)
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
db="${1:?usage: db-fingerprint.sh DATABASE | --latest-level}"
migrations="${THYRON_MIGRATIONS_DIR:-$here/../migrations}"

# The migration level. The database keeps no migration ledger, so the level
# is inferred: each migration file's tables, views and functions (as its
# CREATE statements name them, less any a later file drops) must exist. The
# level is the last migration before the first one whose objects are absent.
migration_objects() {
  awk '
    FNR == 1 { level = substr(FILENAME, match(FILENAME, /[0-9]+_[^\/]*$/), 4) }
    {
      line = tolower($0)
      if (match(line, /^[ \t]*create[ \t]+(or[ \t]+replace[ \t]+)?(table|view|materialized[ \t]+view|function)([ \t]+if[ \t]+not[ \t]+exists)?[ \t]+[a-z_][a-z0-9_]*\.[a-z_][a-z0-9_]*/)) {
        s = substr(line, RSTART, RLENGTH); n = split(s, w, /[ \t]+/); name = w[n]
        kind = (s ~ /function/) ? "f" : "r"
        # A helper a migration creates in pg_temp lasts only for its session: never part of the level (M22).
        if (name ~ /^pg_temp\./) next
        if (!((kind, name) in first)) { first[kind, name] = level; order[++count] = kind SUBSEP name }
        dropped[kind, name] = 0
      } else if (match(line, /^[ \t]*drop[ \t]+(table|view|materialized[ \t]+view|function)([ \t]+if[ \t]+exists)?[ \t]+[a-z_][a-z0-9_]*\.[a-z_][a-z0-9_]*/)) {
        s = substr(line, RSTART, RLENGTH); n = split(s, w, /[ \t]+/); name = w[n]
        kind = (s ~ /function/) ? "f" : "r"
        dropped[kind, name] = 1
      }
    }
    END {
      for (i = 1; i <= count; i++) {
        split(order[i], k, SUBSEP)
        if (!dropped[k[1], k[2]]) printf "%s(%s,%s,%s)", (out++ ? "," : ""), "\047" first[k[1], k[2]] "\047", "\047" k[1] "\047", "\047" k[2] "\047"
      }
    }' "$migrations"/[0-9]*.sql
}

migration_level() {
  local values
  values="$(migration_objects)"
  [ -n "$values" ] || { echo "migration	unknown"; return; }
  psql -X -q -At -v ON_ERROR_STOP=1 -d "$db" -c "
    WITH m(level, kind, name) AS (VALUES $values),
    s AS (
      SELECT level, bool_and(CASE kind
               WHEN 'r' THEN to_regclass(name) IS NOT NULL
               ELSE EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                             WHERE n.nspname = split_part(name, '.', 1) AND p.proname = split_part(name, '.', 2)) END) AS ok
        FROM m GROUP BY level),
    first_missing AS (SELECT min(level) AS level FROM s WHERE NOT ok)
    SELECT 'migration' || E'\t' || coalesce((SELECT max(level) FROM s WHERE level < coalesce((SELECT level FROM first_missing), '9999')), 'none')
    UNION ALL
    SELECT 'migration_gap' || E'\t' || level FROM s WHERE ok AND level > (SELECT level FROM first_missing)"
}

schema_hash() {
  # pg_dump's comment lines, blank lines and the per-run \restrict key differ
  # between dumps of identical schemas, so they are left out. Parentheses are
  # removed too: PostgreSQL flattens nested ANDs when it re-parses a CHECK
  # constraint, so a restored constraint prints with fewer parentheses than
  # the one the migration created, though it is the same constraint.
  pg_dump --schema-only --no-tablespaces -d "$db" \
    | grep -v -E '^(--|\\restrict |\\unrestrict )' | grep -v '^$' | tr -d '()' | md5sum | cut -d' ' -f1
}

# --latest-level: the highest migration of this repository whose objects the
# level inference can see (the level a fully migrated database reports).
if [ "$db" = "--latest-level" ]; then
  migration_objects | grep -o -E "\('[0-9]{4}'" | tr -d "('" | sort | tail -1
  exit 0
fi

{
  psql -X -q -At -v ON_ERROR_STOP=1 -d "$db" -f "$here/fingerprint.sql"
  migration_level
  printf 'schema\t%s\n' "$(schema_hash)"
} | LC_ALL=C sort
