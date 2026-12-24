import { Button, Dialog, useI18n } from '@thyron/ui';
import { useState } from 'react';
import { Facts, ProblemNotice } from '../../app/components.js';
import { useSession } from '../../app/session.js';
import { useQuery } from '../../lib/async.js';
import type { RecordResidency } from '../../lib/types.js';

type Resident = 'case' | 'evidence' | 'content_version' | 'observation';

/**
 * "Stored in …" (M22): where a record is kept, read from the national
 * environment's data region and the deployment, never assumed. When the
 * environment names no region, it says so rather than guess.
 */
export function StoredIn({ type, id }: { type: Resident; id: string }) {
  const { t } = useI18n();
  const { api } = useSession();
  const q = useQuery((signal) => api.get('/residency', { query: { record_type: type, record_id: id }, signal }), [type, id]);
  if (q.error || !q.data) return <span className="cp-muted">{q.error ? t('app.trust.residency.unknown') : '…'}</span>;
  return <span>{residencyText(q.data, t)}</span>;
}

export function residencyText(r: RecordResidency, t: (k: string, v?: Record<string, string>) => string): string {
  if (!r.placed || !r.region) return t('app.trust.residency.notStated');
  const files = r.files && r.files.region && r.files.region !== r.region ? ` ${t('app.trust.residency.files', { region: r.files.region })}` : '';
  return `${t('app.trust.residency.in', { region: r.region, environment: r.national_environment ?? '' })}${files}`;
}

/** "Why did this alert fire?" (M22): the rule, the matched terms and the source, only what the reader may see. */
export function WhyAlert({ alertId, title }: { alertId: string; title: string }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="small" variant="secondary" onClick={() => setOpen(true)} aria-label={t('app.why.alertFor', { title })}>{t('app.why.alert')}</Button>
      {open && <WhyAlertDialog alertId={alertId} title={title} onClose={() => setOpen(false)} />}
    </>
  );
}

function WhyAlertDialog({ alertId, title, onClose }: { alertId: string; title: string; onClose: () => void }) {
  const { t, fmt } = useI18n();
  const { api } = useSession();
  const q = useQuery((signal) => api.get('/intelligence/alerts/{alertId}/explanation', { path: { alertId }, signal }), [alertId]);
  const d = q.data;
  const rule = (d?.rule ?? null) as Record<string, unknown> | null;
  const source = (d?.source ?? null) as Record<string, unknown> | null;
  const words = (v: unknown) => (Array.isArray(v) ? fmt.list(v.map(String)) : typeof v === 'string' ? v : '');
  return (
    <Dialog open onClose={onClose} title={t('app.why.alertTitle')} description={title}>
      {q.error ? <ProblemNotice error={q.error} /> : !d ? <p>{t('app.why.loading')}</p> : (
        <Facts items={[
          [t('app.why.ruleLabel'), rule ? <>{rule.code ? <code dir="ltr">{String(rule.code)}</code> : null} {String(rule.name ?? '')}</> : t('app.why.noRule')],
          !!rule?.what && [t('app.why.means'), String(rule.what)],
          !!rule?.keywords && [t('app.why.keywords'), words(rule.keywords)],
          !!rule?.pattern && [t('app.why.pattern'), <code dir="ltr">{String(rule.pattern)}</code>],
          [t('app.why.matched'), d.matched.length === 0 ? t('app.common.none')
            : fmt.list(d.matched.map((m) => (m.hidden ? t('app.why.hidden') : `${m.value ?? ''}`)))],
          [t('app.why.source'), source ? `${String(source.name ?? '')} (${String(source.source_type ?? '')})` : t('app.common.none')],
        ]} />
      )}
      <Button onClick={onClose}>{t('app.why.close')}</Button>
    </Dialog>
  );
}
