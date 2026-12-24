# Restore check failed or overdue

| Field | Value |
|---|---|
| Alert | `ThyronRestoreCheckFailed` (THY-MON-11) |
| Severity | SEV2 (major) |
| Routed to | Platform on-call (24/7): engineering lead, then CTO |
| Rule file | [`infra/monitoring/rules/data-protection.yaml`](../../infra/monitoring/rules/data-protection.yaml) |

All times are UTC. The alert's labels say where it fires: `deployment_id`
(the deployment's code in `global.deployments`), `region`, and, where the
signal belongs to one country, `national_environment` (ISO country code of
the national environment). Work only inside the affected deployment and
national environment; a shared-cloud deployment serves several countries.

## Symptom

The last restore verification failed, or no sample restore has passed for 35 days (monthly sample restore, specification 23 §7; NFR-RL-07; S-009).

Since M22 a scheduled restore test (`check="scheduled_restore"`) restores the
newest backup into a scratch database every night (CronJob `restore-test`,
`infra/k8s/components/restore-test`, running `infra/migrate/restore-test.sh`)
and the alert also fires when none has passed for 2 days. Its runs, with
duration, backup age and size, are in the staff console (Reliability) and in
`operations.reliability_runs` (`kind = 'restore_test'`). The CronJob ships
suspended: an operator unsuspends it once the backups volume and the
`thyron/restore-test` secret exist in the deployment. Each run restores into a
new scratch database `thyron_restore_scheduled_<time>` and drops it
afterwards, passed or failed; to look at a failed restore, run the script by
hand in the migrate image with `verify-restore.sh --keep` and drop the
database when done.

## Impact

Backups that cannot be shown to restore are not a recovery point. The disaster-recovery release gate (G-08) cannot be signed for the next release.

## Severity

SEV2 (major). Page. Acknowledge within 15 minutes; respond within 1 hour (specification 23 §4 and §5.1). Declare an incident. Customer updates every 2 hours.

If customers are affected, the communications lead notifies them within 1 hour of declaring the incident (specification 23 §5.3), naming the national environments affected.

## Immediate actions

1. Acknowledge and open a SEV2 incident.
2. Read the verification output: `verify-restore.sh` names each finding (row counts, audit chain, custody chain, row-level security, policies, grants, migration level).
3. Re-run the sample restore into an isolated environment (`thyron_restore_*` scratch database) after fixing the cause.

## Diagnosis

Replace `$DEPLOYMENT`, `$ENV` and the other placeholders with the alert's labels.

Results (PromQL):

```promql
thyron_restore_check_last_result{deployment_id="$DEPLOYMENT"}
time() - thyron_restore_check_last_success_timestamp_seconds{deployment_id="$DEPLOYMENT"}
```

Run the verification against a restored copy:

```sh
database/scripts/verify-restore.sh --target thyron_restore_check_<date> <source database>
```

## Escalation

Engineering lead; security lead if the finding is an audit or custody chain mismatch (possible tampering in the backup).

## Recovery

A passing check clears the alert. Attach the passing output to the month's restore log.

## Post-incident

A post-incident review is required within 5 business days (specification 23 §5.4): timeline, root cause, contributing factors, actions with owners and due dates, blameless. For SEV1, a customer-facing summary within 10 business days.
