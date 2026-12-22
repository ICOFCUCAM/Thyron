# Customer data export overdue

| Field | Value |
|---|---|
| Alert | `ThyronDataExportOverdue` (THY-MON-18) |
| Severity | SEV2 (major) |
| Routed to | Platform on-call (24/7): engineering lead, then CTO |
| Rule file | [`infra/monitoring/rules/commercial.yaml`](../../infra/monitoring/rules/commercial.yaml) |

All times are UTC. The alert's labels say where it fires: `deployment_id`
(the deployment's code in `global.deployments`), `region`, and, where the
signal belongs to one country, `national_environment` (ISO country code of
the national environment). Work only inside the affected deployment and
national environment; a shared-cloud deployment serves several countries.

## Symptom

A data export request is not delivered and is past its `due_at` (30 days from the request; NFR-PO-03; C-010; migration 0023).

## Impact

The customer's contractual right to its data is breached. For an exit (termination), the customer may be unable to move to another provider. The account manager is informed by the alert.

## Severity

SEV2 (major). Page. Acknowledge within 15 minutes; respond within 1 hour (specification 23 §4 and §5.1). Declare an incident. Customer updates every 2 hours.

If customers are affected, the communications lead notifies them within 1 hour of declaring the incident (specification 23 §5.3), naming the national environments affected.

## Immediate actions

1. Acknowledge and declare a SEV2 incident.
2. Find the request's state (first query): still `requested` (the worker has not started), `in_progress` (stuck), or `failed` (read `failure_reason`).
3. Fix the cause and let the worker produce the export again; the database checks the manifest's hash and row counts on delivery.
4. The account manager tells the customer the new delivery date.

## Diagnosis

Replace `$DEPLOYMENT`, `$ENV` and the other placeholders with the alert's labels.

Database queries below need just-in-time production access, approved and
logged (NFR-SE-09). They read operational columns and counts only; never
read or copy customer content while diagnosing.

Overdue requests (as THYRON commercial administration):

```sql
SELECT id, tenant_id, status, termination_related, requested_at, due_at, started_at, failed_at, failure_reason
  FROM commercial.data_export_requests WHERE status IN ('requested', 'in_progress', 'failed') AND due_at < now();
```

Export worker logs:

```sh
kubectl -n thyron logs deployment/worker --since=6h | grep -i export | tail -50
```

## Escalation

Engineering lead; the account manager and the commercial lead for the customer relationship.

## Recovery

Delivered with a verified manifest; the customer confirms receipt (which, for an exit, starts the 30-day deletion clock). If customers are affected, the communications lead notifies them within 1 hour of declaring the incident (specification 23 §5.3), naming the national environments affected.

## Post-incident

A post-incident review is required within 5 business days (specification 23 §5.4): timeline, root cause, contributing factors, actions with owners and due dates, blameless. For SEV1, a customer-facing summary within 10 business days.
