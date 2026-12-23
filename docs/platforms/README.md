# Social platforms: THYRON's developer registrations

[← Documentation](../spec/README.md) · Specification [04](../spec/04-accounts-connectors-publishing.md)

THYRON publishes to a customer's official page or channel only through the platform's own developer programme. For that, THYRON (not each customer) registers once with each platform as a developer and creates an **app**: the platform then gives THYRON an **app id** (also called client id or client key) and an **app secret** (client secret). Customers later connect their own pages to that app with the platform's usual "Allow THYRON to post for this page" screen.

No platform is registered yet, and **which platforms come first is an open owner decision** (roadmap §2.3, M17). These guides do not choose; each one says what that platform asks for, so you can compare them.

| Platform | Guide | Test mode available without review | Publishes from THYRON today |
|---|---|---|---|
| Facebook Pages | [meta.md](meta.md) | Yes (app in Development mode, your own test page) | Text posts |
| Instagram professional accounts | [meta.md](meta.md) | Yes (same Meta app) | Connects; posts need images or video, which THYRON content does not hold yet |
| X | [x.md](x.md) | No sandbox; a protected THYRON test account | Text posts |
| LinkedIn organisation pages | [linkedin.md](linkedin.md) | Yes (Development tier, THYRON's own page) | Text posts |
| YouTube | [youtube.md](youtube.md) | Yes (private uploads, up to 100 listed testers) | Connects; uploads need a video, which THYRON content does not hold yet |
| TikTok | [tiktok.md](tiktok.md) | Yes (Sandbox; private posts only until audited) | Connects; posts need a video or photos, which THYRON content does not hold yet |

**Please note.** The platform facts in these guides were written from THYRON engineering's knowledge of each platform's public documentation on 2026-12-23; the platforms' developer sites could not be opened while writing. Platforms change their screens, scope names, limits and review rules often. Each guide links the official pages; whoever does the registration checks each step there, and tells engineering what differed, so the profile in `services/core-api/src/accounts/platforms/profiles.ts` can be corrected and marked as checked (`facts.verified`).

---

## 1. Before you start (once, for all platforms)

1. **A THYRON company identity the platforms can check.** Most platforms ask for the legal company name, a business address, a website on THYRON's own domain, a **privacy policy** page and **terms of service** page on that website, and a contact e-mail address on the domain. Meta and Google also verify the business with official documents (certificate of incorporation, a utility bill or bank statement with the address).
2. **A shared THYRON mailbox** for developer accounts (for example a "platforms@" address on THYRON's domain), not a personal one, protected with two-step sign-in. Keep the recovery codes in THYRON's password manager.
3. **Test accounts**, owned by THYRON, on each platform you register with: a test Facebook page, a test LinkedIn page, a YouTube channel, a TikTok account and an X account. They publish only test posts, and stay private where the platform allows it.
4. **The callback addresses (redirect URIs).** Each platform asks which addresses it may send a person back to after they allow THYRON. Give it exactly the callback address of every THYRON deployment that will connect accounts, character for character:

   | Deployment | Callback address to register |
   |---|---|
   | Each deployment | `https://<the deployment's application address>/accounts/connect/callback` |
   | Test environment (once it exists) | its application address followed by `/accounts/connect/callback` |

   The application address is the one people open THYRON on (for a deployment, the `OAUTH_REDIRECT_URIS` setting in its configuration lists it). Engineering gives you the exact list for the deployments that exist when you register; a deployment added later means adding its address at each platform.

## 2. What to send back, and how

When a platform has given THYRON an app, two kinds of information come out of it:

| What | Examples | How it reaches THYRON |
|---|---|---|
| **Not secret** | which platform, the app id / client id / client key, the scopes (permissions) the platform approved, the API version the app uses (Meta, LinkedIn), the review status | Send it to engineering in the normal way (e-mail or ticket). |
| **Secret** | the app secret / client secret | **Never** in chat, e-mail, a ticket, a document or the code repository. You enter it yourself into the secret store of the environment (see below), or an engineer does it with you on a call without seeing it. |

**The secret store.** Each THYRON deployment reads its platform settings from its own secret store, under the entry `thyron/connectors` (see `infra/k8s/base/secrets.yaml`). For each platform it holds:

| Setting | Value |
|---|---|
| `CONNECTOR_<PLATFORM>_PROFILE` | the profile name in the platform's guide (not secret) |
| `CONNECTOR_<PLATFORM>_CLIENT_ID` | the app id (not secret) |
| `CONNECTOR_<PLATFORM>_CLIENT_SECRET` | the app secret (**secret**) |
| `CONNECTOR_<PLATFORM>_API_VERSION` | Meta and LinkedIn only: the version the app uses |
| `CONNECTOR_<PLATFORM>_SCOPES` | only if the platform approved fewer permissions than the guide lists |
| `CONNECTOR_<PLATFORM>_VISIBILITY` | YouTube and TikTok only: who sees posts (`private` / `SELF_ONLY` until the platform's audit is passed) |

`<PLATFORM>` is `FACEBOOK`, `INSTAGRAM`, `X`, `LINKEDIN`, `YOUTUBE` or `TIKTOK`. Facebook and Instagram use the same Meta app, so the same id and secret go under both. The tokens of customers' pages never go here: THYRON keeps them in its credential vault, per account, after each customer connects.

After the settings are in, engineering restarts the deployment and THYRON's platform administration marks the platform as available, globally and for each country where it may be used (specification 04 §1). Nothing is switched on by default.

## 3. Testing a platform before review

Each guide's "test mode" section says how to post to THYRON's own test page before the platform's review: register the app, connect THYRON's test page through the THYRON test environment, write a post, have a second person approve it, publish it, check it at the platform, then withdraw it.

The same path is tested automatically against simulators of all six platforms (`services/core-api/test/support/platform-simulator.ts`, `test/integration/platform-sandbox.test.ts`): connection with PKCE, approval by a second person, publishing and the receipt, withdrawal, token refresh, a consent revoked at the platform, rate limits and an answer lost after posting (reconciled without a duplicate post). A simulator is not the platform: the first real test post on each platform is still the proof.

## 4. Platform review: what every platform asks for

- A written description of what THYRON does with each permission ("an organisation's communications staff write a post, a second person approves it, THYRON publishes it to the organisation's own page").
- A **screen recording** of that, in the test environment: sign in, connect the page (the platform's consent screen showing), write, approve, publish, and the post at the platform.
- The privacy policy and terms addresses, and a data deletion address or instructions (Meta).
- A test login for the reviewer, where asked (a THYRON test tenant with synthetic data only).

Plan for weeks, not days, per platform, and for questions coming back.
