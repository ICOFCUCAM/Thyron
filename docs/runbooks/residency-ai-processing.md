# AI requests processed outside the registered AI locations

| Field | Value |
|---|---|
| Alert | `ThyronResidencyAiProcessing` (THY-MON-13) |
| Severity | SEV2 (major) |
| Routed to | Compliance duty (business hours; 24/7 for SEV1 misuse): compliance lead, then legal counsel |
| Rule file | [`infra/monitoring/rules/data-protection.yaml`](../../infra/monitoring/rules/data-protection.yaml) |

All times are UTC. The alert's labels say where it fires: `deployment_id`
(the deployment's code in `global.deployments`), `region`, and, where the
signal belongs to one country, `national_environment` (ISO country code of
the national environment). Work only inside the affected deployment and
national environment; a shared-cloud deployment serves several countries.

## Symptom

The LLM provider gateway sent requests for a national environment to a provider region that is not a registered AI processing location for that environment (NFR-DRS-03 requires such requests to be blocked).

## Impact

Customer content was processed by an AI provider outside the agreed region. A residency breach for the customers of that national environment.

## Severity

SEV2 (major). Page. Acknowledge within 15 minutes; respond within 1 hour (specification 23 §4 and §5.1). Declare an incident. Customer updates every 2 hours.

If customers are affected, the communications lead notifies them within 1 hour of declaring the incident (specification 23 §5.3), naming the national environments affected.

## Immediate actions

1. Acknowledge and declare a SEV2 incident.
2. Stop it: activate the AI kill switch for the affected tenants (≤ 10 s, NFR-SE-12), or platform-wide if many tenants are affected.
3. Find why the gateway allowed the region (configuration change, provider failover to another region).

## Diagnosis

Replace `$DEPLOYMENT`, `$ENV` and the other placeholders with the alert's labels.

Database queries below need just-in-time production access, approved and
logged (NFR-SE-09). They read operational columns and counts only; never
read or copy customer content while diagnosing.

Requests by provider region (PromQL):

```promql
sum by (provider, provider_region, outcome) (rate(thyron_ai_gateway_requests_total{deployment_id="$DEPLOYMENT", national_environment="$ENV"}[30m]))
```

Tasks that ran in that region:

```sql
SELECT tenant_id, count(*) FROM ai.tasks WHERE model_region = '$REGION' AND started_at > now() - interval '1 day' GROUP BY 1;
```

## Escalation

Compliance lead and security lead; legal counsel for notification duties in the jurisdiction.

## Recovery

Fix the gateway's region policy, add a test, lift the kill switch. Record which tenants and how many tasks were affected for the customer notifications.

## Post-incident

A post-incident review is required within 5 business days (specification 23 §5.4): timeline, root cause, contributing factors, actions with owners and due dates, blameless. For SEV1, a customer-facing summary within 10 business days.
