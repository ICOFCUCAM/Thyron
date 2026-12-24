import { useI18n } from '../i18n/ThyronProvider.js';
import { VisuallyHidden } from './util.js';

/** A busy indicator announced politely; give a label when it says more than "Loading". */
export function Spinner({ label }: { label?: string }) {
  const { t } = useI18n();
  return (
    <span className="thy-spinner-wrap" role="status">
      <span className="thy-spinner" aria-hidden="true" />
      <VisuallyHidden>{label ?? t('ui.common.loading')}</VisuallyHidden>
    </span>
  );
}

/**
 * A placeholder shape while content loads; hidden from assistive technology
 * (pair it with a Spinner or aria-busy). Sizes are classes, not inline
 * styles, so the page needs no 'unsafe-inline' in its content security policy.
 */
export function Skeleton({ shape = 'text', lines = 1 }: { shape?: 'text' | 'heading' | 'block' | 'card'; lines?: number }) {
  return (
    <span className="thy-skeleton-group" aria-hidden="true">
      {Array.from({ length: lines }, (_, i) => (
        <span key={i} className={`thy-skeleton thy-skeleton--${shape}${i === lines - 1 && lines > 1 ? ' thy-skeleton--last' : ''}`} />
      ))}
    </span>
  );
}
