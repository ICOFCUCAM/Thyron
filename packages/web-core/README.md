# @thyron/web-core

The browser foundation of the THYRON applications (M13): the typed API client, OIDC sign-in and the locale. No React; the React bindings are in [`@thyron/ui`](../ui/README.md). Nothing country-, customer- or language-specific is compiled in: a test fails if a country, currency, language tag, time zone or data region appears in `src/` (English is only the fallback catalogue).

## Runtime configuration

Each deployment serves `/config.json` next to the application:

```json
{ "apiBaseUrl": "https://api.example/api/v1", "issuer": "https://id.example", "clientId": "client-portal",
  "audience": "https://api.example", "redirectUri": "https://app.example/auth/callback", "scopes": ["profile", "email", "offline_access"], "mfaAcrValues": "mfa" }
```

`loadRuntimeConfig()` fetches and checks it (https, or http on a loopback host; no secrets: the application is a public client).

## API client

```ts
const api = createApiClient({ baseUrl: cfg.apiBaseUrl, getAccessToken: auth.getAccessToken, onTokenExpired: auth.renew,
  onMfaRequired: () => auth.signIn({ stepUp: true }), getWorkspaceId: () => currentWorkspace });
const me = await api.get('/identity/me');                                   // the envelope's data, typed from the contract
const item = await api.get('/content/{contentId}', { path: { contentId } });
await api.post('/publishing/jobs', { body, idempotencyKey: submissionKey }); // Idempotency-Key where the contract requires it
for await (const pack of api.paginate('/global/language-packs')) { … }       // follows meta.next_cursor
```

- Types come from `packages/contracts/openapi/thyron-api-v1.yaml` (read only) through `openapi-typescript`, with an operation table for run-time facts (idempotency, workspace scope, paging). Regenerate with `npm run generate -w packages/web-core`; a test fails when the files are out of date.
- Errors are `ApiError` (`code`, `status`, `title`, `detail`, `requestId`, `fieldErrors`, `retryAfterSeconds`, `authenticateChallenge`, `mfaRequired`). Client-side failures use `client.*` codes.
- Retries: GET, and requests carrying an `Idempotency-Key`, on network errors, 408, 429 (honouring `Retry-After` up to 30 s), 502, 503 and 504; three attempts in all. Other writes are never repeated.
- Headers sent: `Authorization`, `Content-Type`, `Idempotency-Key`, `X-Request-Id`, `X-Workspace-Id` (the CORS allow-list) and `Accept`. Nothing logged contains a header, body or query string.

## Sign-in

`createAuth(cfg)` runs the authorisation code flow with PKCE (S256) as a public client through [oauth4webapi](https://github.com/panva/oauth4webapi). Tokens are held in memory only; the PKCE verifier, state and nonce are kept in `sessionStorage` for the redirect and removed on return. Renewal uses the refresh token before expiry; without one the session ends at expiry. `initialise(location.href)` completes the callback at `<origin>/auth/callback`; `signIn({ prompt: 'none' })` restores a session after a reload where the identity provider allows it; `signIn({ stepUp: true })` asks for `mfaAcrValues` after `auth.mfa_required`.

## Locale

`resolveLocale({ environment, languagePacks, userLanguage, userTimeZone, browserLanguages })` picks the language among those the national environment offers (its `languages`, `time_zones` and `currency`, see `settingsFromPackage`), the direction from the language pack, and the time zone. `createFormatters(locale)` formats dates and times in that zone, numbers, percentages, lists, relative times and money (`money(amount, currency)` and `moneyMinor(minor, currency)` always take the currency; `environmentMoney` uses the environment's and refuses if it has none). `createTranslator` formats ICU messages with fallback from region to base language to English; `compareCatalogues` reports missing keys.
