# Guide: a managed cloud identity provider

[← Identity providers](README.md)

One of three candidate kinds for the production identity provider; **not a recommendation**, and no product is named. A managed (software-as-a-service) identity provider is run by its vendor; THYRON configures tenants, applications and policies in it. Products differ in names and in what they can put in a token, so this guide lists what to set up and what to look for, requirement by requirement, and leaves the decision to the [conformance checker](../../tools/idp-conformance/README.md) and the evidence.

## 1. Before choosing

Ask the vendor, in writing, for each country THYRON would serve (IDP-21):

- the regions where identity data (accounts, credentials, sessions, logs, backups) is stored and processed, whether a tenant can be pinned to one, and the sub-processors;
- how long sign-in logs are kept and how they are exported (IDP-22);
- the availability commitment and the security-advisory and patching process (IDP-23, IDP-25);
- whether access tokens can carry the sign-in methods (`amr`) or a level of assurance (`acr`), `auth_time`, a custom audience and a custom claim (IDP-09, IDP-11). Some products put the methods only in the ID token, or only after a custom rule or action adds them; without one of `amr` or `acr` in the access token the API cannot see the second factor and refuses every sign-in.

A data-residency gap is a blocker for that country, not a configuration detail: the customer identity provider must be where the national environment's residency settings allow.

## 2. Set-up

| Step | What to set | Requirement |
|---|---|---|
| Two tenants (or directories, pools) | One for customers per residency area, one for THYRON staff, administered separately; staff never on the customer tenant | IDP-19, IDP-21 |
| API resource | Identifier (audience) `thyron-api` in the customer tenant, `thyron-global-admin` in the staff tenant; JWT access tokens signed with RS256, PS256 or ES256 | IDP-05, IDP-06 |
| Browser applications | `thyron-client-portal`, `thyron-agency-portal` (customers), `thyron-global-admin` (staff): single-page / public applications, authorisation code with PKCE S256 only, implicit and password grants off, exact redirect and post-logout addresses (`<app>/auth/callback`, `<app>/`), allowed web origins the app's address | IDP-02, IDP-03, IDP-04 |
| Service account | The deployment reporter: machine-to-machine application with private-key JWT authentication if the product offers it; otherwise record why not and keep the secret only in the secret store | IDP-04 |
| Multi-factor policy | Required for every customer sign-in; offer security keys and passkeys (WebAuthn) and an authenticator app; SMS and voice off if the product allows | IDP-11, IDP-12 |
| Staff policy | Security keys or passkeys only; no fallback factor; enrolment by a second person | IDP-12, IDP-17 |
| Token claims | `amr` (or `acr`) and `auth_time` in the access token; `email` and boolean `email_verified`; if people belong to several tenants, the tenant claim (often namespaced, for example `https://<your domain>/tenant_id`) | IDP-09, IDP-11 |
| Lifetimes | Access tokens 5 to 15 minutes; sessions idle 30 min and absolute 12 h for customers, 15 min and 12 h for staff; refresh-token rotation with reuse detection, refresh tokens bounded by the session | IDP-10, IDP-16 |
| Sign-out | RP-initiated logout with exact post-logout addresses; token revocation endpoint if offered | IDP-15 |
| Protection | Brute-force and credential-stuffing protection, breached-password detection, bot protection on sign-up and recovery | IDP-14 |
| Recovery | No recovery that removes the second factor by e-mail alone; factor replacement by an administrator after identity verification | IDP-17 |
| Sign-up | Off, or with e-mail verification and second-factor enrolment at first sign-in; accounts otherwise created by invitation (THYRON's invitations need a verified e-mail address) | IDP-18 |
| Log export | Stream sign-in and administrative events to the deployment's log pipeline, for the retention the deployment decides | IDP-22 |
| Languages | The launch country's languages on every page, right-to-left where needed | IDP-24 |

## 3. core-api and web settings

| Setting | Value |
|---|---|
| `OIDC_ISSUER`, `OIDC_JWKS_URI` | the customer tenant's issuer exactly as its discovery document names it (trailing slash included or not) and its key set |
| `OIDC_AUDIENCE` | `thyron-api` |
| `OIDC_MFA_AMR_VALUES` | the `amr` values the product writes for a second factor (read them from a captured token; some products write `mfa`, others the method) |
| `OIDC_MFA_ACR_VALUES` | if the product reports assurance in `acr` instead: the values meaning multi-factor; then set `OIDC_MFA_AMR_VALUES` to what remains acceptable, or empty |
| `OIDC_TENANT_CLAIM` | the tenant claim's name, if namespaced |
| `PLATFORM_OIDC_*` | the staff tenant's issuer, key set and `thyron-global-admin`; `PLATFORM_OIDC_MFA_AMR_VALUES` (or `_ACR_VALUES`) phishing-resistant values only; `PLATFORM_OIDC_MAX_AUTH_AGE_SECONDS` |
| Web image | `THYRON_OIDC_ISSUER`, `THYRON_OIDC_CLIENT_ID`; `THYRON_OIDC_AUDIENCE` if the product needs the audience in the authorisation request; `THYRON_OIDC_SCOPES` if it does not know `offline_access`, or on Keycloak, which needs `profile email` ([guide-keycloak.md](guide-keycloak.md)); `THYRON_OIDC_MFA_ACR_VALUES` if step-up is asked by `acr_values`; `THYRON_CSP_CONNECT_EXTRA` if the token endpoint is on another host |

## 4. Checking it

Create, in each tenant, conformance applications next to the real ones with the same API audience and a loopback redirect `http://127.0.0.1:8976/auth/callback` (the capture helper's): one with the production policy, and one with a policy that asks for the password only (staff: also one with an authenticator-app code), so the checker has tokens the API must refuse. Capture tokens with synthetic test people, run the checker with `--probe`, record the evidence, then delete the conformance applications, the test people and the token files. A product that cannot create a weaker policy for one application cannot give the "refused without the factor" evidence that way; record instead a token from a person who has not enrolled a factor, if the product issues one, or the vendor's statement, and mark IDP-11 accordingly.

Nothing in this guide was verified against a managed product: none was chosen or available.
