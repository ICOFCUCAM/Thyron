import { useI18n } from '@thyron/ui';
import { AppLink, Page } from '../app/components.js';

/** The body of a "not found" screen, also used when the API answers 404 for an item. */
export function NotFoundScreenBody() {
  const { t } = useI18n();
  return (
    <Page title={t('app.notFound.title')}>
      <p>{t('app.notFound.description')}</p>
      <p><AppLink to="/">{t('app.notFound.home')}</AppLink></p>
    </Page>
  );
}

export function NotFoundScreen() {
  return <NotFoundScreenBody />;
}
