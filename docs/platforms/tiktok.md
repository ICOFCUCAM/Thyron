# TikTok

[← Platforms](README.md)

| | |
|---|---|
| THYRON profile | `tiktok-content-posting` (setting `CONNECTOR_TIKTOK_PROFILE`) |
| Permissions (scopes) | `user.info.basic`, `video.publish`, `video.list` |
| Official pages to check | developers.tiktok.com: "Login Kit for Web", "Content Posting API: Direct Post", "Content Sharing Guidelines", "Manage User Access Tokens", "Sandbox" |

Facts recorded 2026-12-23 from memory of TikTok's documentation; check each against the official pages.

## Steps

1. **Developer account.** At developers.tiktok.com, sign up with THYRON's platforms account and create an **organisation** for THYRON (legal name, website).
2. **Create the app.** "Manage apps" → Connect an app: name "THYRON", icon, category, description, terms and privacy addresses, platform **Web** with THYRON's website.
3. **Products.** Add **Login Kit** (redirect URI: each deployment's callback address, README §1.4) and **Content Posting API** with **Direct Post** turned on. Add the three scopes above.
4. **Verify the media address.** TikTok fetches videos and photos from THYRON's own address. Under the Content Posting API, verify the domain or URL prefix of THYRON's media store (engineering gives it to you once the media store exists).
5. **Sandbox (test mode).** Create a **Sandbox** for the app and add THYRON's test TikTok account as a target user (up to 10). Until the app is audited, posts can only be **private** (`SELF_ONLY`), which is what THYRON uses by default.
6. **Send back** (README §2): the **client key** (not secret), the sandbox or production status. Enter the **client secret** in the secret store as `CONNECTOR_TIKTOK_CLIENT_SECRET`. Leave `CONNECTOR_TIKTOK_VISIBILITY` unset (private) until step 7.
7. **Review and audit** (to serve customers and post publicly): submit the app for review (screen recording of connecting and posting, README §4), then the **Direct Post audit** against TikTok's Content Sharing Guidelines. TikTok requires the posting screen to show the creator's name and privacy choices before posting; this is a requirement on THYRON's publishing screen, to be built before the audit. After the audit, set `CONNECTOR_TIKTOK_VISIBILITY` as the owner decides.

## What THYRON does with it

- Access tokens last 24 hours and refresh tokens about a year. Refreshing happens at an account health check; the scheduled refresh worker is not built yet, so until it is, run a health check on the account before publishing (it also refreshes a token that has already expired).
- TikTok takes **a video or photos only**. THYRON content holds no media yet, so TikTok posts are refused with "media required" until it does; the posting flow (creator options, then TikTok fetching the media, then the status) is built and tested against the simulator.
- Before each post THYRON reads the creator's allowed privacy options, and refuses to post with a visibility TikTok does not offer them.
- The TikTok API does not delete posts: a withdrawn post is removed in the TikTok app.
- A lost answer is never re-posted automatically: THYRON looks for the post among the creator's videos, and if it is not there yet, a person checks (a post can still be processing).
- Limits: a few posting requests a minute per account and a daily cap of posts per creator; THYRON waits when TikTok says so.
