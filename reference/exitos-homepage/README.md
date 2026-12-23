# ExitOS homepage: exact copy, renamed THYRON

This is an exact copy of the ExitOS homepage (`exit.sovereigndo.com/`), taken on 2026-12-22 from the owner's SOVEREIGN repository, `services/exit-web` (`src/pages/Landing.tsx` and everything it uses). It is kept here as a reference for later instructions. It is not part of THYRON's build, tests or deployments.

## What was copied

- **Unchanged from SOVEREIGN:**
  - `src/`: the homepage page and the 60 source files it imports (its components, text in English, French and Spanish, market figures, styles);
  - `index.html`, `tailwind.config.ts`, `postcss.config.js`, `tsconfig.json`, `vite.config.ts`;
  - `public/`: logos, favicons, the social card and the background video.
- **Vendored:** `vendor/exit-engines/` holds the compiled ExitOS engines (`dist/`) and the five data files the homepage reads (`data/`).

## The only differences from the original

- `src/App.tsx` routes every address to the homepage, since the other ExitOS pages were not copied. Links to them lead back to the homepage.
- Three imports in `src/lib/` (`buyer-dna.ts`, `engines.ts`, `market-index.ts`) read the engines' data files from `vendor/exit-engines/data/` instead of the sibling SOVEREIGN folder.
- **Memorandum generator:** in `vendor/exit-engines/dist/memorandum/claude.js` the model name no longer has a compiled-in default, because THYRON's repository holds no model names. The homepage never uses that generator.

## Renamed to THYRON (owner's instruction, 2026-12-22)

Every place the homepage showed the name ExitOS now shows THYRON, in English, French and Spanish:
- the header and footer logos, the copyright line and the hero's wordmark;
- the large wordmark at the foot of the page;
- body text, frequently asked questions, the comparison table and "The THYRON Ledger";
- the page title, search and social descriptions, and the logos' accessibility labels.

The two large wordmarks were written "Exit" with an italic "OS"; they now read THYRON in the same font and colours.

**Social card:** `public/og/exitos-card.png` was redrawn with `scripts/og-card.mjs`, SOVEREIGN's own card script with the name changed. It takes its figures from the homepage, so the card now shows the homepage's current figures (6,309 acquisitions, edition of 14 October 2026); the old card showed 6,311 and 11 October. The card's description in `index.html` matches.

**Tagline and address (2026-12-23, at the owner's request):** the tagline "A Sovereign Infrastructure", in the header and the footer, is now THYRON's primary tagline from `docs/BRAND.md`, "Intelligence Before Impact". The footer address exit.sovereigndo.com is now thyron.deploypro.us, where the page is deployed, and so are the page's canonical and social-card addresses in `index.html` (`https://thyron.deploypro.us/`, card at `https://thyron.deploypro.us/og/exitos-card.png`). Move them to thyron.com once that domain is registered (`docs/NAME-CLEARANCE.md`).

## Deployment

Deployed on DeployPro as the project `thyron-home` at https://thyron.deploypro.us, built from this folder (`Dockerfile`: the site built with Vite, served by an unprivileged nginx with `nginx.conf`; every path serves the page). The page calls no service of its own; its only outside requests are Google Fonts.

**Not changed:**
- file names and internal code names such as `exitos-card.png` or `VITE_EXITOS_*`, which visitors never see.

## Run it

```bash
cd reference/exitos-homepage && npm ci && npm run dev
```

The fonts load from Google Fonts, as on the live site.

## How it was checked

The original and this copy were built and loaded side by side in a browser at 1440 × 900. Both full pages are 10,068 pixels tall, and they differ in only 49 pixels: the page's live clock, which showed a different second in each screenshot.
