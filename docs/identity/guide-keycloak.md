# Guide: self-hosted Keycloak

[← Identity providers](README.md)

One of three candidate kinds for the production identity provider; **not a recommendation**. The owner chooses the product (roadmap §2.2). This guide says how a production Keycloak would have to be run and configured to meet the [requirements](requirements.md), and how to check it. Keycloak is used for the hosted test site (`infra/test-site/id`), so the reference here starts from that, but the test site's settings are **not** production settings: it keeps its database in a file (H2), runs one node, terminates TLS elsewhere, imports synthetic users with a shared first password and keeps the default administrator.

What this repository provides:

| | |
|---|---|
| `infra/identity/keycloak/make_production_realms.py` | Writes the two realm templates, `thyron` (customers) and `thyron-staff`, reusing the test site's generator (`make_realms.py`) for the clients and the sign-in flow |
| `infra/identity/keycloak/test_make_production_realms.py` | Its tests |
| `tools/idp-conformance` | The conformance checker and the token capture helper |

Not provided: a Keycloak deployment (manifests, Terraform, database). Where and how it runs depends on the cloud provider and regions, which are also open decisions.

## 1. Deployment

| Concern | Production setting | Test site (for contrast) |
|---|---|---|
| Database | PostgreSQL (`KC_DB=postgres`, `KC_DB_URL`, user and password from the secret store), TLS to the database, backed up and restored like the platform database (S-009) | `dev-file` (H2 in a volume) |
| Nodes | At least two, in different zones; distributed caches (Keycloak's default `ispn` cache with `jdbc-ping` discovery through the database, or `KC_CACHE_STACK=kubernetes` with a headless service) | one |
| TLS | HTTPS to Keycloak itself (`KC_HTTPS_CERTIFICATE_FILE`, `KC_HTTPS_CERTIFICATE_KEY_FILE`) or re-encrypted from the edge; `KC_HTTP_ENABLED=false`; `KC_PROXY_HEADERS=xforwarded` only behind a proxy that sets those headers itself | HTTP behind the test site's proxy |
| Addresses | `KC_HOSTNAME=https://<sign-in address>`, `KC_HOSTNAME_STRICT=true`; administration on a separate internal address (`KC_HOSTNAME_ADMIN`) and the `/admin` path not routed from the internet | one public address |
| Health and metrics | `KC_HEALTH_ENABLED=true`, `KC_METRICS_ENABLED=true` on the management port (9000), reachable from the cluster only, scraped by the observability namespace | health only |
| Image | Built with `kc.sh build` (options fixed at build time) and started with `start --optimized`; base image pinned by digest, as rule K18 asks of THYRON's own images; patched within NFR-SE-05 | same pattern |
| Realm changes | Imported once (`--import-realm`); afterwards changed only through reviewed, repeatable tooling (the admin REST API from a reviewed script, or a configuration tool), never by hand in the console | imported once |
| Events | Sign-in and administrative events on (the templates turn them on) and written to the log by the `jboss-logging` listener, shipped by the log pipeline (IDP-22) | same |

Separation (IDP-19, IDP-21):

- **Staff** (`thyron-staff`) runs as THYRON's own deployment, on the internal network of the global control plane, administered by THYRON security only.
- **Customers** (`thyron`) run where the tenants' data is: one deployment per data plane region, so identity data stays in the places the national environment allows. A dedicated or private customer deployment can run its own, or federate the customer's identity provider ([national and government providers](guide-national-oidc.md) explains the broker pattern).
- Do not put both realms in one Keycloak instance in production: they would share administrators, the database and the master realm.

Administration (IDP-20):

- The bootstrap administrator (`KC_BOOTSTRAP_ADMIN_*`) is temporary: create named administrators in the `master` realm with a security key, then delete it.
- No administrator in the customer or staff realms themselves, except fine-grained roles a support process needs (for example resetting a second factor after identity verification, IDP-17).
- Administrative events record every change (the templates turn on details).

## 2. Realms

```bash
python3 -I infra/identity/keycloak/make_production_realms.py --locales <tags> --events-days <days> --out <dir>
```

Both arguments are required: the languages of the sign-in pages (the first is the default) are the launch country's, and the event retention is the deployment's legal decision. `--self-registration` lets customers register themselves (with e-mail verification and a second factor at first sign-in); without it, accounts come from invitations or provisioning. At import, Keycloak replaces these placeholders from its environment:

| Placeholder | Value |
|---|---|
| `THYRON_IDP_CLIENT_URL`, `THYRON_IDP_AGENCY_URL` | the client portal's and agency portal's addresses (customer realm) |
| `THYRON_IDP_ADMIN_URL` | the staff console's address (staff realm) |
| `THYRON_IDP_REPORTER_JWKS_URL` | where the deployment reporter publishes its public key (staff realm) |
| `THYRON_IDP_CONFORMANCE_URL` | only with `--conformance-clients`: the capture helper's loopback address, `http://127.0.0.1:8976` |

What the templates set, beyond the test site:

| | Customers (`thyron`) | Staff (`thyron-staff`) |
|---|---|---|
| Users | none | none |
| Sign-in | password, then a one-time code **or** a security key / passkey | password, then a security key (user verification required); nothing else |
| First sign-in | e-mail verification, one-time code set-up | e-mail verification, security key registration |
| `amr` in the token | `["pwd","otp"]` or `["pwd","hwk"]` | `["pwd","hwk"]` |
| Sessions (NFR-SE-10) | idle 30 min, absolute 12 h | idle 15 min, absolute 12 h |
| Offline sessions | the same limits (the applications on Keycloak no longer ask for `offline_access`: `THYRON_OIDC_SCOPES=profile email`, below) | the same limits |
| Refresh tokens | rotated, reuse refused | rotated, reuse refused |
| Access tokens | 5 min, audience `thyron-api` | 5 min, audience `thyron-global-admin` |
| Password reset | e-mail link, **then the existing second factor**, then the new password | none by e-mail: support process with a second person |
| Brute force | back-off from the 5th failure up to 15 min, no permanent lockout | same |
| Password policy | at least 12 characters, not the user name or e-mail, last 5 not reused | same |
| Clients | `thyron-client-portal`, `thyron-agency-portal`: public, PKCE S256, exact addresses, no direct grant | `thyron-global-admin` likewise; `thyron-deployment-reporter`: client credentials with a signed JWT, no secret |

Lessons carried from the test site and this rehearsal:

- **`amr` needs a reference value and a maximum age on every authenticator** (`default.reference.value`, `default.reference.maxAge`). Without them Keycloak's amr mapper writes nothing and the API refuses everyone. The templates set the maximum age to the absolute session length, so the second factor still counts for a sign-in restored from the session cookie.
- **Keycloak's built-in "reset credentials" flow removes the one-time code** after the e-mail link alone ("Reset - Conditional OTP", checked on Keycloak 26.4.5). That would let whoever reads the mailbox take over the account. The customer template replaces it with a flow that asks for the existing second factor; staff have no e-mail reset.
- **Do not ask Keycloak for `offline_access`.** Keycloak gives a refresh token without it, tied to the browser session. Asked for at sign-in, it makes an offline session *instead of* a browser session (checked on Keycloak 26.4.5). The browser keeps a session cookie that names no live session, so a reload's silent restore (`prompt=none`) is answered `login_required` and the person is signed out. The launch rehearsal found this ([rehearsal-country.md](../pilot/rehearsal-country.md), OPS-01). Set `THYRON_OIDC_SCOPES=profile email` on every web image that uses Keycloak. The templates still hold offline sessions to the session limits, in case a client asks for them.
- Keycloak advertises HMAC algorithms and the password grant realm-wide; the clients use neither (the checker's probes confirm the password grant is refused per client).

## 3. core-api and web settings for this configuration

| Setting | Value |
|---|---|
| `OIDC_ISSUER` | `https://<customer sign-in address>/realms/thyron` |
| `OIDC_JWKS_URI` | `<issuer>/protocol/openid-connect/certs` |
| `OIDC_AUDIENCE` | `thyron-api` |
| `OIDC_MFA_AMR_VALUES` | `otp,hwk` (narrower than the default, matching what the realm can issue) |
| `PLATFORM_OIDC_ISSUER`, `PLATFORM_OIDC_JWKS_URI`, `PLATFORM_OIDC_AUDIENCE` | the staff realm's, `thyron-global-admin` |
| `PLATFORM_OIDC_MFA_AMR_VALUES` | `hwk` |
| `PLATFORM_OIDC_MAX_AUTH_AGE_SECONDS` | `43200` (the absolute session) or shorter |
| Web image `THYRON_OIDC_ISSUER`, `THYRON_OIDC_CLIENT_ID` | the realm's issuer, the client's id; `THYRON_OIDC_MFA_ACR_VALUES` unset (Keycloak's `acr` levels are not used) |
| Web image `THYRON_OIDC_SCOPES` | `profile email` (no `offline_access`: see the lessons above) |

## 4. Checking it

On a staging copy configured exactly as production, generated with `--conformance-clients`:

1. Provision synthetic test people (never real people): in each realm, one with a password and a one-time code, and in the staff realm one with a security key.
2. Capture tokens with `tools/idp-conformance/src/capture.mjs` through the conformance clients: `thyron-conformance-full` (the realm's own sign-in) for the accepted tokens; `thyron-conformance-pwd` (password only) and, for staff, `thyron-conformance-otp` (password and one-time code) for the tokens the API must refuse.
3. Run the checker with `--probe` and the core-api settings above; keep the report with the evidence for the requirements it lists.
4. Delete the token files and the test people; regenerate the realms **without** `--conformance-clients` for production (or delete those clients and their flows).

## What was verified

On 2026-12-23, locally, with Keycloak 26.4.5 (the test site's version) in a container, HTTPS with a throw-away certificate, the `dev-file` database, both realms in one instance (a rehearsal shortcut, not the production layout), and synthetic people provisioned through the admin API:

- Both templates import without error.
- Customer sign-in with password and one-time code through the real pages gives `amr ["pwd","otp"]`, audience `thyron-api`, 300 s tokens, `auth_time`; core-api accepts it. The password-only conformance client gives `amr ["pwd"]`, which core-api refuses with `auth.mfa_required`.
- Staff sign-in with password stops at security-key registration: there is no way past it without a key. A one-time-code token from the conformance client (`["pwd","otp"]`) and a password-only token are refused by core-api with `PLATFORM_OIDC_MFA_AMR_VALUES=hwk`.
- The checker with `--probe` against both realms: 109 checks passed, 4 warnings (HMAC algorithms and the password grant advertised realm-wide; the probes showed each client refuses the password grant), and 1 failure: no staff token from a security-key sign-in, because no security key (or software WebAuthn authenticator) was available in this environment. That one remains to be shown with a real key.
- Refresh tokens: the first refresh returns a new refresh token; reusing the old one is refused (`invalid_grant`, "Maximum allowed refresh token reuse exceeded") and ends the session, so the rotated token is refused too.

Not verified here: WebAuthn sign-in and its `hwk` value, the password-reset flow (no mail server), clustering, PostgreSQL, the administration address split, event export to a log pipeline, upgrades.
