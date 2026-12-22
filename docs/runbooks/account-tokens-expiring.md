# Platform authorisations expiring

| Field | Value |
|---|---|
| Alert | `ThyronAccountTokensExpiring` (ALR-11) |
| Severity | Notice |
| Routed to | Customer notification in the product (customer administrator, agency operator); operators informed |
| Rule file | [`infra/monitoring/rules/publishing.yaml`](../../infra/monitoring/rules/publishing.yaml) |

All times are UTC. The alert's labels say where it fires: `deployment_id`
(the deployment's code in `global.deployments`), `region`, and, where the
signal belongs to one country, `national_environment` (ISO country code of
the national environment). Work only inside the affected deployment and
national environment; a shared-cloud deployment serves several countries.

## Symptom

Active social accounts have platform authorisations that expire within 7 days (specification 23 ALR-11).

## Impact

If not renewed, publishing to those accounts fails when the authorisation expires (NFR-RL-06 requires an alert, not a silent failure).

## Severity

Notice. No page and no incident. The ticket or notification is handled in working hours.

## Immediate actions

1. No page. The customer's administrators and agency operators are told in the product.
2. Check that the in-product notices were sent; if the notification service is down, ask the account managers to tell the customers.

## Diagnosis

Replace `$DEPLOYMENT`, `$ENV` and the other placeholders with the alert's labels.

Database queries below need just-in-time production access, approved and
logged (NFR-SE-09). They read operational columns and counts only; never
read or copy customer content while diagnosing.

Authorisations expiring within 7 days, per tenant:

```sql
SELECT au.tenant_id, count(*) FROM accounts.authorisations au
 WHERE au.status = 'active' AND au.expires_at < now() + interval '7 days'
 GROUP BY 1 ORDER BY 2 DESC;
```

## Escalation

Account manager if a customer with many expiring accounts does not act.

## Recovery

Customers reconnect the accounts (fresh consent and, where required, ownership re-verification). The alert clears when no active authorisation expires within 7 days.

## Post-incident

No formal review is required. Record the cause and the fix in the ticket; if the alert fired more than twice in a month or was not actionable, raise it at the monthly on-call review (NFR-OB-05: at most 10% non-actionable pages).
