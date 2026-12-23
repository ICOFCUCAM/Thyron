# Public-information collection refused

| Field | Value |
|---|---|
| Alert | `ThyronCollectorSourceRefusing` (THY-MON-35) |
| Severity | Notice |
| Routed to | Compliance (working hours); integration engineering for egress refusals |
| Rule file | [`infra/monitoring/rules/collectors.yaml`](../../infra/monitoring/rules/collectors.yaml) |

All times are UTC. The alert's labels say where it fires: `deployment_id`,
`region`, `national_environment` (ISO country code of the national
environment), `collector_type` and `reason`. Work only inside the affected
deployment and national environment. See [the collector operations
guide](../intelligence/collector-operations.md) and specification 19 §2.1.

## Symptom

In the last hour, a collector refused a run, or a source refused the collector (`thyron_collector_refusals_total` increased). The `reason` label names the rule.

## Impact

Nothing was collected from the source in that run: the collector stops before reading content it may not read. This is the control working, not a fault, but the registry entry may no longer match the source: its terms, its robots rules, its address or its size.

## Severity

Notice. It becomes a compliance matter if the same refusal repeats: collecting from a source that has withdrawn its consent must stop.

## Immediate actions

1. Find the source and run: event `intelligence.collector.refused` in `events.outbox` (payload: source, registry entry, reason code), or
   ```sql
   SELECT r.source_id, r.public_source_id, r.reason_code, r.http_status, r.detail, r.started_at
     FROM intelligence.collection_runs r WHERE r.outcome = 'refused' AND r.started_at > now() - interval '1 hour';
   ```
2. By reason:
   - `robots_disallowed`, `robots_unreachable`, `access_denied`, `rate_limited`: the publisher does not (or no longer) allow automated reading, or asks for less. Compliance re-reads the source's terms and robots.txt. If they forbid collection, the national administrator suspends the registry entry (`POST …/public-sources/{id}/review`, decision `suspend`, with the reason): collection stops on every linked source at once.
   - `host_not_allowed`, `redirect_not_allowed`, `private_address`, `scheme_not_allowed`, `port_not_allowed`, `too_many_redirects`: the source moved, or points at an address outside the egress allow-list. Never widen `COLLECTOR_EGRESS_ALLOWED_HOSTS` to follow a redirect without a registry review: a new host is a new entry.
   - `oversize`, `content_type`: the source changed what it serves. Check it is still the source that was approved.
   - `no_platform_adapter`: an entry names a platform this deployment has no adapter for (only the simulated adapter exists before platform registrations are agreed). Suspend the entry.

## Diagnosis

```promql
sum by (deployment_id, national_environment, collector_type, reason) (increase(thyron_collector_refusals_total{deployment_id="$DEPLOYMENT"}[24h]))
```

The audit chain holds one `intelligence.collection.run` event per run (outcome `denied` for a refusal) in the tenant's chain; registry changes are `national.public_source.*` in the platform chain.

## Escalation

The data protection officer if a source's terms withdrew consent and content was collected after the change; the national administrator of the environment for any registry change.

## Recovery

A refusal clears by itself when the next run is allowed. After a registry suspension, a THYRON super administrator resumes the entry once the terms are confirmed; workspace administrators then turn collection back on for their sources.

## Post-incident

Record the review in the registry entry (`status_reason`) and in the compliance log. No incident review unless content was collected against a source's terms.
