import { useI18n } from '../i18n/ThyronProvider.js';
import { readableCode } from './codes.js';
import { cx } from './util.js';

/**
 * A technical code shown in plain language: the readable label, and the
 * code itself in a monospace line under it (always left to right), also on
 * hover. A code no part of which is known shows as the code only.
 */
export function CodeLabel({ code, label, className }: { code: string | null | undefined; label?: string; className?: string }) {
  const i18n = useI18n();
  if (!code) return <span className="thy-code-label__none">—</span>;
  const r = label ? { code, label, known: true } : readableCode(code, i18n);
  if (!r.known) return <code className={cx('thy-code-label__code thy-code-label__code--only', className)} dir="ltr">{code}</code>;
  return (
    <span className={cx('thy-code-label', className)} title={code}>
      <span className="thy-code-label__text">{r.label}</span>
      <code className="thy-code-label__code" dir="ltr">{code}</code>
    </span>
  );
}
