# Key service of customer-managed keys not answering

| Field | Value |
|---|---|
| Alert | `ThyronKeyServiceUnreachable` (THY-MON-62) |
| Severity | SEV2 (major) |
| Routed to | Platform on-call (24/7): engineering lead, then CTO; security on-call informed |
| Rule file | [`infra/monitoring/rules/assurance.yaml`](../../infra/monitoring/rules/assurance.yaml) |

All times are UTC. The alert's label `deployment_id` says where it fires (the deployment's code in `global.deployments`)
and `key_service` which adapter (`vault_transit`, or `simulator` outside production). Work only inside that deployment.

## Symptom

`thyron_key_service_up` has been 0 for five minutes. core-api checks the key service every
`KEY_SERVICE_HEALTH_INTERVAL_MS` (`services/core-api/src/keys/key-health.ts`); the check reads the key service's own
health endpoint and never unwraps or reads a key. `thyron_key_service_last_check_timestamp_seconds` shows when it last ran.

## Impact

Only tenants that use their own key (`organisation.key_protection.status` is `active`) are affected. For them, opening
or storing a protected object (evidence files, media files, collected content, data export files, connection secrets)
fails with 503 `keys.service_unavailable` once the cached data key (at most `KEY_CACHE_TTL_SECONDS`) has
expired. Database records, the audit chain, statuses and hashes stay readable (specification 08 §5.4). Nothing is
revoked, deleted or lost: data keys are wrapped in the database and unwrap again as soon as the key service answers.
Key operations approved during the outage wait in status `approved` and can be retried.

A revoked key is not an outage: `423 keys.revoked` is the intended answer and does not fire this alert.

## Severity

SEV2 (major): customers that chose their own key cannot work with their files. Page, respond within 30 minutes
(specification 23 §5.1). Raise to SEV1 if it lasts over an hour for a government customer.

## Immediate actions

1. Check the key service itself in the deployment (its own health page and logs). It is operated by the customer or
   the national operator in a sovereign deployment: contact them through the deployment's escalation list; THYRON staff
   do not hold the customer's key and cannot stand in for it.
2. Check the network path from core-api to `KEY_SERVICE_ADDR` (DNS, egress policy, TLS certificate validity and expiry).
3. Check the token core-api uses (`KEY_SERVICE_TOKEN`, from the deployment's secret store) has not expired or been revoked: 403 from the health check
   counts as not answering. Do not print the token.
4. Do not switch a tenant off customer-managed keys to work around the outage: that needs the customer's two people
   and does not make existing protected objects readable.

## Diagnosis

```promql
max by (key_service) (thyron_key_service_up{deployment_id="$DEPLOYMENT"})
time() - max(thyron_key_service_last_check_timestamp_seconds{deployment_id="$DEPLOYMENT"})
```

With just-in-time production access, approved and logged (NFR-SE-09), list who is affected. The query reads states
and counts only, never key material:

```sql
SELECT status, count(*) FROM organisation.key_protection GROUP BY 1;
SELECT operation, status, count(*) FROM organisation.key_operations WHERE status IN ('requested', 'approved') GROUP BY 1, 2;
```

## Escalation

Engineering lead, then CTO. The security lead is informed because a key service that answers again but refuses
known keys could mean a key was deleted outside THYRON: that is handled as a security incident.

## Recovery

The alert clears when the check succeeds. Cached data keys and new unwraps work again without a restart. Ask each
affected tenant's administrator to retry any key operation left in `approved` (Compliance → Your own key → Try again).

## Post-incident

Record the cause, the length of the outage and the tenants affected. If the key service was the customer's, share the
timeline with them. Consider a second key service node if outages repeat.
