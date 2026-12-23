#!/bin/bash
# THYRON hosted test site: starts the sign-in service (Keycloak) once per data
# folder. Test site only (see infra/test-site/README.md).
#
# Keycloak keeps its database in an H2 file on the volume
# (/opt/keycloak/data/h2), which one process may open at a time. A host that
# starts the new container before it stops the old one (DeployPro does) would
# otherwise start a second Keycloak on the same file, and it fails with "file
# is locked". So, as the core container does (core/start.sh), the folder is
# locked for the container's whole life: while another container still holds
# it, a placeholder answers on the port (404 to everything; Keycloak's health
# endpoints are on its management port, which stays closed) so the host can
# switch over and stop the old container, and the start waits. Then Keycloak
# replaces this script (exec) and inherits the lock, which the kernel releases
# when Keycloak exits, however it exits.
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

exec 9>"$DATA/instance.lock"
if ! "$BUSYBOX" flock -n 9; then
  echo "thyron-test-id: waiting for the previous container to release $DATA"
  empty=$(mktemp -d)
  "$BUSYBOX" httpd -f -p "$PORT" -h "$empty" 9>&- &
  placeholder=$!
  "$BUSYBOX" flock 9 &
  waiter=$!
  # A stop while waiting ends the wait at once (the lock was never ours to release).
  trap 'kill -TERM "$waiter" "$placeholder" 2>/dev/null; exit 0' TERM INT
  # flock(2) locks belong to the open file, shared with the child: its lock is ours.
  wait "$waiter" || fail "could not lock $DATA"
  trap - TERM INT
  kill -TERM "$placeholder" 2>/dev/null || true
  wait "$placeholder" 2>/dev/null || true
  rmdir "$empty" 2>/dev/null || true
  echo "thyron-test-id: the previous container has released $DATA; starting"
fi

exec /opt/keycloak/bin/kc.sh "$@"
