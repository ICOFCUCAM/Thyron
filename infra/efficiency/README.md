# Efficiency test environment (M17)

**Synthetic data only. Never a deployment, never customer data, never production.**

A properly sized environment to measure how efficient THYRON is, on any
provider: any host (a cloud virtual machine of any provider, a server, a
workstation) with Docker Engine and Docker Compose v2. It is separate from the
hosted test site (`infra/test-site`, built for DeployPro), which is for trying
the product in a browser, not for measuring it.

It runs the repository's own images with the multi-country synthetic data,
the AI path through the provider gateway, observability, the multi-country
load test and the M16 rehearsal harness, and writes the measurements for an
efficiency report ([report-template.md](report-template.md)).

| Service | Image | What it is |
|---|---|---|
| `db` | PostgreSQL 16 (the migration image's pinned base) | The database, with `pg_stat_statements` for the report |
| `seed` (run once) | tools | `tests/load/multi-country-seed.ts`: every migration, then 50 synthetic countries × 10 tenants (500 tenants, NFR-SC-06; 50 national environments, NFR-SC-07), 20 accounts and 5 approved items each, and one country homed in another region; then `init.sql` (the workers' login, the AI region, query statistics) |
| `idp` | tools | The seed's JWKS: the synthetic users' tokens are signed by a key the seed made |
| `api` | core-api (`services/core-api/Dockerfile`) | The regional data plane's API (`THYRON_PLANE=data`), no AI |
| `worker` | core-api | The same image with its worker login: the AI, monitoring, export and other workers (publishing is idle: no platform here) |
| `synthetic-model` | tools | THYRON's synthetic model ([tools/synthetic-model](../../tools/synthetic-model/README.md)): a deterministic stand-in for an inference server, **not a language model**, so the AI path runs with no provider account |
| `prometheus` | Prometheus 3.5 | Scrapes core-api's metrics port 9464 (queue depths, oldest waiting work, residency) on every API and worker replica |
| `tools` (on demand) | tools (`tools.Dockerfile`) | k6, the rehearsal harness, the AI throughput driver, `psql` |

Nothing in it names a country, currency, language default, real region or AI
model: the region codes (`eff-region-1`, `eff-ai-1`) are synthetic labels,
and every one is a setting.

## Running it

```sh
infra/efficiency/run.sh up        # build the two images, seed, start (EFF_BUILD=0: images already built)
infra/efficiency/run.sh measure   # rehearsal + load test + AI throughput + metrics -> efficiency-results/<run id>/
node infra/efficiency/summarise.ts efficiency-results/<run id> > efficiency-results/<run id>/summary.md
infra/efficiency/run.sh down      # delete the environment and its volumes
```

`run.sh all` does `up`, `measure` and the summary. Prometheus is on
`http://127.0.0.1:19090` (`EFF_PROMETHEUS_PORT`); nothing else is published on
the host. The environment's passwords are generated on the first run into
`efficiency-results/secrets.env` (0600, ignored by git) and never printed. The
database login of the API is the seed's local value (`thyron_load_app`,
`tests/load`): the database is reachable only on the environment's own
network.

`measure` runs, with `docker stats` sampled every 5 seconds throughout:

1. **The M16 rehearsal harness** (`tools/rehearsal`, token sign-in with the
   seed's users): health; sign-in; residency (a tenant homed in another region
   refused with 421); the publishing round trip up to the queued job
   (`REHEARSAL_PUBLISH_EXPECT=queued`: no platform is connected here; the
   receipt check is *not available*); the backup restored and verified with
   the reference hook; and as its **load step the multi-country load test**
   (`tests/load/multi-country.js`) at the listed rates for `EFF_DURATION`
   (default 2m). Control-plane failover and tenant exit are *not available*
   (their infrastructure is not built), so the expected outcome is
   *incomplete* (exit 3).
2. **The multi-country load test at higher rates**: `RATE_SCALE` for each of
   `EFF_RATE_SCALES` (default `4`).
3. **AI throughput** (`ai-throughput.ts`): `EFF_AI_TASKS` (default 200) AI
   drafts, round-robin over every tenant, `EFF_AI_CONCURRENCY` (20) at a time;
   time from the request to the result, tasks per minute, tokens recorded.
4. Queue metrics from Prometheus, the database's size and its 15 most costly
   statements.

### A real AI provider

The workers use the provider gateway's settings (specification 03,
`services/core-api/src/config/config.ts`). To measure a real provider instead
of the synthetic model, add a compose override for `worker` with
`AI_PROVIDER` (`anthropic` or `self_hosted`), `AI_MODEL` (the provider's model
name, chosen by the owner), `EFF_AI_REGION` (where it processes requests),
and the key through the host's secret mechanism (`ANTHROPIC_API_KEY`, or
`AI_SELF_HOSTED_TOKEN` with `AI_SELF_HOSTED_AUTH=bearer`), never in a file in
the repository. Every task then costs real tokens: start with a small
`EFF_AI_TASKS`. With a real model the AI figures are dominated by the model's
time; the synthetic model's figures are THYRON's own overhead.

### On Kubernetes (k3s or any cluster)

The same measurement runs on a cluster with the production manifests:
render `infra/k8s/overlays/shared-cloud-staging` (or a copy for the test
cluster) with `python3 -I infra/tools/render_kustomize.py`, give it a
PostgreSQL, a vault and an object store as that overlay expects, seed it with
`multi-country-seed.ts` (without `--reset` against a database the migration
job prepared, as `tests/load/README.md` describes for staging), and run the
tools image as a Job with `run.sh measure`'s steps. A single-node k3s adds
nothing to these figures over Compose on the same machine; it is worth doing
to measure the horizontal autoscalers (`infra/k8s/platform/prometheus-adapter`)
and several API replicas behind a Service. That has not been done yet.

## Sizing

Every size is a setting; the defaults are for one host of 8 vCPU and 16 GiB.

| Setting | Default | Meaning |
|---|---|---|
| `EFF_COUNTRIES`, `EFF_TENANTS`, `EFF_ACCOUNTS`, `EFF_ITEMS` | 50, 10, 20, 5 | Synthetic data: countries, tenants per country, accounts and approved items per tenant |
| `EFF_DB_CPUS`, `EFF_DB_MEMORY` | 2, 4g | PostgreSQL |
| `EFF_PG_SHARED_BUFFERS`, `EFF_PG_EFFECTIVE_CACHE`, `EFF_PG_WORK_MEM`, `EFF_PG_MAX_CONNECTIONS` | 1GB, 3GB, 16MB, 200 | PostgreSQL settings (a quarter and three quarters of its memory) |
| `EFF_API_REPLICAS`, `EFF_API_CPUS`, `EFF_API_MEMORY`, `EFF_API_POOL_MAX` | 1, 2, 1g, 20 | The API (as `infra/k8s/base/core-api.yaml`'s limits); several replicas share the name `api` by DNS round robin, which k6 does not balance evenly: measure one replica, or put a load balancer in front |
| `EFF_WORKER_REPLICAS`, `EFF_WORKER_CPUS`, `EFF_WORKER_MEMORY` | 2, 1, 1g | The workers (as `infra/k8s/base/worker.yaml`) |
| `EFF_MODEL_CPUS`, `EFF_MODEL_LATENCY_MS` | 1, 0 | The synthetic model; a latency simulates a model's time |
| `EFF_DURATION`, `EFF_RATE_SCALES`, `EFF_AI_TASKS`, `EFF_AI_CONCURRENCY` | 2m, 4, 200, 20 | The measurements |

Guidance, from the measurements so far (reports in [reports/](reports/)):

- Run k6 on another host for figures to quote: on the same host, k6 and the
  services compete for the CPUs, and a run shows contention, not capacity.
- Size PostgreSQL first: in every run so far the database, not the API, is
  the busiest component under the request load.
- One API replica of 2 vCPU met the request-latency targets at four times
  the multi-country reference rates on a shared 4-vCPU development host;
  scale API replicas for availability (three in `infra/k8s/base`) before
  capacity.
- AI throughput scales with worker replicas (each takes one task at a time
  from a locked queue) until the model is the limit; with a real provider the
  provider's rate limits and latency set it.
- The release-gate load test (G-07, 1,000 accounts at the reference load)
  and anything to be quoted as capacity belong on a staging environment of
  the production manifests, not here.

## Cost model

Resources per tenant are measured, not estimated: `summarise.ts` takes the
peak CPU (cores) and memory of the platform's own services (`api`, `worker`,
`db`) during the run and divides by the number of tenants. That is the
marginal footprint at the load measured: the reference load spread over 500
tenants. It leaves out what does not scale per tenant here (the synthetic
model, the seed's identity provider, Prometheus) and what this environment
does not have (a vault, an object store, backups, the control plane,
redundancy: production runs three API replicas and a highly available
database).

    cost per tenant per month = (peak cores × price per vCPU-hour + peak GiB × price per GiB-hour) × 730 ÷ tenants
                               + AI tokens per tenant per month × price per token (a real provider only)

No price is assumed: `EFF_PRICE_VCPU_HOUR`, `EFF_PRICE_GB_HOUR` and
`EFF_PRICE_CURRENCY`, given together to `summarise.ts`, add the figure for the
provider being considered. AI cost depends on the provider and model the
owner chooses and on each tenant's use: the AI throughput run records the
tokens per task to multiply by the expected tasks per tenant.

## Files

| File | |
|---|---|
| `compose.yaml` | The environment |
| `tools.Dockerfile` | The tools image |
| `prometheus.yml` | What Prometheus scrapes |
| `setup.sh`, `init.sql` | The seed and what follows it |
| `run.sh` | Up, measure, down |
| `rehearse.sh`, `rehearsal-env.ts` | The rehearsal's settings from the seed's tokens, inside the tools container |
| `ai-throughput.ts` | The AI throughput driver |
| `summarise.ts` | One run's results as the measured part of a report |
| `report-template.md`, `reports/` | The report template, and the reports |

`node --test infra/efficiency/test/*.test.ts` and
`npx tsc -p infra/efficiency/tsconfig.json` test and type-check the scripts.
