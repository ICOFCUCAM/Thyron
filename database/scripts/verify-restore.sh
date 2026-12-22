#!/usr/bin/env bash
# Backup restoration check (acceptance test S-009: data restored and verified).
#
#   verify-restore.sh [options] SOURCE_DB
#       Fingerprints SOURCE_DB, takes a pg_dump of it, fingerprints it again
#       (it must not have changed meanwhile), restores the dump into a fresh
#       scratch database and verifies the restore.
#   verify-restore.sh [options] --dump FILE --fingerprint FILE
#       Verifies an existing backup (pg_dump custom format, taken with
#       --create) against the fingerprint recorded when it was taken
#       (database/scripts/db-fingerprint.sh).
#
# Options:
#   --target NAME       scratch database (default thyron_restore_<pid>); it must
#                       start with thyron_restore_ and must not exist
#   --keep              keep the scratch database afterwards
#   --expect-latest     also require the migration level of this repository
#   --work DIR          directory for the dump and reports (default: a temporary one)
#
# Verifies: every table's row count and row hash; sequences; the inferred
# migration level and the schema; roles, memberships and their security
# attributes; row-level security (enabled, forced) and every policy; triggers;
# database-level privileges; then on the restore itself: every audit hash
# chain (compliance.verify_audit_chain), every evidence custody chain
# (intelligence.verify_custody_chain), RLS forced on every tenant table, the
# append-only triggers and the THYRON roles. Exits 0 when everything matches,
# 1 on any mismatch or failed check, 2 on a usage or restore error.
#
# Connection settings come from PGHOST, PGPORT, PGUSER, PGPASSWORD; the user
# must be a superuser (row-level security must not hide rows, and the restore
# keeps object owners). Roles are cluster objects that pg_dump does not hold:
# the restoring cluster must already have the THYRON roles (migration 0001's
# roles, or pg_dumpall --roles-only from the source cluster).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"

usage() { sed -n '2,33p' "$0" | sed 's/^# \{0,1\}//' >&2; exit 2; }

source_db="" dump="" fingerprint="" target="thyron_restore_$$" keep=0 expect_latest=0 work=""
while [ $# -gt 0 ]; do
  case "$1" in
    --dump) dump="${2:?}"; shift 2 ;;
    --fingerprint) fingerprint="${2:?}"; shift 2 ;;
    --target) target="${2:?}"; shift 2 ;;
    --keep) keep=1; shift ;;
    --expect-latest) expect_latest=1; shift ;;
    --work) work="${2:?}"; shift 2 ;;
    -h|--help) usage ;;
    -*) echo "unknown option $1" >&2; usage ;;
    *) [ -z "$source_db" ] || usage; source_db="$1"; shift ;;
  esac
done
if [ -n "$source_db" ]; then
  [ -z "$dump$fingerprint" ] || { echo "give a source database or --dump with --fingerprint, not both" >&2; exit 2; }
else
  [ -n "$dump" ] && [ -n "$fingerprint" ] || usage
  [ -r "$dump" ] && [ -r "$fingerprint" ] || { echo "cannot read the dump or the fingerprint" >&2; exit 2; }
fi
case "$target" in
  thyron_restore_*) ;;
  *) echo "the scratch database name must start with thyron_restore_ (got $target)" >&2; exit 2 ;;
esac
[[ "$target" =~ ^[a-z0-9_]+$ ]] || { echo "the scratch database name may hold only a-z, 0-9 and _" >&2; exit 2; }

psql_q() { psql -X -q -At -v ON_ERROR_STOP=1 "$@"; }
if [ "$(psql_q -d postgres -c "SELECT count(*) FROM pg_database WHERE datname = '$target'")" != 0 ]; then
  echo "the scratch database $target exists; drop it or choose another --target" >&2; exit 2
fi

cleanup_work=0
if [ -z "$work" ]; then work="$(mktemp -d)"; cleanup_work=1; fi
created=0
cleanup() {
  if [ "$created" = 1 ] && [ "$keep" = 0 ]; then
    psql_q -d postgres -c "DROP DATABASE IF EXISTS \"$target\" WITH (FORCE)" >/dev/null 2>&1 || true
  fi
  if [ "$cleanup_work" = 1 ]; then rm -rf "$work"; fi
}
trap cleanup EXIT

failures=0
fail() { echo "FAIL     $*"; failures=$((failures + 1)); }
pass() { echo "ok       $*"; }

echo "THYRON backup restoration check (S-009)"
if [ -n "$source_db" ]; then
  echo "source   $source_db"
  "$here/db-fingerprint.sh" "$source_db" > "$work/source.before.tsv"
  pg_dump --format=custom --create --file="$work/source.dump" -d "$source_db"
  "$here/db-fingerprint.sh" "$source_db" > "$work/source.tsv"
  if ! cmp -s "$work/source.before.tsv" "$work/source.tsv"; then
    echo "the source changed while it was being dumped; run the check on a quiescent source, or record a fingerprint with the backup" >&2
    diff "$work/source.before.tsv" "$work/source.tsv" | head -20 >&2 || true
    exit 2
  fi
  dump="$work/source.dump"
  fingerprint="$work/source.tsv"
else
  echo "dump     $dump"
  echo "against  $fingerprint"
fi
echo "target   $target"

# The archive's own database definition: encoding and locale, then its
# database-level privileges, owner and settings (kept only with --create).
pg_restore --create --schema-only --file="$work/create.sql" "$dump" || { echo "cannot read the dump $dump" >&2; exit 2; }
src_name="$(pg_restore --list "$dump" | sed -n 's/^;[[:space:]]*dbname: //p' | head -1)"
create_line="$(grep -m1 -E '^CREATE DATABASE ' "$work/create.sql" || true)"
if [ -z "$create_line" ] || [ -z "$src_name" ]; then
  echo "the dump does not hold its database definition; take it with pg_dump --format=custom --create" >&2; exit 2
fi
with_clause="${create_line#* WITH }"
[ "$with_clause" != "$create_line" ] || with_clause=""
quoted_src="$src_name"
[[ "$src_name" =~ ^[a-z_][a-z0-9_]*$ ]] || quoted_src="\"${src_name//\"/\"\"}\""
psql_q -d postgres -c "CREATE DATABASE \"$target\"${with_clause:+ WITH ${with_clause%;}}"
created=1
grep -E "^(GRANT|REVOKE) .* ON DATABASE $(printf '%s' "$quoted_src" | sed 's/[][\.*^$"]/\\&/g') |^ALTER (DATABASE|ROLE .* IN DATABASE) $(printf '%s' "$quoted_src" | sed 's/[][\.*^$"]/\\&/g') (OWNER TO|SET) " "$work/create.sql" \
  | awk -v src="$quoted_src" -v dst="\"$target\"" '{ i = index($0, " DATABASE " src " "); print substr($0, 1, i + 9) dst substr($0, i + 10 + length(src)) }' \
  > "$work/database-level.sql" || true

if ! pg_restore --exit-on-error --single-transaction --dbname="$target" "$dump" 2> "$work/restore.log"; then
  echo "the restore failed:" >&2; tail -20 "$work/restore.log" >&2; exit 2
fi
psql_q -d "$target" -f "$work/database-level.sql"
pass "restored $(pg_restore --list "$dump" | grep -c -E '^[0-9]+;' ) archive entries into $target"

# Compare the fingerprints.
"$here/db-fingerprint.sh" "$target" > "$work/restored.tsv"
section() { awk -F'\t' -v k="$1" '$1 == k' "$2"; }
compare() { # label, keys...
  local label="$1"; shift
  local a="$work/cmp.a" b="$work/cmp.b"
  : > "$a"; : > "$b"
  for k in "$@"; do section "$k" "$fingerprint" >> "$a"; section "$k" "$work/restored.tsv" >> "$b"; done
  if cmp -s <(LC_ALL=C sort "$a") <(LC_ALL=C sort "$b"); then
    pass "$label ($(wc -l < "$a") items match)"
  else
    fail "$label differ:"
    { diff <(LC_ALL=C sort "$a") <(LC_ALL=C sort "$b") || true; } | grep -E '^[<>]' | sed 's/^</         backup:  /; s/^>/         restore: /' | head -20 || true
  fi
}
compare "table row counts and row hashes" table
compare "sequences" sequence
compare "roles, memberships and their security attributes" role member
compare "row-level security and policies" rls policy
compare "triggers" trigger
compare "extensions" extension
compare "database privileges, owner, settings and encoding" database_acl database_owner database_setting database_encoding
compare "schema (normalised schema-only dump)" schema

src_level="$(section migration "$fingerprint" | cut -f2)"
dst_level="$(section migration "$work/restored.tsv" | cut -f2)"
if [ -n "$src_level" ] && [ "$src_level" = "$dst_level" ]; then pass "migration level $dst_level, as in the backup"
else fail "migration level: backup ${src_level:-unknown}, restore ${dst_level:-unknown}"; fi
if [ -n "$(section migration_gap "$work/restored.tsv")" ]; then
  fail "migrations after $dst_level are partly present: $(section migration_gap "$work/restored.tsv" | cut -f2 | tr '\n' ' ')"
fi
latest="$("$here/db-fingerprint.sh" --latest-level)"
if [ "$expect_latest" = 1 ]; then
  if [ "$dst_level" = "$latest" ]; then pass "migration level is the repository's latest ($latest)"
  else fail "migration level $dst_level is not the repository's latest ($latest)"; fi
elif [ "$dst_level" != "$latest" ]; then
  echo "note     the repository's latest migration is $latest"
fi

# Integrity checks on the restore itself.
if ! psql_q -d "$target" -f "$here/restore-integrity.sql" > "$work/integrity.tsv" 2> "$work/integrity.log"; then
  fail "the integrity checks could not run: $(tail -1 "$work/integrity.log")"
fi
while IFS=$'\t' read -r status text; do
  case "$status" in
    ok) pass "$text" ;;
    FAIL) fail "$text" ;;
    *) echo "note     $text" ;;
  esac
done < "$work/integrity.tsv"

echo
if [ "$failures" = 0 ]; then
  echo "RESTORE VERIFIED: the restore matches the backup and its audit and custody chains verify"
  [ "$keep" = 1 ] && echo "kept     $target"
  exit 0
fi
echo "RESTORE NOT VERIFIED: $failures check(s) failed"
[ "$keep" = 1 ] && echo "kept     $target"
exit 1
