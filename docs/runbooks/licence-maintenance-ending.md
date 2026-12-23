# Perpetual licence maintenance ending within 90 days

| Field | Value |
|---|---|
| Alert | `ThyronLicenceMaintenanceEnding` (THY-MON-40) |
| Severity | Notice |
| Routed to | Commercial administration and the account manager: commercial lead, then product owner |
| Rule file | [`infra/monitoring/rules/commercial.yaml`](../../infra/monitoring/rules/commercial.yaml) |

All times are UTC. The alert's labels say where it fires: `deployment_id`
(the global control plane's code in `global.deployments`), `region`, and
`national_environment` (the customer's ISO country code). The series comes
from the control plane's contract-lifecycle check (migration 0035), which
reads every customer's licences; it names licences by identifier only.

## Symptom

For an hour, `thyron_licence_maintenance_end_timestamp_seconds{maintenance_standing="current"}` of a perpetual licence is less than 90 days away: its latest maintenance period ends soon and no later period is recorded.

## Impact

None yet. A perpetual licence stays valid without maintenance (specification 11 §4.2, C-003). Once the period ends, the licence's deployments are entitled only to the releases published while maintenance was current (`commercial.release_entitlement`); security updates, defect corrections and new releases published later are not theirs until maintenance is renewed.

## Severity

Notice. No page and no incident. Handled in working hours.

## Immediate actions

1. Open the Renewals page of the global administration (or `GET /api/v1/global/renewal-alerts?status=open`): the check raises a renewal alert for the maintenance period at each of the contract's notice windows (90 and 30 days by default). Acknowledge it when the conversation starts.
2. The account manager agrees the next period with the customer. Commercial administration records it on the contract's page, Maintenance tab (`POST /api/v1/global/licences/{licenceId}/maintenance-periods`), starting on the day the current one ends; the contract's Maintenance and Support Agreement must be recorded first.
3. For a disconnected (customer-operated or sovereign) deployment, plan the delivery of the renewed signed licence file with its new `maintenance_until`.

## Diagnosis

Replace `$DEPLOYMENT` and `$LICENCE` with the alert's labels.

```promql
max by (licence_id, maintenance_standing) (thyron_licence_maintenance_end_timestamp_seconds{deployment_id="$DEPLOYMENT", licence_id="$LICENCE"})
max by (licence_id) (thyron_licence_renewal_alerts_open{deployment_id="$DEPLOYMENT", licence_id="$LICENCE"})
```

The licence's periods and release entitlement, as THYRON commercial administration: `GET /api/v1/global/licences/$LICENCE/maintenance-periods` and `GET /api/v1/global/licences/$LICENCE/release-entitlements`. If the alert fires although a renewal was agreed, the next period was not recorded, or overlaps the current one (refused) and was not corrected.

## Escalation

Commercial lead if no renewal decision 30 days before the period ends; product owner if the customer asks for releases it is not entitled to.

## Recovery

Clears when a later period is recorded (the series then shows its end) or when the period ends (the check marks it lapsed and `maintenance_standing` becomes `lapsed`).

## Post-incident

No formal review is required. Record the outcome in the ticket; if the alert fired more than twice in a month or was not actionable, raise it at the monthly on-call review (NFR-OB-05).
