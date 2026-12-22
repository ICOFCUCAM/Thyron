import { Button, ProblemReference, Spinner, useI18n, useProblemMessage } from '@thyron/ui';
import type { ReactNode } from 'react';
import type { AcrossResult } from './across.js';

/** A part of a screen that could not be loaded: the problem's message, code and request id, and a retry. */
export function SectionProblem({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const { t } = useI18n();
  const message = useProblemMessage();
  return (
    <div className="app-notice app-notice--danger" role="alert">
      <p>{message(error)}</p>
      <ProblemReference error={error} />
      {onRetry && <Button size="small" onClick={onRetry}>{t('app.error.retry')}</Button>}
    </div>
  );
}

export function Loading({ label }: { label?: string }) {
  const { t } = useI18n();
  return <Spinner label={label ?? t('ui.common.loading')} />;
}

export function Notice({ children, tone = 'info' }: { children: ReactNode; tone?: 'info' | 'warning' | 'danger' }) {
  return <div className={`app-notice app-notice--${tone}`}>{children}</div>;
}

/** What a cross-workspace read left out: workspaces the caller's roles do not cover, failures, and a cut. */
export function AcrossNotes({ result }: { result: Pick<AcrossResult<unknown>, 'failures' | 'notPermitted' | 'truncated'> }) {
  const { t, fmt } = useI18n();
  const message = useProblemMessage();
  if (result.failures.length === 0 && result.notPermitted.length === 0 && !result.truncated) return null;
  return (
    <div className="app-notes">
      {result.notPermitted.length > 0 && (
        <Notice>{t('app.across.notPermitted', { count: result.notPermitted.length, names: fmt.list(result.notPermitted.map((w) => w.name)) })}</Notice>
      )}
      {result.failures.map((f) => (
        <Notice key={f.workspace.id} tone="warning">
          <p>{t('app.across.failed', { name: f.workspace.name, reason: message(f.error) })}</p>
          <ProblemReference error={f.error} />
        </Notice>
      ))}
      {result.truncated && <Notice tone="warning">{t('app.across.truncated')}</Notice>}
    </div>
  );
}

/** The label of a role code. */
export function useRoleLabel(): (code: string) => string {
  const { t, translator } = useI18n();
  return (code) => (translator.has(`app.role.${code}`) ? t(`app.role.${code}`) : code);
}

export function DefinitionList({ items }: { items: [ReactNode, ReactNode][] }) {
  return (
    <dl className="app-dl">
      {items.map(([k, v], i) => (
        <div key={i} className="app-dl__row"><dt>{k}</dt><dd>{v}</dd></div>
      ))}
    </dl>
  );
}
