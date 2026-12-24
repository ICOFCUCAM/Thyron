# Failover test failing or overdue

| Field | Value |
|---|---|
| Alert | `ThyronFailoverTestFailing` (THY-MON-67) |
| Severity | SEV3 (minor) |
| Routed to | Platform on-call (24/7): engineering lead, then CTO |
| Rule file | [`infra/monitoring/rules/reliability.yaml`](../../infra/monitoring/rules/reliability.yaml) |

All times are UTC. The alert's labels say where it fires: `deployment_id`,
`region`, `environment` (staging, unless the owner explicitly allowed
production experiments) and `experiment` (`pod_loss`, `node_loss`,
`zone_loss`, `database_failover`).

## Symptom

`thyron_chaos_test_last_result{experiment="..."}` is 0: the last scheduled
experiment (`infra/tools/chaos.py`, `.github/workflows/chaos-staging.yml`)
did not keep the service within its steady state. Or no experiment has
passed for 8 days (35 days for the monthly database failover).

## Impact

Nothing is broken for customers now: experiments run in staging. But the
redundancy that the availability targets rely on (several replicas, spread
over nodes and zones, a database that fails over) has not been shown to
work, so the next real failure may cause an outage.

## Severity

SEV3 (minor). Ticket, no page. Respond within 4 hours (specification 23 §5.1).

## Immediate actions

1. Read the run's output in the workflow "chaos (staging)": the steady-state probe before, during and after, and why it failed (probe errors, pods not ready again within the recovery time, a node left cordoned).
2. Make sure staging is back to normal: every Deployment ready, no node cordoned (`kubectl get nodes`; chaos.py uncordons at the end, a cancelled run may not).
3. If the experiment never ran (overdue): check that the workflow is enabled and `THYRON_CHAOS_CONTEXT` set, and that the kubeconfig secret has not expired. A run refused by a guard rail (wrong context, steady state not holding before it started) is recorded as `aborted` and does not count as a pass.

## Diagnosis

```promql
thyron_chaos_test_last_result{deployment_id="<id>"}
```

```sql
SELECT check_name, result, finished_at, detail, measurements FROM operations.reliability_runs
 WHERE kind = 'chaos' ORDER BY finished_at DESC LIMIT 20;
```

Typical causes: a Deployment with one replica or without its
PodDisruptionBudget or topology spread; pods that take longer than the
recovery time to become ready; a database failover command
(`THYRON_CHAOS_DB_FAILOVER_COMMAND`) that no longer matches the provider.

## Escalation

Engineering lead. A failed zone-loss or database failover experiment is
reviewed with the CTO before the next production release.

## Recovery

Fix the cause (replicas, spread, probes, failover configuration) and run
the experiment again by hand ("Run workflow" with the experiment chosen).
The alert clears when it passes.

## Post-incident

Record the cause in the ticket, and in specification 23's resilience
findings when the fix changed the architecture.
