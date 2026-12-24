# Training sandbox resets failing

| Field | Value |
|---|---|
| Alert | `ThyronSandboxResetFailing` (THY-MON-69) |
| Severity | SEV3 (minor) |
| Routed to | Platform on-call (24/7): engineering lead, then CTO |
| Rule file | [`infra/monitoring/rules/customer-success.yaml`](../../infra/monitoring/rules/customer-success.yaml) |

All times are UTC. The alert's labels say where it fires: `deployment_id`. Work only inside that deployment.

## Symptom

A customer's training sandbox could not be reset in the last hour for a reason the customer could not correct
(`thyron_sandbox_reset_failures_total`, counted by `POST /api/v1/sandbox/reset` on a server error). Refusals the customer
can correct (no reason given, a language or time zone that does not exist, the switch off) are not counted.

## Impact

The reset is one transaction: the old sandbox and its example data stay as they were, and no real workspace or record is
touched. Trainers cannot start a fresh session until a reset works. Nothing is published or billed either way: a
sandbox never publishes, connects accounts, runs AI or collects.

## Severity

SEV3 (minor). Ticket, no page. Respond within one business day; raise to SEV2 if every customer's resets fail.

## Immediate actions

1. Find the request id in the API's logs (`organisation.sandbox.reset` is audited only when the reset succeeds) and the error.
2. Check the database is healthy and the migrations 0069-0071 are applied (`organisation.reset_sandbox` exists).
3. If the example-data generator failed for a language, tell the customer to reset in one of the generator's languages
   (English, French, Arabic) while it is fixed.

## Diagnosis

Database queries below need just-in-time production access, approved and logged (NFR-SE-09). They read operational
columns only, never example content.

```sql
SELECT tenant_id, generation, language, time_zone, status, loaded_at, retired_at FROM organisation.sandboxes
 WHERE tenant_id = '$TENANT' ORDER BY generation DESC;
```

```promql
sum(increase(thyron_sandbox_reset_failures_total{deployment_id="$DEPLOYMENT"}[24h]))
```

## Escalation

Engineering lead.

## Recovery

Ask the customer's tenant owner to reset again once the cause is fixed; the new sandbox opens with fresh example data and
the old workspace is archived (never deleted).

## Post-incident

Record the cause and the customers affected.
