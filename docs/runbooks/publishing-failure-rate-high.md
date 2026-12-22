# Publishing jobs failing

| Field | Value |
|---|---|
| Alert | `ThyronPublishingFailureRateHigh` (THY-MON-01) |
| Severity | SEV3 (minor) |
| Routed to | Platform on-call (24/7): engineering lead, then CTO |
| Rule file | [`infra/monitoring/rules/publishing.yaml`](../../infra/monitoring/rules/publishing.yaml) |

All times are UTC. The alert's labels say where it fires: `deployment_id`
(the deployment's code in `global.deployments`), `region`, and, where the
signal belongs to one country, `national_environment` (ISO country code of
the national environment). Work only inside the affected deployment and
national environment; a shared-cloud deployment serves several countries.

## Symptom

More than 5% of publishing jobs to one platform finished as failed over 15 minutes (at least 3 failures).

## Impact

Approved publications of customers in the named national environment do not go out on that platform. Each failed job is reported to its requester in the product.

## Severity

SEV3 (minor). Ticket, no page. Respond within 4 hours (specification 23 §5.1). Customer updates daily if customers are affected.

## Immediate actions

1. Open a ticket; page the integration team if the cause is the platform.
2. Group the failures by error code (first query): expired or revoked authorisations, permission lost, content rejected by the platform, platform errors.
3. If failures come from expired tokens, check ThyronAccountTokensExpiring and account health; customers must reconnect.

## Diagnosis

Replace `$DEPLOYMENT`, `$ENV` and the other placeholders with the alert's labels.

Database queries below need just-in-time production access, approved and
logged (NFR-SE-09). They read operational columns and counts only; never
read or copy customer content while diagnosing.

Failures by error code in the last hour:

```sql
SELECT a.error_code, count(*) FROM publishing.attempts a
 WHERE a.started_at > now() - interval '1 hour' AND a.error_code IS NOT NULL
 GROUP BY 1 ORDER BY 2 DESC;
```

Outcomes by platform and error code (PromQL):

```promql
sum by (platform, error_code) (increase(thyron_publishing_job_outcomes_total{outcome="failed", deployment_id="$DEPLOYMENT", national_environment="$ENV"}[1h]))
```

## Escalation

Integration lead for platform-side causes; engineering lead for THYRON-side errors.

## Recovery

Fix the cause. Failed jobs are final; the customer re-submits approved content as a new job if wanted. Note affected tenants for the account managers.

## Post-incident

No formal review is required. Record the cause and the fix in the ticket; if the alert fired more than twice in a month or was not actionable, raise it at the monthly on-call review (NFR-OB-05: at most 10% non-actionable pages).
