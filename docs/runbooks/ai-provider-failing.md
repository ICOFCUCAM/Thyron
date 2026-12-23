# AI provider failing, tasks moving to a fallback

| Field | Value |
|---|---|
| Alert | `ThyronAiProviderFailing` (THY-MON-48) |
| Severity | Notice |
| Routed to | Platform on-call (ticket): engineering lead |
| Rule file | [`infra/monitoring/rules/ai-providers.yaml`](../../infra/monitoring/rules/ai-providers.yaml) |

All times are UTC. The alert's labels say where it fires: `deployment_id`
(the deployment's code in `global.deployments`), `region`,
`national_environment` (ISO country code), `provider` and `provider_region`
(the provider's processing region from the deployment's configuration). Work
only inside the affected deployment.

## Symptom

Calls from the AI worker to one provider of the deployment's chain (`AI_PROVIDER` or one of `AI_FALLBACK_PROVIDERS`) keep failing with an outage: no connection, a timeout, a 5xx status, rate limiting or overload (`thyron_ai_gateway_requests_total{result="outage"}`).

## Impact

Where a later provider of the chain is permitted for the country and up, AI tasks are served by it: they take longer and are processed by the fallback, which the task records (`ai.tasks.model_provider`, `ai.provider_calls`) and the customer sees on the task. Where none is, tasks fail (THY-MON-49). Refused tasks and rejected requests are never passed to a fallback.

## Severity

Notice. Ticket, no page. Raise to SEV3 when THY-MON-49 fires for the same deployment.

## Immediate actions

1. Check the provider's public status page for an incident in the region the deployment uses.
2. Check that the fallbacks are serving: `thyron_ai_provider_fallback_served_total` rises for the next provider.
3. Do not change keys or the chain while the provider reports an incident.

## Diagnosis

Database queries below need just-in-time production access, approved and
logged (NFR-SE-09). They read operational columns and counts only.

```promql
sum by (provider, provider_region, result) (increase(thyron_ai_gateway_requests_total{deployment_id="$DEPLOYMENT"}[30m]))
```

```sql
SELECT provider, region, outcome, count(*), max(created_at) FROM ai.provider_calls
 WHERE created_at > now() - interval '1 hour' GROUP BY 1, 2, 3 ORDER BY 1, 3;
```

The worker's logs carry one metadata line per hosted call (`openai model call`, `hetzner model call`, `self_hosted model call`: attempt, HTTP status or error code, duration); they never hold a key, a prompt or an answer. 429 means the account's rate limit: check the provider account's limits. Repeated timeouts with `AI_HOSTED_TIMEOUT_MS` low may mean the limit needs raising.

## Escalation

Engineering lead; the provider's support under THYRON's account with them.

## Recovery

None needed for the platform: the chain uses the provider again as soon as it answers. If the outage is long and the fallback is slower or costlier, the owner may reorder the chain in the deployment's configuration (a change of `AI_PROVIDER` and `AI_FALLBACK_PROVIDERS`, deployed as usual). Only providers whose region is registered for the country may be listed.

## Post-incident

Record the duration and the share of tasks served by fallbacks. If one provider fails repeatedly, put its order in the chain to the owner.
