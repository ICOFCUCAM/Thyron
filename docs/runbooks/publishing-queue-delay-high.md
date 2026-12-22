# Publishing jobs start late

| Field | Value |
|---|---|
| Alert | `ThyronPublishingQueueDelayHigh` (ALR-03) |
| Severity | SEV2 (major) |
| Routed to | Platform on-call (24/7): engineering lead, then CTO |
| Rule file | [`infra/monitoring/rules/publishing.yaml`](../../infra/monitoring/rules/publishing.yaml) |

All times are UTC. The alert's labels say where it fires: `deployment_id`
(the deployment's code in `global.deployments`), `region`, and, where the
signal belongs to one country, `national_environment` (ISO country code of
the national environment). Work only inside the affected deployment and
national environment; a shared-cloud deployment serves several countries.

## Symptom

Approved publishing jobs start more than 5 minutes after they fall due (p95), or the oldest due job has waited more than 5 minutes (specification 23 ALR-03; target NFR-PF-07 p95 60 s).

## Impact

Scheduled publications of customers in the named national environment go out late. For time-critical communications (emergencies, announcements) this is a major degradation.

## Severity

SEV2 (major). Page. Acknowledge within 15 minutes; respond within 1 hour (specification 23 §4 and §5.1). Declare an incident. Customer updates every 2 hours.

If customers are affected, the communications lead notifies them within 1 hour of declaring the incident (specification 23 §5.3), naming the national environments affected.

## Immediate actions

1. Acknowledge and declare a SEV2 incident.
2. Check that the publishing workers run: `kubectl -n thyron get pods -l app.kubernetes.io/name=worker`. Start or scale them if not.
3. Check whether a kill switch or a publishing suspension holds the jobs on purpose (query 2). Held jobs are not a fault; tell the incident commander who set it.
4. Check whether one platform's rate limit is the cause (ThyronConnectorErrorRateHigh, rate-limited outcomes). Rate-limited jobs wait by design.

## Diagnosis

Replace `$DEPLOYMENT`, `$ENV` and the other placeholders with the alert's labels.

Database queries below need just-in-time production access, approved and
logged (NFR-SE-09). They read operational columns and counts only; never
read or copy customer content while diagnosing.

1. Due jobs waiting, by status and platform:

```sql
SELECT j.status, p.code AS platform, count(*), min(COALESCE(j.next_attempt_at, j.scheduled_at, j.created_at)) AS oldest_due
  FROM publishing.jobs j JOIN accounts.social_accounts a ON a.id = j.account_id JOIN global.platforms p ON p.id = a.platform_id
 WHERE j.status IN ('queued', 'ambiguous', 'started') AND COALESCE(j.next_attempt_at, j.scheduled_at, j.created_at) <= now()
 GROUP BY 1, 2 ORDER BY oldest_due;
```

2. Suspensions that hold jobs:

```sql
SELECT count(*) FILTER (WHERE t.publishing_suspended) AS tenants_suspended FROM organisation.tenants t;
SELECT count(*) FROM accounts.social_accounts WHERE publishing_suspended;
```

Start delay and oldest age (PromQL):

```promql
slo:publishing:start_delay_p95_seconds{deployment_id="$DEPLOYMENT"}
thyron_queue_oldest_age_seconds{queue="publishing", deployment_id="$DEPLOYMENT"}
```

Worker logs:

```sh
kubectl -n thyron logs deployment/worker --since=30m | grep -i publishing | tail -50
```

## Escalation

Engineering lead after 30 minutes; integration team if one platform is the cause.

## Recovery

Restore the workers or the platform path; watch the backlog drain in order. Do not re-queue or edit jobs by hand: the database moves them only through its functions. If customers are affected, the communications lead notifies them within 1 hour of declaring the incident (specification 23 §5.3), naming the national environments affected.

## Post-incident

A post-incident review is required within 5 business days (specification 23 §5.4): timeline, root cause, contributing factors, actions with owners and due dates, blameless. For SEV1, a customer-facing summary within 10 business days.
