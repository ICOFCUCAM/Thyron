# THYRON hybrid link

The link between the two planes of a hybrid deployment (spec 10 §2,
[ADR-0035](../../docs/spec/adr/0035-hybrid-infrastructure-and-sovereign-delivery.md)):

- **Plane A**, THYRON's control plane, holds no customer data. It runs the
  **gateway**.
- **Plane B**, the customer's private data plane, holds the data. It runs the
  **agent**, which connects **out** to the gateway over mutual TLS. Nothing in
  Plane A ever opens a connection into Plane B.
- A private **certificate authority** (the CA), run offline by THYRON, issues
  the certificates both sides use.

One package, one image, one command: `hybrid-link ca …`, `hybrid-link gateway`,
`hybrid-link agent`. TypeScript on Node 22, using only Node's `tls`, `https`
and `crypto` and `@thyron/release-tools`. No message broker, no external CA
tool.

```
 Plane B (customer)                                   Plane A (THYRON)
 ┌────────────────────────────┐   PrivateLink,      ┌──────────────────────────────┐
 │ link-agent (no port)  ─────┼── TLS 1.3, client ──▶ link-gateway :8443 ──▶ core-api │
 │  writes the verified list  │   certificate,      │  (allow-listed operations)    │
 │  stages signed releases    │   outbound only     │  /metrics :9464 (observability)│
 └────────────────────────────┘                     └──────────────────────────────┘
```

## What crosses the link, and what never does

The gateway offers exactly these operations (`src/protocol.ts`). Anything else
is answered 404 and audited as `refused_operation`.

| Operation | Direction of data | Content |
|---|---|---|
| `POST /v1/heartbeat` | B → A | Format, deployment code, time, product version, health (`healthy`/`degraded`/`down`), component states (enumerations), licence standing (`in_term`, `in_grace`, `ended`, `not_started`, `cancelled`, `unknown`) and licence id, data/processing/backup/AI locations (location codes), the cancellation list sequence held, the certificate's expiry, and since when the agent was cut off |
| `POST /v1/metrics` | B → A | Numbers under fixed names (the eleven of `global.valid_metrics`, migration 0013, and eleven counters) and states from fixed enumerations |
| `GET /v1/cancellation-list` | A → B | THYRON's signed cancellation list (release-tools format), byte for byte as signed |
| `GET /v1/releases` | A → B | The signed manifests and signatures of the newest releases |
| `GET /v1/releases/{version}/files/{path}` | A → B | One file of a signed release bundle, only if its signed manifest lists it |

**Never crosses:** customer content of any kind (posts, messages, cases,
evidence, documents, names of people, tenants' data, credentials, tokens,
keys, logs, free text). This is structural, not a promise:

- the two schemas that Plane B can send have no free-text field: every string
  is an enumeration value or matches a short, closed pattern (deployment
  code, version, location code, UUID, timestamp);
- unknown fields are refused, and the error names neither the field nor the
  value, so nothing a client sent is echoed or logged;
- bodies are limited to 8 KiB;
- the agent validates against the same schemas before sending and drops
  facts that do not fit (tests: `gateway.test.ts` "refuses free text in any
  form", `agent.test.ts` "reports health, components, locations and metrics the platform writes to the facts file").

Plane B never has to trust the gateway. It verifies the cancellation list and
every release with the release-tools **trusted keys** it holds (installed
through a controlled channel), refuses an older cancellation list than the
one it has accepted, and verifies each downloaded bundle file by file against
its signed manifest. A gateway can withhold an update; it cannot forge one.

## Identity: one certificate, one deployment

- A client certificate names one deployment: subject `CN=<code>` and URI
  `urn:thyron:deployment:<code>`, where `<code>` is `global.deployments.code`.
- The CA's **signed allow-list** maps each active client certificate serial
  to exactly one deployment code and id (`global.deployments.id`), and to the
  locations registered for it (`commercial.deployment_registrations`).
- The gateway requires TLS 1.3 and a client certificate. OpenSSL checks it
  against the link CA and the CRL in the handshake; the gateway closes any
  connection that is not authorised before HTTP starts and records why
  (`no_certificate`, `untrusted`, `revoked`, `expired`, `wrong_purpose`).
  Each request is then checked again: serial on the allow-list, not on the
  CRL, subject and URI equal to the allow-listed code, client-authentication
  purpose, not expired. Session tickets are off, so every connection
  presents its certificate.
- A body that names another deployment than the certificate is refused
  (`refused_deployment_mismatch`); a body with a deployment id field is
  refused by the schema.
- Heartbeats are recorded for the allow-listed deployment id only.

## Recording heartbeats in the control plane

The gateway calls core-api's existing route
`POST /api/v1/global/deployments/{id}/heartbeats` (role `deployment_reporter`,
migration 0013, ADR-0025, already in the API contract). It signs in as its
own **service account**: a `global.platform_operators` row with kind
`service` and role `deployment_reporter`, whose subject is the gateway's
client at THYRON's staff identity provider. Token: OAuth 2.0 client
credentials (`STAFF_OAUTH_ENDPOINT`, `STAFF_CLIENT_ID`,
`STAFF_CLIENT_SECRET_FILE`, optional `STAFF_AUDIENCE`, `STAFF_SCOPE`), or a
token file kept fresh by another process (`CONTROL_PLANE_TOKEN_FILE`). The
route stores version, status and the numbers of the latest metrics report.
That role can write heartbeats and nothing else. If the control plane cannot
record a heartbeat, the gateway answers 503 and the agent sends it again.

Licence standing, locations and link state have no column in
`global.deployment_heartbeats`; the gateway exposes them as metrics (below)
and the location check as an alert.

## CA ceremony

The CA key signs every link certificate. It lives on an offline host, apart
from the release signing keys (`packages/release-tools/KEY-CEREMONY.md`), with
the same rules: two cleared officers present, every use recorded.

```bash
# Once: create the CA (5 years by default, at most 10). The key is written
# with mode 0600 and never printed. Back up ca.key.pem to two sealed media.
hybrid-link ca init --dir /srv/thyron-link-ca

# Plane B (the customer) makes its own key; only the public key leaves Plane B.
hybrid-link key generate --key-out /secure/tls.key --public-out tls.pub

# Issue the client certificate (30 days by default, at most 90), with the
# deployment's code and id and its registered locations.
hybrid-link ca issue client --dir /srv/thyron-link-ca \
  --deployment-code <global.deployments.code> --deployment-id <global.deployments.id> \
  --public-key tls.pub --expected-locations locations.json --out tls.crt
#   locations.json: {"data_storage":[…],"processing":[…],"backup":[…],"ai_processing":[…]}

# The gateway's server certificate (90 days by default, at most 397): its key
# is made the same way on the Plane A side, or with --key-out on the CA host.
hybrid-link ca issue server --dir /srv/thyron-link-ca --dns <link host name> \
  --public-key gateway.pub --out gateway.crt

# After every change: a new CRL (30 days by default) and allow-list.
hybrid-link ca crl --dir /srv/thyron-link-ca --out crl.pem
hybrid-link ca allow-list --dir /srv/thyron-link-ca --out allow-list.json
```

Publish to Plane A's secret store (`thyron/link-gateway`: `tls.crt`,
`tls.key`, `staff-client-secret`; `thyron/link-ca`: `ca.pem`, `crl.pem`,
`allow-list.json`; `thyron/link-publications`: `thyron-revocations.json`,
`trusted-keys.json`). Return `tls.crt` and `ca.cert.pem` to the customer for
their secret store (`thyron/link-agent`: `tls.crt`, `tls.key`, `ca.pem`;
`thyron/release-trust`: `trusted-keys.json`). The CA register
(`register.json`) records every certificate and its state; it holds no key.

The CA refuses: a certificate longer than its limit or beyond the CA's own
validity; a client certificate without a deployment code and id, or with
host names; a code registered with another id (or the reverse); a public key
that already has an active certificate; a third active certificate for one
deployment; a server certificate without a host name or with a deployment.

## Rotation

- **Client certificates** live 30 days. The agent warns, and reports
  `certificate_renewal_due` in `status.json`, when less than a third of the
  life (at least 7 days) is left. The customer generates a **new key**, the
  CA issues a certificate for it (the old one stays valid, so there are two
  for a while), the customer replaces the secret, and the agent uses it from
  its next connection (it reads the files on every connection). Then revoke
  the old one as `superseded`. `hybrid-link ca list --expiring-within-days 10`
  lists what is due; `ThyronHybridLinkCertificateExpiring` fires at 5 days.
- **The gateway certificate**: issue the new one, publish it; the gateway
  reloads its files every 30 seconds without a restart.
- **The CRL** is valid for 30 days: re-sign it at least every three weeks
  (`ThyronHybridLinkCrlExpiring` fires at 7 days). After its `nextUpdate`
  every agent is refused and the gateway reports not ready.
- **The CA** itself: create the new CA before the old one has less than the
  longest certificate life left, give both CA certificates to both sides
  during the change-over, then retire the old one.

## Revocation

```bash
hybrid-link ca revoke --dir /srv/thyron-link-ca --serial <serial> --reason keyCompromise
hybrid-link ca crl --dir /srv/thyron-link-ca --out crl.pem
hybrid-link ca allow-list --dir /srv/thyron-link-ca --out allow-list.json
```

Reasons: `unspecified`, `keyCompromise`, `cACompromise`, `affiliationChanged`,
`superseded`, `cessationOfOperation`. Publish both files; the secret store
refreshes every 5 minutes and the gateway reloads every 30 seconds. The new
allow-list alone refuses the certificate on its next request; the new CRL
refuses it in the TLS handshake. The gateway keeps the files in use when a
new one is refused (bad signature, other CA, an allow-list older than the
one in use) and counts `thyron_link_trust_reload_failures_total`. A
compromised CA key means a new CA and new certificates for every deployment.

Revoking the link cuts the site off from heartbeats and updates; it does not
stop the site. A contract is cancelled through the cancellation list
(ADR-0035 §6), which reaches the site over the link and with every update.

## The agent in Plane B

On a schedule (60 s, then exponential backoff with jitter up to 15 minutes
while Plane A cannot be reached) it:

1. sends the heartbeat and, if the platform wrote numbers to the facts file,
   a metrics report;
2. fetches the cancellation list, verifies it with the trusted keys, refuses
   an older sequence than it has accepted (also after a restart, and if the
   file on disk is replaced with an older one) and writes the file **as
   signed** to `LINK_REVOCATIONS_OUT` (default `<state>/thyron-revocations.json`);
3. every 6 hours, or when the gateway reports a newer release, verifies the
   index and downloads each newer release into `<state>/updates/<version>`,
   checking every file against the signed manifest and the whole bundle with
   `verifyBundle`, then lists it in `updates/awaiting-approval.json`. It
   **never installs anything**: the operators verify again
   (`thyron-release verify`), approve and install.

It keeps the last verified list while cut off, records since when
(`offline_since`) and sends that in the first heartbeat once contact returns.
It opens no listening socket (tested in-process and from `/proc` on the
built program). It works through an HTTP proxy that supports CONNECT
(`HTTPS_PROXY`, `NO_PROXY`). It reports licence standing by checking the
licence file (`LINK_LICENCE_FILE`) with release-tools and the verified list.
Health, components, observed locations and metrics come from a facts file
the platform writes (`LINK_FACTS_FILE`); without it the agent reports
`degraded` and the locations configured at installation (`LINK_LOCATIONS`),
because it cannot vouch for health it cannot see.

## Configuration

Gateway: `LINK_LISTEN_HOST` (0.0.0.0), `LINK_PORT` (8443),
`LINK_METRICS_HOST`, `LINK_METRICS_PORT` (9464), `LINK_TLS_CERT_FILE`,
`LINK_TLS_KEY_FILE`, `LINK_CA_CERT_FILE`, `LINK_CRL_FILE`,
`LINK_ALLOW_LIST_FILE`, `LINK_REVOCATIONS_FILE`, `LINK_RELEASES_DIR` (one
directory per version, release-tools layout), `LINK_TRUSTED_KEYS_FILE`
(optional: refuse to publish what does not verify), `CONTROL_PLANE_URL`
(ends in `/api/v1`), the token settings above, `LINK_RATE_LIMIT_PER_MINUTE`
(120) and `LINK_RATE_LIMIT_BURST` (60) per deployment and replica,
`LINK_RELOAD_SECONDS` (30), `LINK_AUDIT_FILE` (default standard output).

Agent: `LINK_DEPLOYMENT`, `LINK_GATEWAY_URL`, `LINK_SERVER_NAME` (the
gateway certificate's name when the endpoint's differs), `LINK_CA_CERT_FILE`,
`LINK_TLS_CERT_FILE`, `LINK_TLS_KEY_FILE`, `LINK_TRUSTED_KEYS_FILE`,
`LINK_STATE_DIR`, `LINK_REVOCATIONS_OUT`, `LINK_UPDATES_DIR`,
`THYRON_PRODUCT_VERSION`, `LINK_LICENCE_FILE`, `LINK_FACTS_FILE`,
`LINK_LOCATIONS` (JSON), `LINK_INTERVAL_SECONDS` (60),
`LINK_RELEASE_INTERVAL_SECONDS` (21600), `LINK_MAX_BACKOFF_SECONDS` (900),
`HTTPS_PROXY`, `NO_PROXY`.

No setting has a country, region or time-zone default. Private keys must not
be readable by every user (0600 or 0400; group read is tolerated for
Kubernetes secret volumes).

## Audit and metrics

Every request and every refused connection gives one JSON line:
`at`, `request_id`, `deployment`, `certificate_serial`, `operation`, `method`,
`target` (the release version, for files), `outcome`, `status`, `bytes_out`.
Never a body, header value or certificate.

Metrics are listed in `infra/monitoring/METRICS.md` ("Hybrid link"): the
gateway serves them on `/metrics` (port 9464, observability namespace only);
the agent writes `<state>/agent.prom` and `<state>/status.json`. Alerts:
`ThyronHybridLinkCertificateExpiring`, `ThyronHybridLinkCrlExpiring`,
`ThyronHybridLocationDrift` (`infra/monitoring/rules/platform.yaml`), and
`ThyronDeploymentHeartbeatStale` when heartbeats stop.

## Kubernetes

`infra/k8s/overlays/hybrid-plane-a/link-gateway.yaml` (namespace
`thyron-link`, labelled `thyron.io/role=link-gateway`; ingress on 8443 from the
load balancer's subnets and 9464 from observability; egress to core-api and
the staff identity provider) and `infra/k8s/overlays/hybrid-plane-b/link-agent.yaml`
(StatefulSet with one replica and a volume; no port, no Service, no ingress;
egress to DNS and the link endpoint only). Policy rule K14 in
`infra/tools/check_policies.py` checks both.

## Tests

```bash
npx tsc -p tsconfig.json --noEmit
npx jest --runInBand      # CA, gateway, agent, and the end-to-end run on 127.0.0.1
```

Every key and certificate in the tests is generated at run time. The
end-to-end test runs the CA ceremony through the command line, the gateway
and the agent; the process test runs the built agent (`dist/cli.js`, built
on demand) and checks `/proc` for listening sockets.

## Not built yet

- The platform reading the verified cancellation list (and licence file)
  that the agent writes (ADR-0035 "reading a licence file inside the
  platform itself"); the facts file the platform should write for the agent.
- Columns for licence standing and observed locations in the control plane
  (they are metrics today; storing them needs a migration).
- The CA key in a hardware security module (it is a key file on an offline
  host, like release-tools' development signer).
- A shared rate limit across gateway replicas (each replica limits on its own).
- The TargetGroupBinding (or equivalent) that registers the gateway pods with
  the link service's load balancer, and the release volume's provisioning.
