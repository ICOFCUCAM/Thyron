import { resolveLocale, type LanguagePack, type NationalLocaleSettings } from '@thyron/web-core';
import { render, type RenderResult } from '@testing-library/react';
import axe from 'axe-core';
import type { ReactElement } from 'react';
import { ThyronProvider, ToastProvider } from '../../src/index.js';

// A test national environment offering English, French and Arabic. Test data only.
export const PACKS: LanguagePack[] = [
  { code: 'en', name: 'English', direction: 'ltr', completeness: 100, status: 'available' },
  { code: 'fr', name: 'Français', direction: 'ltr', completeness: 100, status: 'available' },
  { code: 'ar', name: 'العربية', direction: 'rtl', completeness: 60, status: 'beta' },
];
export const ENVIRONMENT: NationalLocaleSettings = { defaultLanguage: 'fr', additionalLanguages: ['en', 'ar'], timeZones: ['Africa/Douala'], currency: 'XAF' };

export function localeFor(language: 'en' | 'fr' | 'ar') {
  return resolveLocale({ environment: ENVIRONMENT, languagePacks: PACKS, userLanguage: language });
}

export function renderIn(language: 'en' | 'fr' | 'ar', ui: ReactElement, { toasts = false } = {}): RenderResult {
  const locale = localeFor(language);
  const inner = <div dir={locale.direction} lang={locale.language}>{ui}</div>;
  return render(<ThyronProvider locale={locale}>{toasts ? <ToastProvider>{inner}</ToastProvider> : inner}</ThyronProvider>);
}

/** axe-core on the document; colour contrast is checked on the theme tokens instead (jsdom has no layout). */
export async function axeViolations(root: Element = document.body): Promise<string[]> {
  const r = await axe.run(root, { rules: { 'color-contrast': { enabled: false }, region: { enabled: false } } });
  return r.violations.map((v) => `${v.id}: ${v.help} (${v.nodes.map((n) => n.target.join(' ')).join(', ')})`);
}
