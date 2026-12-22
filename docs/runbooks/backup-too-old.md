# Latest backup too old for the RPO

| Field | Value |
|---|---|
| Alert | `ThyronBackupTooOld` (THY-MON-10) |
| Severity | SEV2 (major) |
| Routed to | Platform on-call (24/7): engineering lead, then CTO |
| Rule file | [`infra/monitoring/rules/data-protection.yaml`](../../infra/monitoring/rules/data-protection.yaml) |

All times are UTC. The alert's labels say where it fires: `deployment_id`
(the deployment's code in `global.deployments`), `region`, and, where the
signal belongs to one country, `national_environment` (ISO country code of
the national environment). Work only inside the affected deployment and
national environment; a shared-cloud deployment serves several countries.

## Symptom

The newest archived WAL is older than half the deployment's RPO (30 minutes for the 1-hour shared-cloud RPO; the RPO comes from `thyron_rpo_target_seconds`), or the daily full backup is more than 26 hours old, or the hourly vault snapshot more than 2 hours old.

## Impact

If the primary were lost now, more data than allowed might be lost. Acting at half the RPO leaves time to fix archiving before the objective is breached.

## Severity

SEV2 (major). Page. Acknowledge within 15 minutes; respond within 1 hour (specification 23 §4 and §5.1). Declare an incident. Customer updates every 2 hours.

If customers are affected, the communications lead notifies them within 1 hour of declaring the incident (specification 23 §5.3), naming the national environments affected.

## Immediate actions

1. Acknowledge and declare a SEV2 incident.
2. Check the WAL archiver (`pg_stat_archiver`) and the archive destination; a growing `failed_count` means archiving is failing silently.
3. If archiving cannot be restored quickly, take a fresh base backup to a second location.

## Diagnosis

Replace `$DEPLOYMENT`, `$ENV` and the other placeholders with the alert's labels.

Database queries below need just-in-time production access, approved and
logged (NFR-SE-09). They read operational columns and counts only; never
read or copy customer content while diagnosing.

Age per backup kind (PromQL):

```promql
time() - thyron_backup_last_success_timestamp_seconds{deployment_id="$DEPLOYMENT"}
deployment:rpo_target:seconds{deployment_id="$DEPLOYMENT"}
```

Archiver:

```sql
SELECT * FROM pg_stat_archiver;
```

## Escalation

Engineering lead immediately if the age passes the full RPO.

## Recovery

The alert clears when a new backup of each kind succeeds. Record the maximum age reached.

## Post-incident

A post-incident review is required within 5 business days (specification 23 §5.4): timeline, root cause, contributing factors, actions with owners and due dates, blameless. For SEV1, a customer-facing summary within 10 business days.
