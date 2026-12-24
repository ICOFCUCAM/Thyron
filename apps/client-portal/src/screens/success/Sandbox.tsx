import { Badge, Button, ConfirmAction, Form, Select, useFormErrors, useI18n, useToast } from '@thyron/ui';
import { useMemo, useState } from 'react';
import { DataCard, Facts, Page, ProblemNotice } from '../../app/components.js';
import { useSession } from '../../app/session.js';
import { useQuery } from '../../lib/async.js';
import type { Sandbox } from '../../lib/types.js';
import { When } from '../shared.js';

/** Every IANA time zone the browser knows: the trainer chooses one; none is assumed. */
function timeZones(): string[] {
  const f = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf;
  return f ? f('timeZone') : ['UTC'];
}

/**
 * The training sandbox (M22, review item 233): a workspace of its own with
 * invented example data, in the language and time zone the trainer chooses.
 * It never publishes (a simulator answers), connects accounts, runs AI or
 * collects, and it is left out of usage, measurements and billing. The
 * tenant owner opens and resets it; a reset archives the old workspace.
 */
export function SandboxScreen() {
  const { t } = useI18n();
  const { api, can } = useSession();
  const [nonce, setNonce] = useState(0);
  const q = useQuery((signal) => api.get('/sandbox', { signal }), [nonce], can('getSandbox'));
  const reload = () => setNonce((n) => n + 1);
  return (
    <Page title={t('app.sandbox.title')} intro={t('app.sandbox.intro')} ready={q.data !== undefined}>
      <p className="cp-notice cp-example" role="note">{t('app.sandbox.exampleOnly')}</p>
      <DataCard title={t('app.sandbox.state')} query={q}>
        {(s) => s.sandbox ? <Current sandbox={s.sandbox} languages={s.languages} onChanged={reload} /> : <Open languages={s.languages} onChanged={reload} />}
      </DataCard>
    </Page>
  );
}

function Choices({ languages, language, setLanguage, zone, setZone, errors }: {
  languages: readonly string[]; language: string; setLanguage: (v: string) => void; zone: string; setZone: (v: string) => void; errors: ReturnType<typeof useFormErrors>;
}) {
  const { t, fmt } = useI18n();
  const zones = useMemo(timeZones, []);
  return (
    <div className="cp-filters">
      <Select id="cp-sbx-lang" label={t('app.sandbox.language')} hint={t('app.sandbox.languageHint')} value={language} required placeholder={t('app.sandbox.choose')}
        onChange={(e) => setLanguage(e.target.value)} options={languages.map((l) => ({ value: l, label: fmt.displayName(l, 'language') }))} error={errors.fieldError('language')} />
      <Select id="cp-sbx-zone" label={t('app.sandbox.timeZone')} value={zone} required placeholder={t('app.sandbox.choose')}
        onChange={(e) => setZone(e.target.value)} options={zones.map((z) => ({ value: z, label: z }))} error={errors.fieldError('time_zone')} />
    </div>
  );
}

function Open({ languages, onChanged }: { languages: readonly string[]; onChanged: () => void }) {
  const { t } = useI18n();
  const { api, can, workspace, me } = useSession();
  const toast = useToast();
  const [language, setLanguage] = useState('');
  const [zone, setZone] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const errors = useFormErrors(error, { language: 'cp-sbx-lang', time_zone: 'cp-sbx-zone' });
  const organisation = workspace?.organisation_id ?? (me as { organisation_id?: string }).organisation_id;
  if (!can('createSandbox')) return <p className="cp-muted">{t('app.sandbox.noneYet')}</p>;
  async function open() {
    if (!organisation) return;
    setBusy(true); setError(null);
    try {
      await api.post('/sandbox', { body: { organisation_id: organisation, language, time_zone: zone } });
      toast.show({ message: t('app.sandbox.opened'), tone: 'success' });
      onChanged();
    } catch (e) { setError(e); }
    setBusy(false);
  }
  return (
    <Form onSubmit={() => void open()} errors={errors} aria-label={t('app.sandbox.open')}>
      <p>{t('app.sandbox.openIntro')}</p>
      <Choices languages={languages} language={language} setLanguage={setLanguage} zone={zone} setZone={setZone} errors={errors} />
      <Button type="submit" variant="primary" loading={busy} disabled={!language || !zone || !organisation}>{t('app.sandbox.open')}</Button>
    </Form>
  );
}

function Current({ sandbox: s, languages, onChanged }: { sandbox: Sandbox; languages: readonly string[]; onChanged: () => void }) {
  const { t, fmt } = useI18n();
  const { api, can, switchWorkspace, workspaceId } = useSession();
  const toast = useToast();
  const [language, setLanguage] = useState(s.language);
  const [zone, setZone] = useState(s.time_zone);
  const [error, setError] = useState<unknown>(null);
  const errors = useFormErrors(error, { language: 'cp-sbx-lang', time_zone: 'cp-sbx-zone' });
  const summary = s.dataset_summary as Record<string, unknown> | null;
  const counts = summary ? (['sources', 'alerts', 'incidents', 'content'] as const).filter((k) => typeof summary[k] === 'number').map((k) => [k, summary[k] as number] as const) : [];
  const orgs = summary && Array.isArray(summary.organisations) ? (summary.organisations as unknown[]).filter((x): x is string => typeof x === 'string') : [];
  async function reset(reason: string) {
    setError(null);
    try {
      await api.post('/sandbox/reset', { body: { reason, language, time_zone: zone } });
      toast.show({ message: t('app.sandbox.resetDone'), tone: 'success' });
      onChanged();
    } catch (e) { setError(e); throw e; }
  }
  return (
    <div className="cp-stack">
      <p><Badge tone="warning">{t('app.sandbox.badge')}</Badge></p>
      <Facts items={[
        [t('app.sandbox.generation'), fmt.number(s.generation ?? 1)],
        [t('app.sandbox.language'), fmt.displayName(s.language, 'language')],
        [t('app.sandbox.timeZone'), <code dir="ltr">{s.time_zone}</code>],
        [t('app.sandbox.loaded'), <When value={s.loaded_at ?? null} />],
        [t('app.sandbox.simulations'), fmt.number(s.simulated_publications ?? 0)],
        counts.length > 0 ? [t('app.sandbox.contents'), fmt.list(counts.map(([k, n]) => t(`app.sandbox.count.${k}`, { n: fmt.number(n) })))] : null,
        orgs.length > 0 ? [t('app.sandbox.organisations'), <span lang={s.language}>{fmt.list(orgs)}</span>] : null,
      ]} />
      {workspaceId !== s.workspace_id && <Button variant="secondary" onClick={() => switchWorkspace(s.workspace_id)}>{t('app.sandbox.enter')}</Button>}
      {can('resetSandbox') && (
        <section className="cp-panel" aria-labelledby="cp-sbx-reset">
          <h3 id="cp-sbx-reset">{t('app.sandbox.reset')}</h3>
          <p>{t('app.sandbox.resetIntro')}</p>
          <Choices languages={languages} language={language} setLanguage={setLanguage} zone={zone} setZone={setZone} errors={errors} />
          <ConfirmAction triggerLabel={t('app.sandbox.reset')} title={t('app.sandbox.reset')} description={t('app.sandbox.resetConfirm')}
            confirmLabel={t('app.sandbox.reset')} onConfirm={reset} />
          {error !== null && <ProblemNotice error={error} />}
        </section>
      )}
    </div>
  );
}

/** The banner every page shows while the member works in the training sandbox. */
export function SandboxBanner() {
  const { t } = useI18n();
  const { workspace } = useSession();
  if (!(workspace as { sandbox?: boolean } | null)?.sandbox) return null;
  return <p className="cp-notice cp-example cp-sandbox-banner" role="note">{t('app.sandbox.banner')}</p>;
}
