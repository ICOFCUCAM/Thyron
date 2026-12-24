# THYRON status page (M22)

The public page customers check when something seems wrong: the health of each THYRON service (measured by the synthetic
journeys every few minutes), the incidents and planned maintenance THYRON staff publish from the staff console (Status
page), 90 days of history, and e-mail updates. English, French and Arabic (right to left); keyboard, screen reader,
200% zoom and phone width.

## Why a separate application

It must stay up when the product is down, has no sign-in, and serves anyone. Keeping it apart from the portals means it
can be hosted elsewhere (another provider or region), and it reads one published document only: no account, cookie,
token or tracking.

## Nothing is published until hosting is configured

Where the page is hosted is the owner's decision (D-45). Until then:

- without `/config.json` (or with one naming nothing usable) the page says it is not published yet and reads nothing else;
- the API's public routes answer `404 status.not_enabled` unless the core API sets `STATUS_PAGE_ENABLED=true` and the
  status secrets (`STATUS_LINK_SECRET`, at least 32 characters) and the worker database exist;
- the reliability worker publishes the feed only when `STATUS_PUBLISH_URL` is set.

## Configuration

`/config.json` next to the build (see `public/config.example.json`):

| Key | Meaning |
|---|---|
| `feedUrl` | Where the published feed is read: the static JSON the worker `PUT`s at `STATUS_PUBLISH_URL` (with `STATUS_PUBLISH_TOKEN`). Preferred: the page then works while the API is down. |
| `apiBaseUrl` | The core API (`…/api/v1`). The feed is read from `GET /status/feed` when there is no `feedUrl`; e-mail subscriptions need it. Add the page's origin to the API's `WEB_ALLOWED_ORIGINS`. |

Both must be https (loopback excepted, for development). The API's `STATUS_PAGE_URL` must be the page's public address:
the e-mailed links are `<STATUS_PAGE_URL>/<language>/subscription/confirm#<secret>` and `…/cancel#<secret>`; the
secret is in the fragment, which browsers never send to a server, and the page removes it after use.

The host must serve `index.html` for every path (`/<language>/…`), `/config.json` without caching, and the same
security headers as the other applications (no inline script or style is needed).

## E-mail subscriptions

Double opt-in: the API answers the same for every address (so it reveals nothing about anyone), e-mails a confirmation
link through the e-mail adapter (FlyttMail where configured) and sends updates only after confirmation, in the language
of the page the person subscribed from, for all services or the ones chosen. Unconfirmed addresses are deleted after 7
days; unsubscribing deletes the address. Staff see counts only.

## Running

```bash
npm run dev -w @thyron/status      # http://127.0.0.1:4179 (write public/config.json for a feed)
npm test -w @thyron/status
npm run build -w @thyron/status
```
