# Licence in its grace period

| Field | Value |
|---|---|
| Alert | `ThyronLicenceInGrace` (THY-MON-15) |
| Severity | Notice |
| Routed to | Commercial administration and the account manager: commercial lead, then product owner |
| Rule file | [`infra/monitoring/rules/commercial.yaml`](../../infra/monitoring/rules/commercial.yaml) |

All times are UTC. The alert's labels say where it fires: `deployment_id`
(the deployment's code in `global.deployments`), `region`, and, where the
signal belongs to one country, `national_environment` (ISO country code of
the national environment). Work only inside the affected deployment and
national environment; a shared-cloud deployment serves several countries.

## Symptom

A subscription licence's term has ended and it is in its 30-day grace period: `commercial.licence_standing()` returns `in_grace` (migration 0024, ADR-0035).

## Impact

The customer's modules stay enabled until term_end plus 30 days and stop on day 31. No module can be newly activated, and no new deployment goes live, under a licence in grace. A disconnected deployment applies the same rule from its signed licence file.

## Severity

Notice. No page and no incident. The ticket or notification is handled in working hours.

## Immediate actions

1. Commercial administration confirms the renewal status with the account manager.
2. If a renewal is agreed, record the new licence or amendment so the modules continue without interruption.
3. If the customer is leaving, offer the data export now (NFR-PO-03) rather than after the modules stop.

## Diagnosis

Replace `$DEPLOYMENT`, `$ENV` and the other placeholders with the alert's labels.

Database queries below need just-in-time production access, approved and
logged (NFR-SE-09). They read operational columns and counts only; never
read or copy customer content while diagnosing.

Licence standing (as THYRON commercial administration):

```sql
SELECT id, licence_model, term_start, term_end, commercial.licence_standing(term_start, term_end) AS standing,
       term_end + commercial.licence_grace_days() AS stops_on
  FROM commercial.licences WHERE id = '$LICENCE';
```

## Escalation

Commercial lead; product owner for exceptions (an extension beyond the grace period needs a contract amendment).

## Recovery

Clears when a renewal moves the licence back into term, or when the grace period ends (then the licence is `ended`).

## Post-incident

No formal review is required. Record the cause and the fix in the ticket; if the alert fired more than twice in a month or was not actionable, raise it at the monthly on-call review (NFR-OB-05: at most 10% non-actionable pages).
