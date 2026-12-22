# Licence term ending within 90 days

| Field | Value |
|---|---|
| Alert | `ThyronLicenceApproachingEnd` (THY-MON-16) |
| Severity | Notice |
| Routed to | Commercial administration and the account manager: commercial lead, then product owner |
| Rule file | [`infra/monitoring/rules/commercial.yaml`](../../infra/monitoring/rules/commercial.yaml) |

All times are UTC. The alert's labels say where it fires: `deployment_id`
(the deployment's code in `global.deployments`), `region`, and, where the
signal belongs to one country, `national_environment` (ISO country code of
the national environment). Work only inside the affected deployment and
national environment; a shared-cloud deployment serves several countries.

## Symptom

A subscription licence in term ends within 90 days (renewal alert, C-011).

## Impact

None yet. Without renewal, the licence enters its 30-day grace period at term end and the modules stop on day 31.

## Severity

Notice. No page and no incident. The ticket or notification is handled in working hours.

## Immediate actions

1. The account manager starts the renewal conversation and records it in the commercial system.
2. For a disconnected (private or sovereign) deployment, plan the delivery of the renewed signed licence file well before the term ends.

## Diagnosis

Replace `$DEPLOYMENT`, `$ENV` and the other placeholders with the alert's labels.

Database queries below need just-in-time production access, approved and
logged (NFR-SE-09). They read operational columns and counts only; never
read or copy customer content while diagnosing.

Licences ending within 90 days (as THYRON commercial administration):

```sql
SELECT id, tenant_id, edition, term_end FROM commercial.licences
 WHERE licence_model = 'subscription' AND status = 'active' AND term_end < current_date + 90 ORDER BY term_end;
```

## Escalation

Commercial lead if no renewal decision 30 days before the term ends.

## Recovery

Clears when the renewal is recorded or when the term ends (then ThyronLicenceInGrace).

## Post-incident

No formal review is required. Record the cause and the fix in the ticket; if the alert fired more than twice in a month or was not actionable, raise it at the monthly on-call review (NFR-OB-05: at most 10% non-actionable pages).
