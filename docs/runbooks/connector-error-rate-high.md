# Platform connector errors

| Field | Value |
|---|---|
| Alert | `ThyronConnectorErrorRateHigh` (ALR-10) |
| Severity | SEV3 (minor) |
| Routed to | Integration team: integration lead, then engineering lead |
| Rule file | [`infra/monitoring/rules/publishing.yaml`](../../infra/monitoring/rules/publishing.yaml) |

All times are UTC. The alert's labels say where it fires: `deployment_id`
(the deployment's code in `global.deployments`), `region`, and, where the
signal belongs to one country, `national_environment` (ISO country code of
the national environment). Work only inside the affected deployment and
national environment; a shared-cloud deployment serves several countries.

## Symptom

More than 5% of calls to one platform's API fail for 15 minutes (specification 23 ALR-10). Rate-limited calls are not counted.

## Impact

Publishing, metrics or account health for that platform degrade in the named national environment. Other platforms are unaffected (NFR-AV-07).

## Severity

SEV3 (minor). Ticket, no page. Respond within 4 hours (specification 23 §5.1). Customer updates daily if customers are affected.

## Immediate actions

1. Check the platform's status page and developer announcements.
2. Look at the error classes (first query): authentication, permission, request validation (a platform API change), server errors.
3. If the platform has an outage, post a customer notice; jobs wait or fail per the publishing rules.

## Diagnosis

Replace `$DEPLOYMENT`, `$ENV` and the other placeholders with the alert's labels.

Errors by operation (PromQL):

```promql
sum by (operation, outcome) (rate(thyron_connector_requests_total{platform="$PLATFORM", deployment_id="$DEPLOYMENT"}[15m]))
```

Worker logs for the platform:

```sh
kubectl -n thyron logs deployment/worker --since=30m | grep -i '$PLATFORM' | tail -50
```

## Escalation

Integration lead; the platform's partner support for outages or permission changes. A permission or policy change at the platform also goes to compliance (platform permissions are a release gate).

## Recovery

When the platform recovers, the error rate falls and jobs continue. For an API change, ship a connector fix.

## Post-incident

No formal review is required. Record the cause and the fix in the ticket; if the alert fired more than twice in a month or was not actionable, raise it at the monthly on-call review (NFR-OB-05: at most 10% non-actionable pages).
