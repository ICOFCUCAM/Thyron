# THYRON hosted test site: the AI settings (M17). Sourced by start.sh, and by
# test-ai-settings.sh; POSIX sh. Test site only.
#
# AI is off unless THYRON_TEST_AI_PROVIDER switches it on, and it stays off
# when the provider needs a key and none is given. Nothing here names a
# provider's model or a region: they come from the deployment's settings.
#
#   THYRON_TEST_AI_PROVIDER  none (default), anthropic, self_hosted or synthetic
#   THYRON_TEST_AI_MODEL     the model name exactly as the provider names it (anthropic, self_hosted)
#   THYRON_TEST_AI_REGION    where the provider processes requests, in the national environments'
#                            region vocabulary; it must be one of the country's AI processing
#                            regions (the test site's synthetic country allows test-region)
#   THYRON_TEST_AI_KEY       secret: the provider's API key (anthropic) or the inference server's
#                            bearer token (self_hosted, if it needs one)
#   THYRON_TEST_AI_KEY_FILE  or a file holding it (for hosts that mount secrets as files)
#   THYRON_TEST_AI_ENDPOINT  self_hosted: the server's chat-completions URL
#
# synthetic runs THYRON's synthetic model (tools/synthetic-model) inside the
# container, on the loopback interface only, as a self-hosted server with a
# bearer token generated at each start: no account, no key, no external
# call. It is not a language model: every text it writes is marked
# [SYNTHETIC]. It shows the AI path working; it says nothing about writing.
#
# ai_settings reads the settings and sets, for start.sh:
#   AI_SET_PROVIDER  none, anthropic or self_hosted (core-api's AI_PROVIDER)
#   AI_SET_MODEL, AI_SET_REGION, AI_SET_ENDPOINT, AI_SET_AUTH (none or bearer)
#   AI_SET_SECRET_NAME  the variable core-api reads the secret from (ANTHROPIC_API_KEY or
#                       AI_SELF_HOSTED_TOKEN), empty for none
#   AI_SET_SECRET       the secret itself (a shell variable, never exported)
#   AI_SET_SYNTHETIC    1 when start.sh must start the synthetic model
#   AI_SET_NOTE         one line for the log; never holds the secret
# and unsets THYRON_TEST_AI_KEY from the environment, so that no process
# start.sh starts (PostgreSQL, psql, the placeholder) inherits it: only
# core-api is given it. It returns non-zero, with AI_SET_NOTE saying why,
# when the settings are inconsistent.

AI_SYNTHETIC_PORT=9500

ai_settings() {
  AI_SET_PROVIDER=none AI_SET_MODEL= AI_SET_REGION= AI_SET_ENDPOINT= AI_SET_AUTH=none
  AI_SET_SECRET_NAME= AI_SET_SECRET= AI_SET_SYNTHETIC=0 AI_SET_NOTE=
  _p=${THYRON_TEST_AI_PROVIDER:-none}
  _key=${THYRON_TEST_AI_KEY:-}
  unset THYRON_TEST_AI_KEY
  if [ -z "$_key" ] && [ -n "${THYRON_TEST_AI_KEY_FILE:-}" ]; then
    if [ ! -r "$THYRON_TEST_AI_KEY_FILE" ]; then AI_SET_NOTE="THYRON_TEST_AI_KEY_FILE cannot be read"; return 1; fi
    _key=$(cat "$THYRON_TEST_AI_KEY_FILE")
  fi
  _region=${THYRON_TEST_AI_REGION:-}
  case "$_p" in
    none)
      AI_SET_NOTE="AI is off (THYRON_TEST_AI_PROVIDER is none)"; return 0 ;;
    anthropic|self_hosted|synthetic) ;;
    *) AI_SET_NOTE="THYRON_TEST_AI_PROVIDER must be none, anthropic, self_hosted or synthetic"; return 1 ;;
  esac
  if [ "$_p" = anthropic ] && [ -z "$_key" ]; then
    AI_SET_NOTE="AI stays off: THYRON_TEST_AI_PROVIDER is anthropic but no key is set (THYRON_TEST_AI_KEY)"; return 0
  fi
  if [ -z "$_region" ]; then AI_SET_NOTE="THYRON_TEST_AI_REGION is required when AI is on"; return 1; fi
  case "$_region" in *[!a-z0-9-]*|-*) AI_SET_NOTE="THYRON_TEST_AI_REGION must be a region code (a-z, 0-9, -)"; return 1 ;; esac
  AI_SET_REGION=$_region
  case "$_p" in
    anthropic)
      [ -n "${THYRON_TEST_AI_MODEL:-}" ] || { AI_SET_NOTE="THYRON_TEST_AI_MODEL is required for anthropic"; return 1; }
      AI_SET_PROVIDER=anthropic AI_SET_MODEL=$THYRON_TEST_AI_MODEL AI_SET_SECRET_NAME=ANTHROPIC_API_KEY AI_SET_SECRET=$_key ;;
    self_hosted)
      [ -n "${THYRON_TEST_AI_MODEL:-}" ] || { AI_SET_NOTE="THYRON_TEST_AI_MODEL is required for self_hosted"; return 1; }
      [ -n "${THYRON_TEST_AI_ENDPOINT:-}" ] || { AI_SET_NOTE="THYRON_TEST_AI_ENDPOINT is required for self_hosted"; return 1; }
      AI_SET_PROVIDER=self_hosted AI_SET_MODEL=$THYRON_TEST_AI_MODEL AI_SET_ENDPOINT=$THYRON_TEST_AI_ENDPOINT
      if [ -n "$_key" ]; then AI_SET_AUTH=bearer AI_SET_SECRET_NAME=AI_SELF_HOSTED_TOKEN AI_SET_SECRET=$_key; fi ;;
    synthetic)
      # A fresh token at each start, known only to this script, the synthetic model and core-api.
      AI_SET_PROVIDER=self_hosted AI_SET_MODEL=synthetic AI_SET_SYNTHETIC=1
      AI_SET_ENDPOINT="http://127.0.0.1:$AI_SYNTHETIC_PORT/v1/chat/completions"
      AI_SET_AUTH=bearer AI_SET_SECRET_NAME=AI_SELF_HOSTED_TOKEN
      AI_SET_SECRET=$(node -e "process.stdout.write(require('crypto').randomBytes(24).toString('base64url'))") ;;
  esac
  AI_SET_NOTE="AI is on: provider $_p, region $AI_SET_REGION"
  return 0
}
