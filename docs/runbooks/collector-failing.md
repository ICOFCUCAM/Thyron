# Public-information collector failing

| Field | Value |
|---|---|
| Alert | `ThyronCollectorFailing` (THY-MON-34) |
| Severity | SEV3 (minor) |
| Routed to | Integration engineering (working hours), then the engineering lead |
| Rule file | [`infra/monitoring/rules/collectors.yaml`](../../infra/monitoring/rules/collectors.yaml) |

All times are UTC. The alert's labels say where it fires: `deployment_id`,
`region`, `national_environment` (ISO country code of the national
environment) and `collector_type` (`feed`, `web_page`, `platform_api`). Work
only inside the affected deployment and national environment; a shared-cloud
deployment serves several countries. The collectors and their registry are
described in [the collector operations guide](../intelligence/collector-operations.md)
and specification 19 §2.1.

## Symptom

For 30 minutes, more than half of one collector type's runs in a national environment ended `failed` in the last hour, at least three of them (`thyron_collector_runs_total{outcome="failed"}`).

## Impact

Active collection tasks receive nothing new from the sources concerned. Nothing wrong is collected: a failed run stores nothing and records no observation. Each failing source backs off by itself (its interval doubles per consecutive failure, at most 7 days), so a long failure delays recovery.

## Severity

SEV3 (minor). Raise to SEV2 if a person-level task under a court order depends on the sources and the customer has said the collection is time-critical.

## Immediate actions

1. Find the reasons: `sum by (reason) (increase(thyron_collector_failures_total{deployment_id="$DEPLOYMENT", national_environment="$ENV", collector_type="$TYPE"}[1h]))`.
2. List the failing sources and their last runs, as the database owner on the affected data plane:
   ```sql
   SELECT s.source_id, s.tenant_id, s.consecutive_failures, s.last_reason_code, s.next_due_at, p.code, p.endpoint_url
     FROM intelligence.collector_state s JOIN intelligence.sources src ON src.id = s.source_id
     JOIN national.public_sources p ON p.id = src.public_source_id
    WHERE s.last_outcome = 'failed' ORDER BY s.consecutive_failures DESC;
   ```
3. If one publisher is down (`http_error` 5xx, `timeout`, `network_error` for one host), do nothing more: the back-off protects it. Tell the affected customers through support if it lasts more than a day.
4. If every source fails with `storage_error`, the evidence store is the problem: follow the evidence-store checks (s3 bucket, object lock, `COLLECTED_CONTENT_RETENTION_DAYS`).

## Diagnosis

```promql
sum by (deployment_id, national_environment, collector_type, reason) (increase(thyron_collector_failures_total{deployment_id="$DEPLOYMENT"}[1h]))
max by (deployment_id, national_environment, collector_type) (time() - thyron_collector_last_success_timestamp_seconds{deployment_id="$DEPLOYMENT"})
```

Common causes: the egress path changed (firewall, NAT, DNS) so every host times out; a publisher moved its feed (`http_error` 404) or changed its format (`parse_error`); the evidence store refuses writes (`storage_error`); a code fault (`internal_error`, with the logs of the `collector-worker`). The run's detail is in `intelligence.collection_runs.detail`; it never holds the item text.

## Escalation

The engineering lead if every source of a collector type fails for more than 4 hours, or at once for `storage_error` or `internal_error` across tenants.

## Recovery

Fix the cause. To retry a source at once after the fix, set its next run (the claim takes it at the next interval):
`UPDATE intelligence.collector_state SET next_due_at = now() WHERE source_id = '<id>';`
A moved endpoint is a registry change: the national administrator drafts a new entry, a THYRON super administrator approves it, and the workspace administrator links its sources to it (an approved entry's endpoint never changes). The alert resolves when runs succeed again.

## Post-incident

Record publishers that moved or changed format in the registry's review notes. A review (specification 23 §5.4) only if collection under a court-ordered task was lost for more than a day.
