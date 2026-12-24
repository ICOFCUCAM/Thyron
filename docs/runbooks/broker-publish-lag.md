# Outbox events reach the message broker late

| Field | Value |
|---|---|
| Alert | `ThyronBrokerPublishLag` (THY-MON-65) |
| Severity | SEV3 |
| Routed to | Platform on-call (24/7): engineering lead |
| Rule file | [`infra/monitoring/rules/performance-scale.yaml`](../../infra/monitoring/rules/performance-scale.yaml) |

All times are UTC. The alert's labels say where it fires: `deployment_id`,
`region` and `broker` (`nats`). Work only inside the affected deployment.

## Symptom

The outbox relay publishes events to the message broker late: the 95th percentile of `thyron_broker_publish_lag_seconds` (from the event's commit to the broker's acknowledgement) is over 10 seconds for ten minutes (the objective, NFR-PF-10, is 2 seconds at the 95th percentile), or more than ten publications failed in ten minutes (`thyron_broker_publish_failures_total`: refused, no stream, no acknowledgement in `NATS_TIMEOUT_MS`). The broker is only used where an overlay switched it on (`EVENT_BROKER=nats` with `components/nats-jetstream`).

## Impact

No event is lost: an event the broker did not acknowledge stays in `events.outbox` and is retried with back-off; after `RELAY_MAX_ATTEMPTS` it is set aside as a dead letter (THY-MON-47). Consumers that read the broker see events late. In-process consumers (notifications, live streams) are delivered in the same round only after every subscriber of the event succeeded, so they are late too. Each event is stored once in the stream: the relay sends the event id as `Nats-Msg-Id`, and the stream drops a copy sent again within its duplicate window (`NATS_DUPLICATE_WINDOW_SECONDS`).

## Severity

SEV3. No page. Raise to SEV2 when the outbox itself is backing up for every consumer (THY-MON-07, `thyron_outbox_oldest_unpublished_age_seconds` over its limit).

## Immediate actions

1. Check the broker: `kubectl -n thyron-broker get pods`, and its health endpoint (`/healthz?js-enabled-only=true` on port 8222). Two of three nodes keep the stream working; one node alone does not.
2. Check the API's log for `nats` errors: `no responders` (the stream does not exist and `NATS_ENSURE_STREAM` is off), `authorization violation` (the token of `NATS_TOKEN` and the broker's `nats-auth` secret differ), a TLS error (the certificate of `nats-tls`), or timeouts.
3. If the broker cannot be fixed quickly, switch the relay back to in-process delivery (`EVENT_BROKER=none`) and restart the API: events then stop reaching the broker, and nothing else changes. Switch back when it is healthy; events published meanwhile are not sent to the broker again.

## Diagnosis

```promql
histogram_quantile(0.95, sum by (le) (rate(thyron_broker_publish_lag_seconds_bucket{deployment_id="$DEPLOYMENT"}[10m])))
histogram_quantile(0.95, sum by (le) (rate(thyron_broker_publish_seconds_bucket{deployment_id="$DEPLOYMENT"}[10m])))
sum(increase(thyron_broker_publish_failures_total{deployment_id="$DEPLOYMENT"}[10m]))
max(thyron_outbox_pending_events{deployment_id="$DEPLOYMENT"})
```

A long `thyron_broker_publish_seconds` means the broker is slow to acknowledge (disk, replication between nodes); a short one with a long lag means events waited in the outbox (the relay's own runbook, [outbox-relay-lag-high.md](outbox-relay-lag-high.md)).

## Escalation

Engineering lead. The broker is THYRON's component in the customer's cluster: a customer-operated site escalates to its own platform team for the nodes and volumes.

## Recovery

The alert clears when the 95th percentile is under 10 seconds and failures stop. Check that the outbox drained (`thyron_outbox_pending_events` back to its usual level) and replay dead letters from the staff console once the cause is fixed.

## Post-incident

Record the cause and how long events were late. If the broker ran short of disk or memory, size `components/nats-jetstream` for the deployment's volume (docs/spec/23-operations.md, "Performance and scale switches").
