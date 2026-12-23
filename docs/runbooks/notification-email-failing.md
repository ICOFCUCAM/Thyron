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

`thyron_notification_emails_failed_24h` is above 0: the deployment's e-mail adapter refused some notification e-mails five times and they were given up.

## Impact

The notices are in the application (notification centre); only their e-mail copy is missing. People who rely on e-mail for critical notices (SEV1/SEV2 incidents) may see them late.

## Severity

Notice. No page. Look within one working day.

## Immediate actions

1. Check the e-mail adapter's configuration and the provider's status (the adapter is supplied by the deployment; none is built in).
2. Read the core API's `notification e-mail failed` log lines for the provider's answer (never the message body).

## Diagnosis

Database queries below need just-in-time production access, approved and
logged (NFR-SE-09). They read operational columns and counts only.

```sql
SELECT status, count(*), max(left(last_error, 200)) FROM notifications.email_deliveries WHERE created_at > now() - interval '1 day' GROUP BY status;
```

## Escalation

Engineering lead if the provider refuses all mail for more than 4 hours.

## Recovery

Fix the adapter or the provider account. Given-up e-mails are not resent; the notices remain in the application.

## Post-incident

Record the cause in the ticket.
