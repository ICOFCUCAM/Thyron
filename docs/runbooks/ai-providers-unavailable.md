# AI tasks failing: no permitted provider could serve them

| Field | Value |
|---|---|
| Alert | `ThyronAiProvidersUnavailable` (THY-MON-49) |
| Severity | SEV3 (minor) |
| Routed to | Platform on-call (24/7): engineering lead, then CTO |
| Rule file | [`infra/monitoring/rules/ai-providers.yaml`](../../infra/monitoring/rules/ai-providers.yaml) |

All times are UTC. The alert's labels say where it fires: `deployment_id`
(the deployment's code in `global.deployments`), `region`,
`national_environment` (ISO country code) and `reason`. Work only inside the
affected deployment and national environment.

## Symptom

AI tasks of a country fail closed (`thyron_ai_provider_unavailable_total`), with one of these reasons in the task's error and the `ai.task.failed` event:

- `providers_unavailable` (`ai.providers_unavailable`): every provider of the chain permitted for the country was out (see THY-MON-48);
- `no_permitted_provider` (`ai.no_permitted_provider`): no configured provider processes in a region the country's AI processing regions and the customer's registered AI locations allow. Tasks that cannot start for this reason fail with `ai.region_not_allowed` or `ai.region_not_registered` instead.

## Impact

Customers of that country get no AI drafts, checks or summaries; their tasks fail with the reason and can be asked for again. No task was sent to a provider outside the permitted regions: the gateway never offers one, and the database refuses to record one (migration 0040).

## Severity

SEV3 (minor). Ticket, no page. Respond within 4 hours (specification 23 §5.1). Raise to SEV2 if a government customer's contracted AI service is down for more than a business day.

## Immediate actions

1. For `providers_unavailable`, follow THY-MON-48 for each provider: the alert clears when one answers.
2. For `no_permitted_provider`, compare the chain's regions (`AI_PROVIDER_REGION`, `AI_<PROVIDER>_REGION`) with the country's AI processing regions and the customer's registration. Never widen a country's AI regions or a registration to make AI work: those are counsel's and the customer's decisions (specification 09).

## Diagnosis

Database queries below need just-in-time production access, approved and
logged (NFR-SE-09). They read operational columns and counts only.

```sql
SELECT e.name, e.ai_processing_regions FROM national.environments e WHERE e.status = 'active' ORDER BY 1;
SELECT error, count(*) FROM ai.tasks WHERE status = 'failed' AND finished_at > now() - interval '1 hour' GROUP BY 1 ORDER BY 2 DESC;
```

```promql
sum by (reason, national_environment) (increase(thyron_ai_provider_unavailable_total{deployment_id="$DEPLOYMENT"}[1h]))
```

## Escalation

Engineering lead; for `no_permitted_provider`, the compliance lead and the owner, who choose whether a provider in a permitted region (for example an in-country self-hosted model, spec 10 §6.3) is added to the chain.

## Recovery

`providers_unavailable` recovers by itself when a provider answers. `no_permitted_provider` needs a provider in a permitted region added to the deployment's chain (configuration and its key), or the country's decision recorded. Customers can ask for failed tasks again.

## Post-incident

Record the cause, the countries affected and how many tasks failed. If a country has a single permitted provider, put a permitted fallback to the owner.
