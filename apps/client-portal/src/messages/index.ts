import { FALLBACK_LANGUAGE, matchLanguage, type Catalogue, type Catalogues, type LocaleContext } from '@thyron/web-core';
import { useEffect, useState } from 'react';
import en from './en.json' with { type: 'json' };

/**
 * The client portal's catalogues, merged over the design system's. English
 * is complete and is the fallback; French is complete; Arabic is beta
 * (missing keys fall back and are reported by the catalogue test).
 *
 * Only English is part of the entry script. The other catalogues are
 * separate chunks, loaded the first time their language is wanted and kept
 * for the rest of the page (M22 performance budgets). The list of languages
 * the portal ships is static: it does not depend on what has been loaded.
 */
// Each is a little over the lazy-chunk budget (tools/perf/budgets.json): two halves, loaded in parallel (catalogue-parts.ts).
const halves = (first: Promise<{ default: Catalogue }>, second: Promise<{ default: Catalogue }>) =>
  Promise.all([first, second]).then(([a, b]) => ({ default: { ...a.default, ...b.default } }));
const loaders: Readonly<Record<string, () => Promise<{ default: Catalogue }>>> = {
  fr: () => halves(import('./fr.json?part=1of2'), import('./fr.json?part=2of2')),
  ar: () => halves(import('./ar.json?part=1of2'), import('./ar.json?part=2of2')),
};

/** The languages this application ships a catalogue for, the fallback first. */
export const SHIPPED_LANGUAGES: readonly string[] = [FALLBACK_LANGUAGE, ...Object.keys(loaders)];

const loaded: Record<string, Catalogue> = { [FALLBACK_LANGUAGE]: en };
const failed = new Set<string>();
const pending = new Map<string, Promise<void>>();
let snapshot: Catalogues = { ...loaded };

/** The shipped catalogue a language tag uses (`fr-CA` uses `fr`), or null when the portal has none (the fallback applies). */
function catalogueOf(language: string): string | null {
  return matchLanguage(language, SHIPPED_LANGUAGES);
}

/** The catalogues loaded so far (English always). The same object until another catalogue arrives. */
export function loadedCatalogues(): Catalogues {
  return snapshot;
}

/** Whether a language can be shown now: its catalogue is here, it has none of its own, or loading it failed (the fallback applies). */
export function catalogueReady(language: string): boolean {
  const code = catalogueOf(language);
  return code === null || code in loaded || failed.has(code);
}

/** Loads a language's catalogue once (later calls share the first); resolves when it can be shown. */
export function loadCatalogue(language: string): Promise<void> {
  const code = catalogueOf(language);
  if (code === null || code in loaded) return Promise.resolve();
  const running = pending.get(code);
  if (running) return running;
  const p = loaders[code]!().then(
    (m) => { loaded[code] = m.default; snapshot = { ...loaded }; failed.delete(code); },
    () => { failed.add(code); },
  ).finally(() => { pending.delete(code); });
  pending.set(code, p);
  return p;
}

/** Starts loading a language's catalogue early (the saved or the browser's preference), without waiting for it. */
export function prefetchCatalogue(language: string | null | undefined): void {
  if (language) void loadCatalogue(language);
}

/**
 * The locale to show and the catalogues for it. While the wanted language's
 * catalogue loads, the language already on screen stays (no flash of keys or
 * of another direction); before anything has been shown, null, and the
 * caller shows its loading state. A catalogue that cannot be loaded leaves
 * the fallback's messages in the wanted language's direction.
 */
export function useShownLocale(wanted: LocaleContext): { locale: LocaleContext; catalogues: Catalogues } | null {
  const ready = catalogueReady(wanted.language);
  const [shown, setShown] = useState<LocaleContext | null>(ready ? wanted : null);
  const [, setVersion] = useState(0);
  if (ready && shown !== wanted) setShown(wanted);

  useEffect(() => {
    if (ready) return;
    let live = true;
    void loadCatalogue(wanted.language).then(() => { if (live) setVersion((v) => v + 1); });
    return () => { live = false; };
  }, [ready, wanted.language]);

  const locale = ready ? wanted : shown;
  return locale ? { locale, catalogues: loadedCatalogues() } : null;
}

/** Every shipped catalogue, once loaded: for tests (the application loads only the languages it shows). */
export async function allCatalogues(): Promise<Catalogues> {
  await Promise.all(SHIPPED_LANGUAGES.map(loadCatalogue));
  return loadedCatalogues();
}
