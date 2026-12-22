import { Component, type ErrorInfo, type ReactNode } from 'react';
import { I18nContext, type I18n } from '../i18n/ThyronProvider.js';
import { ProblemReference } from './Form.js';

export interface ErrorBoundaryProps {
  children: ReactNode;
  /** Reports the error (for example to the observability pipeline); never send tokens. */
  onError?: (error: unknown, info: ErrorInfo) => void;
}

interface State { error: unknown }

/**
 * Catches a rendering failure and shows a calm message with the problem's
 * code and request id (from an ApiError), so that support can find it, and
 * a way to try again.
 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, State> {
  static override contextType = I18nContext;
  declare context: I18n | null;
  override state: State = { error: null };

  static getDerivedStateFromError(error: unknown): State {
    return { error };
  }

  override componentDidCatch(error: unknown, info: ErrorInfo): void {
    this.props.onError?.(error, info);
  }

  override render() {
    if (this.state.error === null) return this.props.children;
    const i18n = this.context;
    if (!i18n) throw new Error('ErrorBoundary needs a <ThyronProvider> above it');
    const e = this.state.error as { code?: unknown };
    const known = typeof e?.code === 'string' && i18n.translator.has(`ui.problem.${e.code}`);
    return (
      <div className="thy-error-boundary" role="alert">
        <h2 className="thy-error-boundary__title">{i18n.t('ui.error.title')}</h2>
        <p>{known ? i18n.t(`ui.problem.${e.code as string}`) : i18n.t('ui.error.description')}</p>
        <ProblemReference error={this.state.error} />
        <button type="button" className="thy-button thy-button--secondary" onClick={() => this.setState({ error: null })}>
          <span className="thy-button__label">{i18n.t('ui.error.retry')}</span>
        </button>
      </div>
    );
  }
}
