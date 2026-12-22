# Hybrid deployment reports a location outside its registration

| Field | Value |
|---|---|
| Alert | `ThyronHybridLocationDrift` (THY-MON-20) |
| Severity | SEV2 (major) |
| Routed to | Compliance, with security on-call informed |
| Rule file | [`infra/monitoring/rules/platform.yaml`](../../infra/monitoring/rules/platform.yaml) |

All times are UTC. The alert's labels say where it fires: `deployment_id`
(the deployment's code in `global.deployments`), `region`, and, where the
signal belongs to one country, `national_environment` (ISO country code of
the national environment). Work only inside the affected deployment and
national environment; a shared-cloud deployment serves several countries.

Here `deployment_id` is the Plane B deployment, and `kind` is `data_storage`, `processing`, `backup` or `ai_processing`.

## Symptom

The Plane B agent of a hybrid deployment reports, in its heartbeat, a location of the given kind that is not among the locations registered for the deployment (`commercial.deployment_registrations`, recorded in the link CA allow-list when its certificate was issued).

## Impact

Possible breach of the residency the customer contracted (NFR-DRS-01 to NFR-DRS-03), or a registration that no longer matches the deployment. No customer data crosses the link; the heartbeat carries location codes only.

## Severity

SEV2 (major). Page. Acknowledge within 15 minutes; respond within 1 hour. Treat as a possible data-protection incident until shown otherwise.

## Immediate actions

1. Acknowledge and inform security on-call.
2. Contact the customer's operations team: THYRON has no access to Plane B. Ask which resource is in the reported location and since when.
3. If AI processing is affected, ask the customer to switch the AI kill switch for the deployment while it is checked.

## Diagnosis

Replace `$DEPLOYMENT` with the alert's label.

```promql
thyron_link_location_drift{deployment_id="$DEPLOYMENT"} == 1
```

Registered locations (as THYRON commercial administration):

```sql
SELECT data_storage_locations, processing_locations, backup_locations, ai_processing_locations
  FROM commercial.deployment_registrations r JOIN global.deployments d ON d.id = r.global_deployment_id
 WHERE d.code = '$DEPLOYMENT';
```

## Escalation

Data protection officer and the customer's compliance contact if data or processing is outside the registered locations; legal review if a prohibited transfer may have happened.

## Recovery

Either the customer moves the resource back into a registered location, or a corrected registration is made (a new registration where the rules require it) and the client certificate is re-issued with the new expected locations. The alert clears when the next heartbeat reports only registered locations.

## Post-incident

Formal review within 5 working days, with the customer: how the resource came to be outside the registration and how the registration or the deployment's guardrails change.
