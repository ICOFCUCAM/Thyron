import { useI18n } from '@thyron/ui';
import { Link } from 'react-router';
import { Page } from '../app/Shell.js';

export function NotFoundPage() {
  const { t } = useI18n();
  return (
    <Page title={t('app.notFound.title')}>
      <p>{t('app.notFound.description')}</p>
      <p><Link className="thy-link" to="/">{t('app.notFound.home')}</Link></p>
    </Page>
  );
}
