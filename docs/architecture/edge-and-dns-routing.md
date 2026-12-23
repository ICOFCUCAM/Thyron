# Edge and DNS routing (M16)

| Field | Value |
|---|---|
| Status | Built as a provider-neutral contract with an AWS reference implementation; not yet applied anywhere |
| Specification | [10 §4.1](../spec/10-deployment-infrastructure.md#41-regions-data-residency-and-the-multi-region-control-plane-m15), [23 §3.2](../spec/23-operations.md#32-key-alerts), [ADR-0040](../spec/adr/0040-global-scale-and-partner-ecosystem.md) decision 1 |
| Code | `infra/terraform/modules/edge-contract` (contract), `infra/terraform/modules/aws/edge-dns` (reference), `infra/terraform/deployments/edge` (stack and example), rules K20 and T10 |
| Open decisions | The cloud and DNS provider, the control-plane regions, the host names and zones, the first launch country (all owner decisions) |

The AWS module is a **reference implementation, not a decision**: it shows
that the contract can be built with one provider's DNS service, and it is the
provider the repository's Terraform already uses. Another provider needs a
module with the same inputs (the contract's outputs) and the same behaviour.

## 1. What the edge must do

THYRON has two kinds of plane (ADR-0040):

- **The global control plane** (staff console, global registries) runs active
  in every region of `CONTROL_PLANE_REGIONS`. Staff may be served by any of
  them.
- **Data planes**, one per country's home region (and per customer
  deployment), each serving only the tenants whose national environment has
  that region as its data region. A tenant's data is never served from
  another region, even when its home region is down.

The edge follows from that:

| Traffic | Goes to | When an origin is unhealthy |
|---|---|---|
| Staff (console and staff API) | Any healthy control-plane region, nearest first | Left out of the answers; staff reach the other regions |
| Customers (web application and API) | Their home region's data plane, and only it | Nothing changes in routing; the customers of that region wait for it to be restored (THY-MON-29) |
| A customer request that reaches the wrong data plane | Answered there: 421 `residency.wrong_region`, header `Thyron-Home-Region: <region>`, before any tenant data is read | — |

## 2. The routing file

One file describes the routing: `routing.yaml` next to the root that applies
the edge (example: `infra/terraform/deployments/edge/example/routing.yaml`).
Terraform reads it (`yamldecode`), passes it through the contract, and the
provider module builds it; policy rule K20 checks the same file against the
Kubernetes overlays.

```yaml
control_plane_regions: [region-a, region-b]   # = CONTROL_PLANE_REGIONS
staff:
  hostnames: [console.internal.thyron.example.invalid]
  origins:                                      # one per control-plane region
    region-a: { host: <region-a ingress>, health_check_host: <region-a API host> }
    region-b: { host: <region-b ingress>, health_check_host: <region-b API host> }
data_planes:                                    # keyed by THYRON_DEPLOYMENT_CODE
  <deployment code>:
    region: <its THYRON_REGION>
    hostnames: [<web host>, <API host>]
    origin: { host: <its ingress>, health_check_host: <its API host> }
health_check: { path: /health/ready, port: 443, interval_seconds: 30, failure_threshold: 3 }
misdirected_requests: pass_through
```

## 3. Rules (contract, K20, T10)

The contract (`modules/edge-contract`) refuses at plan time, and K20 refuses
in CI:

1. **Staff origins are exactly the control-plane regions.** One origin per
   region of `control_plane_regions`, which must equal every control-plane
   overlay's `CONTROL_PLANE_REGIONS`.
2. **Health checks use `/health/ready` over HTTPS on 443.** Readiness, not
   liveness: the API answers 200 only when it can reach its database, so a
   region whose database is gone leaves the staff rotation.
3. **A data plane has exactly one origin and no failover.** No `failover`,
   `secondary` or second origin, and no routing policy on its records; its
   deployment code and region must be those of a data-plane overlay.
4. **Host names are disjoint.** A staff host name never serves customers, and
   a customer host name routes to one data plane only.
5. **A 421 is passed back unchanged** (`misdirected_requests: pass_through`).
   The edge never retries a misdirected request on another origin: RFC 9110
   lets a client retry a 421 elsewhere, and an edge that did so would serve a
   tenant from the wrong region. ADR-0040 rejected forwarding a misdirected
   request to the right region; the refusal names only the home region.
6. Every control-plane overlay's `WEB_ALLOWED_ORIGINS` lists the staff host
   names, so the console served under the edge's name can call its API.

T10 checks the provider module: HTTPS health checks of the contract's path;
staff records that carry a health check and one answer per region; customer
records with no routing policy, health-check failover or second answer.

## 4. Health checks

Each origin has one check: HTTPS `GET /health/ready` on its
`health_check_host`, every 30 s (10 s allowed), unhealthy after 3 failures.

- **Control plane:** the check gates the region's staff records. On AWS:
  Route 53 health checks attached to latency-based records (or weighted,
  `staff_routing = "weighted"`, when the region codes are not provider region
  names). The staff console is served from the same region as the API it
  calls, so one check covers both.
- **Data plane:** the check feeds monitoring only (THY-MON-29). It is not
  attached to the customer records, so DNS never answers with another
  region.
- Monitoring mirrors the edge's checks with the blackbox exporter, job
  `thyron-edge-origins` ([METRICS.md](../../infra/monitoring/METRICS.md)).

Staff answers have a short TTL (60 s by default) so a failed region leaves
quickly; customer answers 300 s.

## 5. A customer at the wrong data plane

Customers normally use their own region's host names (the web application's
runtime configuration names its own data plane's API). When a request for a
tenant reaches another data plane (a stale bookmark, a shared host name, a
tenant moved between national environments), that plane answers 421 with
`Thyron-Home-Region`, and the edge returns it unchanged. The client then
uses the home region's host names. Counted by THY-MON-24.

**Not built:** the web applications do not yet switch host on a 421; it
reaches them as any other API error. A map from region to host names in the runtime configuration
(`/config.json`) would let `@thyron/web-core` do it without the edge or the API
revealing anything beyond the region code.

## 6. What happens on a control-plane failover

1. A region is lost: its health check fails within about 90 s (3 × 30 s);
   the edge stops answering with it; staff are served by the other regions
   (THY-MON-22, THY-MON-29).
2. If the lost region held the database writer, staff writes fail
   (THY-MON-30) until an operator promotes a replica with
   `infra/tools/control_plane_failover.py` (runbook
   [control-plane-region-down](../runbooks/control-plane-region-down.md)).
   Promotion is deliberate, not automatic: the tool refuses while the writer is
   still available, so a network partition cannot create two writers by itself.
3. When the region returns, its database is rebuilt as a replica, its API
   passes `/health/ready`, and the edge returns it to the rotation.

## 7. Not covered here

- Web application firewall, rate limiting and DDoS protection at the edge (an
  edge or CDN product decision); TLS certificates for the host names.
- A private (internal-only) staff edge: health checks of private addresses
  need the provider's private health-check mechanism (on AWS, CloudWatch
  alarm-based checks) instead of public HTTPS checks.
- Customer host names per country and the DNS zones themselves.
