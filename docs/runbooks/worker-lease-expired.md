# Worker lease expired

| Field | Value |
|---|---|
| Alert | `ThyronWorkerLeaseExpired` (THY-MON-06) |
| Severity | SEV3 (minor) |
| Routed to | Platform on-call (24/7): engineering lead, then CTO |
| Rule file | [`infra/monitoring/rules/queues.yaml`](../../infra/monitoring/rules/queues.yaml) |

All times are UTC. The alert's labels say where it fires: `deployment_id`
(the deployment's code in `global.deployments`), `region`, and, where the
signal belongs to one country, `national_environment` (ISO country code of
the national environment). Work only inside the affected deployment and
national environment; a shared-cloud deployment serves several countries.

## Symptom

A job stayed `started` past its lease (publishing: 15 minutes, `publishing.next_job`, migration 0019) and was, or is about to be, taken back by another worker.

## Impact

For publishing, the interrupted attempt becomes `ambiguous` and is reconciled with the platform before any retry, so nothing is posted twice, but the publication is delayed. Repeated expiry means workers crash, are killed (out of memory, eviction) or hang on a platform call.

## Severity

SEV3 (minor). Ticket, no page. Respond within 4 hours (specification 23 §5.1). Customer updates daily if customers are affected.

## Immediate actions

1. Check for worker restarts and their reason (`kubectl -n thyron get pods -l app.kubernetes.io/name=worker`, `kubectl describe pod`: OOMKilled, Evicted).
2. Check for hanging platform calls in the worker logs.
3. Follow up the resulting ambiguous jobs (ThyronPublishingAmbiguousUnresolved).

## Diagnosis

Replace `$DEPLOYMENT`, `$ENV` and the other placeholders with the alert's labels.

Database queries below need just-in-time production access, approved and
logged (NFR-SE-09). They read operational columns and counts only; never
read or copy customer content while diagnosing.

Started jobs past their lease:

```sql
SELECT id, tenant_id, updated_at, now() - updated_at AS held FROM publishing.jobs
 WHERE status = 'started' AND updated_at < now() - interval '15 minutes';
```

Lease expiries (PromQL):

```promql
increase(thyron_worker_lease_expired_total{deployment_id="$DEPLOYMENT"}[1h])
```

## Escalation

Engineering lead if workers keep crashing.

## Recovery

Fix the crash or the hang (memory limits, connector timeouts). The alert clears when no lease has expired for 15 minutes.

## Post-incident

No formal review is required. Record the cause and the fix in the ticket; if the alert fired more than twice in a month or was not actionable, raise it at the monthly on-call review (NFR-OB-05: at most 10% non-actionable pages).
