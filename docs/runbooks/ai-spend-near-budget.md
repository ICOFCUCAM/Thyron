# Tenant AI spend above 90% of budget

| Field | Value |
|---|---|
| Alert | `ThyronAiSpendNearBudget` (ALR-15) |
| Severity | Notice |
| Routed to | Customer notification in the product (customer administrator, agency operator); operators informed |
| Rule file | [`infra/monitoring/rules/platform.yaml`](../../infra/monitoring/rules/platform.yaml) |

All times are UTC. The alert's labels say where it fires: `deployment_id`
(the deployment's code in `global.deployments`), `region`, and, where the
signal belongs to one country, `national_environment` (ISO country code of
the national environment). Work only inside the affected deployment and
national environment; a shared-cloud deployment serves several countries.

## Symptom

A tenant has used more than 90% of its AI budget for the period (specification 23 ALR-15).

## Impact

AI tasks stop at the contracted limit (hard limit in `ai` functions, migration 0017). The customer may want to raise the budget or plan its use.

## Severity

Notice. No page and no incident. The ticket or notification is handled in working hours.

## Immediate actions

1. No page. The customer administrator is notified in the product.
2. If the notification service is down, ask the account manager to tell the customer.

## Diagnosis

Replace `$DEPLOYMENT`, `$ENV` and the other placeholders with the alert's labels.

Spend ratio (PromQL):

```promql
thyron_ai_spend_budget_ratio{tenant_id="$TENANT"}
```

## Escalation

Account manager for budget changes (a contract amendment).

## Recovery

Clears at the start of the next budget period or when the budget is raised.

## Post-incident

No formal review is required. Record the cause and the fix in the ticket; if the alert fired more than twice in a month or was not actionable, raise it at the monthly on-call review (NFR-OB-05: at most 10% non-actionable pages).
