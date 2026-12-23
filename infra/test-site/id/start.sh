#!/bin/bash
# THYRON hosted test site: starts the sign-in service (Keycloak) once per data
# folder. Test site only (see infra/test-site/README.md).
#
# Keycloak keeps its database in an H2 file on the volume
# (/opt/keycloak/data/h2), which one process may open at a time. DeployPro
# starts the new container before the old one is out of the way, and keeps the
# previous deployment running (as a rollback) until a later deploy. So the
# folder is handed over between containers, as the core container does
# (core/start.sh, which explains the protocol): this script holds a lock on the
# folder (fd 9) while Keycloak runs, a new container asks for the folder through
# handover-request and answers on the port with a placeholder (404 to
# everything; Keycloak's health endpoints are on its management port, which
# stays closed) while it waits, and the holder stops Keycloak, marks itself
# retired and exits. A retired container only serves the placeholder; the
# newest request wins. To roll back, deploy the older commit again.
#
# The Keycloak image has no flock or HTTP tool of its own: the image adds a
# static BusyBox for exactly these two (flock and httpd).
#
# Arguments are passed to kc.sh unchanged (the image's CMD: start --optimized --import-realm).
set -eu

DATA="${THYRON_TEST_ID_DATA:-/opt/keycloak/data/h2}"
BUSYBOX="${THYRON_TEST_BUSYBOX:-/opt/thyron/busybox}"
PORT="${KC_HTTP_PORT:-8080}"

fail() { echo "thyron-test-id: $*" >&2; exit 1; }
[ -x "$BUSYBOX" ] || fail "$BUSYBOX is missing"
[ -d "$DATA" ] && [ -w "$DATA" ] || fail "$DATA must be a writable folder (the volume)"

ME=$(cat /etc/hostname 2>/dev/null || echo "pid$$")
REQ="$DATA/handover-request"
RETIRED="$DATA/retired"
mkdir -p "$RETIRED"
empty=$(mktemp -d)
placeholder=
placeholder_start() { "$BUSYBOX" httpd -f -p "$PORT" -h "$empty" 9>&- & placeholder=$!; }
retire_forever() {
  touch "$RETIRED/$ME"
  exec 9>&-
  echo "thyron-test-id: retired: another container serves $DATA"
  [ -n "$placeholder" ] || placeholder_start
  trap 'kill -TERM "$placeholder" 2>/dev/null; exit 0' TERM INT
  while :; do wait "$placeholder" 2>/dev/null || true; placeholder_start; done
}
claim() { printf '%s' "$ME" > "$REQ.$ME"; mv "$REQ.$ME" "$REQ"; }
requested() { cat "$REQ" 2>/dev/null || true; }

[ -e "$RETIRED/$ME" ] && retire_forever
exec 9>"$DATA/instance.lock"
if "$BUSYBOX" flock -n 9; then
  claim
else
  echo "thyron-test-id: asking the previous container to hand over $DATA"
  claim
  placeholder_start
  trap 'kill -TERM "$placeholder" 2>/dev/null; exit 0' TERM INT
  while ! "$BUSYBOX" flock -n 9; do
    [ "$(requested)" = "$ME" ] || retire_forever
    "$BUSYBOX" sleep 2
  done
  [ "$(requested)" = "$ME" ] || retire_forever
  trap - TERM INT
  kill -TERM "$placeholder" 2>/dev/null || true
  wait "$placeholder" 2>/dev/null || true
  placeholder=
  echo "thyron-test-id: $DATA was handed over; starting"
fi

/opt/keycloak/bin/kc.sh "$@" 9>&- &
kc=$!
stop() {
  kill -TERM "$kc" 2>/dev/null || true
  wait "$kc" 2>/dev/null || true
  [ -n "${watcher:-}" ] && kill -TERM "$watcher" 2>/dev/null || true
  exit 0
}
trap stop TERM INT
main=$$
( exec 9>&-
  while "$BUSYBOX" sleep 3; do
    r=$(requested)
    if [ -n "$r" ] && [ "$r" != "$ME" ]; then
      echo "thyron-test-id: handing $DATA over to $r"
      touch "$RETIRED/$ME"
      kill -TERM "$main"
      exit 0
    fi
  done ) &
watcher=$!
wait "$kc"
status=$?
[ -n "${watcher:-}" ] && kill -TERM "$watcher" 2>/dev/null || true
exit "$status"
