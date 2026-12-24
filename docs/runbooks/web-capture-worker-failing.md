# Forensic web-capture worker failing

| Field | Value |
|---|---|
| Alert | `ThyronWebCaptureWorkerFailing` (THY-MON-52) |
| Severity | SEV3 (minor) |
| Routed to | Platform on-call (24/7): engineering lead, then CTO |
| Rule file | [`infra/monitoring/rules/cases-evidence.yaml`](../../infra/monitoring/rules/cases-evidence.yaml) |

All times are UTC. The alert's labels say where it fires: `deployment_id`
(the deployment's code in `global.deployments`) and `region`. Work only
inside the affected deployment; a shared-cloud deployment serves several
countries.

## Symptom

Where forensic web capture is enabled, the capture worker (`node dist/capture-worker.js`, a process of its own, never the API) failed more than two captures in an hour, raised errors, has not completed a round for 15 minutes, or a capture has waited more than an hour (`thyron_web_capture_runs_total{outcome="failed"}`, `thyron_web_capture_worker_errors_total`, `thyron_web_capture_worker_last_run_timestamp_seconds`, `thyron_web_capture_oldest_queued_seconds`).

Capture is off by default. It runs only where the deployment sets `WEB_CAPTURE_ENABLED=true` and the country's approved evidence legal pack sets `forensic_web_capture` to `{"permitted": true}`; nothing here applies elsewhere.

## Impact

Pages investigators asked to preserve are not archived. A public page can change or disappear before it is captured, and the case loses the evidence. Nothing already captured is affected: WARC files are stored write-once and their hashes are in custody.

## Severity

SEV3 (minor). Ticket, no page. Respond within 4 hours (specification 23 §5.1). Tell the affected customers' case teams if captures they asked for are more than a day late.

## Immediate actions

1. Check that the worker runs and restarts cleanly (`kubectl -n thyron get pods -l app.kubernetes.io/name=capture-worker`, `kubectl describe pod`). Its configuration needs `WORKER_DATABASE_URL` and an egress allow-list (`COLLECTOR_EGRESS_ALLOWED_HOSTS`); without them it refuses to start.
2. Read the worker's logs for `web capture failed` and the reason codes (`network_error`, `timeout`, `storage_error`, `http_error`, `internal_error`).
3. `storage_error` means the evidence store refused the WARC: check the store's health (and THY-MON-53) before anything else.

Never widen the egress allow-list, allow private addresses or disable robots.txt checks to get captures through: refusals are the policy working.

## Diagnosis

Replace `$DEPLOYMENT` with the alert's label.

Database queries below need just-in-time production access, approved and
logged (NFR-SE-09). They read operational columns and counts only; never
read or copy customer content (URLs belong to cases: count them, do not
copy them) while diagnosing.

```sql
SELECT * FROM intelligence.web_capture_health();
SELECT status, reason_code, count(*) FROM intelligence.web_captures
 WHERE created_at > now() - interval '24 hours' GROUP BY 1, 2 ORDER BY 3 DESC;
```

```promql
sum by (outcome) (increase(thyron_web_capture_runs_total{deployment_id="$DEPLOYMENT"}[1h]))
time() - max(thyron_web_capture_worker_last_run_timestamp_seconds{deployment_id="$DEPLOYMENT"})
```

A capture claimed by a worker that died returns to the queue after its claim expires (`intelligence.claim_web_captures`) and is retried up to its attempt limit, then recorded as failed.

## Escalation

Engineering lead if the worker keeps crashing or the evidence store refuses writes. Security on-call if failures follow a change to the egress policy.

## Recovery

Fix the cause (store, network egress, worker resources). Queued captures resume on the next round; failed ones are final and the investigator requests them again if the page is still public. The alert clears when rounds complete and no failure is recorded for an hour.

## Post-incident

No formal review is required. Record the cause and the fix in the ticket; if the alert fired more than twice in a month or was not actionable, raise it at the monthly on-call review (NFR-OB-05: at most 10% non-actionable pages).
