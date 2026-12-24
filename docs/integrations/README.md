# Mobile, collaboration and integrations (M21, workstream E)

What M21 added for phones, teams and other systems, how each part is switched on, and the limits that hold whatever the
configuration. Migrations 0054–0056; API in `services/core-api/src/integrations/`; screens in the client portal
(Settings → Alerts on this device, Settings → Integrations, the guest pages) and the staff console (Single sign-on).

## Switches (all off by default)

The open D-43 decisions are built **off**. Each is a national-environment switch in
`national.environments.configuration -> feature_switches` (a configuration change with a reason, recorded like any
other), and some also need the tenant's own consent in `organisation.external_access_settings`.

| Switch | What it allows when on | Also needed | While off |
|---|---|---|---|
| `web_push` | Web Push for critical notices on phones and desktops | `WEB_PUSH_VAPID_PUBLIC_KEY`, `WEB_PUSH_VAPID_PRIVATE_KEY` on the API (generated at deployment with `npm run vapid-keys -w @thyron/core-api`; never committed; the private key stays on the server) | No device can subscribe; notices stay in the application and e-mail. Decide per environment; for sovereign installations it stays off until the owner decides |
| `guest_access` | External counsel on a single case | Tenant: `guest_access_enabled` and `guest_max_days` (1–90, required when enabled); a case lead requests, a second person approves | No invitation can be requested |
| `briefing_links` | Read-only share links to a published briefing | Tenant: `share_links_enabled` and `share_link_max_days` (1–90) | No link can be made; existing links answer 404 |
| `public_api` | Workspace API keys and the read-only public API v1 preview | A workspace administrator makes each key | No key can be made; existing keys are refused (401). The first scopes are read-only (`alerts:read`, `incidents:read`, `cases:read` metadata only, `publications:read`); adding a scope is an owner decision |

## Limits that hold whatever the configuration

- **Push payloads carry no customer content**: only `{"type":"thyron.attention","id":"<notice id>"}`, encrypted to the
  device (RFC 8291). The page gives the service worker its localised "something needs your attention" text; the notice
  itself is read after sign-in. Quiet hours per person; mandatory notices may break them only if the person allows it.
- **Secrets are shown once and stored hashed** (SHA-256): workspace API keys, SCIM tokens, calendar-feed URLs and share
  links. Webhook signing secrets are held in the credential vault; the database keeps a reference.
- **Guests** see one case's metadata and findings, never its channel, meetings, evidence files or other cases; their
  membership ends at the approved time; every view and download is audited and watermarked with the person and time.
- **Shared briefings** are read-only, expire, can be revoked, are watermarked and always show the latest published version.
- **Webhooks** sign with Standard Webhooks (`webhook-id`, `webhook-timestamp`, `webhook-signature: v1,<base64 HMAC-SHA256>`);
  during a rotation both secrets sign for 24 hours. Destinations must be `https` and public: private, loopback,
  link-local and metadata addresses are refused when the endpoint is saved and again before every send (an endpoint whose
  address starts resolving privately is paused). Retries back off from 30 seconds, doubling, for 10 attempts (`Retry-After`
  honoured up to one hour); 50 consecutive failures disable the endpoint. Every attempt is in the delivery log.
- **Governed automation** chooses from a closed list of actions (`notify_role`, `post_to_channel` on an incident,
  `deliver_webhook`). It cannot publish, approve, reject, delete, or change access. The person who drafts a rule cannot switch
  it on; every run is audited with its outcome.
- **Workplace connectors** (Microsoft 365, Google Workspace) are listed off until a deployment configures them
  (`WORKPLACE_CONNECTORS`); tests use their simulators and make no live calls.
- **Calendar feeds** carry titles and times only, per person, at a secret URL that can be rotated or revoked.
- **Exports** (channels, lists, STIX 2.1 indicators, guest downloads) carry a watermark naming the person and the time.

## Single sign-on and SCIM

See [the identity guide](../identity/README.md#customer-single-sign-on-and-scim-m21).

## Monitoring

`THY-MON-58` (webhook backlog) and `THY-MON-59` (SSO/SCIM failures); runbooks
[webhook-backlog](../runbooks/webhook-backlog.md) and [identity-federation-failing](../runbooks/identity-federation-failing.md).

## Known limitations

- SCIM renames do not change the user name at the identity broker.
- The watermark line inside exported documents is in English.
- Mentions are offered from people who have posted in the channel (investigators cannot list the workspace's members).
