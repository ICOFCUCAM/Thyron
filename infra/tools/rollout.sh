#!/usr/bin/env bash
# Roll out one overlay: foundations and the migration Job first, then the
# application, only after the migrations have completed.
#   infra/tools/rollout.sh <overlay-dir>      (uses the current kubectl context)
#
# Canary (M22, optional): with THYRON_CANARY_PROMETHEUS_URL and
# THYRON_CANARY_ENVIRONMENT set, the new API image first runs as a canary
# (infra/tools/canary.py): promoted when its error-budget burn stays low,
# removed (and the rollout stopped) when it burns; after promotion a burn
# undoes the rollout. Without them the API rolls as before (rolling update,
# maxUnavailable 0, readiness gates minReadySeconds and progressDeadlineSeconds).
set -euo pipefail
overlay="${1:?usage: rollout.sh <overlay-dir>}"
ns=thyron
rendered="$(mktemp)"
trap 'rm -f "$rendered"' EXIT
kubectl kustomize "$overlay" > "$rendered"

# 1. Namespace, policies, configuration, external secrets and the migration Job.
#    A finished Job cannot be changed, so the previous one is removed first.
kubectl -n "$ns" delete job db-migrate --ignore-not-found --wait=true
kubectl apply -f "$rendered" -l 'thyron.io/phase!=app'
kubectl -n "$ns" wait --for=condition=complete job/db-migrate --timeout=30m || {
  kubectl -n "$ns" logs job/db-migrate --tail=50 || true
  echo "migrations failed: the application was not rolled out" >&2
  exit 1
}

# 2. The application (rolling update, maxUnavailable 0).
if [ -n "${THYRON_CANARY_PROMETHEUS_URL:-}" ]; then
  : "${THYRON_CANARY_ENVIRONMENT:?THYRON_CANARY_ENVIRONMENT: development, staging or production}"
  image="$(python3 -I - "$rendered" <<'PY'
import sys, yaml
for d in yaml.safe_load_all(open(sys.argv[1])):
    if d and d.get("kind") == "Deployment" and d["metadata"]["name"] == "core-api":
        print(next(c["image"] for c in d["spec"]["template"]["spec"]["containers"] if c["name"] == "core-api"))
PY
)"
  # Everything but the API first; then the API's new image as a canary; then the rest of its manifests.
  kubectl apply -f "$rendered" -l 'thyron.io/phase=app,app.kubernetes.io/name!=core-api'
  if kubectl -n "$ns" get deployment core-api >/dev/null 2>&1; then
    python3 -I "$(dirname "$0")/canary.py" --image "$image" --prometheus "$THYRON_CANARY_PROMETHEUS_URL" \
      --environment "$THYRON_CANARY_ENVIRONMENT" --namespace "$ns" ${THYRON_CANARY_OBJECTIVE:+--objective "$THYRON_CANARY_OBJECTIVE"} \
      ${THYRON_RELEASE:+--release "$THYRON_RELEASE"} ${THYRON_DEPLOYMENT_CODE:+--deployment-code "$THYRON_DEPLOYMENT_CODE"} || {
        echo "canary did not pass: the API was not rolled out" >&2
        exit 1
      }
  fi
fi
kubectl apply -f "$rendered" -l 'thyron.io/phase=app'
kubectl -n "$ns" rollout status deployment/core-api --timeout=15m
kubectl -n "$ns" rollout status deployment/worker --timeout=15m
