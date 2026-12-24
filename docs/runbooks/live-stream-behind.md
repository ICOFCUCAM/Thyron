# Live intelligence updates falling behind

| Field | Value |
|---|---|
| Alert | `ThyronLiveStreamBehind` (THY-MON-50) |
| Severity | Notice |
| Routed to | Platform on-call (24/7): engineering lead |
| Rule file | [`infra/monitoring/rules/intelligence-live.yaml`](../../infra/monitoring/rules/intelligence-live.yaml) |

All times are UTC. The alert's labels say where it fires: `deployment_id`
(the deployment's code in `global.deployments`) and `region`. Work only
inside the affected deployment.

## Symptom

The portal's live updates (the alerts list, the dashboard tiles, an open incident's timeline) arrive late. Either the 95th percentile of `thyron_live_stream_delivery_lag_seconds` (from a change to its record for the streams) is over 30 seconds, or the outbox holds an undelivered event older than two minutes while live streams are open (`thyron_outbox_oldest_unpublished_age_seconds`, `thyron_live_streams_open`).

How it works (migration 0042): a trigger writes an `intelligence.live.changed` event to `events.outbox` in the same transaction as the change. The outbox relay delivers it to the live subscriber of one replica, which records it in `intelligence.live_changes` and notifies `thyron_live`. Every replica's open streams read `live_changes` under the reader's tenant, workspace and rights, woken by that notification or by their poll (`LIVE_POLL_MS`).

## Impact

No data is wrong or lost: every screen shows the right records when it is read again, and a stream that reconnects resumes from its last event. Only the live refresh is late. The relay's own alerts (THY-MON-46, THY-MON-47) cover notifications and other consumers.

## Severity

Notice. No page. Look within a business day; raise to SEV3 if the outbox itself is backing up (see the relay's alerts) or a customer depends on the live view for an active incident.

## Immediate actions

1. Check whether the outbox relay is behind for every event (`thyron_outbox_pending_events`, `thyron_event_delivery_lag_seconds`). If so, follow the relay's runbooks: the live stream is a symptom.
2. If only live changes are late, check the API replicas' logs for the live subscriber failing (`record_live_change`) and the database for lock waits on `intelligence.live_changes`.
3. A transaction pooler that drops `LISTEN` only slows streams to their poll; it does not raise this alert on its own.

## Diagnosis

Database queries below need just-in-time production access, approved and
logged (NFR-SE-09). They read operational columns and counts only.

```sql
SELECT count(*), min(occurred_at) FROM events.outbox WHERE event_type = 'intelligence.live.changed' AND published_at IS NULL;
SELECT max(seq), max(created_at) FROM intelligence.live_changes;
```

```promql
histogram_quantile(0.95, sum by (le) (rate(thyron_live_stream_delivery_lag_seconds_bucket{deployment_id="$DEPLOYMENT"}[10m])))
sum(thyron_live_streams_open{deployment_id="$DEPLOYMENT"})
```

## Escalation

Engineering lead. If the outbox is backing up for every consumer, the relay's escalation applies.

## Recovery

The alert clears when changes reach the streams within 30 seconds again. Streams that reconnect resume from their last event; a screen that missed changes reads its records again on the next change or when it is opened.

## Post-incident

Record the cause and how long live updates were late. If the database's notifications were the cause, consider a shorter `LIVE_POLL_MS` for that deployment.
