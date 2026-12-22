import {
  createFormatters, createTranslator, mergeCatalogues, type Catalogues, type Formatters, type LocaleContext, type MessageValues, type Translator,
} from '@thyron/web-core';
import { createContext, useContext, useEffect, useMemo, type ReactNode } from 'react';
import { uiCatalogues } from '../messages/index.js';

export interface I18n {
  locale: LocaleContext;
  t: (key: string, values?: MessageValues) => string;
  fmt: Formatters;
  translator: Translator;
}

const I18nContext = createContext<I18n | null>(null);

export interface ThyronProviderProps {
  /** The resolved locale of the session (`resolveLocale` of @thyron/web-core). */
  locale: LocaleContext;
  /** The application's catalogues; merged over the design system's own. */
  catalogues?: Catalogues;
  /** Sets `lang` and `dir` on the document element (default true), so portals and the browser follow the language. */
  applyToDocument?: boolean;
  onMissingMessage?: (key: string, language: string) => void;
  children: ReactNode;
}

/**
 * Gives every component the session's language, direction, time zone,
 * messages and formatters. Wrap each application once, at its root.
 */
export function ThyronProvider({ locale, catalogues, applyToDocument = true, onMissingMessage, children }: ThyronProviderProps) {
  const value = useMemo<I18n>(() => {
    const translator = createTranslator({
      language: locale.language,
      catalogues: catalogues ? mergeCatalogues(uiCatalogues, catalogues) : uiCatalogues,
      timeZone: locale.timeZone,
      ...(onMissingMessage ? { onMissing: onMissingMessage } : {}),
    });
    return { locale, translator, t: translator.t, fmt: createFormatters(locale) };
  }, [locale, catalogues, onMissingMessage]);

  useEffect(() => {
    if (!applyToDocument || typeof document === 'undefined') return;
    const html = document.documentElement;
    html.lang = locale.language;
    html.dir = locale.direction;
  }, [applyToDocument, locale.language, locale.direction]);

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

/** The session's i18n: `t`, `fmt` and the locale. Throws outside a ThyronProvider. */
export function useI18n(): I18n {
  const v = useContext(I18nContext);
  if (!v) throw new Error('THYRON components need a <ThyronProvider> above them');
  return v;
}

export { I18nContext };
