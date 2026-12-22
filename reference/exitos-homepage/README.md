# ExitOS homepage: exact copy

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

## Run it

```bash
cd reference/exitos-homepage && npm ci && npm run dev
```

The fonts load from Google Fonts, as on the live site.

## How it was checked

The original and this copy were built and loaded side by side in a browser at 1440 × 900. Both full pages are 10,068 pixels tall, and they differ in only 49 pixels: the page's live clock, which showed a different second in each screenshot.
