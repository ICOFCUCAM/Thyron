# YouTube

[← Platforms](README.md)

| | |
|---|---|
| THYRON profile | `youtube-data-v3` (setting `CONNECTOR_YOUTUBE_PROFILE`) |
| Permissions (scopes) | `…/auth/youtube.upload`, `…/auth/youtube.readonly`, `…/auth/youtube.force-ssl` (all under `https://www.googleapis.com`) |
| Official pages to check | developers.google.com: "Using OAuth 2.0 for Web Server Applications", "YouTube Data API: Upload a Video", "Quota costs", "videos.insert", and the "YouTube API Services Audit and Quota Extension Form" |

Facts recorded 2026-12-23 from memory of Google's documentation; check each against the official pages.

## Steps

1. **Google Cloud project.** At console.cloud.google.com, with THYRON's platforms account (ideally inside THYRON's Google Cloud organisation), create a project "thyron-youtube".
2. **Turn on the API.** APIs and Services → Library → **YouTube Data API v3** → Enable.
3. **Consent screen.** APIs and Services → OAuth consent screen (Google Auth Platform → Branding/Audience): user type **External**; app name "THYRON", support e-mail, logo, THYRON's home page, privacy policy and terms addresses, authorised domain (THYRON's domain, verified in Google Search Console). Add the three scopes above. Keep the publishing status **Testing** for now and add THYRON's test Google accounts as **test users** (up to 100).
4. **Credentials.** Credentials → Create credentials → **OAuth client ID** → type **Web application**, name "THYRON". Under "Authorised redirect URIs" add each deployment's callback address (README §1.4).
5. **Send back** (README §2): the client id (ends in `.apps.googleusercontent.com`). Enter the **client secret** in the secret store as `CONNECTOR_YOUTUBE_CLIENT_SECRET`. Leave `CONNECTOR_YOUTUBE_VISIBILITY` unset (private) until step 7.
6. **Test mode.** Create THYRON's test YouTube channel with a test user account. Videos uploaded by an unverified project are locked **private** by YouTube, which is the test mode. While the consent screen is in Testing, connections must be renewed every 7 days.
7. **Verification and audit** (to serve customers, and to publish anything but private videos):
   - Google **OAuth verification** of the sensitive scopes: submit from the consent screen (screen recording, scope justification, verified domain).
   - The **YouTube API Services audit and quota extension** form: describe THYRON, show the screens; this lifts the private-only lock and can raise the daily quota.
   After both, set `CONNECTOR_YOUTUBE_VISIBILITY` to `unlisted` or `public` as the owner decides.

## What THYRON does with it

- The connection asks for offline access, so Google gives a refresh token; access tokens last about an hour. Refreshing happens at an account health check; the scheduled refresh worker is not built yet, so until it is, run a health check on the account before publishing (it also refreshes a token that has already expired).
- YouTube takes **videos only**. THYRON content holds no media yet, so YouTube posts are refused with "media required" until it does; the upload itself (a resumable upload of the file from THYRON's media store) is built and tested against the simulator.
- The video's title is the content's title; the description is the approved text. YouTube refuses `<` and `>`, so such text is refused before upload.
- Quota: 10,000 units a day per project by default, and an upload costs many units (1,600 when recorded), so only a few uploads a day until the quota is raised. When the quota is used up, THYRON waits and tries again.
- A lost answer after an upload is never re-uploaded automatically: THYRON searches the channel's newest videos for the title, and if it does not find it, a person checks (YouTube's search can lag behind an upload).
