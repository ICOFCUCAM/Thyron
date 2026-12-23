# X

[← Platforms](README.md)

| | |
|---|---|
| THYRON profile | `x-api-v2` (setting `CONNECTOR_X_PROFILE`) |
| Permissions (scopes) | `tweet.read`, `tweet.write`, `users.read`, `offline.access` |
| Official pages to check | docs.x.com: "OAuth 2.0 Authorization Code Flow with PKCE", "Create a Post", "Rate limits", and the X developer portal's plans and pricing |

Facts recorded 2026-12-23 from memory of X's documentation; check each against the official pages.

## Steps

1. **Developer account.** At developer.x.com, sign in with THYRON's X account (the organisation's own, not a person's) and apply for a developer account, describing THYRON's use ("publishing official posts written and approved by the account's organisation; no automated replies, no data resale").
2. **Plan.** Choose the API plan. The plan decides how many posts per month the app may make and how much it costs; X changes plans often. Note the plan and its posting limit for engineering. *(A cost decision for the owner.)*
3. **Project and app.** In the developer portal create a Project and an App called "THYRON".
4. **User authentication settings.** Turn on OAuth 2.0. Type of app: **Web App, Automated App or Bot** (a *confidential client*). App permissions: **Read and write**. Callback URI / Redirect URL: each deployment's callback address (README §1.4). Website URL: THYRON's website. Terms and privacy addresses.
5. **Keys.** Under "Keys and tokens", OAuth 2.0 **Client ID** (not secret) and **Client Secret** (secret, shown once: enter it in the secret store as `CONNECTOR_X_CLIENT_SECRET` straight away). The older "API key and secret" and "Bearer token" are not used by THYRON.
6. **Test mode.** X has no sandbox. Use a dedicated THYRON test account with **protected posts**, so test posts are seen only by approved followers. Connect it in the THYRON test environment and run the first test post (write, approve by a second person, publish, check, withdraw).
7. **Send back** (README §2): client id, the plan and its posting limit.

## What THYRON does with it

- The connection uses OAuth 2.0 with PKCE, as X requires. Access tokens last two hours; THYRON refreshes them with the refresh token (`offline.access`), each refresh giving a new one. Refreshing happens at an account health check; the scheduled refresh worker is not built yet, so until it is, run a health check on the account before publishing (it also refreshes a token that has already expired).
- Text posts up to 280 characters (longer ones are refused before sending), and take-down on withdrawal.
- No idempotency key at X: if an answer is lost after posting, THYRON reads the account's recent posts and matches the exact text before ever posting again.
- When X says "too many requests", THYRON waits until the time X gives.
- Media upload is not built yet.
