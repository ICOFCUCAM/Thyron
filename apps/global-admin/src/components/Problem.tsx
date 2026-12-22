import { FALLBACK_LANGUAGE, isApiError } from '@thyron/web-core';
import { Button, ProblemReference, SignInButton, useI18n, useProblemMessage } from '@thyron/ui';

/**
 * The platform's own explanation of a refusal (a database rule's message is
 * the problem's `detail`, ADR-0026 decision 6). It is shown as the platform
 * wrote it, next to the problem code, so staff can act on it.
 */
export function ProblemDetail({ error }: { error: unknown }) {
  const { t } = useI18n();
  if (!isApiError(error) || !error.detail || error.fieldErrors.length > 0) return null;
  return (
    <p className="ga-problem-detail">
      <span className="ga-problem-detail__label">{t('ga.problem.detail')}</span> <span lang={FALLBACK_LANGUAGE} dir="ltr">{error.detail}</span>
    </p>
  );
}

/** A screen or part of one that could not load: what happened, the problem code and request id, and a retry. */
export function LoadError({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const { t } = useI18n();
  const message = useProblemMessage();
  const mfa = isApiError(error) && error.mfaRequired;
  return (
    <div className="ga-load-error" role="alert">
      <p className="ga-load-error__title">{message(error)}</p>
      <ProblemDetail error={error} />
      <ProblemReference error={error} />
      <div className="ga-actions">
        {mfa ? <SignInButton stepUp /> : onRetry && <Button onClick={onRetry}>{t('ui.error.retry')}</Button>}
      </div>
    </div>
  );
}
