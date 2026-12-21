# ADR-0028: Account control plane: lifecycle rules in the database, platform tokens only in a credential vault, and connectors configured from official developer registrations (M5)

[← ADR index](README.md)

| Field | Value |
|---|---|
| Status | Accepted (owner decision D-16, 2026-12-21; implemented in M5) |
| Date | 2026-12-21 |
| Reconciliation item | — (adds operations to F's Accounts paths, see decision 6) |
| Deciders | THYRON owner (D-16), on THYRON engineering's proposal |

## Context

Milestone M5 builds the account control plane ([04 §1–7](../04-accounts-connectors-publishing.md), [08 §5](../08-security.md)). Customers register their official accounts, prove they own them, connect them through each platform's own consent, keep them healthy and revoke them. Acceptance tests F-006 (registration starts pending), F-007 (authorisation gives a valid connection) and S-003 (a revoked token gives no further access) must pass.

Before M5 the account tables (migration 0005) existed, but the application role could write any column. It could set an account verified, mark it connected without an authorisation, or keep it connected after revocation. Nothing held platform tokens: the database stored only a `vault://` reference, and no vault existed.

## Decision

1. **The account lifecycle is enforced in the database** (migration 0016):
   - Only a tenant owner, or a client administrator of the account's workspace, registers or changes an account, and only where the workspace holds the `comms_ops` module and the platform is not suspended. The database records who registered it.
   - An account starts `pending` and `disconnected`. The application cannot write the ownership status at all.
   - Connection status moves only along allowed transitions. An account becomes `connected` only with:
     - verified ownership;
     - an active, unexpired authorisation;
     - a platform THYRON has made `available` globally;
     - a platform the customer's country has marked `verified_available` or `restricted`.
   - The workspace, platform and platform account identity never change once set.
2. **Ownership comes only from recorded verifications.** They are append-only, and the verifier is the signed-in person, recorded by the database. The account follows the latest decision; a rejection suspends a connected account.
3. **Authorisations hold vault references, never tokens.**
   - Each account has at most one active authorisation. Its scopes and expiry never change: a refresh or a reconnection is a new authorisation.
   - Revocation and expiry are final and recorded with who and when. When the last active authorisation goes, the account leaves the connected state in the same transaction, so publishing stops at once (S-003).
   - Authorisations are never deleted.
4. **Platform tokens live only in a credential vault.**
   - The vault is a HashiCorp-Vault-compatible KV version 2 store reached over https with the service's own token. It provides encryption at rest and key management (envelope encryption with keys held in a key management service, [08 §5](../08-security.md)).
   - The application holds no key material. Tokens never reach the browser, a response, a log or an AI prompt.
   - An in-memory vault exists for tests and development; start-up refuses it in production.
5. **Consent uses OAuth 2.0 authorisation code with PKCE (S256).**
   - The one-time state is stored only as its SHA-256, lasts at most 15 minutes (10 by default) and is used once.
   - The PKCE verifier stays in the vault. The return address must be one of the configured https callback pages.
   - The code is exchanged server-side. The connector then reads the platform profile and refuses a consent given for a different account from the registered one.
6. **API.** F's `POST /accounts/{accountId}/connect` returns the consent address. M5 adds:
   - `POST /accounts/{accountId}/connect/complete`, which the callback page calls with the state and code;
   - bulk registration (all or none);
   - `GET` and `PATCH /accounts/{accountId}`;
   - an on-demand health check, `POST /accounts/{accountId}/health-checks`;
   - `GET /accounts/summary`;
   - the rate-limit registry: staff write it (`POST /global/platforms/{platformId}/rate-limits`, `PATCH /global/rate-limits/{rateLimitId}`) and everyone reads it (`GET /global/rate-limits`).
   - Tenant owners hold every client-administrator account operation.
   - Revocation happens in the database first, then at the platform, then in the vault. The response says whether the platform confirmed it.
7. **Connectors come only from official developer registrations.**
   - Each platform's connector is configured from `CONNECTOR_<PLATFORM>_*` settings: endpoints, client id, client secret and approved scopes. Nothing is guessed or scraped.
   - A platform is connectable only when its connector is configured and THYRON platform administration has made it available. Until then, `409 accounts.connector_not_configured` or `accounts.platform_not_available`.
   - Customers can request only the approved scopes.
8. **Health.**
   - Health is recorded only through `accounts.record_health()`. It keeps the account's last health, and expires the authorisation when the permission was lost or the token has expired.
   - An on-demand check refreshes a token that expires within 24 hours. Without a refresh token it reports `token_expiring`.
   - Scheduled checks are run by the workers (M8).

## Consequences

- Neither a defect in the API nor a direct database write by the application can produce a verified or connected account that does not meet the rules.
- Operating THYRON needs a vault, one developer registration per platform, and each platform's own review of THYRON's application. Until those exist, no account on that platform can be connected. That is intended: official APIs only ([04 §6](../04-accounts-connectors-publishing.md)).
- Refreshing a token makes a new authorisation and expires the old one, so the history shows every token's life.
- A replaced token is destroyed in the vault but not revoked at the platform, because at some platforms revoking ends the whole grant, the new token included.

## Alternatives considered

- **Encrypting tokens in the database with an application key.** Rejected: it puts key material in the application and the tokens in every database backup.
- **Letting the browser receive the platform's redirect with the token (implicit flow).** Rejected: tokens would reach the browser, and the implicit flow is deprecated.
- **Built-in connector endpoints for each platform.** Rejected for now: the endpoints, scopes and review rules belong to each platform's programme, and they change. Configuration taken from THYRON's own registration avoids guessing them.
