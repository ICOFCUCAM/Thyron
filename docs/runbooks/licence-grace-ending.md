# Licence grace period ending within 7 days

| Field | Value |
|---|---|
| Alert | `ThyronLicenceGraceEnding` (THY-MON-17) |
| Severity | SEV3 (minor) |
| Routed to | Commercial administration and the account manager: commercial lead, then product owner |
| Rule file | [`infra/monitoring/rules/commercial.yaml`](../../infra/monitoring/rules/commercial.yaml) |

All times are UTC. The alert's labels say where it fires: `deployment_id`
(the deployment's code in `global.deployments`), `region`, and, where the
signal belongs to one country, `national_environment` (ISO country code of
the national environment). Work only inside the affected deployment and
national environment; a shared-cloud deployment serves several countries.

## Symptom

A licence in its grace period stops within 7 days (term_end plus 30 days, ADR-0035).

## Impact

On day 31 the customer's modules stop: publishing, monitoring and other licensed functions become unavailable to its users. Data is kept; export remains possible.

## Severity

SEV3 (minor). Ticket, no page. Respond within 4 hours (specification 23 §5.1). Customer updates daily if customers are affected.

## Immediate actions

1. Confirm with the account manager whether a renewal will be recorded before the date.
2. If not, tell the customer's administrator in writing when the modules stop and how to request the data export.
3. Check that no customer-critical publication is scheduled after the stop date without the customer being told.

## Diagnosis

Replace `$DEPLOYMENT`, `$ENV` and the other placeholders with the alert's labels.

Database queries below need just-in-time production access, approved and
logged (NFR-SE-09). They read operational columns and counts only; never
read or copy customer content while diagnosing.

Grace end (as THYRON commercial administration):

```sql
SELECT id, term_end, term_end + commercial.licence_grace_days() AS stops_on FROM commercial.licences WHERE id = '$LICENCE';
```

Scheduled jobs after the stop date (count only):

```sql
SELECT count(*) FROM publishing.jobs WHERE tenant_id = '$TENANT' AND status = 'queued' AND scheduled_at > '$STOPS_ON';
```

## Escalation

Commercial lead and product owner.

## Recovery

Clears when renewed, or when the grace period ends.

## Post-incident

No formal review is required. Record the cause and the fix in the ticket; if the alert fired more than twice in a month or was not actionable, raise it at the monthly on-call review (NFR-OB-05: at most 10% non-actionable pages).
