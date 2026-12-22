# Backup failed

| Field | Value |
|---|---|
| Alert | `ThyronBackupFailed` (ALR-13) |
| Severity | SEV2 (major) |
| Routed to | Platform on-call (24/7): engineering lead, then CTO |
| Rule file | [`infra/monitoring/rules/data-protection.yaml`](../../infra/monitoring/rules/data-protection.yaml) |

All times are UTC. The alert's labels say where it fires: `deployment_id`
(the deployment's code in `global.deployments`), `region`, and, where the
signal belongs to one country, `national_environment` (ISO country code of
the national environment). Work only inside the affected deployment and
national environment; a shared-cloud deployment serves several countries.

## Symptom

A backup run (WAL archiving, the daily full backup or the hourly vault snapshot) failed (specification 23 ALR-13).

## Impact

Until a run succeeds, the latest recovery point grows older; past the RPO (1 h shared cloud, NFR-DR-01) a disaster would lose more data than contracted.

## Severity

SEV2 (major). Page. Acknowledge within 15 minutes; respond within 1 hour (specification 23 §4 and §5.1). Declare an incident. Customer updates every 2 hours.

If customers are affected, the communications lead notifies them within 1 hour of declaring the incident (specification 23 §5.3), naming the national environments affected.

## Immediate actions

1. Acknowledge and declare a SEV2 incident.
2. Read the failed run's error (provider console or backup job logs): permissions, key access (KMS), storage quota, network to the backup region.
3. Start a new run by hand once the cause is fixed; watch ThyronBackupTooOld.

## Diagnosis

Replace `$DEPLOYMENT`, `$ENV` and the other placeholders with the alert's labels.

Database queries below need just-in-time production access, approved and
logged (NFR-SE-09). They read operational columns and counts only; never
read or copy customer content while diagnosing.

Runs and last successes (PromQL):

```promql
increase(thyron_backup_runs_total{deployment_id="$DEPLOYMENT"}[6h])
time() - thyron_backup_last_success_timestamp_seconds{deployment_id="$DEPLOYMENT"}
```

WAL archiver on the primary:

```sql
SELECT archived_count, last_archived_wal, last_archived_time, failed_count, last_failed_wal, last_failed_time FROM pg_stat_archiver;
```

## Escalation

Engineering lead if no run succeeds within 1 hour.

## Recovery

A successful run clears the alert. Record the gap (from the last success to the new one) in the incident; if it exceeded the RPO, tell the affected customers' account managers.

## Post-incident

A post-incident review is required within 5 business days (specification 23 §5.4): timeline, root cause, contributing factors, actions with owners and due dates, blameless. For SEV1, a customer-facing summary within 10 business days.
