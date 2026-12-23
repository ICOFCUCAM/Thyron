#!/usr/bin/env bash
# THYRON efficiency test environment (M17): bring it up, measure, take it down.
# Synthetic data only. See README.md.
#
#   infra/efficiency/run.sh up        build the images (EFF_BUILD=0 to skip), seed, start
#   infra/efficiency/run.sh measure   the rehearsal (with the multi-country load test), the load
#                                     test at higher rates, AI throughput, metrics and query
#                                     statistics, into efficiency-results/<run id>/
#   infra/efficiency/run.sh down      stop and delete the environment and its volumes
#   infra/efficiency/run.sh all       up, measure, then summarise (the default); down is separate
#
# Results and the generated passwords stay in EFF_WORK (default
# <repository>/efficiency-results, ignored by git). Nothing is sent anywhere.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
WORK="${EFF_WORK:-$repo/efficiency-results}"
export EFF_CORE_IMAGE="${EFF_CORE_IMAGE:-thyron-core-api:local}" EFF_TOOLS_IMAGE="${EFF_TOOLS_IMAGE:-thyron-efficiency-tools:local}"
mkdir -p "$WORK"; chmod 0700 "$WORK"

# Passwords for this environment only, generated once, never printed.
if [ ! -s "$WORK/secrets.env" ]; then
  (umask 077; {
    printf 'EFF_PG_PASSWORD=%s\n' "$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')"
    printf 'EFF_WORKER_PASSWORD=%s\n' "$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')"
  } > "$WORK/secrets.env")
fi
set -a; . "$WORK/secrets.env"; set +a

dc() { docker compose -f "$here/compose.yaml" "$@"; }
tools() { dc --profile tools run --rm -T tools "$@"; }

up() {
  if [ "${EFF_BUILD:-1}" = 1 ]; then
    (cd "$repo" && docker build -q -f services/core-api/Dockerfile -t "$EFF_CORE_IMAGE" . >/dev/null)
    (cd "$repo" && docker build -q -f infra/efficiency/tools.Dockerfile -t "$EFF_TOOLS_IMAGE" . >/dev/null)
  fi
  dc up -d --wait db
  dc --profile setup run --rm -T seed
  dc up -d idp synthetic-model api worker prometheus
  for _ in $(seq 1 60); do
    if tools node -e "fetch('http://api:8080/health/ready').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))" 2>/dev/null; then echo "the environment is up"; return 0; fi
    sleep 2
  done
  echo "the API did not become ready" >&2; dc logs --tail 50 api >&2; return 1
}

measure() {
  local id; id="$(date -u +%Y%m%dT%H%M%SZ)"
  local out="$WORK/$id"; mkdir -p "$out"
  tools sh -c 'rm -rf /work/results && mkdir -p /work/results'
  local duration="${EFF_DURATION:-2m}"
  echo "run $id: results in $out"
  # What was measured: the settings (never the passwords), the host and the commit.
  { echo "run_id=$id"; echo "commit=$(git -C "$repo" rev-parse HEAD 2>/dev/null || echo unknown)"
    echo "host_cpus=$(docker info --format '{{.NCPU}}')"; echo "host_memory_bytes=$(docker info --format '{{.MemTotal}}')"
    env | grep '^EFF_' | grep -v 'PASSWORD' | sort; } > "$out/environment.txt"

  # Resource use of every container, and the host's load average (other work on a shared host shows here), every 5 seconds.
  ( while :; do docker stats --no-stream --format '{{json .}}' $(dc ps -q) 2>/dev/null | sed "s/^/{\"t\":$(date +%s),\"s\":/; s/\$/}/" >> "$out/docker-stats.jsonl"
      echo "$(date +%s) $(cut -d' ' -f1-3 /proc/loadavg 2>/dev/null)" >> "$out/host-load.txt"; sleep 5; done ) &
  local sampler=$!
  trap 'kill "$sampler" 2>/dev/null || true' RETURN

  # 1. The M16 rehearsal harness, with the multi-country load test as its load step. The synthetic
  #    users' tokens go from tokens.json into the harness's environment inside the tools container only.
  echo "rehearsal (with the multi-country load test, rates x1, $duration)"
  local rc=0
  dc --profile tools run --rm -T -e EFF_DURATION="$duration" tools sh infra/efficiency/rehearse.sh > "$out/rehearsal.txt" 2>&1 || rc=$?
  echo "rehearsal exit $rc" | tee -a "$out/rehearsal.txt"

  # 2. The multi-country load test at higher rates.
  for s in ${EFF_RATE_SCALES:-4}; do
    echo "multi-country load test, rates x$s, $duration"
    rc=0
    tools k6 run --quiet --summary-trend-stats "med,p(95),p(99),max" --summary-export "/work/results/k6-x$s.json" -e BASE_URL=http://api:8080 -e TOKENS=/work/tokens.json \
      -e DURATION="$duration" -e RATE_SCALE="$s" tests/load/multi-country.js > "$out/k6-x$s.txt" 2>&1 || rc=$?
    echo "k6 exit $rc" >> "$out/k6-x$s.txt"
  done

  # 3. AI throughput through the workers.
  echo "AI throughput (${EFF_AI_TASKS:-200} tasks)"
  rc=0
  tools node infra/efficiency/ai-throughput.ts --tokens /work/tokens.json --base http://api:8080 --tasks "${EFF_AI_TASKS:-200}" \
    --concurrency "${EFF_AI_CONCURRENCY:-20}" --out /work/results/ai-throughput.json > "$out/ai-throughput.txt" 2>&1 || rc=$?
  echo "ai-throughput exit $rc" >> "$out/ai-throughput.txt"

  # 4. Queue metrics from Prometheus, and the database's own statistics.
  tools node -e "
    const q = async (e) => (await (await fetch('http://prometheus:9090/api/v1/query?query=' + encodeURIComponent(e))).json()).data;
    (async () => { const r = {};
      for (const e of ['max_over_time(thyron_queue_depth[2h])', 'max_over_time(thyron_queue_oldest_age_seconds[2h])', 'thyron_queue_depth',
        'max_over_time(thyron_queue_sample_failures_total[2h])', 'up']) r[e] = await q(e);
      require('fs').writeFileSync('/work/results/prometheus.json', JSON.stringify(r, null, 1)); })();" || echo "prometheus query failed" >&2
  tools psql -X -d "${EFF_DATABASE:-thyron_load_mc}" -c "SELECT pg_size_pretty(pg_database_size(current_database())) AS database_size,
      (SELECT count(*) FROM organisation.tenants) AS tenants, (SELECT count(*) FROM accounts.social_accounts) AS accounts,
      (SELECT count(*) FROM content.versions) AS versions, (SELECT count(*) FROM ai.tasks) AS ai_tasks, (SELECT count(*) FROM publishing.jobs) AS publishing_jobs" \
    -c "SELECT calls, round(total_exec_time::numeric) AS total_ms, round(mean_exec_time::numeric, 2) AS mean_ms, left(regexp_replace(query, '\s+', ' ', 'g'), 140) AS query
          FROM pg_stat_statements WHERE dbid = (SELECT oid FROM pg_database WHERE datname = current_database())
          ORDER BY total_exec_time DESC LIMIT 15" > "$out/database.txt" 2>&1 || true

  dc --profile tools run --rm -T --user root tools tar -C /work/results -c . | tar -C "$out" -x
  tools sh -c 'rm -rf /work/results'
  echo "$out"
}

case "${1:-all}" in
  up) up ;;
  measure) measure ;;
  down) dc --profile setup --profile tools down -v --remove-orphans ;;
  all) up; out="$(measure | tail -1)"; node "$here/summarise.ts" "$out" > "$out/summary.md"; echo "summary: $out/summary.md" ;;
  *) echo "usage: $0 up|measure|down|all" >&2; exit 2 ;;
esac
