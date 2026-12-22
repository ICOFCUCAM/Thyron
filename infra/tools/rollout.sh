#!/usr/bin/env bash
# Roll out one overlay: foundations and the migration Job first, then the
# application, only after the migrations have completed.
#   infra/tools/rollout.sh <overlay-dir>      (uses the current kubectl context)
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
kubectl apply -f "$rendered" -l 'thyron.io/phase=app'
kubectl -n "$ns" rollout status deployment/core-api --timeout=15m
kubectl -n "$ns" rollout status deployment/worker --timeout=15m
