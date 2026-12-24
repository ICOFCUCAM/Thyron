# A workspace's AI budget is used up for the month

| Field | Value |
|---|---|
| Alert | `ThyronAiBudgetExhausted` (THY-MON-56) |
| Severity | Notice |
| Routed to | Customer notices (business hours): customer success, then the engineering lead |
| Rule file | [`infra/monitoring/rules/ai-controls.yaml`](../../infra/monitoring/rules/ai-controls.yaml) |

All times are UTC. The alert's labels say where it fires: `deployment_id`,
`region`, `national_environment` (ISO country code), `metric` (`tokens` or
`cost`) and `enforcement` (`soft` or `hard`). Work only inside the affected
deployment and national environment.

## Symptom

`thyron_ai_budget_exhausted_total` rose: a customer workspace's AI budget (spec 03 §6.9, migration 0053) reached its monthly limit, counted from the provider-call record (`ai.provider_calls`) of the calendar month in UTC. With `enforcement="hard"`, new AI tasks in that workspace are refused with `ai.budget_exhausted` (409); with `soft`, nothing is refused. The workspace's deciders received the `ai.budget_exhausted` notice; tenant owners too for a hard budget.

## Impact

For a hard budget, the workspace's people cannot ask AI for drafts, checks or summaries until the next month or until a tenant owner or client administrator raises or removes the budget. Tasks already running finish. Other workspaces are not affected. A soft budget has no impact beyond the notice.

## Severity

Notice. The budget is the customer's own decision; THYRON does not change it. Respond within one business day if the customer asks for help.

## Immediate actions

1. Nothing to do on THYRON's side unless the customer asks: the customer sees the budget, its state and the reason in **AI and transparency → Budgets**.
2. If the customer reports that the count looks wrong, check for calls without a price (cost budgets count only priced calls in the budget's currency; `unpriced_calls` in `GET /ai/workspaces/{workspaceId}/budgets`) and that the staff console's provider prices are current.
3. Never raise or remove a customer's budget yourself, and never record provider calls by hand.

## Diagnosis

Database queries below need just-in-time production access, approved and
logged (NFR-SE-09). They read operational columns and counts only; never a
prompt or an output.

```sql
SELECT b.workspace_id, b.metric, b.currency, b.monthly_limit, b.enforcement, a.threshold, a.used, a.created_at
  FROM ai.budget_alerts a JOIN ai.workspace_budgets b ON b.id = a.budget_id
 WHERE a.period = date_trunc('month', now() AT TIME ZONE 'UTC')::date ORDER BY a.created_at DESC LIMIT 20;
```

```promql
sum by (metric, enforcement, national_environment) (increase(thyron_ai_budget_exhausted_total{deployment_id="$DEPLOYMENT"}[24h]))
```

## Escalation

Customer success, then the engineering lead if the count disagrees with the provider-call record.

## Recovery

At the start of the next calendar month (UTC) every budget counts from zero. Earlier, a tenant owner or client administrator raises the limit, changes it to soft, or removes it (each change is audited with its reason).

## Post-incident

None for an expected exhaustion. If the count was wrong, record the cause and correct the price list in the staff console (prices apply from when they are set; earlier calls keep theirs).
