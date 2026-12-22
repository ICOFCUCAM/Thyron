# Hybrid link CRL expiring

| Field | Value |
|---|---|
| Alert | `ThyronHybridLinkCrlExpiring` (THY-MON-19) |
| Severity | SEV2 (major) |
| Routed to | Platform on-call (24/7): engineering lead, then CTO |
| Rule file | [`infra/monitoring/rules/platform.yaml`](../../infra/monitoring/rules/platform.yaml) |

All times are UTC. The alert's labels say where it fires: `deployment_id`
(the deployment's code in `global.deployments`), `region`, and, where the
signal belongs to one country, `national_environment` (ISO country code of
the national environment). Work only inside the affected deployment and
national environment; a shared-cloud deployment serves several countries.

Here `deployment_id` is the Plane A deployment that runs the gateway.

## Symptom

The certificate revocation list that the hybrid link gateway applies reaches its `nextUpdate` within 7 days. CRLs are signed for 30 days at the CA ceremony and replaced well before.

## Impact

None yet. After `nextUpdate` the TLS handshake refuses every Plane B agent of every hybrid customer, and the gateway reports not ready: no heartbeats, cancellation lists or updates cross the link until a new CRL is published.

## Severity

SEV2 (major). Page. Acknowledge within 15 minutes; respond within 1 hour (specification 23 §4 and §5.1). Declare an incident if under 2 days.

## Immediate actions

1. Acknowledge. Check whether a new CRL was signed but not published: compare the CRL number in the CA register with the one in the gateway's secret (`thyron/link-ca`, property `crl.pem`).
2. If none was signed, convene the CA ceremony (two officers, `services/hybrid-link/README.md`, CA ceremony) and run `hybrid-link ca crl` and `hybrid-link ca allow-list`.

## Diagnosis

Replace `$DEPLOYMENT` with the alert's label.

Days left (PromQL):

```promql
(thyron_link_crl_next_update_timestamp_seconds{deployment_id="$DEPLOYMENT"} - time()) / 86400
```

Refused reloads (a new CRL that the gateway refused):

```promql
increase(thyron_link_trust_reload_failures_total{deployment_id="$DEPLOYMENT"}[1d])
```

## Escalation

Engineering lead at once; CTO if the CA ceremony cannot be held before expiry.

## Recovery

Publish the new CRL and allow-list to the gateway's secret store. The External Secrets refresh (5 minutes) and the gateway's reload (30 seconds) apply them; the alert clears when the new `nextUpdate` is reported.

## Post-incident

Review within 5 working days if the CRL expired or came within 2 days of it: why the scheduled ceremony did not happen, and whether the schedule needs a reminder.
