#!/usr/bin/env bash
# Recreates a THYRON database and applies every migration in order.
#   database/scripts/reset-db.sh [database-name] [--fixtures]
# --fixtures also loads the test helpers and fixtures (test databases only).
# Uses the libpq variables PGHOST, PGPORT, PGUSER, PGPASSWORD; the user must
# be a superuser, because migration 0001 creates roles.
set -euo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
db="${1:-${THYRON_TEST_DB:-thyron_test}}"
fixtures="${2:-}"
psql -X -q -v ON_ERROR_STOP=1 -d postgres \
  -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '$db' AND pid <> pg_backend_pid()" >/dev/null
psql -X -q -v ON_ERROR_STOP=1 -d postgres -c "DROP DATABASE IF EXISTS \"$db\"" -c "CREATE DATABASE \"$db\""
for f in "$here"/migrations/[0-9]*.sql; do
  echo "migrate  $(basename "$f")"
  psql -X -q -v ON_ERROR_STOP=1 -d "$db" -f "$f"
done
if [ "$fixtures" = "--fixtures" ]; then
  psql -X -q -v ON_ERROR_STOP=1 -d "$db" -f "$here/tests/fixtures/helpers.sql"
  psql -X -q -v ON_ERROR_STOP=1 -d "$db" -f "$here/tests/fixtures/seed.sql"
  echo "fixtures loaded"
fi
