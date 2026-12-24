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
