#!/bin/bash
# Runs a pgBackRest backup to every repository, on the primary only
# (systemd timers thyron-backup-full and thyron-backup-diff).
set -euo pipefail
type=${1:?full or diff}
if [ "$(runuser -u postgres -- psql -XAtqc 'SELECT pg_is_in_recovery()')" != f ]; then
  echo "standby: no backup taken here"; exit 0
fi
for repo in $(grep -oE '^repo[0-9]+-type' /etc/pgbackrest/pgbackrest.conf | grep -oE '[0-9]+'); do
  runuser -u postgres -- pgbackrest --stanza=thyron --type="$type" --repo="$repo" backup
done
