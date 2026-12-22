# Oldest item in a queue too old

| Field | Value |
|---|---|
| Alert | `ThyronQueueOldestItemAgeHigh` (THY-MON-05) |
| Severity | SEV3 (minor) |
| Routed to | Platform on-call (24/7): engineering lead, then CTO |
| Rule file | [`infra/monitoring/rules/queues.yaml`](../../infra/monitoring/rules/queues.yaml) |

All times are UTC. The alert's labels say where it fires: `deployment_id`
(the deployment's code in `global.deployments`), `region`, and, where the
signal belongs to one country, `national_environment` (ISO country code of
the national environment). Work only inside the affected deployment and
national environment; a shared-cloud deployment serves several countries.

## Symptom

The oldest due item in a queue has waited longer than allowed: AI tasks 60 seconds (NFR-PF-09 p95 10 s); takedowns, monitoring collection and data exports 30 minutes.

## Impact

The queue is stalled: interactive AI drafting, withdrawals of posts, monitoring or exports do not progress for customers in the named national environment.

## Severity

SEV3 (minor). Ticket, no page. Respond within 4 hours (specification 23 §5.1). Customer updates daily if customers are affected.

## Immediate actions

1. Check that the worker for that queue runs and is not failing on one item (logs).
2. For AI tasks: check the AI kill switch state (an active switch holds tasks on purpose) and the AI provider's status.
3. For data exports: check ThyronDataExportOverdue and the export worker's logs.

## Diagnosis

Replace `$DEPLOYMENT`, `$ENV` and the other placeholders with the alert's labels.

Database queries below need just-in-time production access, approved and
logged (NFR-SE-09). They read operational columns and counts only; never
read or copy customer content while diagnosing.

Oldest AI tasks waiting:

```sql
SELECT id, tenant_id, status, created_at FROM ai.tasks WHERE status = 'queued' ORDER BY created_at LIMIT 20;
```

Pending takedowns:

```sql
SELECT count(*), min(published_at) FROM publishing.receipts WHERE takedown_status = 'pending';
```

Age by queue (PromQL):

```promql
thyron_queue_oldest_age_seconds{deployment_id="$DEPLOYMENT"}
```

## Escalation

Engineering lead if the worker cannot be restarted or fails on every item.

## Recovery

Restart or fix the worker; items are processed in order. Takedowns that failed are reported to the customer.

## Post-incident

No formal review is required. Record the cause and the fix in the ticket; if the alert fired more than twice in a month or was not actionable, raise it at the monthly on-call review (NFR-OB-05: at most 10% non-actionable pages).
