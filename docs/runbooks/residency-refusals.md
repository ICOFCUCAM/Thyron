# Customer requests refused for the wrong region

| Field | Value |
|---|---|
| Alert | `ThyronResidencyRefusals` (THY-MON-24) |
| Severity | SEV3 (minor) |
| Routed to | Platform on-call (24/7): engineering lead, then CTO |
| Rule file | [`infra/monitoring/rules/regions.yaml`](../../infra/monitoring/rules/regions.yaml) |

All times are UTC. The alert's labels say where it fires: `deployment_id`
(the deployment's code in `global.deployments`), `region`, and, where the
signal belongs to one country, `national_environment` (ISO country code of
the national environment). Work only inside the affected deployment and
national environment; a shared-cloud deployment serves several countries.

## Symptom

A plane answered customer requests with 421 in the last 15 minutes (`thyron_residency_refusals_total`), by reason:

- `other_region`, `other_deployment`: the tenant is homed on another data plane; the 421 carries the home region in `Thyron-Home-Region`;
- `unplaced`: the tenant's national environment has no data region, so no data plane serves it;
- `control_plane`: a customer request reached the global control plane.

## Impact

Residency held: nothing was served from the wrong region. The customers concerned cannot work until their requests reach their own region.

## Severity

SEV3 (minor). Ticket, no page. Respond within 4 hours (specification 23 §5.1); raise to SEV2 if a whole country's users are refused.

## Immediate actions

1. From the reason, find the routing fault: the web application's `THYRON_API_BASE_URL` (web-config) for that country, the edge or DNS, or a client calling the wrong address.
2. For `unplaced`: the national environment needs its data region and deployment (a national configuration change, reviewed as usual).
3. Never "fix" it by widening a data plane's region.

## Diagnosis

Replace `$DEPLOYMENT` and the other placeholders with the alert's labels.

```promql
sum by (reason) (increase(thyron_residency_refusals_total{deployment_id="$DEPLOYMENT"}[1h]))
```

The API logs each refusal with the request id, the tenant id and the home region (`tenant refused: homed elsewhere`), never content:

```sh
kubectl -n thyron logs deploy/core-api --since=1h | grep 'tenant refused'
```

## Escalation

Engineering lead if the routing cannot be corrected within a business day.

## Recovery

Correct the routing or the national environment's placement. The alert clears 15 minutes after the last refusal.

## Post-incident

No formal review is required. Record the cause and the fix in the ticket; if the alert fired more than twice in a month or was not actionable, raise it at the monthly on-call review (NFR-OB-05: at most 10% non-actionable pages).
