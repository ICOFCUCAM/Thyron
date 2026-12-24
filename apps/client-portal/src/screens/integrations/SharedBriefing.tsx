import { useI18n, Wordmark } from '@thyron/ui';
import { useEffect, useState } from 'react';
import { useParams } from 'react-router';
import { Loading } from '../../app/components.js';
import { useRuntime } from '../../app/context.js';
import type { SharedBriefing } from '../../lib/types.js';

type State = { kind: 'loading' } | { kind: 'gone' } | { kind: 'failed' } | { kind: 'ready'; doc: SharedBriefing };

/**
 * A briefing shared by link (M21, D-43): read-only, without sign-in, with
 * the watermark of who it was shared with and when. Nothing once the link is
 * revoked or has expired; the secret in the address is the only credential.
 */
export function SharedBriefingPage() {
  const { t, fmt } = useI18n();
  const { token = '' } = useParams();
  const runtime = useRuntime();
  const [state, setState] = useState<State>({ kind: 'loading' });
  useEffect(() => {
    const ctl = new AbortController();
    runtime.fetch(`${runtime.config.apiBaseUrl}/shared/briefings/${encodeURIComponent(token)}`, { signal: ctl.signal, headers: { accept: 'application/json' }, referrerPolicy: 'no-referrer' })
      .then(async (r) => {
        if (r.status === 404) return setState({ kind: 'gone' });
        if (!r.ok) return setState({ kind: 'failed' });
        const body = await r.json() as { data: SharedBriefing };
        setState({ kind: 'ready', doc: body.data });
      }, () => { if (!ctl.signal.aborted) setState({ kind: 'failed' }); });
    return () => ctl.abort();
  }, [runtime, token]);
  const w = state.kind === 'ready' ? state.doc.watermark as { recipient?: string; at?: string } : null;
  return (
    <div className="cp-standalone">
      <header className="cp-standalone__header"><Wordmark /></header>
      <main id="thy-main" className="cp-standalone__main" tabIndex={-1}>
        {state.kind === 'loading' && <Loading />}
        {state.kind === 'gone' && <><h1 className="cp-page__title">{t('app.shared.goneTitle')}</h1><p>{t('app.shared.gone')}</p></>}
        {state.kind === 'failed' && <><h1 className="cp-page__title">{t('app.shared.failedTitle')}</h1><p>{t('app.shared.failed')}</p></>}
        {state.kind === 'ready' && (
          <article lang={state.doc.language ?? undefined}>
            <p className="cp-notice cp-watermark" role="note">{t('app.shared.watermark', { recipient: w?.recipient ?? '', at: w?.at ? fmt.dateTime(new Date(w.at), 'medium', 'short') : '' })}</p>
            <h1 className="cp-page__title" ref={(el) => { if (el) document.title = t('app.documentTitle', { page: state.doc.title }); }}>{state.doc.title}</h1>
            {state.doc.disclosure_label && <p className="cp-muted">{state.doc.disclosure_label}</p>}
            <div className="cp-prewrap">{state.doc.body}</div>
            {state.doc.expires_at && <p className="cp-muted">{t('app.shared.expires', { at: fmt.dateTime(new Date(state.doc.expires_at), 'medium', 'short') })}</p>}
          </article>
        )}
      </main>
    </div>
  );
}
