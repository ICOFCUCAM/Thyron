# Events moved to the dead-letter stream

| Field | Value |
|---|---|
| Alert | `ThyronDeadLetterMessages` (ALR-04) |
| Severity | SEV3 (minor) |
| Routed to | Platform on-call (24/7): engineering lead, then CTO |
| Rule file | [`infra/monitoring/rules/queues.yaml`](../../infra/monitoring/rules/queues.yaml) |

All times are UTC. The alert's labels say where it fires: `deployment_id`
(the deployment's code in `global.deployments`), `region`, and, where the
signal belongs to one country, `national_environment` (ISO country code of
the national environment). Work only inside the affected deployment and
national environment; a shared-cloud deployment serves several countries.

## Symptom

An event failed 5 deliveries to a consumer and was moved to the dead-letter stream (specification 23 ALR-04; NFR-RL-05).

## Impact

The consumer's side effect for that event has not happened (a notification, an analytics update, an audit copy). Other events continue.

## Severity

SEV3 (minor). Ticket, no page. Respond within 4 hours (specification 23 §5.1). Customer updates daily if customers are affected.

## Immediate actions

1. Identify the consumer and the event type; read the consumer's error for the event (logs).
2. Decide whether the event is malformed (fix the producer) or the consumer is wrong (fix the consumer).
3. Do not delete dead-letter messages; they are replayed after the fix. Consumers are idempotent (`events.processed_events`), so replay is safe.
4. Replay or discard from the staff console (Operations, Undelivered events) with a reason. A customer's event needs a live just-in-time `event_replay` grant for that customer, decided by a second super administrator; a platform event (no customer) does not.

## Diagnosis

Replace `$DEPLOYMENT`, `$ENV` and the other placeholders with the alert's labels.

Database queries below need just-in-time production access, approved and
logged (NFR-SE-09). They read operational columns and counts only; never
read or copy customer content while diagnosing.

Dead letters by consumer (PromQL):

```promql
increase(thyron_dead_letter_messages_total{deployment_id="$DEPLOYMENT"}[1h])
```

Open dead letters (migration 0038) and the event in the outbox:

```sql
SELECT id, event_id, event_type, aggregate_type, attempts, left(last_error, 200), dead_at FROM events.dead_letters WHERE status = 'open' ORDER BY dead_at;
SELECT id, event_type, event_version, occurred_at, attempts, last_error FROM events.outbox WHERE id = '$EVENT_ID';
```

## Escalation

The owning team of the consumer; engineering lead if events of a compliance type (`compliance.*`, `intelligence.evidence.*`) are affected, and security on-call for `compliance.audit_chain.broken`.

## Recovery

Fix, replay the dead-lettered events, confirm the side effects, close.

## Post-incident

No formal review is required. Record the cause and the fix in the ticket; if the alert fired more than twice in a month or was not actionable, raise it at the monthly on-call review (NFR-OB-05: at most 10% non-actionable pages).
