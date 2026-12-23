#!/bin/bash
# PostgreSQL 16 on a THYRON database server on Contabo (written by cloud-init;
# run by infra/tools/contabo_bootstrap.py over SSH). Every secret arrives on
# stdin, never on a command line, in cloud-init or in Terraform state.
#
#   thyron-postgres volume SIZE_GB   stdin: the volume key. Creates the LUKS2-encrypted
#                                    volume that holds every database file, and opens it
#   thyron-postgres unlock           stdin: the volume key. Opens it after a reboot and
#                                    starts PostgreSQL (the volume never opens by itself)
#   thyron-postgres primary          stdin: JSON {replication_password, tls_cert, tls_key, tls_ca}
#                                    Creates the cluster (data checksums) and the replication login
#   thyron-postgres standby UPSTREAM SLOT
#                                    stdin: the same JSON. Copies the upstream with pg_basebackup
#                                    and follows it by streaming replication (TLS, verify-ca)
#   thyron-postgres slot NAME        creates a physical replication slot (on the upstream)
#   thyron-postgres backup           stdin: JSON {"repos": {"1": {access_key_id, secret_access_key,
#                                    cipher_pass}, "2": {...}}}. Writes pgBackRest's secrets,
#                                    then on the primary creates the stanza and checks archiving
#   thyron-postgres status           prints JSON: recovery, upstream, replay lag, public address (no secret)
#   thyron-postgres promote          makes this standby the primary (an operator's decision:
#                                    infra/tools/control_plane_failover.py or the database-failover
#                                    runbook), then creates its backup stanza and starts its backups
set -euo pipefail
PGV=16
DATA=/var/lib/postgresql/$PGV/main
CONF=/etc/postgresql/$PGV/main
IMG=/var/lib/thyron/pgdata.luks
MAP=thyron-pgdata
cmd=${1:?command}; shift || true
as_pg() { runuser -u postgres -- "$@"; }
psql_c() { as_pg psql -XAtq -c "$1"; }

write_tls() {  # $1: JSON on stdin already read into $json
  install -d -o postgres -g postgres -m 0700 "$CONF/tls"
  jq -r .tls_cert <<<"$json" > "$CONF/tls/server.crt"
  ( umask 077; jq -r .tls_key <<<"$json" > "$CONF/tls/server.key" )
  jq -r .tls_ca <<<"$json" > "$CONF/tls/ca.crt"
  chown postgres:postgres "$CONF"/tls/*; chmod 0600 "$CONF/tls/server.key"
  for k in tls_cert tls_key tls_ca replication_password; do
    [ -n "$(jq -r --arg k $k '.[$k] // empty' <<<"$json")" ] || { echo "missing $k" >&2; exit 2; }
  done
}

case "$cmd" in
  volume|unlock)
    key=$(head -c 4096)
    [ -n "$key" ] || { echo "no volume key on stdin" >&2; exit 2; }
    if [ "$cmd" = volume ]; then
      size=${1:?size in GB}
      [ -e "$IMG" ] && { echo "$IMG exists already; use unlock" >&2; exit 1; }
      install -d -m 0700 /var/lib/thyron
      fallocate -l "${size}G" "$IMG"
      printf '%s' "$key" | cryptsetup luksFormat --type luks2 --batch-mode --key-file=- "$IMG"
    fi
    [ -e /dev/mapper/$MAP ] || printf '%s' "$key" | cryptsetup open --type luks2 --key-file=- "$IMG" "$MAP"
    unset key
    blkid /dev/mapper/$MAP >/dev/null 2>&1 || mkfs.ext4 -q -L thyron-pgdata /dev/mapper/$MAP
    install -d -m 0755 /var/lib/postgresql
    mountpoint -q /var/lib/postgresql || mount /dev/mapper/$MAP /var/lib/postgresql
    chown postgres:postgres /var/lib/postgresql
    if [ "$cmd" = unlock ] && [ -d "$DATA" ]; then systemctl start postgresql@$PGV-main; fi
    echo "database volume open"
    ;;
  primary)
    mountpoint -q /var/lib/postgresql || { echo "the encrypted volume is not open" >&2; exit 1; }
    json=$(head -c 65536)
    [ -d "$DATA" ] && { echo "a cluster exists already" >&2; exit 1; }
    pg_createcluster $PGV main -- --data-checksums --auth-local=peer --auth-host=scram-sha-256
    write_tls
    cp /etc/thyron/postgresql.conf "$CONF/conf.d/thyron.conf"
    cp /etc/thyron/pg_hba.conf "$CONF/pg_hba.conf"
    systemctl enable --now postgresql@$PGV-main
    pw=$(jq -r .replication_password <<<"$json")
    [[ "$pw" =~ ^[A-Za-z0-9_-]{24,}$ ]] || { echo "the replication password must be 24 or more URL-safe characters" >&2; exit 2; }
    # On stdin, not the command line; statements are not logged (log_statement = none).
    as_pg psql -XAtq -v ON_ERROR_STOP=1 <<<"CREATE ROLE replicator WITH REPLICATION LOGIN PASSWORD '$pw';"
    echo "primary created"
    ;;
  standby)
    upstream=${1:?upstream host}; slot=${2:?slot}
    mountpoint -q /var/lib/postgresql || { echo "the encrypted volume is not open" >&2; exit 1; }
    json=$(head -c 65536)
    [ -d "$DATA" ] && { echo "a cluster exists already; remove it first (server replacement runbook)" >&2; exit 1; }
    pg_createcluster $PGV main >/dev/null
    systemctl stop postgresql@$PGV-main || true
    rm -rf "${DATA:?}"/*
    write_tls
    pw=$(jq -r .replication_password <<<"$json")
    ( umask 077; printf '%s:5432:replication:replicator:%s\n' "$upstream" "$pw" > /var/lib/postgresql/.pgpass )
    chown postgres:postgres /var/lib/postgresql/.pgpass
    as_pg pg_basebackup -h "$upstream" -U replicator -D "$DATA" -X stream -S "$slot" -R -c fast \
      -d "sslmode=verify-ca sslrootcert=$CONF/tls/ca.crt application_name=$(jq -r .node_name /etc/thyron/node.json)"
    cp /etc/thyron/postgresql.conf "$CONF/conf.d/thyron.conf"
    cp /etc/thyron/pg_hba.conf "$CONF/pg_hba.conf"
    systemctl enable --now postgresql@$PGV-main
    echo "standby of $upstream started"
    ;;
  slot)
    name=${1:?slot name}
    [[ "$name" =~ ^[a-z0-9_]{1,63}$ ]] || { echo "bad slot name" >&2; exit 2; }
    psql_c "SELECT pg_create_physical_replication_slot('$name') WHERE NOT EXISTS (SELECT 1 FROM pg_replication_slots WHERE slot_name = '$name')" >/dev/null
    echo "slot $name ready"
    ;;
  backup)
    json=$(head -c 65536)
    install -d -o postgres -g postgres -m 0750 /etc/pgbackrest/conf.d /var/spool/pgbackrest /var/log/pgbackrest
    ( umask 077
      for r in $(jq -r '.repos | keys[]' <<<"$json"); do
        printf 'repo%s-s3-key=%s\nrepo%s-s3-key-secret=%s\nrepo%s-cipher-pass=%s\n' \
          "$r" "$(jq -r --arg r "$r" '.repos[$r].access_key_id' <<<"$json")" \
          "$r" "$(jq -r --arg r "$r" '.repos[$r].secret_access_key' <<<"$json")" \
          "$r" "$(jq -r --arg r "$r" '.repos[$r].cipher_pass' <<<"$json")"
      done | sed '1i [global]' > /etc/pgbackrest/conf.d/secrets.conf )
    chown postgres:postgres /etc/pgbackrest/conf.d/secrets.conf; chmod 0600 /etc/pgbackrest/conf.d/secrets.conf
    if [ "$(psql_c 'SELECT pg_is_in_recovery()')" = f ]; then
      as_pg pgbackrest --stanza=thyron stanza-create
      as_pg pgbackrest --stanza=thyron check
      systemctl enable --now thyron-backup-full.timer thyron-backup-diff.timer
      echo "backups configured and archiving checked"
    else
      echo "standby: backup settings written; the stanza is created when this server is promoted"
    fi
    ;;
  status)
    pub=$(ip -4 -o addr show "$(ip -4 route show default | awk '{print $5; exit}')" | awk '{split($4,a,"/"); print a[1]; exit}')
    psql_c "SELECT json_build_object(
      'in_recovery', pg_is_in_recovery(),
      'upstream', (SELECT sender_host FROM pg_stat_wal_receiver LIMIT 1),
      'lag_seconds', CASE WHEN pg_is_in_recovery() THEN COALESCE(EXTRACT(EPOCH FROM now() - pg_last_xact_replay_timestamp()), 0) END,
      'public_ipv4', '$pub')"
    ;;
  promote)
    [ "$(psql_c 'SELECT pg_is_in_recovery()')" = t ] || { echo "not a standby: nothing to promote" >&2; exit 1; }
    [ "$(psql_c 'SELECT pg_promote(true, 300)')" = t ] || { echo "promotion did not finish within 300 s" >&2; exit 1; }
    if [ -s /etc/pgbackrest/conf.d/secrets.conf ]; then
      as_pg pgbackrest --stanza=thyron stanza-create
      systemctl enable --now thyron-backup-full.timer thyron-backup-diff.timer
      as_pg pgbackrest --stanza=thyron --type=full backup
    else
      echo "promoted; backups are not configured on this server (contabo_bootstrap.py --step backup)" >&2
    fi
    echo "promoted"
    ;;
  *) echo "unknown command $cmd" >&2; exit 2 ;;
esac
