# Intelligence enrichment failing

| Field | Value |
|---|---|
| Alert | `ThyronIntelligenceEnrichmentFailing` (THY-MON-51) |
| Severity | SEV3 (minor) |
| Routed to | Platform on-call (24/7): engineering lead, then CTO |
| Rule file | [`infra/monitoring/rules/intelligence-live.yaml`](../../infra/monitoring/rules/intelligence-live.yaml) |

All times are UTC. The alert's labels say where it fires: `deployment_id`
(the deployment's code in `global.deployments`), `region` and, for failed
steps, `stage`. Work only inside the affected deployment.

## Symptom

The enrichment worker (`services/core-api/src/intelligence/enrichment.runner.ts`, every `ENRICHMENT_INTERVAL_MS`) is failing:

- more than five failed steps of one `stage` in 30 minutes (`thyron_intel_enrichment_runs_total{outcome="failure"}`): `observation` (entities by rules, near-duplicate fingerprint, narrative clustering, watchlists, saved searches, coordination signals), `entities_ai` (the AI gateway's extraction; the worker falls back to rules), `translation`, `credibility` or `escalation`;
- observations set aside after five failed attempts (`thyron_intel_enrichment_failed_items`);
- or an observation waiting for more than an hour (`thyron_intel_enrichment_oldest_pending_seconds`).

## Impact

Alerts from threat rules, raw observations and search keep working. Missing or late: entities and places (the map), near duplicates, narratives, watchlist and saved-search alerts, translations, source credibility scores, or alert escalations to the person on call. A failing `escalation` stage means on-call people are not paged for unhandled alerts: treat that as SEV2 for a customer with an active escalation policy.

## Severity

SEV3 (minor). Ticket, no page. Respond within 4 hours (specification 23 §5.1). SEV2 for the `escalation` stage, as above.

## Immediate actions

1. Read the API logs for `enrichment` warnings; they carry the observation id and the attempt. Do not copy observation text into the incident record.
2. For `entities_ai` and `translation`, check the AI provider alerts (THY-MON-48, THY-MON-49): a provider outage shows here too. Entities fall back to rules on their own. Never switch translation or AI extraction on or off to clear the alert: those are the tenant's and the owner's settings.
3. For items set aside, find the failure reason below. Fix the cause, then let the worker retry them by resetting their attempts.

## Diagnosis

Database queries below need just-in-time production access, approved and
logged (NFR-SE-09). They read operational columns and counts only.

```sql
SELECT count(*) FILTER (WHERE attempts >= 5) AS set_aside, count(*) FILTER (WHERE attempts < 5) AS waiting, min(enqueued_at) FROM intelligence.enrichment_queue WHERE done_at IS NULL;
SELECT left(last_error, 80), count(*) FROM intelligence.enrichment_queue WHERE done_at IS NULL AND attempts > 0 GROUP BY 1 ORDER BY 2 DESC LIMIT 10;
```

```promql
sum by (stage) (increase(thyron_intel_enrichment_runs_total{deployment_id="$DEPLOYMENT", outcome="failure"}[1h]))
```

## Escalation

Engineering lead; for the `escalation` stage, also the customer's incident coordinator through the account manager, so that someone watches the alerts list meanwhile.

## Recovery

Once the cause is fixed, items set aside are retried after `UPDATE intelligence.enrichment_queue SET attempts = 0, next_attempt_at = now() WHERE done_at IS NULL AND attempts >= 5;` (recorded in the incident). Escalation steps that were missed run on the next round; no step is sent twice.

## Post-incident

Record the cause, the stages and how many observations were affected.
