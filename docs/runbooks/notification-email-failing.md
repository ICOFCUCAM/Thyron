# Notification e-mails given up

| Field | Value |
|---|---|
| Alert | `ThyronNotificationEmailFailing` (THY-MON-45) |
| Severity | Notice |
| Routed to | Platform on-call (24/7): engineering lead, then CTO |
| Rule file | [`infra/monitoring/rules/operations.yaml`](../../infra/monitoring/rules/operations.yaml) |

All times are UTC. The alert's labels say where it fires: `deployment_id`
(the deployment's code in `global.deployments`) and `region`. Work only
inside the affected deployment; a shared-cloud deployment serves several
countries.

## Symptom

`thyron_notification_emails_failed_24h` is above 0: some notification e-mails were given up, after five failed attempts, because the provider refused them for good (a validation or sending-domain error), or because they were still not sent 23 hours after they were queued (the provider's idempotency window; M19, migration 0041).

Related, without an alert of its own: `thyron_notification_emails_undelivered_24h` counts e-mails the provider accepted and later reported bounced, failed, suppressed or canceled; `thyron_notification_email_events_total{result="refused"}` counts delivery reports whose signature, timestamp or form failed.

## Impact

The notices are in the application (notification centre); only their e-mail copy is missing. People who rely on e-mail for critical notices (SEV1/SEV2 incidents) may see them late.

## Severity

Notice. No page. Look within one working day.

## Immediate actions

1. Check which provider the deployment uses (`NOTIFICATION_EMAIL_PROVIDER`; FlyttMail is the owner's choice, D-37) and its status. The FlyttMail settings are in [`services/core-api/docs/notification-email.md`](../../services/core-api/docs/notification-email.md) §2.
2. Read the core API's `notification e-mail failed` log lines (`delivery_id`, `kind`, `adapter`, `outcome`: `retry`, `deferred` or `rejected`) and the recorded `last_error` below: it holds the provider's status, error code, reason codes and request id (quote the request id to FlyttMail), never the key or the message body.

## Diagnosis

Database queries below need just-in-time production access, approved and
logged (NFR-SE-09). They read operational columns and counts only.

```sql
SELECT status, count(*), max(left(last_error, 200)) FROM notifications.email_deliveries WHERE created_at > now() - interval '1 day' GROUP BY status;
-- What the provider reported after accepting (M19):
SELECT delivery_status, count(*), max(left(delivery_detail, 200)) FROM notifications.email_deliveries
 WHERE delivery_status_at > now() - interval '1 day' GROUP BY delivery_status;
```

| `last_error` starts with | Cause | Fix |
|---|---|---|
| `flyttmail 403 forbidden: … [domain_not_verified]` or `[domain_not_found]` | The sending domain of `FLYTTMAIL_FROM` lost its DNS records or was removed in FlyttMail | Publish the domain's records again and verify it in FlyttMail |
| `flyttmail 403 forbidden: … [domain_restricted]`, `[scope_required]` | The API key may not send from that domain | A `sending` key restricted to the domain of `FLYTTMAIL_FROM` |
| `flyttmail 403 forbidden: … [organization_suspended]` | The FlyttMail organisation is suspended | FlyttMail's operator |
| `flyttmail 422 validation_failed: … [template_id]` | `FLYTTMAIL_TEMPLATE_ID` (or the kind's template) does not exist, or renders an empty subject or body | Fix the template or the setting |
| `flyttmail 401 unauthenticated` (retried, then given up) | The key is revoked, expired or wrong | A new key in the secret store, then restart |
| `flyttmail 429 …` (deferred, not counted) | Rate limit or daily/monthly quota | Wait, or a larger FlyttMail plan |
| `flyttmail: no answer`, `flyttmail 5xx` | FlyttMail unreachable or failing | FlyttMail's status; `FLYTTMAIL_API_URL` |
| `given up: queued more than 23 hours ago` | Retried or deferred for a day | The cause in the rest of the message |

Delivery reports refused (`result="refused"` rising): `FLYTTMAIL_WEBHOOK_SECRET` differs from the endpoint's secret (after a rotation, replace it within FlyttMail's 24-hour overlap), the core API's clock is more than `FLYTTMAIL_WEBHOOK_TOLERANCE_SECONDS` off, or the sender is not FlyttMail's webhook worker (FlyttMail's staging prototype signs differently and is always refused).

## Escalation

Engineering lead if the provider refuses all mail for more than 4 hours.

## Recovery

Fix the adapter's settings or the provider account. Given-up e-mails are not resent (a resend could duplicate one the provider did accept); the notices remain in the application. FlyttMail retries a refused delivery report for about 27 hours with the same `webhook-id`, and its operator can replay failed ones (`POST /v1/webhooks/{id}/deliveries/{delivery_id}/replay`); THYRON applies each report once.

## Post-incident

Record the cause in the ticket.
