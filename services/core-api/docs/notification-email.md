# Notification e-mail through FlyttMail (M19)

THYRON sends an e-mail copy of a notice (a SEV1 incident, an authorisation
about to expire, a review request a person chose to receive by e-mail) only
where the deployment configured an e-mail provider. The owner chose FlyttMail,
the owner's own e-mail platform, for this (D-37, D-38). Nothing makes it a
default: without `NOTIFICATION_EMAIL_PROVIDER=flyttmail` no e-mail is queued or
sent, and the notices stay in the application's notification centre.

This page says what the adapter does, how a deployment configures it, how to
set FlyttMail up for it, and where FlyttMail's documents and code disagree.

## 1. What the adapter does

`src/notifications/flyttmail.ts`, written to FlyttMail's published contract
(its repository: `packages/api-contracts/openapi/flyttmail-v1.yaml`, v1.2;
`apps/api/README.md`; `services/webhook-worker/README.md`).

- **Queue.** The notifications service queues one e-mail per notice and
  person (`notifications.email_deliveries`, migration 0038); the scheduled
  operations job (`NOTIFICATION_EMAIL_INTERVAL_MS`) hands due e-mails to the
  adapter and records each outcome (migration 0041).
- **Sending.** `POST <FLYTTMAIL_API_URL>/v1/emails` with
  `Authorization: Bearer <FLYTTMAIL_API_KEY>` and
  `Idempotency-Key: thyron-notification-<queued e-mail id>`. The body is the
  same on every attempt, so a retry after a lost answer is replayed by
  FlyttMail (`200`, `Idempotency-Replayed: true`) and never sent twice:
  `from` (`FLYTTMAIL_FROM`), `to` (the person's address, read at sending
  time), `template_id` (`FLYTTMAIL_TEMPLATE_ID`, or the kind's template from
  `FLYTTMAIL_TEMPLATE_IDS`), `variables`, `tags`
  (`thyron_delivery=<queued e-mail id>`, which FlyttMail returns in every
  webhook) and `stream: transactional`. Redirects are refused (the key is
  never sent elsewhere); each request times out after `FLYTTMAIL_TIMEOUT_MS`.
- **Wording.** THYRON writes no text of its own, in any language: the
  deployment's FlyttMail template does. Its variables are `kind`,
  `severity`, `subject_type`, `subject_id`, `path`, `link` (the portal
  address and the path of the screen that shows the notice), `created_at`
  (ISO 8601, UTC) and `param_<name>` for each of the notice's parameters
  (identifiers, codes, dates; never content).
- **Answers.**

  | FlyttMail answers | THYRON records |
  |---|---|
  | `202`, or `200` (a replay) | `sent`, with FlyttMail's message id |
  | no answer, a timeout, `5xx`, `401` (key unknown), `404` (wrong address), `408` | retried with back-off (counted; at most five attempts); a `Retry-After` is honoured |
  | `429` `rate_limited` or `quota_exceeded` | deferred for `Retry-After` seconds (60 if absent, at most a day); not counted |
  | other `4xx` (`400`, `403` such as `domain_not_verified`, `409 idempotency_conflict`, `413`, `422`) | given up at once (`failed`) |

  The reason recorded is FlyttMail's status, `code`, `message`, the
  `reason_code`s or fields of `details`, and its `request_id`; e-mail
  addresses in it are replaced by `<address>`. A retry or deferral of an
  e-mail queued more than 23 hours ago gives up instead: FlyttMail keeps an
  idempotency key for 24 hours, and a later attempt could send it twice.
- **Delivery reports.** `POST /api/v1/notifications/email-events`
  (`receiveEmailDeliveryReport` in the contract). FlyttMail signs with
  Standard Webhooks: `webhook-id` (the event id, the same on every retry),
  `webhook-timestamp` (Unix seconds) and `webhook-signature:
  v1,<base64 HMAC-SHA256 of "<id>.<timestamp>.<raw body>">`, keyed with the
  base64-decoded part of the `whsec_` secret; during a secret rotation two
  space-separated entries, either of which is valid. THYRON checks every entry
  in constant time over the exact bytes received, refuses a timestamp more
  than `FLYTTMAIL_WEBHOOK_TOLERANCE_SECONDS` (default 300, FlyttMail's
  proposed 5 minutes) from its clock, and records each event id once
  (`notifications.email_provider_events`, kept 30 days): a retried or
  replayed report is acknowledged and not applied again. Every refusal is the
  same `401 notifications.signature_invalid`, also on a deployment without
  e-mail, so the answer reveals nothing. `email.sent`, `delivered`,
  `delivery_delayed`, `delivery_uncertain`, `bounced`, `complained`,
  `failed`, `suppressed` and `canceled` are recorded on the queued e-mail
  (`delivery_status`, newest report wins); opens, clicks and domain events are
  acknowledged and ignored. Bodies over 256 KiB are refused (`413`).
- **Secrets.** `FLYTTMAIL_API_KEY` and `FLYTTMAIL_WEBHOOK_SECRET` are read
  from their own variables (the secret store), held in private fields, and
  never enter the configuration, a log line, an error or the database.
  Start-up checks only that they are present and of the right form, and
  names the variable, never its value.

## 2. Configuration for a deployment

All on the core API (the data plane's API and workers; the control plane
sends no tenant notices and refuses e-mail settings). No value has a default
except the timings.

| Variable | Required | What |
|---|---|---|
| `NOTIFICATION_EMAIL_PROVIDER` | yes, to send | `flyttmail`; `none` (the default) turns e-mail off |
| `FLYTTMAIL_API_URL` | yes | FlyttMail's API root, without `/v1` (`https://<host>`); https in production; no credentials, query or fragment |
| `FLYTTMAIL_API_KEY` | yes (secret) | A FlyttMail API key, `fm_live_…` (production) or `fm_test_…`, with the `sending` permission, restricted to the sending domain |
| `FLYTTMAIL_FROM` | yes | The sender, `notices@<domain>` or `Name <notices@<domain>>`, on a domain verified in FlyttMail |
| `FLYTTMAIL_TEMPLATE_ID` | yes | The FlyttMail template used for every kind |
| `FLYTTMAIL_TEMPLATE_IDS` | no | Templates for some kinds: `incident.declared=<id>,authorisation.expiring=<id>` |
| `NOTIFICATION_EMAIL_PORTAL_URL` | yes | The client portal's address, for the link in each e-mail |
| `WORKER_DATABASE_URL` | yes | The workers' login: it sends the e-mails and records the reports |
| `FLYTTMAIL_WEBHOOK_SECRET` | for delivery reports (secret) | The endpoint's `whsec_…` signing secret, shown once by FlyttMail. Without it, reports are refused and e-mails stay `sent` |
| `FLYTTMAIL_TIMEOUT_MS` | no | Per request; default 10000 |
| `FLYTTMAIL_WEBHOOK_TOLERANCE_SECONDS` | no | 30–900; default 300 |
| `NOTIFICATION_EMAIL_INTERVAL_MS` | no | How often due e-mails are sent (M18); default 60000 |

## 3. Setting FlyttMail up

1. In FlyttMail, add and verify the sending domain (`POST /v1/domains`, then
   publish its DKIM, SPF and return-path records and `POST
   /v1/domains/{id}/verify`).
2. Create the template (`POST /v1/templates`) in the deployment's language or
   languages, using the variables above. A template that renders an empty
   subject or no body is refused per e-mail (`422`, given up).
3. Create an API key with the `sending` permission restricted to the domain
   (`POST /v1/api-keys`); store it in the secret store as
   `FLYTTMAIL_API_KEY`.
4. Create a webhook endpoint (`POST /v1/webhooks`) for
   `https://<core API>/api/v1/notifications/email-events`, subscribed to
   `email.sent`, `email.delivered`, `email.delivery_delayed`,
   `email.delivery_uncertain`, `email.bounced`, `email.complained`,
   `email.failed`, `email.suppressed` and `email.canceled`. Store the
   `signing_secret` it shows once as `FLYTTMAIL_WEBHOOK_SECRET`. The plan
   needs the `webhooks` feature, and FlyttMail needs its secret store, or it
   answers `403 plan_feature` or `503`.
5. Rotating the secret (`POST /v1/webhooks/{id}/rotate-secret`): FlyttMail
   signs with both secrets for 24 hours (a proposed value); put the new one in
   `FLYTTMAIL_WEBHOOK_SECRET` and restart within that time.

## 4. Where FlyttMail's documents and its code disagree (2026-12-23)

Found by reading FlyttMail's repository (no FlyttMail server was run). The
adapter follows the code where they differ, and works with both.

1. **`from` with a template.** The contract's `SendEmailRequest` makes
   `from` optional when `template_id` is given (its second `oneOf` branch);
   the API's validation (`apps/api/src/emails/send-request.ts`) requires
   `from` always. THYRON always sends `from`.
2. **Staging signs differently.** Staging still runs the prototype
   (`apps/api/README.md`), whose webhooks carry `flyttmail-signature:
   t=<ts>,v1=<hex HMAC of "ts.body">`, not Standard Webhooks (contract package
   README, "Differences"). THYRON accepts only the contract's scheme, so
   reports from staging are refused (`401`) until the new API and webhook
   worker run there. The prototype also answers a send with `{id, status:
   "queued"}` and replays an idempotency key without comparing bodies; the
   adapter reads `id` either way.
3. **Delivery is not built in one place and built in another.**
   `apps/api/README.md` says nothing is delivered yet and the delivery
   workers are WPs 1.5 and 1.9; `services/delivery-worker/README.md` says it
   is built and tested (2026-12-18) but not deployed (PostgreSQL `I-01`/`D-11`
   and Redis `I-02` missing), and the register lists WP 1.5 (own MTA) as in
   progress.
4. **Work-package numbers.** The contract's `eventDelivery` puts webhook
   retries in WP 2.4, and the package README says the timestamp tolerance
   (5 minutes) and rotation overlap (24 hours) are to be confirmed in WP 2.4;
   the implementation register's WP 2.4 is the SMTP relay, and the retries
   were built in WP 2.3. Both values are still marked **proposed**.
5. **`Retry-After`.** The contract allows `0`; the API sends at least `1`.
   THYRON waits at least one second either way.
6. **Payload fields beyond the schema.** The webhook worker sends `data.to`,
   and `delivery`, `suppression` and `uncertain` objects that the contract's
   `WebhookEventPayload` does not list (additive, as CD-08 allows). THYRON
   reads `delivery.response`, `suppression.reason` and the others where
   present and needs none of them.
7. **Idempotency "same body".** The contract says the same key with the same
   body replays; the code compares a hash of canonical JSON (key order does
   not matter). Compatible: THYRON's body is the same bytes every time.

## 5. Tests

- `test/support/flyttmail-simulator.ts`: FlyttMail's send API and webhook
  signing from its contract, on 127.0.0.1 (faults: rate limit, quota, `500`,
  `503`, an answer lost after acceptance).
- `test/unit/flyttmail.test.ts`: the request, idempotent retry, every answer
  class, Retry-After, signatures (valid, rotation, wrong secret, altered body,
  id or timestamp, expired either side, missing or malformed headers), the
  key never shown, the configuration rules.
- `test/integration/flyttmail.test.ts`: through the queue, the API and the
  database: sent with the message id, a lost answer replayed into one e-mail,
  `429` deferred uncounted, `5xx` retried, a domain refusal given up, reports
  recorded, a replay not applied twice, refusals alike, unknown and untracked
  events acknowledged, the size limit, nothing secret in logs or the database.
- `database/tests/35_notification_email_provider.sql`: migration 0041.
