# LinkedIn organisation pages

[← Platforms](README.md)

| | |
|---|---|
| THYRON profile | `linkedin-community-management` (setting `CONNECTOR_LINKEDIN_PROFILE`) |
| Permissions (scopes) | `w_organization_social`, `r_organization_social`, `rw_organization_admin` |
| Official pages to check | learn.microsoft.com/linkedin: "Authorization Code Flow (3-legged OAuth)", "Posts API", "Community Management API", "LinkedIn Marketing API Versioning" |

Facts recorded 2026-12-23 from memory of LinkedIn's documentation; check each against the official pages.

## Steps

1. **THYRON's LinkedIn page.** THYRON needs its own LinkedIn company page, with the people doing the registration as its **super administrators**. This page is also the test page.
2. **Create the app.** At linkedin.com/developers, "Create app": name "THYRON", the THYRON company page, privacy policy address, logo.
3. **Verify the app.** On the app's Settings tab, "Verify": a super administrator of THYRON's page approves the link.
4. **Request the product.** On the Products tab, request **Community Management API**. LinkedIn asks for a use-case form (what THYRON does, for which organisations, with screenshots). Access starts at the **Development tier**: enough to post to pages where your own people are administrators, i.e. THYRON's test page.
5. **Auth settings.** On the Auth tab, under "Authorized redirect URLs for your app", add each deployment's callback address (README §1.4). Check that the OAuth 2.0 scopes listed include the three above.
6. **API version.** LinkedIn's API is versioned by month (`YYYYMM`, for example `202511`). Ask engineering to pick a current one, or take the newest listed in "LinkedIn Marketing API Versioning"; it becomes `CONNECTOR_LINKEDIN_API_VERSION`. Versions are retired after about a year, so it is renewed periodically.
7. **Send back** (README §2): client id, the scopes granted, the tier (Development or Standard). Enter the **client secret** (Auth tab, "Primary Client Secret") in the secret store as `CONNECTOR_LINKEDIN_CLIENT_SECRET`.
8. **First test post.** In the THYRON test environment: register THYRON's page with its organisation id (the number in the page administrator's address, or `urn:li:organization:<number>`), record ownership, connect, write, approve by a second person, publish, check, withdraw.
9. **Standard tier** (to serve customers' pages): apply from the Products tab with the screen recording (README §4). LinkedIn reviews it.

## What THYRON does with it

- The connection signs in a page administrator; THYRON checks that this person administers the registered organisation page, and refuses the connection otherwise.
- Access tokens last about 60 days. Refresh tokens are given only to apps LinkedIn enables for them: without one, THYRON's health check reports "token expiring" and someone reconnects.
- Text posts up to 3,000 characters, posted as the organisation, with LinkedIn's reserved characters (such as `#`, `@`, brackets) escaped so the text appears exactly as approved; take-down on withdrawal.
- No idempotency key at LinkedIn: after a lost answer, THYRON reads the organisation's newest posts and matches the exact text before ever posting again.
- Images and videos are not built yet.
