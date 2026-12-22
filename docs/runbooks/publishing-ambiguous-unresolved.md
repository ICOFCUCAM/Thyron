# Publishing jobs with an unknown result

| Field | Value |
|---|---|
| Alert | `ThyronPublishingAmbiguousUnresolved` (THY-MON-03) |
| Severity | SEV3 (minor) |
| Routed to | Platform on-call (24/7): engineering lead, then CTO |
| Rule file | [`infra/monitoring/rules/publishing.yaml`](../../infra/monitoring/rules/publishing.yaml) |

All times are UTC. The alert's labels say where it fires: `deployment_id`
(the deployment's code in `global.deployments`), `region`, and, where the
signal belongs to one country, `national_environment` (ISO country code of
the national environment). Work only inside the affected deployment and
national environment; a shared-cloud deployment serves several countries.

## Symptom

Jobs have been in the `ambiguous` state for more than 30 minutes: an attempt's outcome is unknown (timeout, worker stopped) and reconciliation with the platform has not settled it.

## Impact

The customer does not know whether the post went out. THYRON does not retry until the platform says there is no such post, so nothing is duplicated, but the publication may be missing.

## Severity

SEV3 (minor). Ticket, no page. Respond within 4 hours (specification 23 §5.1). Customer updates daily if customers are affected.

## Immediate actions

1. Open a ticket.
2. Check that the worker runs reconciliation (logs mention `reconcile`) and that the platform's lookup API answers.
3. If the platform lookup is down, tell the affected customers that the result is being confirmed.

## Diagnosis

Replace `$DEPLOYMENT`, `$ENV` and the other placeholders with the alert's labels.

Database queries below need just-in-time production access, approved and
logged (NFR-SE-09). They read operational columns and counts only; never
read or copy customer content while diagnosing.

Ambiguous jobs and their last error:

```sql
SELECT j.id, j.tenant_id, j.updated_at, j.last_error FROM publishing.jobs j
 WHERE j.status = 'ambiguous' ORDER BY j.updated_at LIMIT 50;
```

Worker logs:

```sh
kubectl -n thyron logs deployment/worker --since=1h | grep -E 'reconcil|ambiguous' | tail -50
```

## Escalation

Integration team if the platform's lookup fails; engineering lead if reconciliation itself fails.

## Recovery

When the platform answers, reconciliation completes or re-queues each job. A job the platform cannot confirm stays ambiguous and is resolved by the customer with on-call support.

## Post-incident

No formal review is required. Record the cause and the fix in the ticket; if the alert fired more than twice in a month or was not actionable, raise it at the monthly on-call review (NFR-OB-05: at most 10% non-actionable pages).
