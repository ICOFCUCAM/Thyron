import { useI18n } from '@thyron/ui';
import { isApiError } from '@thyron/web-core';
import { useContext, useState } from 'react';
import { RuntimeContext } from './context.js';

type Explanation = { code: string; known: boolean; plain?: Record<string, string>; rule?: Record<string, string>; next?: Record<string, string>; reference?: string; who?: string };

/** The catalogue is written in these languages; the reader's own is shown, never a default one. */
function pick(texts: Record<string, string> | undefined, language: string): string | null {
  if (!texts) return null;
  return texts[language] ?? texts[language.split('-')[0]!] ?? null;
}

/**
 * "Why was this refused?" (M22): under a refusal (4xx with a problem code),
 * a disclosure that asks the API's catalogue, only when opened, what the
 * code means, the rule behind it, who can change it and what to do next.
 * It explains rules, never another tenant's records; an unknown code says so.
 */
export function WhyRefused({ error }: { error: unknown }) {
  const { t, locale } = useI18n();
  const runtime = useContext(RuntimeContext);
  const [answer, setAnswer] = useState<Explanation | null | 'failed'>(null);
  if (!runtime || !isApiError(error) || !error.code || error.status < 400 || error.status >= 500) return null;
  const code = error.code;
  async function load() {
    if (answer !== null || !runtime) return;
    try { setAnswer(await runtime.api.get('/explanations/problem', { query: { code } }) as Explanation); } catch { setAnswer('failed'); }
  }
  const language = locale.language;
  const text = (k: 'plain' | 'rule' | 'next') => (answer && answer !== 'failed' ? pick(answer[k], language) : null);
  return (
    <details className="cp-why" onToggle={(e) => { if ((e.currentTarget as HTMLDetailsElement).open) void load(); }}>
      <summary>{t('app.why.refused')}</summary>
      {answer === null ? <p className="cp-muted">{t('app.why.loading')}</p>
        : answer === 'failed' || !answer.known || !text('plain') ? <p>{t('app.why.unknown')}</p> : (
          <dl className="cp-facts">
            <div className="cp-facts__row"><dt>{t('app.why.what')}</dt><dd>{text('plain')}</dd></div>
            <div className="cp-facts__row"><dt>{t('app.why.rule')}</dt><dd>{text('rule')} <span className="cp-muted">({answer.reference})</span></dd></div>
            <div className="cp-facts__row"><dt>{t('app.why.who')}</dt><dd>{t(`app.why.whoIs.${answer.who}`)}</dd></div>
            <div className="cp-facts__row"><dt>{t('app.why.next')}</dt><dd>{text('next')}</dd></div>
          </dl>
        )}
    </details>
  );
}
