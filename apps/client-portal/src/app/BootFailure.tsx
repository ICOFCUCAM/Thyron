import { resolveLocale } from '@thyron/web-core';
import { ThyronProvider, useI18n } from '@thyron/ui';
import { catalogueLanguages, preSessionSettings } from '../lib/locale.js';
import { appCatalogues } from '../messages/index.js';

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
  const locale = resolveLocale({ environment: preSessionSettings(catalogueLanguages(appCatalogues)), languagePacks: [] });
  return <ThyronProvider locale={locale} catalogues={appCatalogues}><Message error={error} /></ThyronProvider>;
}
