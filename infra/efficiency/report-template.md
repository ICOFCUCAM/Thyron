# THYRON efficiency report — <environment>, <date>

<!-- Copy to reports/<date>-<environment>.md. Synthetic data only. Fill every
<placeholder>; delete nothing: write "not measured" and why instead. -->

**Status:** <local smoke | staging measurement | release evidence>. **Prepared by:** <name>. **Release / commit:** <commit>.

## 1. What was measured, and where

| | |
|---|---|
| Environment | <host or cluster; provider; region code; instance types> |
| Host | <vCPU, memory, disk type; shared with other work or dedicated (host load average, from summarise.ts)> |
| Load generator | <same host / another host, and the network distance to the API> |
| Images | core-api <digest>, tools <digest> |
| Sizes | <the EFF_* settings: replicas, CPUs and memory of each service; PostgreSQL settings> |
| Synthetic data | <countries × tenants, accounts and items per tenant (multi-country-seed.ts)> |
| AI provider | <synthetic model (no provider) / the provider and the model name, chosen by the owner> |
| Duration | <steady state per run> |

## 2. Results

<!-- Paste the output of: node infra/efficiency/summarise.ts efficiency-results/<run id> -->

### Against the targets

| Target | Requirement | Result | Met? |
|---|---|---|---|
| Reads p50 / p95 / p99 | NFR-PF-01: 80 / 250 / 600 ms | | |
| Writes p50 / p95 / p99 | NFR-PF-02: 150 / 400 / 1,000 ms | | |
| Publishing submissions p50 / p95 / p99 | NFR-PF-05: 150 / 400 / 1,000 ms | | |
| Analytics (30 days) p50 / p95 / p99 | NFR-PF-04: 400 / 1,500 / 3,000 ms | <run dashboard.js, or "not measured"> | |
| Failed requests | NFR-AV-01: < 0.1% | | |
| Tenant isolation and residency under load | 0 breaches | | |
| Tenants in one shared cluster | NFR-SC-06: 500 | | |
| National environments | NFR-SC-07: 50 | | |
| AI: request to result | <the owner's target, if one is set> | | |
| AI: throughput | <tasks per minute needed> | | |

## 3. Efficiency

| | Value | How it was found |
|---|---|---|
| Requests per second per API vCPU | | <highest rate meeting the targets ÷ API cores> |
| AI tasks per minute per worker | | |
| Peak cores and memory per tenant | | summarise.ts cost model |
| Cost per tenant per month | | <prices given, with their source and currency; or "no prices given"> |
| AI tokens per task, and per tenant per month | | <tokens per task × expected tasks> |

## 4. Bottlenecks

<!-- What limited the highest rate: the busiest service (CPU, memory), the
database's most costly statements (summarise.ts "Database"), queue depths in
Prometheus. -->

## 5. Caveats

<!-- Always: synthetic data; what the environment lacks compared with
production (vault, object store, backups, control plane, redundancy,
NODE_ENV); a shared host; the load generator's distance; the synthetic model
is not a language model; anything not measured. -->

## 6. Next measurements
