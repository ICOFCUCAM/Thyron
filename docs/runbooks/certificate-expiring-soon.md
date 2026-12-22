# Certificate expiring within 14 days

| Field | Value |
|---|---|
| Alert | `ThyronCertificateExpiringSoon` (ALR-14) |
| Severity | SEV3 (minor) |
| Routed to | Platform team: engineering lead |
| Rule file | [`infra/monitoring/rules/platform.yaml`](../../infra/monitoring/rules/platform.yaml) |

All times are UTC. The alert's labels say where it fires: `deployment_id`
(the deployment's code in `global.deployments`), `region`, and, where the
signal belongs to one country, `national_environment` (ISO country code of
the national environment). Work only inside the affected deployment and
national environment; a shared-cloud deployment serves several countries.

## Symptom

A TLS certificate served by the deployment (public endpoints, probes) or managed in its cluster expires within 14 days (specification 23 ALR-14).

## Impact

None yet. On expiry, clients refuse the connection: a full outage for that endpoint.

## Severity

SEV3 (minor). Ticket, no page. Respond within 4 hours (specification 23 §5.1). Customer updates daily if customers are affected.

## Immediate actions

1. Find the certificate (instance or certificate name in the labels) and how it is issued (cert-manager, the provider's certificate manager, a customer-provided certificate).
2. Renew it; for automatic renewal, find why it did not happen (DNS or HTTP challenge failing).

## Diagnosis

Replace `$DEPLOYMENT`, `$ENV` and the other placeholders with the alert's labels.

Expiry per endpoint (PromQL):

```promql
(probe_ssl_earliest_cert_expiry{deployment_id="$DEPLOYMENT"} - time()) / 86400
```

cert-manager state:

```sh
kubectl get certificates -A
kubectl describe certificate <name> -n <namespace>
```

## Escalation

Engineering lead if under 3 days. For a customer-provided certificate (private or hybrid deployments), the customer's operations team.

## Recovery

The alert clears when the new certificate is served.

## Post-incident

No formal review is required. Record the cause and the fix in the ticket; if the alert fired more than twice in a month or was not actionable, raise it at the monthly on-call review (NFR-OB-05: at most 10% non-actionable pages).
