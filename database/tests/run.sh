#!/usr/bin/env bash
# Runs every THYRON migration on a fresh database, loads the test fixtures and
# runs each test file. Any failed assertion stops the run with a non-zero exit.
#
# Connection settings come from the usual libpq variables (PGHOST, PGPORT,
# PGUSER, PGPASSWORD). The user must be a superuser: migration 0001 creates
# roles and the tests switch between roles with SET ROLE.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
db="${THYRON_TEST_DB:-thyron_test}"
"$here/../scripts/reset-db.sh" "$db" --fixtures
for t in "$here"/[0-9]*_*.sql; do
  echo "test     $(basename "$t")"
  if ! psql -X -v ON_ERROR_STOP=1 -q -d "$db" -f "$t" 2>&1 | sed -nE 's/^psql:[^:]*:[0-9]*: //; s/^NOTICE:  //p; /ERROR|FAIL|CONTEXT/p'; then
    echo "FAILED   $(basename "$t")"; exit 1
  fi
done
echo "all database tests passed"
