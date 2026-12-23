# Development sign-in provider (`tools/dev-idp`)

**For local development and tests only. Never for real people, real data or any shared environment.**

A minimal OpenID Connect provider for THYRON's browser applications, so the
web apps and the end-to-end suite can sign in through the real
authorisation-code flow with PKCE against a local core API. Production uses
the identity provider each deployment chooses (the customer's, or the one
THYRON operates for a shared cloud); this tool is not a candidate for that.

What it does:

- discovery (`/.well-known/openid-configuration`), keys (`/jwks`), `/authorize`, `/token`, `/logout`;
- the authorisation code flow for a **public** browser client, **PKCE S256 only** (`plain` and no PKCE are refused);
- exact redirect matching; redirects must point at this machine (127.0.0.1 or localhost);
- single-use codes (60 s; a replayed code is refused and revokes the tokens it produced);
- access tokens (RS256 JWT, 5 min) with the claims core-api reads (`iss`, `aud`, `sub`, `exp`, `iat`, `amr`, and when the user file has them
  `tenant_id`, `email` with `email_verified`, `name`, `locale`, `zoneinfo`), ID tokens with `nonce`;
- refresh tokens (1 h) rotated on every use; a replayed refresh token revokes the whole family;
- a sign-in page that lists the test users from a JSON file: choose one, no password.

What keeps it local:

- it refuses to start unless `THYRON_DEV_IDP=1`, and refuses `NODE_ENV=production`;
- it binds to `127.0.0.1` only (there is no option to change that);
- its signing key is generated in memory at start-up and never written anywhere.

## Session restore (M18)

Signing in sets a provider session cookie (`thyron_dev_idp_session`: HttpOnly, SameSite=Lax, on the provider's own origin, eight hours by default, `sessionSeconds`). An authorisation request with `prompt=none` is then answered with a code for the same person without a page, and without a session with `error=login_required` (OIDC Core 3.1.2.1). This is how the applications restore a session after a page reload (`packages/web-core/src/auth/oidc.ts`); no token is kept in the browser. `/logout` ends the session and clears the cookie.

## Run

```bash
THYRON_DEV_IDP=1 node tools/dev-idp/src/server.mjs --port 9410 \
  --redirect-uri http://127.0.0.1:4173/auth/callback
```

Then start core-api with `OIDC_ISSUER=http://127.0.0.1:9410`, `OIDC_JWKS_URI=http://127.0.0.1:9410/jwks`,
`OIDC_AUDIENCE=thyron-api`, and `WEB_ALLOWED_ORIGINS=http://127.0.0.1:4173`. A web app's runtime
configuration (`/config.json`) then names `"issuer": "http://127.0.0.1:9410"` and `"clientId": "thyron-web-dev"`.

Options: `--users FILE` (default `users.json` here), `--port`, `--audience` (default `thyron-api`),
`--client-id` (default `thyron-web-dev`), `--redirect-uri` and `--post-logout-uri` (repeatable).

`users.json` holds the subjects of the database test fixtures (`database/tests/fixtures/seed.sql`), with
different locales and time zones so the applications are exercised beyond one country, and one user
without a second factor (the API answers `auth.mfa_required`). Add users as needed; synthetic people only.

From code (the end-to-end suite does this): `import { startDevIdp } from 'tools/dev-idp/src/idp.mjs'`.

## Test

```bash
cd tools/dev-idp && npm test
```
