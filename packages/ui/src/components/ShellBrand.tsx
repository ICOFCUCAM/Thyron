import type { ReactNode } from 'react';
import { useI18n } from '../i18n/ThyronProvider.js';

/**
 * The THYRON name in the shell. A slot: it renders the wordmark text now;
 * at the M20 merge the logo component of the foundation work replaces the
 * text here, in one place, for all three applications. `product` names the
 * application under the mark (for example the staff console).
 */
export function ShellBrand({ product, compact = false }: { product?: ReactNode; compact?: boolean }) {
  const { t } = useI18n();
  return (
    <span className="thy-shell-brand" data-compact={compact || undefined}>
      <span className="thy-shell-brand__mark" aria-hidden="true">{t('ui.brand.wordmark').slice(0, 1)}</span>
      <span className="thy-shell-brand__text">
        <span className="thy-wordmark" dir="ltr">{t('ui.brand.wordmark')}</span>
        {product && <>{' '}<span className="thy-shell-brand__product">{product}</span></>}
      </span>
    </span>
  );
}
