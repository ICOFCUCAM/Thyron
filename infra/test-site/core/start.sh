#!/bin/sh
# THYRON hosted test site: starts PostgreSQL and core-api in one container.
# Test site only (see infra/test-site/README.md).
#
# On the first start (an empty /var/lib/thyron-test) it creates the database,
# applies every migration, loads the synthetic test data, and generates the
# passwords of the database logins (kept in /var/lib/thyron-test/secrets).
# Later starts apply any new migrations and keep the data.
#
# Everything runs as the image's postgres user, with no privileged step (hosts
# such as DeployPro drop the capabilities to change owners or users). So on the
# test site the database's role separation is not an operating-system boundary:
# the superuser signs in by peer only while migrations run, after which
# pg_hba.conf allows password logins alone and the superuser has no password,
# but the API runs as the same account. Production runs them apart (infra/k8s).
#
# Settings:
#   THYRON_TEST_ID_URL      the sign-in service, e.g. https://thyron-id.deploypro.us
#   THYRON_TEST_CLIENT_URL  client portal origin   (allowed to call the API)
#   THYRON_TEST_AGENCY_URL  agency portal origin
#   THYRON_TEST_ADMIN_URL   staff console origin
#   PORT                    API port (default 8080)
#   THYRON_TEST_AI_*        AI, off by default (M17): see ai-settings.sh and the README
#   THYRON_TEST_KEY_SERVICE none (default) or simulator: customer-managed keys on the
#                           in-process key simulator (never production), with the customer
#                           keys of THYRON_TEST_KEY_SIMULATOR_KEYS (default xt-rehearsal-kek)
#                           kept on the volume across restarts
#   THYRON_TEST_STATUS_PAGE_URL  unset (default): no status page. An https address: the
#                           status page's public routes (/api/v1/status/*) are served, with a
#                           link key generated on the volume (no e-mail provider: no e-mails)
#
# Rehearsal fixtures (tests/rehearsal/fixtures/*.sql, the rehearsal country XT) are
# loaded once per volume, on the first start and on the first start after they were
# added to an existing site, each recorded in public.thyron_test_fixtures.
set -eu

DATA=/var/lib/thyron-test
PGDATA="$DATA/pgdata"
SECRETS="$DATA/secrets"
DB=thyron
SOCK=/var/run/postgresql
export PGHOST="$SOCK" PGPORT=5432 PGOPTIONS="-c client_min_messages=warning"

fail() { echo "thyron-test-core: $*" >&2; exit 1; }
for v in THYRON_TEST_ID_URL THYRON_TEST_CLIENT_URL THYRON_TEST_AGENCY_URL THYRON_TEST_ADMIN_URL; do
  eval "val=\${$v:-}"
  [ -n "$val" ] || fail "$v is required"
  case "$val" in https://*) ;; *) [ "${THYRON_TEST_ALLOW_HTTP:-}" = 1 ] || fail "$v must use https" ;; esac
done
ID="${THYRON_TEST_ID_URL%/}"
KEY_SVC="${THYRON_TEST_KEY_SERVICE:-none}"
case "$KEY_SVC" in none|simulator) ;; *) fail "THYRON_TEST_KEY_SERVICE must be none or simulator" ;; esac
STATUS_URL="${THYRON_TEST_STATUS_PAGE_URL:-}"
case "$STATUS_URL" in ''|https://*) ;; *) fail "THYRON_TEST_STATUS_PAGE_URL must use https" ;; esac

# AI (M17): read first, so that the key leaves this script's environment before
# anything is started; only core-api is given it, and it is never printed.
. /usr/local/lib/thyron-test/ai-settings.sh
ai_settings || fail "$AI_SET_NOTE"
echo "thyron-test-core: $AI_SET_NOTE"

[ "$(id -un)" = postgres ] || fail "must run as the postgres user (the image's USER)"
umask 077
mkdir -p "$DATA" "$SECRETS" "$DATA/evidence" "$DATA/log"
chmod 0700 "$DATA" "$SECRETS" "$DATA/evidence" "$DATA/log"

psql_db() { d=$1; shift; psql -X -q -v ON_ERROR_STOP=1 -d "$d" "$@"; }
# Only the local socket, never the network. "setup": the superuser by peer, for migrations.
hba() {
  if [ "$1" = setup ]; then printf 'local all postgres peer\nlocal all all scram-sha-256\n'
  else printf 'local all all scram-sha-256\n'; fi > "$PGDATA/pg_hba.conf"
}

# One database per data folder, handed over between containers. DeployPro
# starts the new container before the old one is out of the way, and it keeps
# the previous deployment running (as a rollback) until a later deploy. Two
# PostgreSQL servers on the same files would corrupt them, and the old one's
# shutdown removes the new one's lock file. So:
#   - this script holds a lock on the data folder (fd 9) while it serves;
#     PostgreSQL, the API and the watcher do not inherit it, so it is released
#     exactly when this script ends;
#   - a new container that finds the lock held asks for the folder by writing
#     its container name to $DATA/handover-request, and answers on its port
#     with a placeholder (404, and 503 on /health/*) while it waits;
#   - the holder's watcher sees the request, stops the API and PostgreSQL
#     cleanly, marks itself retired and exits, which releases the lock;
#   - a retired container, if the host restarts it, only serves the
#     placeholder and never asks for the folder again;
#   - when several new containers wait, the newest request wins and the
#     others retire.
# To roll back, deploy the older commit again (a new container), not a kept
# deployment: a kept one has retired.
ME=$(cat /etc/hostname 2>/dev/null || echo "pid$$")
REQ="$DATA/handover-request"
RETIRED="$DATA/retired"
mkdir -p "$RETIRED"; chmod 0700 "$RETIRED"
placeholder_start() {
  PORT="${PORT:-8080}" node -e "require('http').createServer((q,r)=>{r.writeHead(q.url.startsWith('/health')?503:404,{'content-type':'application/json','retry-after':'5'});r.end('{\"status\":\"starting\"}')}).listen(+process.env.PORT)" 9>&- &
  placeholder=$!
}
retire_forever() {
  touch "$RETIRED/$ME"
  exec 9>&-
  echo "retired: another container serves this data folder"
  [ -n "${placeholder:-}" ] || placeholder_start
  trap 'kill -TERM "$placeholder" 2>/dev/null; exit 0' TERM INT
  while :; do wait "$placeholder" 2>/dev/null || true; placeholder_start; done
}
claim() { printf '%s' "$ME" > "$REQ.$ME"; mv "$REQ.$ME" "$REQ"; }
requested() { cat "$REQ" 2>/dev/null || true; }

if [ -e "$RETIRED/$ME" ]; then placeholder=; retire_forever; fi
exec 9>"$DATA/instance.lock"
if flock -n 9; then
  claim
else
  echo "asking the previous container to hand over the database"
  claim
  placeholder_start
  trap 'kill -TERM "$placeholder" 2>/dev/null; exit 0' TERM INT
  while ! flock -n 9; do
    [ "$(requested)" = "$ME" ] || retire_forever
    sleep 2
  done
  [ "$(requested)" = "$ME" ] || retire_forever
  trap - TERM INT
  kill -TERM "$placeholder" 2>/dev/null; wait "$placeholder" 2>/dev/null || true
  placeholder=
  echo "the database was handed over; starting"
fi

first=0
if [ ! -s "$PGDATA/PG_VERSION" ]; then
  first=1
  mkdir -p "$PGDATA"; chmod 0700 "$PGDATA"
  initdb -D "$PGDATA" --auth-local=peer --auth-host=reject --username=postgres --encoding=UTF8 --locale=C.UTF-8 >/dev/null
  for login in app worker staff; do
    [ -s "$SECRETS/$login" ] || (umask 077; node -e "process.stdout.write(require('crypto').randomBytes(24).toString('base64url'))" > "$SECRETS/$login")
  done
fi

hba setup
pg_ctl -D "$PGDATA" -o "-c listen_addresses='' -c unix_socket_directories=$SOCK" -w -l "$DATA/log/postgres.log" start >/dev/null 9>&-

stop() {
  [ -n "${api:-}" ] && kill -TERM "$api" 2>/dev/null && wait "$api" 2>/dev/null || true
  [ -n "${synthetic:-}" ] && kill -TERM "$synthetic" 2>/dev/null || true
  pg_ctl -D "$PGDATA" -m fast -w stop >/dev/null || true
  [ -n "${watcher:-}" ] && kill -TERM "$watcher" 2>/dev/null || true
  exit 0
}
trap stop TERM INT

# Migrations: each applied once, in order, recorded in a small ledger.
psql -X -q -d postgres -tc "SELECT 1 FROM pg_database WHERE datname = '$DB'" | grep -q 1 || createdb "$DB"
psql_db "$DB" -c "CREATE TABLE IF NOT EXISTS public.thyron_test_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())"
for f in /app/database/migrations/[0-9]*.sql; do
  n=$(basename "$f")
  if ! psql_db "$DB" -tA -c "SELECT 1 FROM public.thyron_test_migrations WHERE name = '$n'" | grep -q 1; then
    echo "migrate  $n"
    psql_db "$DB" -f "$f"
    psql_db "$DB" -c "INSERT INTO public.thyron_test_migrations (name) VALUES ('$n')"
  fi
done

if [ "$first" = 1 ]; then
  echo "loading the synthetic test data"
  for f in helpers.sql seed.sql e2e-extra.sql agency-portal.sql staff.sql; do psql_db "$DB" -f "/app/database/fixtures/$f" >/dev/null; done
  app=$(cat "$SECRETS/app"); worker=$(cat "$SECRETS/worker"); staff=$(cat "$SECRETS/staff")
  psql_db "$DB" <<EOF
CREATE ROLE thyron_site_app LOGIN PASSWORD '$app' IN ROLE thyron_app;
CREATE ROLE thyron_site_worker LOGIN PASSWORD '$worker' IN ROLE thyron_worker;
ALTER ROLE thyron_e2e_staff RENAME TO thyron_site_staff;
ALTER ROLE thyron_site_staff PASSWORD '$staff';
EOF
fi

# Rehearsal fixtures (the rehearsal country XT, docs/pilot/rehearsal-country.md): each loaded
# once, also on a site set up before they existed, and recorded. Each file is idempotent itself.
psql_db "$DB" -c "CREATE TABLE IF NOT EXISTS public.thyron_test_fixtures (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())"
for f in /app/database/fixtures/rehearsal/*.sql; do
  [ -e "$f" ] || continue
  n="rehearsal/$(basename "$f")"
  if ! psql_db "$DB" -tA -c "SELECT 1 FROM public.thyron_test_fixtures WHERE name = '$n'" | grep -q 1; then
    echo "fixture  $n"
    psql_db "$DB" -f "$f" >/dev/null
    psql_db "$DB" -c "INSERT INTO public.thyron_test_fixtures (name) VALUES ('$n')"
  fi
done

# The scheduled checks' and the relay's own logins, also on a site set up before them: the
# partner-expiry check (M16, migration 0032), the contract-lifecycle check (M18, 0035) and the
# outbox relay (M18, 0038), each a member of its one database role only.
login() {   # login <login role> <secret file> <member of>
  [ -s "$SECRETS/$2" ] || (umask 077; node -e "process.stdout.write(require('crypto').randomBytes(24).toString('base64url'))" > "$SECRETS/$2")
  if ! psql_db "$DB" -tA -c "SELECT 1 FROM pg_roles WHERE rolname = '$1'" | grep -q 1; then
    pw=$(cat "$SECRETS/$2")
    # On standard input (printf is a shell builtin), so the password is in no process's arguments.
    printf "CREATE ROLE %s LOGIN PASSWORD '%s' IN ROLE %s;\n" "$1" "$pw" "$3" | psql_db "$DB" -f -
    pw=
  fi
}
login thyron_site_partner_expiry partner thyron_partner_expiry
login thyron_site_commercial_lifecycle lifecycle thyron_commercial_lifecycle
login thyron_site_relay relay thyron_relay

# Set-up done: from here on, password logins only (the superuser has none).
hba run
pg_ctl -D "$PGDATA" reload >/dev/null

url() { printf 'postgres://%s:%s@localhost:5432/%s?host=%s' "$1" "$(cat "$SECRETS/$2")" "$DB" "$SOCK"; }

# core-api's AI variables, as positional parameters (POSIX sh has no arrays).
set -- AI_PROVIDER="$AI_SET_PROVIDER"
if [ "$AI_SET_PROVIDER" != none ]; then
  set -- "$@" AI_MODEL="$AI_SET_MODEL" AI_PROVIDER_REGION="$AI_SET_REGION" AI_REGISTERED_LOCATIONS="$AI_SET_REGION"
  if [ -n "$AI_SET_ENDPOINT" ]; then set -- "$@" AI_SELF_HOSTED_ENDPOINT="$AI_SET_ENDPOINT" AI_SELF_HOSTED_AUTH="$AI_SET_AUTH"; fi
  if [ -n "$AI_SET_SECRET_NAME" ]; then set -- "$@" "$AI_SET_SECRET_NAME=$AI_SET_SECRET"; fi
fi
if [ "$AI_SET_SYNTHETIC" = 1 ]; then
  # Its token in a file only this account reads, written afresh at each start.
  (umask 077; printf '%s' "$AI_SET_SECRET" > "$SECRETS/synthetic-model-token")
  env -i PATH=/usr/local/bin:/usr/bin:/bin HOME=/nonexistent SYNTHETIC_MODEL_TOKEN_FILE="$SECRETS/synthetic-model-token" \
    node --experimental-strip-types --no-warnings /app/tools/synthetic-model/synthetic-model.ts --host 127.0.0.1 --port "$AI_SYNTHETIC_PORT" 9>&- &
  synthetic=$!
fi
AI_SET_SECRET=
# Customer-managed keys on the simulator (test site only; core-api refuses it in production).
if [ "$KEY_SVC" = simulator ]; then
  set -- "$@" KEY_SERVICE=simulator KEY_SERVICE_SIMULATOR_KEYS="${THYRON_TEST_KEY_SIMULATOR_KEYS:-xt-rehearsal-kek}" \
    KEY_SERVICE_SIMULATOR_STATE_FILE="$SECRETS/key-simulator.json"
fi
# The status page's public routes, with a link key kept on the volume (given to core-api only).
if [ -n "$STATUS_URL" ]; then
  [ -s "$SECRETS/status-link" ] || (umask 077; node -e "process.stdout.write(require('crypto').randomBytes(32).toString('base64url'))" > "$SECRETS/status-link")
  set -- "$@" STATUS_PAGE_ENABLED=true STATUS_PAGE_URL="$STATUS_URL" STATUS_LINK_SECRET="$(cat "$SECRETS/status-link")"
fi

cd /app/services/core-api
env -i PATH=/usr/local/bin:/usr/bin:/bin HOME=/nonexistent \
  NODE_ENV=test PORT="${PORT:-8080}" LOG_LEVEL="${LOG_LEVEL:-info}" \
  DATABASE_URL="$(url thyron_site_app app)" WORKER_DATABASE_URL="$(url thyron_site_worker worker)" \
  PARTNER_EXPIRY_DATABASE_URL="$(url thyron_site_partner_expiry partner)" \
  COMMERCIAL_LIFECYCLE_DATABASE_URL="$(url thyron_site_commercial_lifecycle lifecycle)" RELAY_DATABASE_URL="$(url thyron_site_relay relay)" \
  PLATFORM_DATABASE_URL="$(url thyron_site_staff staff)" \
  OIDC_ISSUER="$ID/realms/thyron" OIDC_JWKS_URI="$ID/realms/thyron/protocol/openid-connect/certs" OIDC_AUDIENCE=thyron-api \
  PLATFORM_OIDC_ISSUER="$ID/realms/thyron-staff" PLATFORM_OIDC_JWKS_URI="$ID/realms/thyron-staff/protocol/openid-connect/certs" \
  PLATFORM_OIDC_AUDIENCE=thyron-global-admin \
  OIDC_ALGORITHMS=RS256 REQUIRE_MFA=true CREDENTIAL_VAULT=memory \
  EVIDENCE_STORE=fs EVIDENCE_STORE_DIR="$DATA/evidence" \
  WEB_ALLOWED_ORIGINS="${THYRON_TEST_CLIENT_URL%/},${THYRON_TEST_AGENCY_URL%/},${THYRON_TEST_ADMIN_URL%/}" \
  "$@" node dist/main.js 9>&- &
api=$!
set --

# The watcher: hand the folder over when a newer container asks for it.
main=$$
( exec 9>&-
  while sleep 3; do
    r=$(requested)
    if [ -n "$r" ] && [ "$r" != "$ME" ]; then
      echo "handing the database over to $r"
      touch "$RETIRED/$ME"
      kill -TERM "$main"
      exit 0
    fi
  done ) &
watcher=$!
wait "$api"
