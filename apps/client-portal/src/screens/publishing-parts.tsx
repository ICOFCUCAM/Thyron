import { Button, Checkbox, ConfirmAction, DateField, Form, Select, StatusTag, Table, TextField, useFormErrors, useI18n, useToast, type Column } from '@thyron/ui';
import { useState } from 'react';
import { Facts, Id, ProblemNotice } from '../app/components.js';
import { useSession } from '../app/session.js';
import { collect, useQuery } from '../lib/async.js';
import { useIdempotencyKey } from '../lib/idempotency.js';
import { zonedToInstant } from '../lib/time.js';
import type { ContentAsset, PublishingJob, SocialAccount } from '../lib/types.js';
import { JobExplanation, When } from './shared.js';

/** The workspace's official accounts, by id (GET /accounts). */
export function useAccounts() {
  const { api, can } = useSession();
  return useQuery(async (signal) => {
    const list = await collect(api.paginate('/accounts', { signal }));
    return new Map(list.map((a) => [a.id, a]));
  }, [], can('listAccounts'));
}

export function AccountName({ id, accounts }: { id: string; accounts: Map<string, SocialAccount> | undefined }) {
  const a = accounts?.get(id);
  return a ? <>{a.account_name} <span className="cp-muted">({a.platform_code ?? ''})</span></> : <Id value={id} />;
}

/** One publishing job: status, attempts, reconciliation checks, the platform's receipt and link, and why it failed. */
export function JobDetails({ job: listed, accounts, onChanged }: { job: PublishingJob; accounts: Map<string, SocialAccount> | undefined; onChanged: () => void }) {
  const { t, fmt } = useI18n();
  const { api, can } = useSession();
  const toast = useToast();
  // A list row carries no attempts or reconciliations: the job itself (GET /publishing/jobs/{jobId}) does.
  const full = useQuery((signal) => api.get('/publishing/jobs/{jobId}', { path: { jobId: listed.id }, signal }), [listed.id, listed.status, listed.attempts_made], can('getPublishingJob'));
  const job = full.data ?? listed;
  const receipts = useQuery((signal) => api.page('/publishing/jobs/{jobId}/receipts', { path: { jobId: job.id }, query: { limit: 20 }, signal }), [job.id, job.status], can('listPublishingReceipts'));
  const attempts = job.attempts ?? [];
  const attemptColumns: Column<(typeof attempts)[number]>[] = [
    { key: 'n', header: t('app.publishing.attempt'), rowHeader: true, cell: (a) => fmt.number(a.attempt_no) },
    { key: 'started', header: t('app.publishing.started'), cell: (a) => <When value={a.started_at} /> },
    { key: 'outcome', header: t('app.publishing.outcome'), cell: (a) => (a.outcome ? <StatusTag status={a.outcome} /> : '') },
    { key: 'error', header: t('app.publishing.error'), cell: (a) => [a.error_code, a.error].filter(Boolean).join(': ') },
    { key: 'retry', header: t('app.publishing.retryable'), cell: (a) => (a.retryable === null || a.retryable === undefined ? '' : t(a.retryable ? 'app.common.yes' : 'app.common.no')) },
  ];
  return (
    <div className="cp-stack">
      {full.error ? <ProblemNotice error={full.error} /> : null}
      <JobExplanation job={job} />
      <Facts items={[
        [t('app.publishing.account'), <AccountName id={job.account_id} accounts={accounts} />],
        [t('app.publishing.scheduled'), <When value={job.scheduled_at} />],
        [t('app.publishing.attempts'), fmt.number(job.attempts_made)],
        !!job.next_attempt_at && [t('app.publishing.nextAttempt'), <When value={job.next_attempt_at} />],
        [t('app.publishing.finished'), <When value={job.finished_at} />],
        !!job.last_error && [t('app.publishing.lastError'), job.last_error],
        [t('app.publishing.idempotencyKey'), <code dir="ltr" className="cp-id">{job.idempotency_key}</code>],
      ]} />
      {attempts.length > 0 && <Table caption={t('app.publishing.attemptsCaption')} columns={attemptColumns} rows={attempts} rowKey={(a) => String(a.attempt_no)} />}
      {(job.reconciliations ?? []).length > 0 && (
        <>
          <h4>{t('app.publishing.reconciliations')}</h4>
          <ul className="cp-list">
            {job.reconciliations!.map((r, i) => <li key={i}>{t('app.publishing.reconciliationLine', { attempt: fmt.number(r.attempt_no), result: r.result })} <When value={r.checked_at} />{r.detail ? ` — ${r.detail}` : ''}</li>)}
          </ul>
        </>
      )}
      {receipts.error ? <ProblemNotice error={receipts.error} /> : (receipts.data?.items ?? (job.receipt ? [job.receipt] : [])).map((r) => (
        <p key={r.id} className="cp-receipt">
          {t('app.publishing.receiptLine', { id: r.external_post_id })} <When value={r.published_at} />{' '}
          {r.external_url && <a className="thy-link" href={r.external_url} target="_blank" rel="noopener noreferrer">{t('app.publishing.viewPost')}</a>}
          {r.takedown_status !== 'none' && <> <StatusTag status={r.takedown_status} /></>}
        </p>
      ))}
      {job.status === 'queued' && can('cancelPublishingJob') && (
        <ConfirmAction triggerLabel={t('app.publishing.cancelJob')} title={t('app.publishing.cancelJobTitle')} confirmLabel={t('app.publishing.cancelJob')} tone="danger"
          onConfirm={async (reason) => {
            await api.post('/publishing/jobs/{jobId}/cancel', { path: { jobId: job.id }, body: { reason } });
            toast.show({ message: t('app.publishing.cancelled'), tone: 'info' });
            onChanged();
          }} />
      )}
    </div>
  );
}

/** A list of jobs, each expandable to its details (native disclosure: keyboard and screen readers work as they do everywhere). */
export function JobList({ jobs, accounts, onChanged, describe }: { jobs: PublishingJob[]; accounts: Map<string, SocialAccount> | undefined; onChanged: () => void; describe?: (j: PublishingJob) => string }) {
  const { t } = useI18n();
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const toggle = (id: string, isOpen: boolean) => setOpen((o) => { const n = new Set(o); if (isOpen) n.add(id); else n.delete(id); return n; });
  if (jobs.length === 0) return <p className="cp-muted">{t('app.publishing.noJobs')}</p>;
  return (
    <ul className="cp-jobs">
      {jobs.map((j) => (
        <li key={j.id} className="cp-job" data-job-status={j.status}>
          <details onToggle={(e) => toggle(j.id, e.currentTarget.open)}>
            <summary>
              <StatusTag status={j.status} /> <AccountName id={j.account_id} accounts={accounts} />
              {describe && <span className="cp-muted"> · {describe(j)}</span>}
              <span className="cp-muted"> · <When value={j.finished_at ?? j.scheduled_at ?? j.created_at} /></span>
            </summary>
            {open.has(j.id) && <JobDetails job={j} accounts={accounts} onChanged={onChanged} />}
          </details>
        </li>
      ))}
    </ul>
  );
}

/**
 * Publishes the approved version to accounts (POST /publishing/jobs, with an
 * Idempotency-Key per submission so that a repeated click or a retry cannot
 * publish twice). The approval it cites is the one bound to this version.
 */
export function PublishForm({ item, approvalId, onQueued }: { item: ContentAsset; approvalId: string; onQueued: () => void }) {
  const { t, locale } = useI18n();
  const { api, can } = useSession();
  const toast = useToast();
  const accounts = useAccounts();
  const campaigns = useQuery(async (signal) => collect(api.paginate('/publishing/campaigns', { signal })), [], can('listCampaigns'));
  const { key, renew } = useIdempotencyKey();
  const [chosen, setChosen] = useState<string[]>([]);
  const [when, setWhen] = useState<'now' | 'later'>('now');
  const [date, setDate] = useState('');
  const [time, setTime] = useState('');
  const [campaign, setCampaign] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [local, setLocal] = useState<Record<string, string | undefined>>({});
  const [busy, setBusy] = useState(false);
  const errors = useFormErrors(error, { account_ids: 'cp-publish-accounts', schedule_at: 'cp-publish-date', campaign_id: 'cp-publish-campaign' }, local);
  const usable = [...(accounts.data?.values() ?? [])].filter((a) => a.connection_status === 'connected' && !a.publishing_suspended);

  async function submit() {
    const problems: Record<string, string | undefined> = {};
    if (chosen.length === 0) problems.account_ids = t('app.publishing.chooseAccount');
    let scheduleAt: string | null = null;
    if (when === 'later') {
      scheduleAt = zonedToInstant(date, time, locale.timeZone);
      if (!scheduleAt) problems.schedule_at = t('app.publishing.chooseTime');
    }
    setLocal(problems);
    if (Object.values(problems).some(Boolean)) return;
    setBusy(true); setError(null);
    try {
      const r = await api.post('/publishing/jobs', { idempotencyKey: key, body: {
        content_version_id: item.current_version!.id, account_ids: chosen, approval_reference: approvalId,
        ...(scheduleAt ? { schedule_at: scheduleAt } : {}), ...(campaign ? { campaign_id: campaign } : {}),
      } });
      toast.show({ message: t('app.publishing.queued', { count: r.account_count }), tone: 'success' });
      renew(); setChosen([]); setBusy(false);
      onQueued();
    } catch (e) { setError(e); setBusy(false); }
  }

  if (accounts.error) return <ProblemNotice error={accounts.error} />;
  return (
    <Form onSubmit={() => void submit()} errors={errors} aria-labelledby="cp-publish-title" className="cp-panel">
      <h2 id="cp-publish-title">{t('app.publishing.publishTitle')}</h2>
      <p>{t('app.publishing.publishIntro', { version: String(item.current_version?.version_number ?? '') })}</p>
      <fieldset id="cp-publish-accounts" className="thy-fieldset cp-fieldset" aria-describedby={errors.fieldError('account_ids') ? 'cp-publish-accounts-error' : undefined}>
        <legend className="thy-field__label">{t('app.publishing.accounts')}</legend>
        {usable.length === 0 && <p className="cp-muted">{t('app.publishing.noUsableAccounts')}</p>}
        {usable.map((a) => (
          <Checkbox key={a.id} label={`${a.account_name} (${a.platform_code ?? ''})`} checked={chosen.includes(a.id)}
            onChange={(e) => setChosen((c) => (e.target.checked ? [...c, a.id] : c.filter((x) => x !== a.id)))} />
        ))}
        {errors.fieldError('account_ids') && <p id="cp-publish-accounts-error" className="thy-field__error">{errors.fieldError('account_ids')}</p>}
      </fieldset>
      <Select label={t('app.publishing.when')} value={when} onChange={(e) => setWhen(e.target.value as 'now' | 'later')}
        options={[{ value: 'now', label: t('app.publishing.now') }, { value: 'later', label: t('app.publishing.later') }]} />
      {when === 'later' && (
        <div className="cp-filters">
          <DateField id="cp-publish-date" label={t('app.publishing.date')} value={date} onChange={setDate} required error={errors.fieldError('schedule_at')} />
          <TextField label={t('app.publishing.time')} hint={t('app.publishing.timeHint', { zone: locale.timeZone })} value={time} inputMode="numeric"
            placeholder={t('app.publishing.timePlaceholder')} onChange={(e) => setTime(e.target.value)} />
        </div>
      )}
      {(campaigns.data?.length ?? 0) > 0 && (
        <Select id="cp-publish-campaign" label={t('app.publishing.campaign')} value={campaign} onChange={(e) => setCampaign(e.target.value)}
          options={[{ value: '', label: t('app.common.none') }, ...campaigns.data!.map((c) => ({ value: c.id, label: c.name }))]} />
      )}
      <Button variant="primary" type="submit" loading={busy}>{t('app.publishing.submit')}</Button>
    </Form>
  );
}
