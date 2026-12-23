# Dead letters left unresolved for a day

| Field | Value |
|---|---|
| Alert | `ThyronDeadLettersUnresolved` (THY-MON-47) |
| Severity | SEV3 (minor) |
| Routed to | Platform on-call (24/7): engineering lead, then CTO |
| Rule file | [`infra/monitoring/rules/operations.yaml`](../../infra/monitoring/rules/operations.yaml) |

All times are UTC. The alert's labels say where it fires: `deployment_id`
(the deployment's code in `global.deployments`) and `region`. Work only
inside the affected deployment; a shared-cloud deployment serves several
countries.

## Symptom

At least one event set aside by the outbox relay (`events.dead_letters`, status `open`) has been neither replayed nor discarded for 24 hours (`thyron_dead_letters_open`).

## Impact

The side effects of those events have not happened: customers may lack notices (failed posts, review requests, SEV1/SEV2 incidents, expiring authorisations), and other consumers are behind for those aggregates. Later events of the same aggregate are delivered; the dead letter is not.

## Severity

SEV3 (minor). Ticket, no page. Respond within 4 hours (specification 23 §5.1). Raise to SEV2 if a dead letter is a `compliance.*` or `incident.*` event of a customer.

## Immediate actions

1. Open the staff console, Operations, Undelivered events, status Open.
2. For each: read the last error, decide replay (the consumer is fixed) or discard (the event is wrong and its effect is not wanted), and give the reason.
3. A customer's event needs a live `event_replay` grant for that customer: ask for it there; a second super administrator decides.

## Diagnosis

Database queries below need just-in-time production access, approved and
logged (NFR-SE-09). They read operational columns and counts only.

```sql
SELECT event_type, count(*), min(dead_at) FROM events.dead_letters WHERE status = 'open' GROUP BY event_type ORDER BY 3;
```

```promql
max by (deployment_id, region) (thyron_dead_letters_open)
```

## Escalation

The team owning the failing consumer; engineering lead for compliance or incident events.

## Recovery

Replay after the fix (consumers are idempotent, so a replay has one effect) or discard with a reason. The alert clears when no dead letter is open.

## Post-incident

Record the cause and the fix in the ticket. If the same consumer produced dead letters twice in a month, open a reliability issue for it.
