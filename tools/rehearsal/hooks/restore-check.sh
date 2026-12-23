#!/usr/bin/env bash
# Reference backup-restore hook for the rehearsal (REHEARSAL_HOOK_BACKUP_RESTORE):
# a backup of a PostgreSQL database restored into a scratch database and
# verified, with database/scripts/verify-restore.sh (acceptance test S-009).
# A reference for an environment whose database the operator can reach, not
# the production drill: the production backup system (point-in-time
# recovery of the managed database, in its own region) is an open
# infrastructure decision, and its own procedure replaces this hook.
#
# Settings (passed through the rehearsal as REHEARSAL_HOOKENV_<NAME>):
#   RESTORE_SOURCE_DB   the database to back up and restore (required)
#   RESTORE_ATTEMPTS    tries when the source changes while it is dumped (default 3)
#   RESTORE_DUMP, RESTORE_FINGERPRINT
#                       verify an existing backup and its fingerprint instead
#   PGHOST PGPORT PGUSER PGPASSWORD   a superuser on the cluster (as verify-restore.sh needs)
#
# Exit 0 restored and verified; 3 not configured; 1 a check failed.
set -uo pipefail
repo="${REHEARSAL_REPO:-$(cd "$(dirname "$0")/../../.." && pwd)}"
out="${REHEARSAL_OUT_DIR:-.}"
if [ -z "${RESTORE_SOURCE_DB:-}" ] && [ -z "${RESTORE_DUMP:-}" ]; then
  echo '{"status":"not_available","detail":"RESTORE_SOURCE_DB or RESTORE_DUMP is not set"}'
  exit 3
fi
work="$(mktemp -d "${TMPDIR:-/tmp}/thyron-rehearsal-restore.XXXXXX")"
trap 'rm -rf "$work"' EXIT
started=$(date +%s)
if [ -n "${RESTORE_DUMP:-}" ]; then
  "$repo/database/scripts/verify-restore.sh" --work "$work" --dump "$RESTORE_DUMP" --fingerprint "${RESTORE_FINGERPRINT:?RESTORE_FINGERPRINT goes with RESTORE_DUMP}"
  rc=$?
else
  # A live source can change while it is dumped (the check then refuses, rightly): try again
  # after a pause, up to RESTORE_ATTEMPTS times. A source that never settles needs a backup
  # taken with its fingerprint (RESTORE_DUMP and RESTORE_FINGERPRINT).
  attempts="${RESTORE_ATTEMPTS:-3}"
  for i in $(seq 1 "$attempts"); do
    mkdir -p "$work/$i"
    "$repo/database/scripts/verify-restore.sh" --work "$work/$i" "$RESTORE_SOURCE_DB" 2>&1 | tee "$work/attempt-$i.log"
    rc=${PIPESTATUS[0]}
    if [ "$rc" -eq 0 ] || ! grep -q 'the source changed while it was being dumped' "$work/attempt-$i.log"; then break; fi
    [ "$i" -lt "$attempts" ] && { echo "the source changed during attempt $i; trying again"; sleep "${RESTORE_RETRY_SECONDS:-10}"; }
  done
fi
seconds=$(( $(date +%s) - started ))
if [ "$rc" -eq 0 ]; then
  echo "{\"status\":\"pass\",\"detail\":\"restored into a scratch database and verified (row hashes, schema, roles, policies, audit and custody chains)\",\"measurements\":{\"restore_seconds\":$seconds}}"
  exit 0
fi
echo "{\"status\":\"fail\",\"detail\":\"verify-restore.sh exited $rc\",\"measurements\":{\"restore_seconds\":$seconds}}"
exit 1
