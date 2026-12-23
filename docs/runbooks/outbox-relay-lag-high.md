# Outbox relay behind

| Field | Value |
|---|---|
| Alert | `ThyronOutboxRelayLagHigh` (THY-MON-07) |
| Severity | SEV3 (minor) |
| Routed to | Platform on-call (24/7): engineering lead, then CTO |
| Rule file | [`infra/monitoring/rules/queues.yaml`](../../infra/monitoring/rules/queues.yaml) |

All times are UTC. The alert's labels say where it fires: `deployment_id`
(the deployment's code in `global.deployments`), `region`, and, where the
signal belongs to one country, `national_environment` (ISO country code of
the national environment). Work only inside the affected deployment and
national environment; a shared-cloud deployment serves several countries.

## Symptom

The oldest unpublished event in `events.outbox` is more than 60 seconds old for 10 minutes (NFR-PF-10: p99 10 s).

## Impact

Notifications, audit copies and other consumers are behind. No event is lost: events stay in the outbox until the relay publishes them.

## Severity

SEV3 (minor). Ticket, no page. Respond within 4 hours (specification 23 §5.1). Customer updates daily if customers are affected.

## Immediate actions

1. Check that the relay runs: the core API's log line `outbox_relay` at start says `on` (it needs `RELAY_DATABASE_URL`, a login in `thyron_relay`), and `thyron_outbox_pending_events` moves. If a message-broker adapter is configured, check it can reach the broker.
2. Check for an event that fails repeatedly (`attempts`, `last_error`): it holds back the later events of its own aggregate only (delivery is in order per aggregate), and after `RELAY_MAX_ATTEMPTS` it becomes a dead letter (`ThyronDeadLetterMessages`).
3. Check the outbox's size; a very large backlog needs the relay scaled or batched.

## Diagnosis

Replace `$DEPLOYMENT`, `$ENV` and the other placeholders with the alert's labels.

Database queries below need just-in-time production access, approved and
logged (NFR-SE-09). They read operational columns and counts only; never
read or copy customer content while diagnosing.

Backlog and oldest event:

```sql
SELECT count(*), min(occurred_at), max(attempts) FROM events.outbox WHERE published_at IS NULL;
SELECT id, event_type, attempts, left(last_error, 120) FROM events.outbox
 WHERE published_at IS NULL ORDER BY occurred_at LIMIT 10;
```

Lag (PromQL):

```promql
thyron_outbox_oldest_unpublished_age_seconds{deployment_id="$DEPLOYMENT"}
```

## Escalation

Engineering lead if the backlog keeps growing for an hour.

## Recovery

Restart or fix the relay; confirm the backlog drains and consumers catch up (dead letters may follow).

## Post-incident

No formal review is required. Record the cause and the fix in the ticket; if the alert fired more than twice in a month or was not actionable, raise it at the monthly on-call review (NFR-OB-05: at most 10% non-actionable pages).
