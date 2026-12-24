# Identity providers

[← Documentation](../spec/README.md)

THYRON signs people in through OpenID Connect: customers through the customer identity provider of their data plane, THYRON staff through THYRON's own. Which product runs in production is an **open owner decision** (roadmap §2.2, M16). These documents let any candidate be checked the same way; none of them chooses one.

| Document | What it is |
|---|---|
| [requirements.md](requirements.md) | What a production identity provider must do: IDP-01 to IDP-25, each automated, partly automated or evidence |
| [guide-keycloak.md](guide-keycloak.md) | Self-hosted Keycloak: production deployment and the realm templates (`infra/identity/keycloak`), with what was verified |
| [guide-managed-cloud.md](guide-managed-cloud.md) | A managed cloud identity provider: what to ask and set up |
| [guide-national-oidc.md](guide-national-oidc.md) | A national or government provider, federated through a broker |
| [`tools/idp-conformance`](../../tools/idp-conformance/README.md) | The conformance checker and the token capture helper |

Evaluating a candidate:

1. Ask the questions in the requirements, and in the guide for its kind, starting with residency (IDP-21): a gap there rules it out for that country.
2. Set up a staging copy as production would be, with conformance clients for capturing test tokens.
3. Configure core-api for it (`OIDC_MFA_AMR_VALUES`, `OIDC_MFA_ACR_VALUES`, `OIDC_TENANT_CLAIM`, `PLATFORM_OIDC_MFA_*`, `OIDC_MAX_AUTH_AGE_SECONDS`; see the requirements).
4. Run the checker with `--probe`; collect the evidence it lists; keep both with the launch jurisdiction's release-gate evidence.

The development provider (`tools/dev-idp`) and the test site's Keycloak (`infra/test-site/id`) are not candidates: they exist for tests and synthetic data only.

## Customer single sign-on and SCIM (M21)

A tenant owner may ask for the organisation's own identity provider (OIDC or SAML) to be brokered by THYRON's Keycloak
(`IDENTITY_BROKER=keycloak`, `IDENTITY_BROKER_URL`, `IDENTITY_BROKER_REALM`, `IDENTITY_BROKER_CLIENT_ID`,
`IDENTITY_BROKER_CLIENT_SECRET` on the API; the secret stays server-side). The request names the e-mail domains it covers.
A THYRON super administrator approves or refuses it in the staff console (Single sign-on), with a note; on approval the
provider is created at the broker, and a failure is recorded, counted (`thyron_identity_federation_failures_total`) and
can be applied again.

Once the provider is active the owner may make a SCIM 2.0 token (`/api/v1/scim/v2`, Users and Groups, create, update and
deactivate). The token is shown once, stored as a SHA-256 hash, and can be revoked. SCIM never grants a role by itself:
the owner maps each SCIM group to a role and workspace, and members are reconciled from those mappings. Deactivation ends
the person's memberships.

Certified partners sign in to the partner portal through a separate issuer (`PARTNER_OIDC_ISSUER`,
`PARTNER_OIDC_AUDIENCE`, `PARTNER_OIDC_JWKS_URI`); see `apps/partner-portal/README.md`.

## Sign-in history, devices, passkeys and risk-based sign-in (M22)

**Recording.** The API records each sign-in session once, the first time it sees its token (`identity.record_sign_in`,
migration 0057): the identity provider's `sid` (or the subject and `auth_time`), the device, the methods (`amr`), whether
a second factor was used and, when the deployment's edge supplies it, the country. No network address is stored. The
device is a random identifier the browser keeps (`X-Thyron-Device`, made by `deviceId()` in `@thyron/web-core`; never a
fingerprint) with a coarse label such as "Firefox on Linux". Configuration on the API:

| Variable | Default | Meaning |
|---|---|---|
| `SIGN_IN_RECORDING` | `true` | Record sign-ins and enforce revocation. |
| `SIGN_IN_RECHECK_SECONDS` | `60` | How often a known session is checked again; a revocation takes effect within this time on other instances, at once on the instance that revoked. |
| `SIGN_IN_COUNTRY_HEADER` | unset | The header the edge sets with an ISO country code (for example `CF-IPCountry`). Unset: no country is recorded. THYRON never looks a country up from an address and uses no third-party geolocation. |

**Revocation.** In the trust centre a person ends any of their sessions or revokes a device; a client administrator or
tenant owner can do the same for the people they oversee. THYRON refuses the session at once (`auth.session_revoked`,
401) and, when the identity broker is configured, ends it at Keycloak too (`DELETE /sessions/{id}`, only after checking
that the session belongs to the person). Live broker sessions can be listed and ended directly. Counted in
`thyron_session_revocations_total`.

**Risk-based sign-in** (open owner decision; off by default). Switched on per national environment with the feature
switch `risk_based_sign_in`. When on, a sign-in from a device the person has not used before, or from a country they have
not signed in from, must be confirmed with a fresh second factor through the existing step-up (`auth.mfa_required` with
`max_age` = `APPROVAL_STEP_UP_MAX_AGE_SECONDS`), and the person is told (`security.sign_in_risk` notification, outbox event
`identity.sign_in.risk_detected`). An unknown country is never treated as unusual. Counted in `thyron_sign_in_risk_total`;
a spike raises THY-MON-60.

**Passkeys (WebAuthn) as a second factor** (open owner decision; off by default). Two switches, both needed:

1. The realm: `make_production_realms.py --customer-passkeys option` adds a WebAuthn policy (user verification required)
   so customers may register a passkey besides TOTP; `--customer-passkeys default` makes passkey registration the default
   first action instead of TOTP. Without the flag the realm is unchanged (`off`).
2. The national environment: feature switch `passkeys`. When on and the broker is configured, the trust centre's
   Passkeys tab lists the person's passkeys, removes one (with a reason, audited), and starts registration at Keycloak
   (`kc_action=webauthn-register`).

Staff realms are unchanged; phishing-resistant factors remain required for staff (IDP-12).
