# Public-information collectors: operations guide

Milestone M17, workstream B. Specification: [19 §2.1](../spec/19-intelligence-modules.md#21-public-information-collectors-m17).
Schema: `database/migrations/0034_public_source_collectors.sql`. Code:
`services/core-api/src/intelligence/collectors/`. Alerts: THY-MON-34
([runbook](../runbooks/collector-failing.md)), THY-MON-35
([runbook](../runbooks/collector-source-refusing.md)).

This guide is for the people who run a deployment's collectors: the national
administrator who keeps the registry, the THYRON super administrator who
approves entries, workspace administrators who switch collection on, and the
engineers who configure and watch the worker.

## 1. What runs where

The collectors run in core-api's worker process, on each data plane, with the
workers' database login (`WORKER_DATABASE_URL`). They never run on the global
control plane (configuration refuses it). A round runs every
`COLLECTOR_INTERVAL_MS` (60 s by default) and takes at most `COLLECTOR_BATCH`
due sources (10). Sources are fetched one after the other, so one slow
publisher delays the round but never another tenant's data.

Nothing is collected until all of these hold:

1. `COLLECTORS_ENABLED=true` on the worker, with a non-empty `COLLECTOR_EGRESS_ALLOWED_HOSTS`;
2. an approved entry in the national registry of the tenant's environment;
3. a workspace source of the same type linked to it, with collection switched on;
4. an active, in-period collection task in that workspace, of a module the tenant is entitled to (own-mention monitoring tasks are not fed by collectors).

There is no default source, platform, country or allow-list. Every deployment
starts with nothing to collect.

## 2. Configuration

| Variable | Default | Notes |
|---|---|---|
| `COLLECTORS_ENABLED` | `false` | Needs `WORKER_DATABASE_URL` and an allow-list |
| `COLLECTOR_EGRESS_ALLOWED_HOSTS` | none | Comma-separated host names; `*.example.org` matches sub-domains only. The deployment's ceiling: an entry's own hosts must also match |
| `COLLECTOR_INTERVAL_MS` | 60000 | Time between rounds |
| `COLLECTOR_BATCH` | 10 | Sources per round |
| `COLLECTOR_USER_AGENT` | `thyron-collector/1.0` | Must start with `thyron-collector/`; publishers address robots.txt rules to `thyron-collector`. Add a contact page, never a person's e-mail address |
| `COLLECTOR_TIMEOUT_MS` | 15000 | One deadline for a whole exchange |
| `COLLECTOR_MAX_BYTES` | 5 MiB | Ceiling of every entry's own limit |
| `COLLECTOR_MAX_REDIRECTS` | 3 | Each hop is checked again |
| `COLLECTED_CONTENT_RETENTION_DAYS` | none | Object-lock retention for collected content in the s3 evidence store; required with s3 when collectors are on |
| `COLLECTOR_ALLOW_HTTP`, `COLLECTOR_ALLOW_PRIVATE_ADDRESSES`, `COLLECTOR_SIMULATED_PLATFORM` | off | Development and tests only; refused in production |

The egress allow-list is applied in the process. Node's HTTP client does not
use `HTTPS_PROXY`; where the network requires an egress proxy, the
deployment's network policy must allow the worker to reach the listed hosts
directly, or a proxy must be added (open owner decision).

## 3. The registry

Staff API, under `/api/v1/national/environments/{environmentId}/public-sources`:

1. **Draft** (`POST`, national administrator or super administrator): code, name, publisher, source type, collector type, endpoint, allowed hosts (the endpoint's host must be among them), legal basis, terms-of-use reference, whether the terms permit automated collection and when they were reviewed, language, reliability (A–F), credibility baseline (1–6), minimum interval (60 s to 7 days), maximum requests per hour (1–120), optional size limit, and a reason.
2. **Review the draft** against the source itself: read its terms of use and robots.txt, confirm the legal basis with counsel. Edit the draft (`PATCH`) as needed.
3. **Approve** (`POST …/{id}/review`, `decision: approve`): a THYRON super administrator who did not draft it. Refused if the terms do not permit automated collection.
4. **Suspend** or **withdraw** with a reason when the terms change, the publisher objects, or the alerts show refusals: collection stops at once on every linked source. **Resume** (super administrator) once resolved. Withdrawal is final.

An approved entry is never edited; its limits can only become stricter
(longer interval, fewer requests, smaller size). A source that moved is a new
entry. Every change is in the platform audit chain (`national.public_source.*`).

Choosing values: keep `max_requests_per_hour` well under what the publisher
states; a feed rarely needs more than one request per interval plus robots.txt
once a day. The request limit is counted per worker process: with several
worker replicas, divide the publisher's allowance by the number of replicas.

## 4. Switching collection on (workspace administrators)

Customer API:

- `GET /api/v1/intelligence/public-sources`: the approved entries of the tenant's environment.
- `PUT /api/v1/intelligence/sources/{sourceId}/collector` `{public_source_id, enabled, reason}`: link a source (once; the link never changes) and switch it on or off. The source's type must match the entry's.
- `GET /api/v1/intelligence/sources/{sourceId}/collection-runs`: the runs, with outcome, reason, bytes and item counts.

## 5. What a run does

1. Claims the source: its next run moves on by the entry's interval before anything is fetched.
2. Feeds and pages: reads robots.txt for the origin (cached a day) and stops if the path is disallowed for `thyron-collector` (or `*`). Platform APIs are governed by the platform's terms instead.
3. Fetches with the egress rules (allow-lists, https, no private addresses, checked redirects, type, size, deadline), sending the validators of the last success.
4. Turns each item into a canonical document, matches it against each active task, stores it once in the evidence store (`collected`), and records one observation per matching task (once per task and content hash). Personal data is flagged and the summary redacted.
5. Records the run, audits it in the tenant's chain and counts it in the `thyron_collector_*` series. A failure doubles the interval until a success.

Collected text is data. It is never executed, and instructions in it are not
followed (I-014).

## 6. Watching

| Signal | Meaning |
|---|---|
| THY-MON-34 | A collector type fails for more than half its runs: the publisher, the network or the evidence store |
| THY-MON-35 | A run was refused: robots.txt, terms, egress policy or limits. Compliance reviews the entry |
| `thyron_collector_items_total{result="unmatched"}` high | Sources collected for tasks whose terms they rarely match: consider a longer interval |
| `time() - thyron_collector_last_success_timestamp_seconds` | Freshness per collector type and environment |

## 7. Retention and erasure

Observations follow their task's retention (`retention_until`) and are
deleted or anonymised by the monitoring maintenance. The collected content
in the evidence store is write-once: it remains until its object-lock
retention (`COLLECTED_CONTENT_RETENTION_DAYS`) ends, then the bucket's
lifecycle removes it. Set that retention no longer than the longest task
retention the deployment's contracts allow. Tenant deletion lists collected
objects with the tenant's other stored objects.

## 8. Rehearsal

`services/core-api/test/integration/collectors.test.ts` runs the whole chain
against a local HTTP server: registry entry drafted and approved, sources
linked and switched on, tasks activated, collection (feed, page, simulated
platform API), refusals (robots.txt, oversize, wrong type, redirect to a host
not allowed), duplicates, conditional requests, ALR-09, the
`monitoring_summary` report and suspension. Run it with
`THYRON_API_TEST_DB=<db> npx jest --selectProjects integration --runInBand test/integration/collectors.test.ts`
in `services/core-api`.
