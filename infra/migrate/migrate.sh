#!/usr/bin/env bash
# Applies pending THYRON migrations (database/migrations) in order, each in its
# own transaction, and records them in thyron_migrations.applied. Run by the
# migration Job before a rollout (infra/k8s/base/migrate-job.yaml).
#
# - One runner at a time (advisory lock), so a repeated Job cannot race.
# - A migration that was applied and has since changed is refused, never re-run.
# - MIGRATE_BASELINE=<file name> records every migration up to and including
#   that file as applied without running it, for a database created before the
#   ledger existed (for example by database/scripts/reset-db.sh).
#
# Connection: libpq variables (PGHOST, PGPORT, PGDATABASE, PGUSER, PGPASSWORD,
# PGSSLMODE, PGSSLROOTCERT). The login must be able to create roles: migration
# 0001 creates the THYRON roles. On PostgreSQL 16 a non-superuser creator needs
# PGOPTIONS="-c createrole_self_grant=set,inherit" so that later migrations can
# SET ROLE thyron_owner, and BYPASSRLS and SET on session_replication_role
# WITH GRANT OPTION, granted once by the administrator (infra/README.md).
set -euo pipefail

dir="${MIGRATIONS_DIR:-/opt/thyron/migrations}"
baseline="${MIGRATE_BASELINE:-}"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
driver="$work/driver.sql"

shopt -s nullglob
files=("$dir"/[0-9][0-9][0-9][0-9]_*.sql)
if [ "${#files[@]}" -eq 0 ]; then
  echo "no migrations found in $dir" >&2
  exit 2
fi

{
  echo "\\set ON_ERROR_STOP on"
  echo "SET client_min_messages = warning;"
  echo "SELECT pg_advisory_lock(hashtext('thyron-migrations')) AS locked \\gset"
  echo "CREATE SCHEMA IF NOT EXISTS thyron_migrations;"
  echo "CREATE TABLE IF NOT EXISTS thyron_migrations.applied (filename text PRIMARY KEY, sha256 text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now(), baseline boolean NOT NULL DEFAULT false);"
  in_baseline=0
  [ -n "$baseline" ] && in_baseline=1
  for f in "${files[@]}"; do
    name="$(basename "$f")"
    # Names go into SQL literals: allow only the repository's naming pattern.
    if ! [[ "$name" =~ ^[0-9]{4}_[a-z0-9_]+\.sql$ ]]; then
      echo "unexpected migration file name: $name" >&2
      exit 2
    fi
    sum="$(sha256sum "$f" | cut -d' ' -f1)"
    echo "SELECT EXISTS (SELECT 1 FROM thyron_migrations.applied WHERE filename = '$name') AS done,"
    echo "       EXISTS (SELECT 1 FROM thyron_migrations.applied WHERE filename = '$name' AND sha256 <> '$sum') AS changed \\gset"
    echo "\\if :changed"
    echo "  DO \$\$ BEGIN RAISE EXCEPTION 'migration $name changed after it was applied; write a new migration instead'; END \$\$;"
    echo "\\elif :done"
    echo "  \\echo 'applied  $name'"
    echo "\\else"
    if [ "$in_baseline" -eq 1 ]; then
      echo "  \\echo 'baseline $name'"
      echo "  INSERT INTO thyron_migrations.applied (filename, sha256, baseline) VALUES ('$name', '$sum', true);"
    else
      echo "  \\echo 'migrate  $name'"
      echo "  BEGIN;"
      echo "  \\i $f"
      # A migration may end while acting as another role (SET ROLE thyron_owner):
      # the ledger is always written as the login that runs the migrations.
      echo "  RESET ROLE;"
      echo "  INSERT INTO thyron_migrations.applied (filename, sha256) VALUES ('$name', '$sum');"
      echo "  COMMIT;"
    fi
    echo "\\endif"
    if [ "$in_baseline" -eq 1 ] && [ "$name" = "$baseline" ]; then
      in_baseline=0
    fi
  done
  echo "SELECT pg_advisory_unlock(hashtext('thyron-migrations')) AS unlocked \\gset"
} > "$driver"

if [ -n "$baseline" ] && ! grep -qx -- "$baseline" < <(printf '%s\n' "${files[@]##*/}"); then
  echo "MIGRATE_BASELINE names no migration file" >&2
  exit 2
fi

psql -X -q -v ON_ERROR_STOP=1 -f "$driver"
echo "migrations complete"
