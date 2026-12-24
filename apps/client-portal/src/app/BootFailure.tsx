import { resolveLocale } from '@thyron/web-core';
import { ThyronProvider, useI18n } from '@thyron/ui';
import { useMemo } from 'react';
import { preSessionSettings } from '../lib/locale.js';
import { SHIPPED_LANGUAGES, useShownLocale } from '../messages/index.js';

function Message({ error }: { error: unknown }) {
  const { t } = useI18n();
  const code = error && typeof error === 'object' && 'name' in error ? String((error as { name: unknown }).name) : null;
  return (
    <main id="thy-main" className="cp-standalone__main">
      <h1 className="cp-page__title">{t('app.boot.title')}</h1>
      <p role="alert">{t('app.boot.description')}</p>
      {code && <p className="thy-problem-ref"><span>{t('ui.problem.code')} <code dir="ltr">{code}</code></span></p>}
    </main>
  );
}

/** Shown when the application cannot start (no runtime configuration, or the sign-in provider is unreachable). */
export function BootFailure({ error }: { error: unknown }) {
  const locale = useMemo(() => resolveLocale({ environment: preSessionSettings([...SHIPPED_LANGUAGES]), languagePacks: [] }), []);
  // The device's language may need its catalogue first: nothing is shown until it has loaded (or failed, then English).
  const shown = useShownLocale(locale);
  if (!shown) return null;
  return <ThyronProvider locale={shown.locale} catalogues={shown.catalogues}><Message error={error} /></ThyronProvider>;
}
