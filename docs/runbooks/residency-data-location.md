# Data found outside the registered locations

| Field | Value |
|---|---|
| Alert | `ThyronResidencyDataLocation` (THY-MON-12) |
| Severity | SEV2 (major) |
| Routed to | Compliance duty (business hours; 24/7 for SEV1 misuse): compliance lead, then legal counsel |
| Rule file | [`infra/monitoring/rules/data-protection.yaml`](../../infra/monitoring/rules/data-protection.yaml) |

All times are UTC. The alert's labels say where it fires: `deployment_id`
(the deployment's code in `global.deployments`), `region`, and, where the
signal belongs to one country, `national_environment` (ISO country code of
the national environment). Work only inside the affected deployment and
national environment; a shared-cloud deployment serves several countries.

## Symptom

The cloud inventory shows a storage, processing or backup resource of the deployment in a location that none of its deployment registrations lists (`commercial.deployment_registrations`; C-009; NFR-DRS-02).

## Impact

Customer data may be stored outside the jurisdiction or region agreed with the customer and allowed by the national configuration. A contractual and possibly legal breach in that jurisdiction. Security on-call is informed by the alert.

## Severity

SEV2 (major). Page. Acknowledge within 15 minutes; respond within 1 hour (specification 23 §4 and §5.1). Declare an incident. Customer updates every 2 hours.

If customers are affected, the communications lead notifies them within 1 hour of declaring the incident (specification 23 §5.3), naming the national environments affected.

## Immediate actions

1. Compliance duty and security on-call acknowledge; declare a SEV2 incident.
2. Identify the resource (type, location, creation time and who created it) from the inventory and the cloud audit log.
3. If it holds customer data and is not covered by a registration, stop writes to it and do not delete it until the compliance officer has assessed it (deletion may destroy evidence of what was held).

## Diagnosis

Replace `$DEPLOYMENT`, `$ENV` and the other placeholders with the alert's labels.

Database queries below need just-in-time production access, approved and
logged (NFR-SE-09). They read operational columns and counts only; never
read or copy customer content while diagnosing.

Unregistered locations (PromQL):

```promql
group by (kind, location, resource_type) (thyron_observed_resource_location_info{deployment_id="$DEPLOYMENT"})
  unless on (kind, location) group by (kind, location) (thyron_deployment_registered_location_info{deployment_id="$DEPLOYMENT"})
```

Registered locations (as THYRON commercial administration):

```sql
SELECT id, status, data_storage_locations, processing_locations, backup_locations FROM commercial.deployment_registrations
 WHERE global_deployment_id = (SELECT id FROM global.deployments WHERE code = '$DEPLOYMENT');
```

## Escalation

Compliance lead and security lead; legal counsel for the jurisdiction's notification duties.

## Recovery

Move or delete the data with the compliance officer's approval, or record a registration change if the customer agrees to the location (it must be allowed by the contract and the national configuration). Close when the inventory matches the registrations.

## Post-incident

A post-incident review is required within 5 business days (specification 23 §5.4): timeline, root cause, contributing factors, actions with owners and due dates, blameless. For SEV1, a customer-facing summary within 10 business days.
