# Collection above an authorisation's volume threshold

| Field | Value |
|---|---|
| Alert | `ThyronCollectionAboveAuthorisation` (ALR-09) |
| Severity | SEV2 (major) |
| Routed to | Compliance duty (business hours; 24/7 for SEV1 misuse): compliance lead, then legal counsel |
| Rule file | [`infra/monitoring/rules/integrity.yaml`](../../infra/monitoring/rules/integrity.yaml) |

All times are UTC. The alert's labels say where it fires: `deployment_id`
(the deployment's code in `global.deployments`), `region`, and, where the
signal belongs to one country, `national_environment` (ISO country code of
the national environment). Work only inside the affected deployment and
national environment; a shared-cloud deployment serves several countries.

## Symptom

Person-level intelligence collection under a legal authorisation passed the authorisation's daily volume threshold; the monitoring worker raised ALR-09 to the tenant's authorisation officer (I-015; migration 0020).

## Impact

Collection may exceed what the legal authorisation covers (21 THR-083). A compliance matter for the customer and for THYRON as processor.

## Severity

SEV2 (major). Page. Acknowledge within 15 minutes; respond within 1 hour (specification 23 §4 and §5.1). Declare an incident. Customer updates every 2 hours.

If customers are affected, the communications lead notifies them within 1 hour of declaring the incident (specification 23 §5.3), naming the national environments affected.

## Immediate actions

1. Compliance duty acknowledges. The customer's authorisation officer is the decision maker; THYRON does not read the observations.
2. Confirm with the customer that the officer has seen the alert and decided (continue under a revised authorisation, or stop the task).
3. If the customer does not act and collection continues far above the threshold, the compliance officer may use the misuse kill switch for the intelligence module (specification 21 §7).

## Diagnosis

Replace `$DEPLOYMENT`, `$ENV` and the other placeholders with the alert's labels.

Database queries below need just-in-time production access, approved and
logged (NFR-SE-09). They read operational columns and counts only; never
read or copy customer content while diagnosing.

Recent ALR-09 alerts (no content):

```sql
SELECT tenant_id, collection_task_id, created_at, severity FROM intelligence.alerts
 WHERE rule_code = 'ALR-09' AND created_at > now() - interval '2 days' ORDER BY created_at DESC;
```

## Escalation

Compliance lead, then legal counsel.

## Recovery

Closed when the customer's officer has decided and recorded it; record THYRON's review in the compliance case.

## Post-incident

A post-incident review is required within 5 business days (specification 23 §5.4): timeline, root cause, contributing factors, actions with owners and due dates, blameless. For SEV1, a customer-facing summary within 10 business days.
