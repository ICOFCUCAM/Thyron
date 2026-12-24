# THYRON public website (`apps/web`)

The institutional website for buyers in government, enterprise and licensed agencies. It replaces the copied acquisition-exchange site in `reference/exitos-homepage` (gap audit 2026-12-23, `docs/audit/2026-12-23/operations-website.md` part 2). The reference copy stays in the repository until the owner decides to retire it.

## What it is

- **Static HTML, no JavaScript.** Pages are React components rendered once at build time (`vite build --ssr src/render.tsx`, then `scripts/build.mjs`). The browser receives HTML, one style sheet, the self-hosted IBM Plex fonts (Plex Sans in four weights for Latin script, Plex Sans Arabic in two for Arabic; one file per script and weight, fetched only when a page uses it), the THYRON favicon and the social card. The menu on small screens and the language chooser work without scripts.
- **Every page in every language.** `/<language>/<page>/` for English, French and Arabic (right to left). No language is the default: `/` lets the visitor choose and is the `x-default` alternate. Languages carry no region, so no country is implied; dates use `en-001` (English for the world), `fr` and `ar`.
- **Text in message catalogues** (`src/messages/{en,fr,ar}.json`, one structure for all; English is the reference). A translator edits only these files. The French and Arabic texts need professional review; the footer says so.
- **No cookies, no storage, no trackers, no third-party requests** (fonts included), so the cookie notice can say the site sets none.
- **Truthful.** Content comes from specs 01, 02, 08–11, 15, 19 and the audit's evidence. Capabilities that are not complete are marked "In development" or "Planned"; a development notice says no customer environment is in production. There are no prices, price bands or financial figures, no customers, statistics, certifications, awards, testimonials or availability claims, and no country named (`test/content.test.ts` checks this).
- **Legal pages are drafts** (privacy notice, terms of use, accessibility statement, cookie notice): each carries a visible "Draft pending legal review" banner, and the facts only counsel can supply are bracketed placeholders.

Why not plain HTML files? Three languages × 16 pages need one layout and one set of catalogues; React on the server gives that with HTML escaping and the repository's existing toolchain (Vite, React, Vitest, TypeScript; D-27), while shipping none of it to the browser. Tailwind is not used: one hand-written style sheet with logical properties (for right to left) is smaller than a utility build and needs no extra dependency.

## Pages

Home, Platform, Capabilities (the six intelligence and operations modules of spec 19 plus communications operations, analytics, governance and audit, API and integration), Editions (Institutional, Enterprise, Agency, National, Sovereign), Deployment (vendor-operated, customer-operated, hybrid with the spec 11 §3.3 caveat, sovereign with its four dimensions, residency, exit), Trust and security, Responsible use (spec 11 §15, spec 19 §9), Data and governance (spec 11 §10), Partners, Procurement (pilots, routes, 1/3/5-year terms, contract documents, no prices), About, Contact, and the four draft legal pages, plus the language chooser at `/` and a multilingual 404.

## Build settings

All optional, none with a default (`src/config.ts`):

| Variable | Effect |
|---|---|
| `THYRON_WEB_SITE_URL` | Public origin (`https://…`). Enables canonical addresses, absolute language alternates, Open Graph addresses and `sitemap.xml`. |
| `THYRON_WEB_INDEXING` | `allow` lets search engines index the site (needs the site URL). Otherwise every page says `noindex` and `robots.txt` disallows everything. **Owner decision:** the name is not yet cleared (`docs/NAME-CLEARANCE.md`, RSK-026). |
| `THYRON_WEB_ENQUIRY_EMAIL` | The institutional enquiry address on the contact page. Unset: the page says enquiries go through the THYRON team and shows no address. |
| `THYRON_WEB_SECURITY_CONTACT` | `mailto:` or `https:` address for vulnerability reports. Set: `/.well-known/security.txt` (RFC 9116) is published and the trust page names it. |
| `SOURCE_DATE_EPOCH` | Build time for reproducible builds (copyright year, `security.txt` expiry). |

## Commands

```bash
npm run build -w @thyron/web        # dist/ (preview build: noindex, no sitemap)
npm test -w @thyron/web             # i18n completeness, link checker, content rules, contrast, rendering
npm run typecheck -w @thyron/web
npm run preview -w @thyron/web      # serves dist/ with nginx/nginx.conf on a free port

# Server headers, locally and in the image
THYRON_WEB_SITE_URL=http://127.0.0.1:18080 THYRON_WEB_SECURITY_CONTACT=mailto:security@thyron.example npm run build -w @thyron/web
python3 -I apps/web/test/test_nginx.py
docker build -f apps/web/Dockerfile -t thyron/web:test .
THYRON_WEB_IMAGE=thyron/web:test python3 -I apps/web/test/test_nginx.py

# Browser tests (every page and language: renders, no console errors, axe WCAG 2.2 AA, RTL, keyboard, 404s, no cookies)
THYRON_WEB_SITE_URL=http://127.0.0.1:18080 THYRON_WEB_INDEXING=allow npm run build -w @thyron/web
cd tests/e2e && npx playwright test -c playwright.web.config.ts --trace off
```

## Server and container

`nginx/nginx.conf` and `nginx/security-headers.conf`; `Dockerfile` (unprivileged nginx on port 8080, user 101, read-only root file system, base image pinned by digest as in `infra/web`). No header is set at server level and every location includes the headers file, which fixes the add_header inheritance bug the audit found. Headers: a strict Content-Security-Policy (`default-src 'none'`, `script-src 'none'`, `frame-ancestors 'none'`, `form-action 'none'`), HSTS, X-Content-Type-Options, X-Frame-Options, Referrer-Policy `no-referrer`, Permissions-Policy, COOP, CORP, COEP. Hashed assets are cached for a year (immutable); pages revalidate. Compressible files are pre-compressed with gzip at build (`gzip_static`); the base image has no brotli module, so no brotli. Unknown paths get a real 404, `robots.txt` and `sitemap.xml` are served as themselves, and the access log records no client address or query string. The image is not yet part of the signed release set (`release-images.yml`, policy K18); adding it is the coordinator's decision.

## Open decisions for the owner

- Whether the site may be indexed before the name is cleared (`THYRON_WEB_INDEXING`).
- The enquiry address and the security contact.
- Brand: the identity is decided (D-41, `docs/brand/BRAND.md`). The site already uses its typefaces (IBM Plex), logo (`@thyron/ui/logo`), favicon and social card (`scripts/social-card.mjs` renders `public/thyron-card.png`); its colours and pages move to the identity in the M20 website workstream. The origin story is not published.
- Legal texts by counsel (entity, hosting provider, retention, governing law); company registration details for the About page.
- Professional review of the French and Arabic translations; more languages.
