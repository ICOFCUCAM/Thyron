# Deployment not reporting health

| Field | Value |
|---|---|
| Alert | `ThyronDeploymentHeartbeatStale` (THY-MON-14) |
| Severity | SEV2 (major) |
| Routed to | Platform on-call (24/7): engineering lead, then CTO |
| Rule file | [`infra/monitoring/rules/platform.yaml`](../../infra/monitoring/rules/platform.yaml) |

All times are UTC. The alert's labels say where it fires: `deployment_id`
(the deployment's code in `global.deployments`), `region`, and, where the
signal belongs to one country, `national_environment` (ISO country code of
the national environment). Work only inside the affected deployment and
national environment; a shared-cloud deployment serves several countries.

## Symptom

The global control plane has received no heartbeat from an active deployment for over 5 minutes; `global.deployment_health` shows it as `stale` (migration 0013).

## Impact

THYRON cannot see the deployment's health. The deployment may be down, cut off from the control plane, or only its reporter has stopped.

## Severity

SEV2 (major). Page. Acknowledge within 15 minutes; respond within 1 hour (specification 23 §4 and §5.1). Declare an incident. Customer updates every 2 hours.

If customers are affected, the communications lead notifies them within 1 hour of declaring the incident (specification 23 §5.3), naming the national environments affected.

## Immediate actions

1. Acknowledge. Check the deployment's own signals (its API probes, its Prometheus) to tell an outage from a reporting failure.
2. For a vendor-operated deployment, check the reporter and its network path to the control plane.
3. For a private or hybrid deployment, contact the customer's operations team; THYRON has no access unless invited.

## Diagnosis

Replace `$DEPLOYMENT`, `$ENV` and the other placeholders with the alert's labels.

Database queries below need just-in-time production access, approved and
logged (NFR-SE-09). They read operational columns and counts only; never
read or copy customer content while diagnosing.

Health view (as platform administration):

```sql
SELECT code, region, deployment_status, health, reported_at, reported_version, version_drift FROM global.deployment_health
 WHERE code = '$DEPLOYMENT';
```

Heartbeat age (PromQL):

```promql
time() - thyron_deployment_heartbeat_timestamp_seconds{deployment_id="$DEPLOYMENT"}
```

## Escalation

Engineering lead if the deployment itself is down (follow the availability runbooks).

## Recovery

Heartbeats resume and the alert clears. If the deployment was down, follow that incident to its end.

## Post-incident

A post-incident review is required within 5 business days (specification 23 §5.4): timeline, root cause, contributing factors, actions with owners and due dates, blameless. For SEV1, a customer-facing summary within 10 business days.
