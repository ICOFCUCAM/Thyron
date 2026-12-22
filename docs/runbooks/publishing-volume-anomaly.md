# Unusual publishing volume for a tenant

| Field | Value |
|---|---|
| Alert | `ThyronPublishingVolumeAnomaly` (ALR-08) |
| Severity | SEV2 (major) |
| Routed to | Security on-call (24/7): security lead, then CISO |
| Rule file | [`infra/monitoring/rules/publishing.yaml`](../../infra/monitoring/rules/publishing.yaml) |

All times are UTC. The alert's labels say where it fires: `deployment_id`
(the deployment's code in `global.deployments`), `region`, and, where the
signal belongs to one country, `national_environment` (ISO country code of
the national environment). Work only inside the affected deployment and
national environment; a shared-cloud deployment serves several countries.

## Symptom

A tenant published more than three times its 30-day hourly average in the last hour (at least 20 operations; specification 23 ALR-08).

## Impact

Could be legitimate (an emergency, a campaign) or a compromised account or misuse publishing in the customer's name. Compliance is informed by the alert.

## Severity

SEV2 (major). Page. Acknowledge within 15 minutes; respond within 1 hour (specification 23 §4 and §5.1). Declare an incident. Customer updates every 2 hours.

If customers are affected, the communications lead notifies them within 1 hour of declaring the incident (specification 23 §5.3), naming the national environments affected.

## Immediate actions

1. Acknowledge and treat as a suspected security incident (SEV2).
2. Contact the tenant's administrator through the agreed channel and ask whether the volume is expected. Do not reveal details to anyone else.
3. If not expected, or no answer within 30 minutes and posts look unusual: emergency publication suspension for the tenant (specification 23 §6 step 2), then follow the account-compromise runbook in specification 23 §6.

## Diagnosis

Replace `$DEPLOYMENT`, `$ENV` and the other placeholders with the alert's labels.

Database queries below need just-in-time production access, approved and
logged (NFR-SE-09). They read operational columns and counts only; never
read or copy customer content while diagnosing.

Volume by account and requester in the last hour:

```sql
SELECT j.account_id, j.created_by, count(*) FROM publishing.jobs j
 WHERE j.tenant_id = '$TENANT' AND j.created_at > now() - interval '1 hour'
 GROUP BY 1, 2 ORDER BY 3 DESC;
```

Hourly volume against the baseline (PromQL):

```promql
tenant:publishing_operations:increase1h{tenant_id="$TENANT"}
avg_over_time(tenant:publishing_operations:increase1h{tenant_id="$TENANT"}[30d])
```

## Escalation

Security lead; compliance officer for misuse; customer's account manager to reach the customer.

## Recovery

Expected volume: record the confirmation and close. Compromise: follow specification 23 §6 to the end (token revocation, evidence preservation, notification, restoration with fresh authorisation).

## Post-incident

A post-incident review is required within 5 business days (specification 23 §5.4): timeline, root cause, contributing factors, actions with owners and due dates, blameless. For SEV1, a customer-facing summary within 10 business days.
