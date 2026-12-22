# Secret pattern found in logs

| Field | Value |
|---|---|
| Alert | `ThyronSecretInLogs` (ALR-07) |
| Severity | SEV2 (major) |
| Routed to | Security on-call (24/7): security lead, then CISO |
| Rule file | [`infra/monitoring/rules/integrity.yaml`](../../infra/monitoring/rules/integrity.yaml) |

All times are UTC. The alert's labels say where it fires: `deployment_id`
(the deployment's code in `global.deployments`), `region`, and, where the
signal belongs to one country, `national_environment` (ISO country code of
the national environment). Work only inside the affected deployment and
national environment; a shared-cloud deployment serves several countries.

## Symptom

The log scanner matched a credential pattern in a service's logs (specification 23 ALR-07; NFR-SE-04).

## Impact

A credential may be readable by anyone with log access. Treat it as exposed.

## Severity

SEV2 (major). Page. Acknowledge within 15 minutes; respond within 1 hour (specification 23 §4 and §5.1). Declare an incident. Customer updates every 2 hours.

If customers are affected, the communications lead notifies them within 1 hour of declaring the incident (specification 23 §5.3), naming the national environments affected.

## Immediate actions

1. Acknowledge and declare a SEV2 security incident.
2. Identify which credential it is from the scanner's rule name (`pattern`), not by reading the value more widely.
3. Rotate the credential now (secret store, then restart the consumers). For platform tokens, revoke them at the platform and in the vault (specification 23 §6 step 3).
4. Restrict and then purge the affected log lines according to the log retention policy, keeping a sealed copy for the investigation.

## Diagnosis

Replace `$DEPLOYMENT`, `$ENV` and the other placeholders with the alert's labels.

Matches by service and rule (PromQL):

```promql
sum by (service, pattern) (increase(thyron_log_secret_pattern_matches_total{deployment_id="$DEPLOYMENT"}[1h]))
```

## Escalation

Security lead at once; CISO if a customer credential or a signing key is involved.

## Recovery

Fix the code path that logged it (both redaction layers in `packages/observability` should have caught it; add the case to its tests).

## Post-incident

A post-incident review is required within 5 business days (specification 23 §5.4): timeline, root cause, contributing factors, actions with owners and due dates, blameless. For SEV1, a customer-facing summary within 10 business days.
