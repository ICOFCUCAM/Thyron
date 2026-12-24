#!/usr/bin/env bash
# Scheduled restore test (M22; acceptance test S-009 on every schedule, not once).
# Restores the newest backup into a fresh scratch database and runs the
# restore check (database/scripts/verify-restore.sh --dump --fingerprint):
# every row hash, the schema, roles, row-level security, every audit and
# custody hash chain. The scratch database is dropped afterwards.
#
# Run by the restore-test CronJob (infra/k8s/components/restore-test) in the
# migrate image, or by hand:
#   RESTORE_DUMP_DIR=/backups infra/migrate/restore-test.sh
#
# RESTORE_DUMP_DIR    where the backups are: NAME.dump (pg_dump custom format,
#                     taken with --create) with NAME.fingerprint beside it
#                     (database/scripts/db-fingerprint.sh at backup time).
# RESTORE_ENVIRONMENT development | staging | production (for the record).
# PGHOST, PGPORT, PGUSER, PGPASSWORD, PGSSLMODE: the scratch cluster, never
#                     the production one: a superuser there (the restore
#                     keeps owners; row-level security must not hide rows).
# THYRON_RELIABILITY_DATABASE_URL: where the result is recorded
#                     (operations.record_reliability_run, migration 0066); the
#                     worker turns it into thyron_restore_check_last_result and
#                     _last_success_timestamp_seconds{check="scheduled_restore"}
#                     (THY-MON-11). Unset: the result is printed only.
# Exit status: 0 passed, 1 the check failed, 2 no backup or a usage error.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
scripts="${THYRON_DB_SCRIPTS:-$here/scripts}"
[ -x "$scripts/verify-restore.sh" ] || scripts="$here/../../database/scripts"
dir="${RESTORE_DUMP_DIR:?RESTORE_DUMP_DIR: where the backups are}"
environment="${RESTORE_ENVIRONMENT:?RESTORE_ENVIRONMENT: development, staging or production}"
case "$environment" in development|staging|production) ;; *) echo "RESTORE_ENVIRONMENT must be development, staging or production" >&2; exit 2 ;; esac

record() {  # result detail measurements-json
  local finished; finished="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  echo "restore test: $1 ($2)"
  if [ -z "${THYRON_RELIABILITY_DATABASE_URL:-}" ]; then
    echo '{"recorded": false, "reason": "THYRON_RELIABILITY_DATABASE_URL is not set"}'
    return 0
  fi
  # The result goes to psql as variables (quoted by psql). The connection string is psql's argument: it is
  # visible only inside this container's own process namespace, never logged. The scratch cluster's PG* settings are cleared for it.
  env -u PGHOST -u PGPORT -u PGUSER -u PGPASSWORD -u PGDATABASE -u PGSSLMODE -u PGSSLROOTCERT \
    psql "$THYRON_RELIABILITY_DATABASE_URL" -X -q -At -v ON_ERROR_STOP=1 -v result="$1" -v detail="$2" -v measurements="$3" -v started="$started" -v finished="$finished" \
      -v environment="$environment" -v deployment="${THYRON_DEPLOYMENT_CODE:-}" -v release="${THYRON_RELEASE:-}" <<'SQL' >/dev/null
SELECT operations.record_reliability_run('restore_test', 'scheduled_restore', :'environment', NULLIF(:'deployment', ''), :'result',
       :'started'::timestamptz, :'finished'::timestamptz, :'measurements'::jsonb, NULLIF(:'detail', ''), 'restore-test.sh', NULLIF(:'release', ''));
SQL
}

started="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
t0="$(date +%s)"
shopt -s nullglob
dumps=("$dir"/*.dump)
if [ "${#dumps[@]}" -eq 0 ]; then
  record failed "no backup in the backup directory" '{}'
  exit 2
fi
# The newest backup by modification time.
latest="$(ls -1t "${dumps[@]}" | head -1)"
fingerprint="${latest%.dump}.fingerprint"
if [ ! -r "$fingerprint" ]; then
  record failed "the newest backup has no fingerprint" '{}'
  exit 2
fi
age=$(( t0 - $(stat -c %Y "$latest") ))
bytes="$(stat -c %s "$latest")"
target="thyron_restore_scheduled_$(date -u +%Y%m%d%H%M%S)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
if "$scripts/verify-restore.sh" --dump "$latest" --fingerprint "$fingerprint" --target "$target" --work "$work" > "$work/report.txt" 2>&1; then
  result=passed detail="backup $(basename "$latest") restored and verified"
else
  result=failed detail="backup $(basename "$latest"): $(grep -m1 -iE 'mismatch|fail|error' "$work/report.txt" | cut -c1-300 || echo 'the restore check failed')"
fi
tail -20 "$work/report.txt"
seconds=$(( $(date +%s) - t0 ))
record "$result" "$detail" "{\"duration_seconds\": $seconds, \"backup_age_seconds\": $age, \"backup_bytes\": $bytes}"
[ "$result" = passed ]
