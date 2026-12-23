#!/bin/sh
# Tests of ai-settings.sh (M17): AI off by default and without a key; the key
# leaves the environment and never reaches the log line. POSIX sh.
#   sh infra/test-site/core/test-ai-settings.sh
set -u
here=$(cd "$(dirname "$0")" && pwd)
pass=0 failed=0
ok()   { pass=$((pass + 1)); }
bad()  { failed=$((failed + 1)); echo "FAIL: $*"; }
check() { if [ "$2" = "$3" ]; then ok; else bad "$1: expected '$3', got '$2'"; fi; }
KEY="test-key-$$-not-a-secret"
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT

# Each case in a fresh shell with only the variables given.
run() { env -i PATH="$PATH" "$@" sh -c '. "$0"; ai_settings; rc=$?
  printf "rc=%s|p=%s|m=%s|r=%s|e=%s|a=%s|n=%s|syn=%s|secret=%s|note=%s|env=%s\n" "$rc" "$AI_SET_PROVIDER" "$AI_SET_MODEL" "$AI_SET_REGION" \
    "$AI_SET_ENDPOINT" "$AI_SET_AUTH" "$AI_SET_SECRET_NAME" "$AI_SET_SYNTHETIC" "${AI_SET_SECRET:+set}" "$AI_SET_NOTE" "$(env | grep -c THYRON_TEST_AI_KEY=)"' "$here/ai-settings.sh"; }
field() { printf '%s' "$1" | tr '|' '\n' | sed -n "s/^$2=//p"; }

r=$(run); check "default rc" "$(field "$r" rc)" 0; check "default provider" "$(field "$r" p)" none

r=$(run THYRON_TEST_AI_PROVIDER=anthropic THYRON_TEST_AI_MODEL=m-from-settings THYRON_TEST_AI_REGION=test-region)
check "no key rc" "$(field "$r" rc)" 0; check "no key stays off" "$(field "$r" p)" none
case "$(field "$r" note)" in *"stays off"*) ok ;; *) bad "no key note: $r" ;; esac

r=$(run THYRON_TEST_AI_PROVIDER=anthropic THYRON_TEST_AI_MODEL=m-from-settings THYRON_TEST_AI_REGION=test-region THYRON_TEST_AI_KEY="$KEY")
check "anthropic provider" "$(field "$r" p)" anthropic; check "anthropic model" "$(field "$r" m)" m-from-settings
check "anthropic secret name" "$(field "$r" n)" ANTHROPIC_API_KEY; check "anthropic secret" "$(field "$r" secret)" set
check "key unset from the environment" "$(field "$r" env)" 0
case "$r" in *"$KEY"*) bad "the key appears in the output" ;; *) ok ;; esac

printf '%s' "$KEY" > "$tmp/key"
r=$(run THYRON_TEST_AI_PROVIDER=anthropic THYRON_TEST_AI_MODEL=m THYRON_TEST_AI_REGION=test-region THYRON_TEST_AI_KEY_FILE="$tmp/key")
check "key from a file" "$(field "$r" secret)" set; check "key file provider" "$(field "$r" p)" anthropic
r=$(run THYRON_TEST_AI_PROVIDER=anthropic THYRON_TEST_AI_MODEL=m THYRON_TEST_AI_REGION=test-region THYRON_TEST_AI_KEY_FILE="$tmp/missing")
check "unreadable key file" "$(field "$r" rc)" 1

r=$(run THYRON_TEST_AI_PROVIDER=anthropic THYRON_TEST_AI_MODEL=m THYRON_TEST_AI_KEY="$KEY")
check "region required" "$(field "$r" rc)" 1
r=$(run THYRON_TEST_AI_PROVIDER=anthropic THYRON_TEST_AI_REGION=test-region THYRON_TEST_AI_KEY="$KEY")
check "model required" "$(field "$r" rc)" 1
r=$(run THYRON_TEST_AI_PROVIDER=anthropic THYRON_TEST_AI_MODEL=m THYRON_TEST_AI_REGION='Bad Region' THYRON_TEST_AI_KEY="$KEY")
check "region checked" "$(field "$r" rc)" 1
r=$(run THYRON_TEST_AI_PROVIDER=other)
check "unknown provider" "$(field "$r" rc)" 1

r=$(run THYRON_TEST_AI_PROVIDER=self_hosted THYRON_TEST_AI_MODEL=m THYRON_TEST_AI_REGION=test-region)
check "self_hosted needs an endpoint" "$(field "$r" rc)" 1
r=$(run THYRON_TEST_AI_PROVIDER=self_hosted THYRON_TEST_AI_MODEL=m THYRON_TEST_AI_REGION=test-region THYRON_TEST_AI_ENDPOINT=https://inference.example.test/v1/chat/completions)
check "self_hosted without a token" "$(field "$r" a)" none; check "self_hosted provider" "$(field "$r" p)" self_hosted
r=$(run THYRON_TEST_AI_PROVIDER=self_hosted THYRON_TEST_AI_MODEL=m THYRON_TEST_AI_REGION=test-region THYRON_TEST_AI_ENDPOINT=https://inference.example.test/v1/chat/completions THYRON_TEST_AI_KEY="$KEY")
check "self_hosted bearer" "$(field "$r" a)" bearer; check "self_hosted secret name" "$(field "$r" n)" AI_SELF_HOSTED_TOKEN

if command -v node >/dev/null; then
  r=$(run THYRON_TEST_AI_PROVIDER=synthetic THYRON_TEST_AI_REGION=test-region)
  check "synthetic provider" "$(field "$r" p)" self_hosted; check "synthetic flag" "$(field "$r" syn)" 1
  check "synthetic endpoint" "$(field "$r" e)" http://127.0.0.1:9500/v1/chat/completions
  check "synthetic token generated" "$(field "$r" secret)" set; check "synthetic bearer" "$(field "$r" a)" bearer
  r=$(run THYRON_TEST_AI_PROVIDER=synthetic)
  check "synthetic needs a region" "$(field "$r" rc)" 1
else
  echo "skipped: synthetic cases (no node)"
fi

# start.sh hands core-api the provider from the settings, never a fixed one.
if grep -q 'AI_PROVIDER=none' "$here/start.sh"; then bad "start.sh fixes AI_PROVIDER"; else ok; fi

echo "ai-settings: $pass passed, $failed failed"
[ "$failed" = 0 ]
