#!/bin/sh
# THYRON web application server: writes this deployment's runtime
# configuration (/config.json) and Content-Security-Policy, then starts nginx.
# One image serves every country and customer; nothing deployment-specific is
# built in.
#
# Required:
#   THYRON_API_BASE_URL     the API base URL, ending in /api/v1 (https://api.example/api/v1)
#   THYRON_OIDC_ISSUER      the identity provider's issuer
#   THYRON_OIDC_CLIENT_ID   this application's public OIDC client id
# Optional:
#   THYRON_OIDC_AUDIENCE              access-token audience, when the identity provider needs it in the request
#   THYRON_OIDC_SCOPES                extra scopes, space-separated (openid is always asked for)
#   THYRON_OIDC_REDIRECT_URI          default <origin>/auth/callback
#   THYRON_OIDC_POST_LOGOUT_REDIRECT_URI  default <origin>/
#   THYRON_OIDC_MFA_ACR_VALUES        acr_values for multi-factor sign-in, when the identity provider uses them
#   THYRON_CSP_CONNECT_EXTRA          further origins the app may call, space-separated (for example a token
#                                     endpoint on another host than the issuer)
#   THYRON_WEB_PORT                   listening port (default 8080)
#   THYRON_RUM_ENABLED                true: the application sends THYRON's own anonymous page-speed beacon
#                                     to the API (M22; specification 20 §15.2). Off unless set; the API must
#                                     also have RUM_ENABLED=true. Browsers with Do Not Track or GPC never send.
# URLs must use https; http is accepted only for a loopback host (local development and tests).
#   thyron-web-start --check   renders and tests the configuration without serving.
set -eu

RUNTIME="${THYRON_RUNTIME_DIR:-/tmp/thyron}"
WEB_ROOT="${THYRON_WEB_ROOT:-/usr/share/nginx/html}"
TEMPLATES="${THYRON_WEB_TEMPLATES:-/etc/thyron-web}"
NGINX="${THYRON_NGINX:-nginx}"
PORT="${THYRON_WEB_PORT:-8080}"

fail() { echo "thyron-web: $*" >&2; exit 1; }

URL_RE='^(https://[A-Za-z0-9.-]+(:[0-9]{1,5})?|http://(127\.0\.0\.1|localhost|\[::1\])(:[0-9]{1,5})?)(/[A-Za-z0-9._~/%-]*)?$'
ORIGIN_RE='^(https://[A-Za-z0-9.-]+(:[0-9]{1,5})?|http://(127\.0\.0\.1|localhost|\[::1\])(:[0-9]{1,5})?)$'

check() { # NAME VALUE REGEX MESSAGE
  printf '%s' "$2" | grep -Eq "$3" || fail "$1 $4"
}
origin_of() { printf '%s' "$1" | sed -E 's#^(https?://[^/]+).*$#\1#'; }

[ -n "${THYRON_API_BASE_URL:-}" ] || fail "THYRON_API_BASE_URL is required"
[ -n "${THYRON_OIDC_ISSUER:-}" ] || fail "THYRON_OIDC_ISSUER is required"
[ -n "${THYRON_OIDC_CLIENT_ID:-}" ] || fail "THYRON_OIDC_CLIENT_ID is required"
url_msg="must be an https URL (http only on a loopback host) without credentials, query or fragment"
check THYRON_API_BASE_URL "$THYRON_API_BASE_URL" "$URL_RE" "$url_msg"
check THYRON_OIDC_ISSUER "$THYRON_OIDC_ISSUER" "$URL_RE" "$url_msg"
check THYRON_OIDC_CLIENT_ID "$THYRON_OIDC_CLIENT_ID" '^[A-Za-z0-9._:-]{1,128}$' "must be 1-128 letters, digits or . _ : -"
# BusyBox grep (the image's) refuses repeat counts above 255, so the length is checked apart.
if [ -n "${THYRON_OIDC_AUDIENCE:-}" ]; then
  [ "${#THYRON_OIDC_AUDIENCE}" -le 256 ] || fail "THYRON_OIDC_AUDIENCE must be 1-256 letters, digits or . _ : / -"
  check THYRON_OIDC_AUDIENCE "$THYRON_OIDC_AUDIENCE" '^[A-Za-z0-9._:/-]+$' "must be 1-256 letters, digits or . _ : / -"
fi
[ -z "${THYRON_OIDC_SCOPES:-}" ] || check THYRON_OIDC_SCOPES "$THYRON_OIDC_SCOPES" '^[A-Za-z0-9._:/-]+( [A-Za-z0-9._:/-]+)*$' "must be scope tokens separated by single spaces"
[ -z "${THYRON_OIDC_REDIRECT_URI:-}" ] || check THYRON_OIDC_REDIRECT_URI "$THYRON_OIDC_REDIRECT_URI" "$URL_RE" "$url_msg"
[ -z "${THYRON_OIDC_POST_LOGOUT_REDIRECT_URI:-}" ] || check THYRON_OIDC_POST_LOGOUT_REDIRECT_URI "$THYRON_OIDC_POST_LOGOUT_REDIRECT_URI" "$URL_RE" "$url_msg"
[ -z "${THYRON_OIDC_MFA_ACR_VALUES:-}" ] || check THYRON_OIDC_MFA_ACR_VALUES "$THYRON_OIDC_MFA_ACR_VALUES" '^[A-Za-z0-9._:/-]+( [A-Za-z0-9._:/-]+)*$' "must be acr values separated by single spaces"
printf '%s' "$PORT" | grep -Eq '^[0-9]{2,5}$' || fail "THYRON_WEB_PORT must be a port number"
RUM="${THYRON_RUM_ENABLED:-false}"
[ "$RUM" = "true" ] || [ "$RUM" = "false" ] || fail "THYRON_RUM_ENABLED must be true or false"
extra=""
for o in ${THYRON_CSP_CONNECT_EXTRA:-}; do
  check THYRON_CSP_CONNECT_EXTRA "$o" "$ORIGIN_RE" "must list bare https origins"
  extra="$extra $o"
done

mkdir -p "$RUNTIME"

# The runtime configuration, read by @thyron/web-core (RuntimeConfig). Values were checked above
# and cannot contain quotes or backslashes, so they are written as JSON strings directly.
{
  printf '{\n  "apiBaseUrl": "%s",\n  "issuer": "%s",\n  "clientId": "%s"' "$THYRON_API_BASE_URL" "$THYRON_OIDC_ISSUER" "$THYRON_OIDC_CLIENT_ID"
  [ -z "${THYRON_OIDC_AUDIENCE:-}" ] || printf ',\n  "audience": "%s"' "$THYRON_OIDC_AUDIENCE"
  [ -z "${THYRON_OIDC_REDIRECT_URI:-}" ] || printf ',\n  "redirectUri": "%s"' "$THYRON_OIDC_REDIRECT_URI"
  [ -z "${THYRON_OIDC_POST_LOGOUT_REDIRECT_URI:-}" ] || printf ',\n  "postLogoutRedirectUri": "%s"' "$THYRON_OIDC_POST_LOGOUT_REDIRECT_URI"
  [ -z "${THYRON_OIDC_MFA_ACR_VALUES:-}" ] || printf ',\n  "mfaAcrValues": "%s"' "$THYRON_OIDC_MFA_ACR_VALUES"
  [ "$RUM" != "true" ] || printf ',\n  "rum": true'
  if [ -n "${THYRON_OIDC_SCOPES:-}" ]; then
    printf ',\n  "scopes": ["%s"]' "$(printf '%s' "$THYRON_OIDC_SCOPES" | sed 's/ /", "/g')"
  fi
  printf '\n}\n'
} > "$RUNTIME/config.json.tmp"
mv "$RUNTIME/config.json.tmp" "$RUNTIME/config.json"

# connect-src: this origin, the API and the identity provider (discovery, token, refresh) only.
# img-src and media-src blob: let the evidence viewer show bytes it fetched itself (M21);
# nothing else of the page is loosened (no frames, objects or scripts from blobs).
api_origin="$(origin_of "$THYRON_API_BASE_URL")"
issuer_origin="$(origin_of "$THYRON_OIDC_ISSUER")"
# The single quotes are part of the CSP value, not shell quoting.
# shellcheck disable=SC2089,SC2090
THYRON_CSP="default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self'; connect-src 'self' $api_origin $issuer_origin$extra; manifest-src 'self'; worker-src 'self'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"
THYRON_RUNTIME_DIR="$RUNTIME"
THYRON_WEB_ROOT="$WEB_ROOT"
THYRON_WEB_PORT="$PORT"
# shellcheck disable=SC2090
export THYRON_CSP THYRON_RUNTIME_DIR THYRON_WEB_ROOT THYRON_WEB_PORT
vars='${THYRON_RUNTIME_DIR} ${THYRON_WEB_ROOT} ${THYRON_WEB_PORT} ${THYRON_CSP}'
envsubst "$vars" < "$TEMPLATES/nginx.conf.template" > "$RUNTIME/nginx.conf"
envsubst "$vars" < "$TEMPLATES/security-headers.conf.template" > "$RUNTIME/security-headers.conf"

[ -f "$WEB_ROOT/index.html" ] || fail "no index.html in $WEB_ROOT (the image must be built with a built application)"

if [ "${1:-}" = "--check" ]; then
  exec "$NGINX" -e stderr -t -q -c "$RUNTIME/nginx.conf"
fi
echo "thyron-web: serving $WEB_ROOT; API $api_origin; identity provider $issuer_origin" >&2
exec "$NGINX" -e stderr -c "$RUNTIME/nginx.conf" -g 'daemon off;'
