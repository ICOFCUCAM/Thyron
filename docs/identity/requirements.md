# Identity-provider requirements

[← Identity providers](README.md)

| Field | Value |
|---|---|
| Document ID | THY-IDP-REQ |
| Version | 1.0 |
| Status | Draft for owner approval (M16) |
| Classification | Confidential — internal |
| Owner | THYRON product owner |
| Last updated | 2026-12-23 |

THYRON's applications and API sign people in through OpenID Connect. The production identity provider is an **open owner decision** (roadmap §2.2, M16): this document says what any candidate must do, so each one can be checked against the same list. It names no product. The reference configurations in the guides ([Keycloak](guide-keycloak.md), [managed cloud](guide-managed-cloud.md), [national or government](guide-national-oidc.md)) are examples of meeting it, not recommendations.

Each requirement has an identifier (IDP-01 to IDP-25), a level (**must** or **should**) and says how it is checked: **automated** (the [conformance checker](../../tools/idp-conformance/README.md) decides it), **partly** (the checker decides part; the operator gives evidence for the rest) or **evidence** (the operator gives the evidence named). The checker's list of requirements is kept in step with this document by a test.

## How THYRON uses the identity provider

There are two separate sign-ins:

| | Customers | THYRON staff |
|---|---|---|
| Who | People of customer tenants (client portal, agency portal) | THYRON employees and service accounts (staff console, deployment reporter) |
| Issuer | The customer identity provider of the data plane (core-api `OIDC_ISSUER`) | THYRON's own identity provider (`PLATFORM_OIDC_ISSUER`); core-api refuses the same issuer for both |
| Access-token audience | `thyron-api` (`OIDC_AUDIENCE`) | `thyron-global-admin` (`PLATFORM_OIDC_AUDIENCE`) |
| Clients | `thyron-client-portal`, `thyron-agency-portal`: public, PKCE S256 | `thyron-global-admin`: public, PKCE S256; `thyron-deployment-reporter`: client credentials |
| Second factor | Required (`REQUIRE_MFA`, never off in production) | Always required for people, phishing-resistant |

The API (`services/core-api/src/auth`) verifies every access token itself: signature against the issuer's key set, issuer, audience, expiry, not-before, an allowlist of asymmetric algorithms, a subject of at most 255 characters. It then decides whether the sign-in was strong enough from the token's `amr` or `acr` claim, and answers `401 auth.mfa_required` with an RFC 9470 `insufficient_user_authentication` challenge when it was not. The browser applications (`packages/web-core`) then sign in again with `prompt=login` and the configured `acr_values`. Memberships, roles and tenants come from THYRON's database, never from the identity provider; a token's tenant claim only chooses among the person's own tenants.

What the API reads, and how a deployment adapts it to its identity provider (core-api configuration, [`config.ts`](../../services/core-api/src/config/config.ts)):

| Setting | Default | Meaning |
|---|---|---|
| `OIDC_MFA_AMR_VALUES` | `mfa,otp,hwk,swk,sc,fpt,face,iris,retina,vbm` | `amr` values (RFC 8176) that count as a second factor. Knowledge-only and non-factor values (`pwd`, `pin`, `kba`, `user`, `wia`, `rba`, `geo`) are refused. |
| `OIDC_MFA_ACR_VALUES` | none | `acr` values that count as multi-factor sign-in, for providers that report a level of assurance instead of methods |
| `OIDC_MAX_AUTH_AGE_SECONDS` | none | Refuse a token whose `auth_time` is missing or older (the challenge carries `max_age`) |
| `OIDC_MAX_TOKEN_AGE_SECONDS` | none | Refuse a token issued longer ago, or in the future, whatever its expiry says |
| `OIDC_TENANT_CLAIM` | `tenant_id` | The claim naming the tenant (a namespaced URI where the provider requires one) |
| `OIDC_CLOCK_TOLERANCE_SECONDS` | 5 | Allowed clock difference (0 to 120) |
| `OIDC_JWKS_CACHE_SECONDS`, `OIDC_JWKS_COOLDOWN_SECONDS`, `OIDC_JWKS_TIMEOUT_MS` | 600, 30, 5000 | Key-set caching; an unknown key id fetches the key set again at once, at most once per cooldown |
| `PLATFORM_OIDC_MFA_AMR_VALUES`, `PLATFORM_OIDC_MFA_ACR_VALUES`, `PLATFORM_OIDC_MAX_AUTH_AGE_SECONDS` | the customer values | The same for staff; set them to phishing-resistant values only (IDP-12) |

---

## A. Protocol and clients

### IDP-01 — OpenID Connect discovery at the exact issuer, over HTTPS

**Must. Automated.** The provider publishes `/.well-known/openid-configuration` under the issuer (OpenID Connect Discovery 1.0), whose `issuer` is exactly the configured issuer, character for character, and whose authorisation, token and key-set endpoints use HTTPS. The checker reads it without following redirects.

### IDP-02 — Authorisation code flow with PKCE S256 only; no implicit or password grant

**Must. Automated** (the probes need `--probe`). The browser applications use the authorisation code flow with PKCE, method `S256` (RFC 7636; OAuth 2.0 Security Best Current Practice, RFC 9700). For THYRON's clients the provider must refuse an authorisation request without a code challenge, one with method `plain`, the implicit flow (`response_type=token`) and hybrid responses carrying tokens, and the resource-owner password grant. The checker sends each of these to every client listed, after a correct request that must be accepted.

### IDP-03 — Exact redirect and post-logout addresses per client

**Must. Partly.** Each client has its own registered redirect and post-logout addresses, matched exactly; no wildcards, prefixes or patterns. The checker sends an unregistered address and a near-match of the registered one; both must be refused without a redirect. Evidence: each client's settings.

### IDP-04 — Public clients for the browser applications; service accounts without shared secrets

**Must. Evidence.** The browser applications are public clients and hold no secret. Service accounts (the deployment reporter of ADR-0025) use the client-credentials grant with a private-key JWT (RFC 7523) or mutual TLS (RFC 8705), never a shared secret in a configuration file.

### IDP-05 — Access tokens for the API audience; ID tokens never accepted by the API

**Must. Automated.** Access tokens carry the API audience in `aud` (`thyron-api`, or `thyron-global-admin` for staff), distinct from every client id. ID tokens carry the client id as audience, so the API refuses them as access tokens. The checker requires the audience in every accepted token, and has core-api refuse the ID tokens given.

## B. Tokens and keys

### IDP-06 — Signed JWT access tokens with an asymmetric algorithm from the API's allowlist

**Must. Automated.** Access tokens are JWTs (RFC 7519; RFC 9068 profile welcome) signed with an algorithm in core-api's allowlist (`RS256`, `RS384`, `RS512`, `PS256`, `PS384`, `PS512`, `ES256`, `ES384`, `EdDSA`; the deployment narrows it with `OIDC_ALGORITHMS`), with a key id (`kid`) in the header. Unsigned tokens and shared-secret (HMAC) algorithms are never offered for THYRON's clients. ID tokens are signed the same way.

### IDP-07 — A published key set: key ids, strong keys, no private or symmetric keys

**Must. Automated.** The key set (`jwks_uri`) lists every signing key with a unique `kid`; RSA keys are at least 2048 bits, elliptic-curve keys P-256 or P-384, Edwards keys Ed25519. It contains no private key material and no symmetric keys. The signing keys of the staff and customer providers are different (IDP-19).

### IDP-08 — Signing-key rotation without downtime, and emergency revocation

**Must. Evidence.** Keys are rotated on a schedule: a new key is published before it signs anything and the old one stays published until the last token it signed has expired. A compromised key can be withdrawn at once. core-api fetches the key set again when it meets an unknown key id (tested in `services/core-api/test/unit/token-verifier.test.ts`), so rotation needs no restart; a withdrawn key stops being accepted within `OIDC_JWKS_CACHE_SECONDS`.

### IDP-09 — Claims: stable subject, verified e-mail, sign-in time, optional tenant

**Must. Partly.** `sub` is unique per issuer, never reassigned to another person, unchanged when the e-mail address or name changes, at most 255 characters (it is stored as `identity.users.external_identity_id` and `global.platform_operators.external_identity_id`). `email` comes with `email_verified` as a JSON boolean; invitations are accepted only with a verified address. `auth_time` is present (needed for IDP-13 and a maximum sign-in age; required for staff). Where people belong to several tenants, the token names the tenant in the claim `OIDC_TENANT_CLAIM` names; otherwise the API answers `identity.tenant_required`. Evidence: the product's statement on subject stability.

### IDP-10 — Token and session lifetimes

**Must. Partly.** Access tokens live at most 15 minutes (the checker's default limit, 900 s; 5 minutes is recommended and is what the reference configuration uses). Sessions follow NFR-SE-10: idle 30 minutes and absolute 12 hours for customers, idle 15 minutes and absolute 12 hours for staff and administrators. Refresh tokens end with the session, including any long-lived ("offline") session the applications ask for. Evidence: the session settings.

## C. Authentication strength

### IDP-11 — Multi-factor sign-in for every person, reported in amr or acr, refused by the API without it

**Must. Automated.** Every interactive sign-in uses a second factor (08 §1, NFR-SE-01, THR-001), and the access token says so: `amr` with RFC 8176 values, or an `acr` value. The deployment lists the values it accepts (`OIDC_MFA_AMR_VALUES`, `OIDC_MFA_ACR_VALUES`). The checker gives core-api tokens from a multi-factor sign-in, which it must accept, and tokens from a sign-in without the required factor, which it must refuse with `auth.mfa_required`; both kinds of evidence are required. It also checks that core-api accepts the deployment's settings.

### IDP-12 — Phishing-resistant factors: offered to customers, required for staff

**Must. Partly.** Customers can use a security key or passkey (WebAuthn) as their second factor, and the API accepts it. Staff sign in with phishing-resistant factors only (security keys, passkeys, smart cards: `amr` `hwk`, `swk` or `sc`, or an `acr` value the deployment declares phishing-resistant, such as the OpenID EAP ACR `phr` and `phrh`), and core-api is configured to accept nothing else (`PLATFORM_OIDC_MFA_AMR_VALUES`). The checker requires a staff token with a weaker second factor (for example a one-time code), which core-api must refuse. One-time codes by text message or voice are not phishing-resistant and are not recommended for anyone. Evidence: that customers can enrol a security key, and that staff can enrol nothing weaker.

### IDP-13 — Step-up: prompt=login, max_age and acr_values honoured

**Must. Partly.** After `auth.mfa_required` the applications ask again with `prompt=login` and, when configured, `acr_values` (`THYRON_OIDC_MFA_ACR_VALUES` of the web image). The provider asks for every factor again and issues a new `auth_time`; requested `acr_values` are met or the request fails, never silently ignored. The checker warns when the accepted `acr` values are not in `acr_values_supported` or `auth_time` is not among the published claims.

### IDP-14 — Protection against password guessing, credential stuffing and enrolment abuse

**Must. Evidence.** Lockout with back-off after repeated failures (never a permanent lockout that lets anyone lock a person out), rate limits on sign-in, recovery and factor enrolment, a password policy of at least 12 characters with a breached-password check where the product has one, and alerts on unusual sign-in patterns.

## D. Sessions and sign-out

### IDP-15 — Sign-out: RP-initiated logout, and refresh-token revocation

**Must. Automated.** The provider offers RP-initiated logout (`end_session_endpoint`, OpenID Connect RP-Initiated Logout 1.0) with exact post-logout addresses, and should offer token revocation (`revocation_endpoint`, RFC 7009): the applications revoke their refresh token at sign-out when it exists. Back-channel logout is optional.

### IDP-16 — Refresh tokens for public clients only with rotation and reuse detection

**Must. Partly.** A refresh token issued to a browser application is rotated on every use, and a reused one ends the whole session (OAuth 2.0 Security Best Current Practice, RFC 9700); or the provider issues none to public clients and people sign in again when the access token expires. The checker reads the advertised grants. Evidence: rotation and reuse refusal (the Keycloak rehearsal in the [guide](guide-keycloak.md#what-was-verified) shows the procedure).

## E. Account lifecycle

### IDP-17 — Account recovery that never bypasses the second factor

**Must. Evidence.** An e-mail link alone never resets or removes the second factor or gives a session. A password reset also asks for the existing second factor. A lost factor is replaced only after identity verification by the customer's administrator or THYRON support, and for staff by a second person. Every recovery is audited and the person is told.

### IDP-18 — Provisioning and prompt deprovisioning

**Must. Evidence.** Customer accounts are created by invitation with a verified e-mail address or by administrator provisioning; self-registration only where the deployment chooses it, always with e-mail verification and a second factor at first sign-in. Disabling an account ends its sessions and refresh tokens. Staff leavers are disabled the same day, both in the staff identity provider and in `global.platform_operators`.

### IDP-19 — Staff and customers kept apart

**Must. Partly.** Staff and customers use different issuers, audiences and signing keys, so a token of one is invalid for the other; the checker has each realm's verifier refuse the other's tokens. The staff provider is administered separately (no customer-realm administrator can manage staff identities), is not offered on customer sign-in pages and, where the product allows, runs as a separate deployment from the customer providers.

### IDP-20 — Administration of the identity provider

**Must. Evidence.** Administrators sign in with phishing-resistant factors, are few and named, use just-in-time elevation where the product has it (NFR-SE-09), and every administrative change is in the audit export. The administration interface is not reachable from the public internet.

## F. Data, audit and operations

### IDP-21 — Residency of identity data per country

**Must. Evidence.** Identity data (accounts, credentials, sessions, sign-in logs, backups) for a national environment is stored and processed only where that environment's data residency settings allow (`national.environments`, ADR-0026), like the tenant data the identity serves. In practice: one customer provider per data plane region, or a product that pins each tenant's identities to a chosen region. The staff provider's location follows THYRON's own policy. Evidence: the locations and sub-processors per country.

### IDP-22 — Audit export

**Must. Evidence.** Sign-ins and failures, factor enrolment and removal, recovery, account changes and administrative changes are exported in a machine-readable form (API or stream) to the deployment's log pipeline, with times from a synchronised clock, and kept for the deployment's retention period. THYRON's own audit chain records what happens inside the platform; the provider's events complete it for sign-in.

### IDP-23 — Availability, clock and key publication

**Should. Evidence.** Availability at least that of the API (NFR availability objectives), synchronised clocks (core-api tolerates `OIDC_CLOCK_TOLERANCE_SECONDS`), and a cacheable discovery document and key set, so tokens already issued keep working through a short outage of the provider.

### IDP-24 — Languages and scripts

**Must. Evidence.** Sign-in, enrolment and recovery pages are available in the languages of the countries served, honour `ui_locales` (the applications send it) and display right-to-left scripts correctly. No language is assumed: each deployment lists its own.

### IDP-25 — Standards conformance and security maintenance

**Should. Evidence.** OpenID certification (or the OpenID conformance suite's results) for the profiles used, a published security-advisory process, and fixes within the times of NFR-SE-05.

---

## Accepting a candidate

A candidate is accepted for a deployment when the checker, run with `--probe` against both realms of a staging copy configured as production, reports **no failed check**, and the evidence for every requirement marked partly or evidence is recorded with the report (the release-gate evidence of the launch jurisdiction). The tokens used are deleted afterwards. See the [checker's README](../../tools/idp-conformance/README.md) for the procedure.

## References

RFC 6749, 7009, 7519, 7523, 7636, 7638, 8176, 8252, 8705, 9068, 9470, 9700; OpenID Connect Core 1.0, Discovery 1.0, RP-Initiated Logout 1.0; OpenID EAP ACR values; [08 Security](../spec/08-security.md); [20 NFR](../spec/20-non-functional-requirements.md) NFR-SE-01, NFR-SE-05, NFR-SE-09, NFR-SE-10; [21 Threat model](../spec/21-threat-model.md) THR-001, THR-002; ADR-0025 (staff sign-in), ADR-0038 (applications).
