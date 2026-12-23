# Guide: a national or government identity provider, federated by OpenID Connect

[← Identity providers](README.md)

One of three candidate kinds for the production identity provider; **not a recommendation**, and no country or scheme is named. Many governments run a national sign-in service (a digital identity for citizens, or a government employee directory) that speaks OpenID Connect. A government customer, or a whole national environment, may require its people to sign in through it.

## 1. Direct or brokered

**Direct** — core-api trusts the national provider itself (`OIDC_ISSUER` is the national issuer). This works only if the national provider issues **access tokens for THYRON's API**: JWTs with audience `thyron-api`, `sub`, `amr` or `acr`, `auth_time`, signed with an allowed algorithm, for THYRON's public clients with PKCE (requirements IDP-02 to IDP-11). Most national services issue ID tokens to a registered relying party and nothing an API can verify, often require a confidential client, and cannot add THYRON's claims; then use a broker.

**Brokered** — THYRON (or the customer) runs an identity provider that meets the requirements (for example the [Keycloak templates](guide-keycloak.md)), and that provider federates the national service as an upstream OpenID Connect provider. People choose (or are sent straight to) the national sign-in; the broker receives the national ID token, links or creates the account, and issues THYRON's own access token. core-api trusts the broker. This keeps THYRON's token rules, session limits, logout and audit in one place whatever the national service supports.

The rest of this guide is about the brokered form.

## 2. What the national service must give the broker

| Need | Why | Requirement |
|---|---|---|
| A registration for the broker as relying party (usually a confidential client with a private-key JWT or mutual TLS), code flow with PKCE where offered | The broker, not the browser, talks to the national service | IDP-02, IDP-04 |
| A **level of assurance** (`acr`) or methods (`amr`) in the ID token, and `auth_time` | The broker must know the national sign-in used a second factor, and pass that on | IDP-11, IDP-13 |
| A stable subject: public or pairwise `sub` that never changes for the person within THYRON's registration | Accounts are linked by it; a national subject that changes would create a second account | IDP-09 |
| `acr_values` and `prompt=login` honoured | Step-up after `auth.mfa_required` | IDP-13 |
| Logout (RP-initiated, back-channel if offered) | Signing out of THYRON can end the national session where the scheme allows | IDP-15 |
| Its key set published and rotated without notice periods that break sign-in | The broker verifies the national tokens | IDP-07, IDP-08 |
| Where its data is processed, and what it logs about THYRON's use | Residency and audit of the whole chain | IDP-21, IDP-22 |

The national scheme's own terms (who may register, whether the subject may be stored, whether a national identity number may be received at all) are a legal question for that country's counsel; put it in the country's legal question pack (`docs/legal-review/jurisdictions/`).

## 3. Broker configuration

- **Pass the assurance on.** The THYRON access token must show the national second factor in a way core-api reads. Either the broker writes `amr` (for example `mfa`) when the national `acr` says high assurance, or it copies the national `acr` into its own token and core-api lists that value in `OIDC_MFA_ACR_VALUES` (for example the scheme's "substantial" or "high" level identifier). How to map an upstream claim into the issued token depends on the broker product and version; check the result with the checker, never by reading the configuration.
- **Refuse low assurance.** A national sign-in at a level without a second factor must not become a THYRON multi-factor token. If the national service cannot report its level, require a second factor at the broker after the national sign-in.
- **No fallback password.** For people who must use the national sign-in, do not let the broker offer a local password or an e-mail reset as an alternative route (IDP-17).
- **Account linking.** Link the national subject to an existing THYRON account only through an invitation the person accepts, never by matching an e-mail address the national service may not have verified (`email_verified` must be true and come from the scheme).
- **Staff.** THYRON staff do not sign in through a national service: the staff provider stays THYRON's own (IDP-19).
- **Residency.** The broker for a national environment runs where that environment allows (IDP-21).

## 4. core-api settings

As for the broker (see the [Keycloak guide](guide-keycloak.md#3-core-api-and-web-settings-for-this-configuration)), plus `OIDC_MFA_ACR_VALUES` when the assurance level is carried in `acr`, and `OIDC_MAX_AUTH_AGE_SECONDS` if the customer requires a recent national sign-in for every session.

## 5. Checking it

Run the checker against the **broker** (the issuer core-api trusts), with tokens captured from synthetic or official test identities of the national scheme's test environment: one at high assurance (expect accepted) and, if the test environment offers it, one at a level without a second factor (expect `mfa_required`). Record with the evidence the national scheme's registration, its assurance levels and its data processing terms.

Nothing in this guide was verified against a national service: none was available here.
