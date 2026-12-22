# API unreachable from the synthetic probes

| Field | Value |
|---|---|
| Alert | `ThyronApiProbeFailing` (ALR-01) |
| Severity | SEV1 (critical) |
| Routed to | Platform on-call (24/7): engineering lead, then CTO |
| Rule file | [`infra/monitoring/rules/api.yaml`](../../infra/monitoring/rules/api.yaml) |

All times are UTC. The alert's labels say where it fires: `deployment_id`
(the deployment's code in `global.deployments`), `region`, and, where the
signal belongs to one country, `national_environment` (ISO country code of
the national environment). Work only inside the affected deployment and
national environment; a shared-cloud deployment serves several countries.

## Symptom

The external synthetic probes of `/health/ready` (every 60 seconds from 3 locations, NFR-AV-01) fail from at least two locations for the deployment.

## Impact

Customers in every national environment served by the deployment probably cannot reach THYRON. The API's own metrics may look normal because no requests arrive.

## Severity

SEV1 (critical). Page. Acknowledge within 5 minutes; respond within 15 minutes (specification 23 §4 and §5.1). Declare an incident with an incident commander. Customer updates every 30 minutes.

If customers are affected, the communications lead notifies them within 1 hour of declaring the incident (specification 23 §5.3), naming the national environments affected.

## Immediate actions

1. Acknowledge within 5 minutes and declare a SEV1 incident.
2. Check from your own network: `curl -sS -o /dev/null -w '%{http_code}\n' https://<api host>/health/ready`. Distinguish DNS, TLS, load balancer, WAF and application.
3. If the readiness endpoint answers 503, the database is unreachable from the API: go to the database checks.
4. If a change to DNS, certificates, the WAF or the ingress went out recently, revert it.

## Diagnosis

Replace `$DEPLOYMENT`, `$ENV` and the other placeholders with the alert's labels.

Which probe locations fail (PromQL):

```promql
avg_over_time(probe_success{job="thyron-api-probe", deployment_id="$DEPLOYMENT"}[5m])
```

Probe phase timings, to see DNS, connect or TLS failures (PromQL):

```promql
probe_http_duration_seconds{job="thyron-api-probe", deployment_id="$DEPLOYMENT"}
```

Ingress and API pods:

```sh
kubectl -n thyron get pods,svc,ingress
kubectl -n thyron logs deployment/core-api --since=15m | tail -50
```

## Escalation

Engineering lead immediately; the cloud provider's support if the load balancer or DNS of the provider fails. For a private or hybrid deployment the customer's operations team owns the network: call them.

## Recovery

Restore the path, confirm the probes succeed from all three locations for 10 minutes, then check that queued publishing jobs drain (ThyronPublishingQueueDelayHigh clears).

## Post-incident

A post-incident review is required within 5 business days (specification 23 §5.4): timeline, root cause, contributing factors, actions with owners and due dates, blameless. For SEV1, a customer-facing summary within 10 business days.
