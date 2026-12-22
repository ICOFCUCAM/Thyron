#!/bin/sh
# THYRON hosted test site: starts PostgreSQL and core-api in one container.
# Test site only (see infra/test-site/README.md).
#
# On the first start (an empty /var/lib/thyron-test) it creates the database,
# applies every migration, loads the synthetic test data, and generates the
# passwords of the three database logins (kept in /var/lib/thyron-test/secrets,
# readable by root only). Later starts apply any new migrations and keep the data.
#
# Settings:
#   THYRON_TEST_ID_URL      the sign-in service, e.g. https://thyron-id.deploypro.us
#   THYRON_TEST_CLIENT_URL  client portal origin   (allowed to call the API)
#   THYRON_TEST_AGENCY_URL  agency portal origin
#   THYRON_TEST_ADMIN_URL   staff console origin
#   PORT                    API port (default 8080)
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

mkdir -p "$DATA" "$SECRETS" "$DATA/evidence" "$DATA/log" "$SOCK"
chmod 0700 "$SECRETS"
chown postgres:postgres "$SOCK" "$DATA/log"
chown thyron:thyron "$DATA/evidence"
chmod 0700 "$DATA/evidence"

as_pg() { gosu postgres "$@"; }
psql_db() { d=$1; shift; as_pg psql -X -q -v ON_ERROR_STOP=1 -d "$d" "$@"; }

first=0
if [ ! -s "$PGDATA/PG_VERSION" ]; then
  first=1
  mkdir -p "$PGDATA"; chown postgres:postgres "$PGDATA"; chmod 0700 "$PGDATA"
  as_pg initdb -D "$PGDATA" --auth-local=peer --auth-host=reject --username=postgres --encoding=UTF8 --locale=C.UTF-8 >/dev/null
  # Only the local socket: the superuser by peer (the postgres account), the
  # application logins by password. Nothing listens on the network.
  cat > "$PGDATA/pg_hba.conf" <<'EOF'
local all postgres peer
local all all scram-sha-256
EOF
  for login in app worker staff; do
    [ -s "$SECRETS/$login" ] || (umask 077; node -e "process.stdout.write(require('crypto').randomBytes(24).toString('base64url'))" > "$SECRETS/$login")
  done
fi

as_pg pg_ctl -D "$PGDATA" -o "-c listen_addresses='' -c unix_socket_directories=$SOCK" -w -l "$DATA/log/postgres.log" start >/dev/null

stop() {
  [ -n "${api:-}" ] && kill -TERM "$api" 2>/dev/null && wait "$api" 2>/dev/null || true
  as_pg pg_ctl -D "$PGDATA" -m fast -w stop >/dev/null || true
  exit 0
}
trap stop TERM INT

# Migrations: each applied once, in order, recorded in a small ledger.
as_pg psql -X -q -d postgres -tc "SELECT 1 FROM pg_database WHERE datname = '$DB'" | grep -q 1 || as_pg createdb "$DB"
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

url() { printf 'postgres://%s:%s@localhost:5432/%s?host=%s' "$1" "$(cat "$SECRETS/$2")" "$DB" "$SOCK"; }

cd /app/services/core-api
env -i PATH=/usr/local/bin:/usr/bin:/bin HOME=/nonexistent \
  NODE_ENV=test PORT="${PORT:-8080}" LOG_LEVEL="${LOG_LEVEL:-info}" \
  DATABASE_URL="$(url thyron_site_app app)" WORKER_DATABASE_URL="$(url thyron_site_worker worker)" \
  PLATFORM_DATABASE_URL="$(url thyron_site_staff staff)" \
  OIDC_ISSUER="$ID/realms/thyron" OIDC_JWKS_URI="$ID/realms/thyron/protocol/openid-connect/certs" OIDC_AUDIENCE=thyron-api \
  PLATFORM_OIDC_ISSUER="$ID/realms/thyron-staff" PLATFORM_OIDC_JWKS_URI="$ID/realms/thyron-staff/protocol/openid-connect/certs" \
  PLATFORM_OIDC_AUDIENCE=thyron-global-admin \
  OIDC_ALGORITHMS=RS256 REQUIRE_MFA=true AI_PROVIDER=none CREDENTIAL_VAULT=memory \
  EVIDENCE_STORE=fs EVIDENCE_STORE_DIR="$DATA/evidence" \
  WEB_ALLOWED_ORIGINS="${THYRON_TEST_CLIENT_URL%/},${THYRON_TEST_AGENCY_URL%/},${THYRON_TEST_ADMIN_URL%/}" \
  gosu thyron node dist/main.js &
api=$!
wait "$api"
