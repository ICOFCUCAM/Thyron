# Platform token refresh failing

| Field | Value |
|---|---|
| Alert | `ThyronTokenRefreshFailing` (THY-MON-55) |
| Severity | SEV3 |
| Routed to | platform-on-call (ticket, no page) |
| Rule file | [`infra/monitoring/rules/content-studio.yaml`](../../infra/monitoring/rules/content-studio.yaml) |

All times are UTC. The alert's labels say where it fires: `deployment_id`
(the deployment's code in `global.deployments`) and `region`. Work only
inside the affected deployment.

## Symptom

Active official accounts have platform authorisations that expire within
the refresh window (`TOKEN_REFRESH_WINDOW_SECONDS`) and were not refreshed
(`thyron_tokens_expiring_unrefreshed`), or every refresh attempt in the last
hour failed (`thyron_token_refresh_total`).

## Impact

When an authorisation expires, publishing to that account fails. Accounts
whose refresh the platform refused are marked as needing attention, and
their customers are told in the product to reconnect them. Tokens are never
logged: logs and metrics carry only the account id and a reason code.

## Severity

SEV3. No page. Handled in working hours; raise to SEV2 by hand if many
accounts of one platform fail at once (a platform outage or a changed API).

## Immediate actions

1. Look at the reason codes in the worker logs (`scheduled token refresh failed`):
   `accounts.refresh_unreachable` (platform or network), `accounts.refresh_refused`
   (the platform refused the refresh token: the customer must reconnect),
   `accounts.connector_not_configured`, `accounts.no_refresh_token`.
2. For unreachable platforms, check the platform's status page and the
   egress proxy; the worker retries with back-off.

## Diagnosis

Database queries below need just-in-time production access, approved and
logged (NFR-SE-09). They read operational columns only, never tokens (which
are in the secret vault, not the database).

```sql
SELECT p.code, s.attention_reason, count(*) FROM accounts.social_accounts s
  JOIN global.platforms p ON p.id = s.platform_id
 WHERE s.needs_attention GROUP BY 1, 2 ORDER BY 3 DESC;
SELECT p.code, count(*), min(s.last_refresh_at) FROM accounts.social_accounts s
  JOIN global.platforms p ON p.id = s.platform_id
 WHERE s.refresh_failures > 0 GROUP BY 1;
```

## Escalation

Platform engineering if one connector fails for every account (a changed
platform API: the connector needs a fix); the account manager if a customer
does not reconnect accounts marked as needing attention.

## Recovery

Refreshes succeed again on the next rounds once the platform answers;
accounts the platform refused recover when the customer reconnects them.
The alert clears when no active authorisation inside the window is left
unrefreshed.

## Post-incident

Record the cause and the fix in the ticket; if the alert fired more than
twice in a month or was not actionable, raise it at the monthly on-call
review (NFR-OB-05).
