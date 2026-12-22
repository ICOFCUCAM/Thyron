import { Link, useI18n } from '@thyron/ui';
import { useEffect } from 'react';
import { PageHeader } from '../components/Layout.js';

export function NotFound() {
  const { t } = useI18n();
  useEffect(() => { document.title = `${t('ga.notFound.title')} · ${t('ga.brand.title')}`; }, [t]);
  return (
    <div className="ga-page">
      <PageHeader title={t('ga.notFound.title')} intro={t('ga.notFound.body')} />
      <p className="ga-muted">{t('ui.problem.code')} <code dir="ltr">request.not_found</code></p>
      <Link href="/">{t('ga.notFound.home')}</Link>
    </div>
  );
}
