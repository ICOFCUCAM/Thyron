import { resolveLocale, type LanguagePack, type LocaleContext, type NationalLocaleSettings } from '@thyron/web-core';
import { ThyronProvider, useAuth } from '@thyron/ui';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { collect, useQuery } from '../lib/async.js';
import { deviceLanguages, environmentSettings, platformPackSettings, preSessionSettings, type EnvironmentLocale, type LocaleSource } from '../lib/locale.js';
import { loadPreferences, savePreferences, type Preferences } from '../lib/preferences.js';
import { SHIPPED_LANGUAGES, useShownLocale } from '../messages/index.js';
import { Loading } from './components.js';
import { useRuntime } from './context.js';

export interface LocaleControl {
  locale: LocaleContext;
  settings: NationalLocaleSettings;
  source: LocaleSource;
  packs: readonly LanguagePack[];
  preferences: Preferences;
  setLanguage: (code: string) => void;
  setTimeZone: (zone: string) => void;
}

const LocaleControlContext = createContext<LocaleControl | null>(null);

export function useLocaleControl(): LocaleControl {
  const v = useContext(LocaleControlContext);
  if (!v) throw new Error('useLocaleControl needs <LocaleRoot>');
  return v;
}

const AVAILABLE = [...SHIPPED_LANGUAGES];

/**
 * The session's locale: the language and time zone the user chose, within
 * what is offered (see lib/locale.ts for where the offer comes from), the
 * direction from the language pack, and the formatters of @thyron/ui.
 */
export function LocaleRoot({ children }: { children: ReactNode }) {
  const { api } = useRuntime();
  const { state } = useAuth();
  const signedIn = state.status === 'signed_in' || state.status === 'renewing';
  const subject = state.user?.subject ?? null;
  const packs = useQuery((signal) => collect(api.paginate('/global/language-packs', { signal })), [signedIn], signedIn);
  // The environment's own languages, time zones and currency; if they cannot be read, the platform's packs and the device's zone.
  const environment = useQuery(async (signal): Promise<EnvironmentLocale | null> => {
    try {
      const r = (await api.get('/organisation/locale', { signal })) as Partial<EnvironmentLocale> | null;
      return r && typeof r.default_language === 'string' && Array.isArray(r.time_zones) ? { additional_languages: [], currency: null, ...r } as EnvironmentLocale : null;
    } catch (e) { if (signal.aborted) throw e; return null; }
  }, [signedIn, subject], signedIn);
  const [preferences, setPreferences] = useState<Preferences>(() => loadPreferences(subject));
  useEffect(() => { setPreferences((prev) => ({ ...prev, ...loadPreferences(subject) })); }, [subject]);

  const source: LocaleSource = signedIn && packs.data ? (environment.data ? 'national_environment' : 'platform_packs') : 'pre_session';
  const settings = useMemo(() => (source === 'national_environment' ? environmentSettings(environment.data!, packs.data!, AVAILABLE)
    : source === 'platform_packs' ? platformPackSettings(packs.data!, AVAILABLE) : preSessionSettings(AVAILABLE)), [source, packs.data, environment.data]);
  const locale = useMemo(() => resolveLocale({
    environment: settings,
    languagePacks: packs.data ?? [],
    userLanguage: preferences.language ?? null,
    userTimeZone: preferences.timeZone && settings.timeZones.includes(preferences.timeZone) ? preferences.timeZone : null,
    // Without a choice of the user's, the browser's language if the environment offers it, else the environment's default.
    browserLanguages: deviceLanguages(),
  }), [settings, packs.data, preferences]);

  const update = useCallback((p: Preferences) => { setPreferences(p); savePreferences(subject, p); }, [subject]);
  const control = useMemo<LocaleControl>(() => ({
    locale, settings, source, packs: packs.data ?? [], preferences,
    setLanguage: (code) => update({ ...preferences, language: code }),
    setTimeZone: (zone) => update({ ...preferences, timeZone: zone }),
  }), [locale, settings, source, packs.data, preferences, update]);

  // French and Arabic load on first use: until the first language can be shown, the loading state (in that
  // language's direction, with the design system's messages); after that, the language on screen stays until
  // the next one has loaded.
  const shown = useShownLocale(locale);
  return (
    <LocaleControlContext.Provider value={control}>
      {shown
        ? <ThyronProvider locale={shown.locale} catalogues={shown.catalogues}>{children}</ThyronProvider>
        : <ThyronProvider locale={locale}><Loading /></ThyronProvider>}
    </LocaleControlContext.Provider>
  );
}
