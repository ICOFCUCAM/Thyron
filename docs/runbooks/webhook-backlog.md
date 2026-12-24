# Webhook deliveries falling behind

| Field | Value |
|---|---|
| Alert | `ThyronWebhookBacklog` (THY-MON-58) |
| Severity | SEV3 (minor) |
| Routed to | Platform on-call (24/7): engineering lead, then CTO |
| Rule file | [`infra/monitoring/rules/integrations.yaml`](../../infra/monitoring/rules/integrations.yaml) |

All times are UTC. The alert's label `deployment_id` says where it fires (the deployment's code in `global.deployments`).
Work only inside that deployment.

## Symptom

More than 100 signed webhook deliveries are due (`thyron_webhook_deliveries_due`) and the oldest has waited more than
15 minutes (`thyron_webhook_oldest_due_seconds`). The integrations runner (`services/core-api/src/integrations/runner.ts`)
sends due deliveries from `events.webhook_deliveries` in batches of `INTEGRATIONS_BATCH` every `INTEGRATIONS_INTERVAL_MS`.

## Impact

Customers' systems receive events late. Nothing is lost: every delivery stays in the outbox's delivery table until it is
delivered or given up (10 attempts, back-off from 30 seconds doubling, honouring `Retry-After` up to an hour), and each
attempt is in the endpoint's delivery log. No customer's data is exposed by a backlog.

## Severity

SEV3 (minor). Ticket, no page. Respond within 4 hours (specification 23 §5.1). Raise to SEV2 if a government customer's
contracted integration is more than a business day late.

## Immediate actions

1. Check the workers are running and the integrations runner is on (the API logs `integrations` at start; `RUN_ON_REQUEST` is off in production).
2. If most due deliveries are for one or a few endpoints that answer slowly, they slow the batch: the runner gives each request at most its timeout. Those endpoints pause themselves after 50 failures in a row; do not pause a customer's endpoint by hand without telling the customer's administrator.
3. If the backlog follows an outage of the runner, it drains by itself; raise `INTEGRATIONS_BATCH` for the deployment only if it does not.

## Diagnosis

Database queries below need just-in-time production access, approved and logged (NFR-SE-09). They read operational
columns and counts only: never a payload or a secret.

```sql
SELECT d.endpoint_id, count(*) AS due, min(d.next_attempt_at) AS oldest, max(d.attempts) AS attempts
  FROM events.webhook_deliveries d WHERE d.status = 'pending' AND d.next_attempt_at <= now()
 GROUP BY 1 ORDER BY 2 DESC LIMIT 20;
SELECT a.outcome, a.status_code, count(*) FROM events.webhook_attempts a WHERE a.attempted_at > now() - interval '1 hour' GROUP BY 1, 2 ORDER BY 3 DESC;
```

```promql
sum by (outcome) (increase(thyron_webhook_attempts_total{deployment_id="$DEPLOYMENT"}[1h]))
```

## Escalation

Engineering lead. If one customer's endpoints cause it, the customer's administrator is told through support (their
endpoint's delivery log in Integrations → Webhooks shows the same attempts).

## Recovery

The alert clears when the oldest due delivery is under 15 minutes old. Given-up deliveries stay in the log; the customer
can send a test delivery after fixing their endpoint.

## Post-incident

Record the cause, the endpoints and tenants affected and how late deliveries were. If one slow endpoint held up others,
consider per-endpoint concurrency for the runner.
