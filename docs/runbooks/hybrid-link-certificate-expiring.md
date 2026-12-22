# Hybrid link client certificate expiring

| Field | Value |
|---|---|
| Alert | `ThyronHybridLinkCertificateExpiring` (THY-MON-21; a case of ALR-14, certificate expiry) |
| Severity | SEV3 (minor) |
| Routed to | Platform team: engineering lead |
| Rule file | [`infra/monitoring/rules/platform.yaml`](../../infra/monitoring/rules/platform.yaml) |

All times are UTC. The alert's labels say where it fires: `deployment_id`
(the deployment's code in `global.deployments`), `region`, and, where the
signal belongs to one country, `national_environment` (ISO country code of
the national environment). Work only inside the affected deployment and
national environment; a shared-cloud deployment serves several countries.

Here `deployment_id` is the Plane B deployment whose agent holds the certificate.

## Symptom

The Plane B agent of a hybrid deployment last connected to the link gateway with a client certificate that expires within 5 days. Link certificates live 30 days and are rotated with a third of their life left, so the rotation was missed.

## Impact

None yet. On expiry the gateway refuses the agent in the TLS handshake: heartbeats stop (`ThyronDeploymentHeartbeatStale` follows), and the site no longer receives cancellation lists or updates. The customer's platform keeps running on its last verified list.

## Severity

SEV3 (minor). Ticket, no page. Respond within 4 hours (specification 23 §5.1). Agree the rotation with the customer within one working day.

## Immediate actions

1. Contact the customer's operations team: THYRON has no access to Plane B. Ask them to run `hybrid-link key generate` in Plane B and send the public key (never the key) through the agreed channel.
2. Book the CA ceremony to issue the new certificate (`services/hybrid-link/README.md`, Rotation).

## Diagnosis

Replace `$DEPLOYMENT` with the alert's label.

Days left (PromQL):

```promql
(thyron_link_client_certificate_expiry_timestamp_seconds{deployment_id="$DEPLOYMENT"} - time()) / 86400
```

On the CA host, the certificates due:

```sh
hybrid-link ca list --dir /srv/thyron-link-ca --expiring-within-days 10
```

## Escalation

Engineering lead if under 2 days. If the customer cannot rotate in time, the customer's operations lead and THYRON's account owner.

## Recovery

Issue the certificate for the new public key, publish the new allow-list (and CRL) to the gateway's secret store, return the certificate to the customer, who stores it in their secret store. The alert clears when the agent connects with it. Revoke the old certificate as `superseded` once the new one is in use.

## Post-incident

No formal review is required. Record why the rotation was missed in the ticket; raise repeated misses at the monthly on-call review.
