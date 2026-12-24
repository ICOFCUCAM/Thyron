import type { ReactNode } from 'react';
import { BRAND_NAME, LogoMark, LogoWordmark } from './Logo.js';

/**
 * The THYRON logo in the shell (D-41): the mark, then the outlined wordmark,
 * which folds away with the side navigation. Both drawings are decorative; the
 * accessible name is the hidden text "THYRON" (and the product after it). `product` names the
 * application under the wordmark (for example the staff console).
 */
export function ShellBrand({ product, compact = false }: { product?: ReactNode; compact?: boolean }) {
  return (
    <span className="thy-shell-brand" data-compact={compact || undefined}>
      <LogoMark className="thy-shell-brand__mark" decorative />
      <span className="thy-visually-hidden">{BRAND_NAME}{product && <>{' '}{product}</>}</span>
      <span className="thy-shell-brand__text" aria-hidden="true">
        <LogoWordmark className="thy-shell-brand__word" decorative />
        {product && <span className="thy-shell-brand__product">{product}</span>}
      </span>
    </span>
  );
}
