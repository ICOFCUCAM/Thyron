# A publication was posted twice

| Field | Value |
|---|---|
| Alert | `ThyronPublishingDuplicatePublication` (THY-MON-02) |
| Severity | SEV2 (major) |
| Routed to | Platform on-call (24/7): engineering lead, then CTO |
| Rule file | [`infra/monitoring/rules/publishing.yaml`](../../infra/monitoring/rules/publishing.yaml) |

All times are UTC. The alert's labels say where it fires: `deployment_id`
(the deployment's code in `global.deployments`), `region`, and, where the
signal belongs to one country, `national_environment` (ISO country code of
the national environment). Work only inside the affected deployment and
national environment; a shared-cloud deployment serves several countries.

## Symptom

More than one external post exists for one publishing job or idempotency key (NFR-RL-02 requires none).

## Impact

A customer's approved statement appears twice on a public platform in the named national environment. Reputational harm for the customer; a breach of a release-gate guarantee. Compliance is informed by the alert.

## Severity

SEV2 (major). Page. Acknowledge within 15 minutes; respond within 1 hour (specification 23 §4 and §5.1). Declare an incident. Customer updates every 2 hours.

If customers are affected, the communications lead notifies them within 1 hour of declaring the incident (specification 23 §5.3), naming the national environments affected.

## Immediate actions

1. Acknowledge and declare a SEV2 incident.
2. Identify the job and tenant (first query). Tell the customer's administrator; offer to withdraw the duplicate where the platform supports it (the customer decides).
3. Stop the cause from repeating: if a worker or connector change caused it, suspend publishing on the affected platform's accounts (specification 23 §6 step 2) until fixed.
4. Preserve the attempts and receipts of the job (they are append-only; export them to the incident record).

## Diagnosis

Replace `$DEPLOYMENT`, `$ENV` and the other placeholders with the alert's labels.

Database queries below need just-in-time production access, approved and
logged (NFR-SE-09). They read operational columns and counts only; never
read or copy customer content while diagnosing.

Jobs with more than one platform result:

```sql
SELECT j.id, j.tenant_id, count(at.*) AS attempts, array_agg(at.outcome ORDER BY at.attempt_no) AS outcomes
  FROM publishing.jobs j JOIN publishing.attempts at ON at.job_id = j.id
 WHERE j.updated_at > now() - interval '1 day'
 GROUP BY 1, 2 HAVING count(*) FILTER (WHERE at.outcome = 'succeeded') > 1;
```

Duplicates by platform (PromQL):

```promql
increase(thyron_publishing_duplicate_publications_total{deployment_id="$DEPLOYMENT"}[1d])
```

## Escalation

Engineering lead and compliance officer at once; security lead if the second post did not come from THYRON's worker (possible account compromise: follow specification 23 §6).

## Recovery

Fix the idempotency defect, add a test that reproduces it, lift any suspension with the customer's agreement. If customers are affected, the communications lead notifies them within 1 hour of declaring the incident (specification 23 §5.3), naming the national environments affected.

## Post-incident

A post-incident review is required within 5 business days (specification 23 §5.4): timeline, root cause, contributing factors, actions with owners and due dates, blameless. For SEV1, a customer-facing summary within 10 business days.
