# Partner certifications expiring or overdue

| Field | Value |
|---|---|
| Alert | `ThyronPartnerCertificationsExpiring` (THY-MON-26) |
| Severity | Notice |
| Routed to | Commercial administration and the partner manager: commercial lead, then product owner |
| Rule file | [`infra/monitoring/rules/partners.yaml`](../../infra/monitoring/rules/partners.yaml) |

All times are UTC. The alert's labels say where it fires: `deployment_id`
(the global control plane's code in `global.deployments`) and `region`. The
partner registry lives on the global control plane only (ADR-0040,
[docs/partners/PROGRAMME.md](../partners/PROGRAMME.md)); no customer data is
involved.

## Symptom

For an hour, `thyron_partner_certifications_expiring` (certifications of partners or their engineers that expire within `PARTNER_EXPIRY_NOTICE_DAYS`, 60 days by default) or `thyron_partner_certifications_overdue` (past their expiry date but not yet marked expired) is above 0. Both come from `global.partner_programme_health()` (migration 0032), published by the control plane's partner-expiry check on each round.

## Impact

None yet for an expiring certification: the partner stays assignable until the date. Once it expires, the partner can no longer be assigned for that scope, and every live arrangement relying on it loses its cover (THY-MON-27). An overdue count means the scheduled check is not running: expired certifications still read as active in the registry, although the assignment rules already refuse them (they check the date).

## Severity

Notice. No page and no incident. Handled in working hours.

## Immediate actions

1. List what is due: `GET /api/v1/global/partner-certification-expiry?within_days=60` (any staff role) gives each certification, its holder and the live arrangements it supports. The `partner.certification.expiring` events carry the same.
2. Ask each partner to renew: a super administrator proposes the renewal (`POST /global/partner-certifications/{id}/renew`) and a second one issues it once the assessment is done.
3. If the overdue count is above 0, check that the check runs (Diagnosis); a super administrator can run it now with `POST /global/partner-certification-expiry/run`.

## Diagnosis

Replace `$DEPLOYMENT` with the alert's label.

```promql
max by (region) (thyron_partner_certifications_expiring{deployment_id="$DEPLOYMENT"})
max by (region) (thyron_partner_certifications_overdue{deployment_id="$DEPLOYMENT"})
time() - max(thyron_partner_expiry_last_run_timestamp_seconds{deployment_id="$DEPLOYMENT"})
sum by (region, status) (increase(thyron_partner_expiry_checks_total{deployment_id="$DEPLOYMENT"}[3h]))
increase(thyron_partner_expiry_failures_total{deployment_id="$DEPLOYMENT"}[3h])
```

In a healthy control plane one region reports `ran` about once per interval and the others `recent`, `busy` or `replica`. No `ran` anywhere for more than two intervals, with no failures, means no region's database connection reaches the writer (all `replica`): check `PARTNER_EXPIRY_DATABASE_URL` names the writer endpoint after a failover ([control-plane-region-down.md](control-plane-region-down.md)). Failures: `kubectl -n thyron logs deploy/worker --since=3h | grep 'partner expiry check failed'` (login missing, migration 0032 not applied).

## Escalation

The commercial lead, if a partner cannot renew before the date and live arrangements depend on it; the platform on-call engineer if the check itself fails.

## Recovery

The alert clears when no certification is due within the notice period and none is overdue: each is renewed (a renewal supersedes the old record when issued) or has expired and been recorded as such.

## Post-incident

No formal review is required. Record the renewals in the ticket; review the notice period at the quarterly partner review (an open owner decision, PROGRAMME.md).
