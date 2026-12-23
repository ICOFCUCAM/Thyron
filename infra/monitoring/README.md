# THYRON production monitoring

Prometheus alert and recording rules, SLO definitions and Alertmanager
routing for every THYRON deployment (specification 23 §3; NFR-OB-03). The
runbook for each alert is in [`docs/runbooks`](../../docs/runbooks/README.md).

```
infra/monitoring/
  rules/            Prometheus rule files (api, publishing, queues, integrity,
                    data-protection, platform, commercial, supply-chain,
                    regions, infrastructure)
  slos/slos.yaml    SLO definitions: NFRs, objectives, windows, labels, the
                    recording rules and alerts that implement each
  alertmanager/     routing by team and severity; receivers read secrets from files
  METRICS.md        every metric the rules read, with type, labels and whether it exists
  check_monitoring.py, yaml_subset.py, test_check_monitoring.py
```

## One rule set for many countries

THYRON runs in many countries. Each deployment's collector adds
`deployment_id`, `region` and `deployment_mode` to every series; the
application adds `national_environment` (the ISO code of the national
environment's country) to series about work done for one country. Every rule
aggregates by those labels, so the same rules, evaluated centrally on the
global control plane (federated or remote-written from each deployment) or
locally in a customer-operated deployment, give alerts per deployment and per
country. Objectives that differ by contract (availability 99.9%, 99.95% or
99.99%; RPO 1 h or 15 min) come from per-deployment series
(`thyron_slo_objective`, `thyron_rpo_target_seconds`), not from separate
rule files. Residency alerts compare where data and AI processing are
observed with the locations registered for the deployment and national
environment (`commercial.deployment_registrations`).

Private, hybrid Plane B and sovereign deployments evaluate the same rules
with their own Prometheus and Alertmanager; THYRON sees only their heartbeats
unless the customer contracts otherwise. Times are UTC throughout.

## Status

**No THYRON component emits metrics yet** (only traces and logs; see
[METRICS.md](METRICS.md)). The rules are the contract for the metrics to be
built; until a metric is emitted, its alerts are silent. The release gate
"Production monitoring operational" (G-10) needs, per launch jurisdiction,
a signed record that the rules are loaded, routed and paged, which cannot be
truthfully signed before the metrics exist.

Also assumed and not installed: Prometheus (or a compatible engine),
Alertmanager, the blackbox exporter with probes from three locations,
kube-state-metrics, postgres_exporter, cert-manager, a SQL exporter for the
database gauges, and the commercial exporter (which must run as THYRON
commercial administration).

## Checks

```sh
python3 -I infra/monitoring/check_monitoring.py        # rules M1 to M9 in its header
python3 -I infra/monitoring/test_check_monitoring.py
```

promtool and amtool are not available here, so `check_monitoring.py` checks
structure without them: the YAML (a strict subset read with the standard
library, and compared with PyYAML in the tests when it is installed), rule and
label conventions, that every metric is catalogued, that aggregations keep
the per-deployment and per-country labels, that every alert has a runbook
with the required sections, that ALR-01 to ALR-15 are covered, and that the
Alertmanager routes every team and holds no secret. It does not parse PromQL
fully. The release-gates workflow additionally runs `promtool check rules`
and `amtool check-config` from the official images where it can pull them.

## Alert identifiers

Alerts that implement an alert of specification 23 §3.2 carry its id
(`alert_id: ALR-01` to `ALR-15`). Alerts added here, for conditions the
specification names elsewhere (publishing duplicates, worker leases, outbox
lag, custody integrity, backups, residency, licences, exports), carry
`THY-MON-01` onwards; specification 23 should list them.
