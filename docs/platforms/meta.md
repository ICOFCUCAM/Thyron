# Meta: Facebook Pages and Instagram

[← Platforms](README.md)

One Meta app serves both Facebook Pages and Instagram professional accounts (an Instagram account connected through the Facebook page it is linked to).

| | |
|---|---|
| THYRON profiles | `meta-facebook-pages` (setting `CONNECTOR_FACEBOOK_PROFILE`), `meta-instagram` (`CONNECTOR_INSTAGRAM_PROFILE`) |
| Permissions THYRON asks for | Facebook: `pages_show_list`, `pages_read_engagement`, `pages_manage_posts`. Instagram: `instagram_basic`, `instagram_content_publish`, `pages_show_list`, `pages_read_engagement` |
| Official pages to check | developers.facebook.com: "Manually Build a Login Flow", "Pages API: Posts", "Instagram Platform: Content Publishing", "Rate Limiting", "App Review", "Business Verification" |

Facts recorded 2026-12-23 from memory of Meta's documentation; check each against the official pages.

## Steps

1. **Meta business portfolio.** At business.facebook.com, create (or use) THYRON's business portfolio with the legal company name, address and website. Start **Business Verification** (Security Centre): upload the company documents. This can take days.
2. **Developer account.** At developers.facebook.com, sign in with the THYRON platforms account and register as a developer (phone verification).
3. **Create the app.** "Create app", use case **"Manage everything on your Page"** (and add Instagram publishing), type **Business**, attach it to THYRON's business portfolio. Name it "THYRON".
4. **Basic settings.** App domains: THYRON's domain. Privacy policy address, terms address, user data deletion address or instructions, app icon, category, contact e-mail.
5. **Facebook Login for Business / Facebook Login settings.** Under "Valid OAuth Redirect URIs", enter each deployment's callback address (README §1.4). Keep "Use Strict Mode for redirect URIs" on. Keep "Client OAuth login" and "Web OAuth login" on, "Login from devices" off.
6. **API version.** In the app's settings, note the **API version** the app uses (for example `v21.0`; whatever Meta shows). Send it to engineering: it becomes `CONNECTOR_FACEBOOK_API_VERSION` and `CONNECTOR_INSTAGRAM_API_VERSION`. Meta retires each version about two years after release; engineering moves to a new one before then.
7. **Test mode (no review needed).** Keep the app in **Development** mode. Under App roles, add the THYRON people who will test as Developers or Testers. Create THYRON's test Facebook page (and, for Instagram, a professional Instagram account linked to that page). Only people with a role on the app can connect while the app is in Development mode.
8. **Send back** (README §2): app id (not secret), API version, the business verification status. Enter the **app secret** (Settings → Basic → App secret) in the secret store yourself as `CONNECTOR_FACEBOOK_CLIENT_SECRET` and `CONNECTOR_INSTAGRAM_CLIENT_SECRET`.
9. **First test post.** In the THYRON test environment: register the test page with its page id, record ownership, connect (Meta's consent screen lists the permissions), write a post, a second person approves it, publish. Check it on the page; withdraw it in THYRON and check it is gone.
10. **App Review** (to serve customers). Request **Advanced Access** for each permission above, with the screen recording and descriptions (README §4). Business Verification must be complete. Then switch the app to **Live**.

## What THYRON does with it

- The person connecting signs in at Facebook and allows THYRON for their page. THYRON exchanges the code on its server for a long-lived user token (about 60 days), stored in the credential vault only. Meta gives no refresh token: before it expires, THYRON's health check reports "token expiring" and someone reconnects the page.
- Each post is made with the **page's** token, read fresh with the user token, so if the person loses their page role or removes THYRON, publishing stops at once.
- Facebook: text posts (`/{page-id}/feed`), take-down on withdrawal. Photos and videos are not built yet.
- Instagram: images or video only, in two steps (a media container, then publish). THYRON content holds no media yet, so Instagram posts are refused with "media required" until it does. The Instagram API does not delete posts: a withdrawn post is removed in the Instagram app.
- There is no idempotency key at Meta. If an answer is lost after posting, THYRON reads the page's newest posts and matches the exact text before ever posting again.
- Limits: Meta's per-page rate limits (THYRON waits for the time Meta gives) and, on Instagram, 100 API posts per account per 24 hours.
