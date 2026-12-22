# Database replication lag

| Field | Value |
|---|---|
| Alert | `ThyronDatabaseReplicationLagHigh` (ALR-12) |
| Severity | SEV2 (major) |
| Routed to | Platform on-call (24/7): engineering lead, then CTO |
| Rule file | [`infra/monitoring/rules/data-protection.yaml`](../../infra/monitoring/rules/data-protection.yaml) |

All times are UTC. The alert's labels say where it fires: `deployment_id`
(the deployment's code in `global.deployments`), `region`, and, where the
signal belongs to one country, `national_environment` (ISO country code of
the national environment). Work only inside the affected deployment and
national environment; a shared-cloud deployment serves several countries.

## Symptom

The standby database is more than 30 seconds behind the primary for 5 minutes (specification 23 ALR-12).

## Impact

A failover now would lose the transactions not yet replicated; NFR-RL-03 (automatic failover, no committed transaction lost in synchronous mode) is at risk.

## Severity

SEV2 (major). Page. Acknowledge within 15 minutes; respond within 1 hour (specification 23 §4 and §5.1). Declare an incident. Customer updates every 2 hours.

If customers are affected, the communications lead notifies them within 1 hour of declaring the incident (specification 23 §5.3), naming the national environments affected.

## Immediate actions

1. Acknowledge and declare a SEV2 incident.
2. Check the primary's write load and long transactions, the standby's replay, network between zones, and the standby's disk.
3. Avoid planned failovers and heavy maintenance until the lag is back under 30 seconds.

## Diagnosis

Replace `$DEPLOYMENT`, `$ENV` and the other placeholders with the alert's labels.

Database queries below need just-in-time production access, approved and
logged (NFR-SE-09). They read operational columns and counts only; never
read or copy customer content while diagnosing.

On the primary:

```sql
SELECT application_name, state, sync_state, write_lag, flush_lag, replay_lag FROM pg_stat_replication;
```

On the standby:

```sql
SELECT now() - pg_last_xact_replay_timestamp() AS replay_delay;
```

## Escalation

Engineering lead; the managed database provider's support if the standby is theirs.

## Recovery

When the lag returns under 30 seconds, close. If the standby cannot catch up, rebuild it from a fresh base backup.

## Post-incident

A post-incident review is required within 5 business days (specification 23 §5.4): timeline, root cause, contributing factors, actions with owners and due dates, blameless. For SEV1, a customer-facing summary within 10 business days.
