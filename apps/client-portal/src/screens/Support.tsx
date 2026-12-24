import { Badge, Button, Checkbox, Form, Select, StatusTag, Table, TextArea, TextField, useCursorPagination, useFormErrors, useI18n, useToast, type Column, type Tone } from '@thyron/ui';
import { isApiError, type components } from '@thyron/web-core';
import { useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { AccessNotice, AppLink, DataCard, Facts, Loading, Page, ProblemNotice } from '../app/components.js';
import { useSession } from '../app/session.js';
import { collect, useQuery } from '../lib/async.js';
import { NotFoundScreenBody } from './NotFound.js';
import { When } from './shared.js';

type Ticket = components['schemas']['SupportTicket'];
type Report = components['schemas']['ServiceLevelReport'];
export const SUPPORT_PRIORITIES = ['sev1', 'sev2', 'sev3', 'sev4'] as const;
export const SUPPORT_CATEGORIES = ['outage', 'defect', 'question', 'access', 'data_request', 'security'] as const;
const STATUSES = ['new', 'open', 'pending_customer', 'resolved', 'closed'] as const;
type Priority = (typeof SUPPORT_PRIORITIES)[number];
type Category = (typeof SUPPORT_CATEGORIES)[number];
const PRIORITY_TONE: Record<string, Tone> = { sev1: 'danger', sev2: 'warning', sev3: 'info', sev4: 'neutral' };

function Priority({ value }: { value: string }) {
  const { t } = useI18n();
  return <Badge tone={PRIORITY_TONE[value] ?? 'neutral'}>{t(`app.support.priority.${value}`)}</Badge>;
}

/** When THYRON support answers: only once the edition's service level is approved (a placeholder is never shown to customers). */
function ResponseDue({ ticket }: { ticket: Ticket }) {
  const { t } = useI18n();
  if (ticket.first_response_at) return <>{t('app.support.answered')} <When value={ticket.first_response_at} /></>;
  if (ticket.response_due_at) return <>{t('app.support.answerBy')} <When value={ticket.response_due_at} />{ticket.response_breached && <> <Badge tone="danger">{t('app.support.late')}</Badge></>}</>;
  return <>{t('app.support.answerSoon')}</>;
}

/**
 * Support (M22): the member's tickets to THYRON support (tenant owners and
 * the workspace's client administrators see every ticket of theirs), opening
 * a ticket, and the monthly service-level reports.
 */
export function SupportScreen() {
  const { t } = useI18n();
  const { api, can, access } = useSession();
  const [status, setStatus] = useState<(typeof STATUSES)[number] | ''>('');
  const [opening, setOpening] = useState(false);
  const list = useCursorPagination((cursor) => api.page('/support/tickets', { query: { limit: 20, ...(cursor ? { cursor } : {}), ...(status ? { status } : {}) } }), [status]);
  if (!can('listSupportTickets')) return <Page title={t('app.support.title')}><AccessNotice access={access('listSupportTickets')} /></Page>;
  const columns: Column<Ticket>[] = [
    { key: 'ref', header: t('app.support.reference'), rowHeader: true, cell: (x) => <AppLink to={`/support/${x.id}`}><span dir="ltr">{x.reference}</span></AppLink> },
    { key: 'subject', header: t('app.support.subject'), cell: (x) => x.subject },
    { key: 'priority', header: t('app.support.priorityLabel'), cell: (x) => <Priority value={x.priority} /> },
    { key: 'status', header: t('app.common.status'), cell: (x) => <StatusTag status={x.status} /> },
    { key: 'response', header: t('app.support.response'), cell: (x) => <ResponseDue ticket={x} /> },
    { key: 'opened', header: t('app.support.opened'), cell: (x) => <When value={x.created_at} /> },
  ];
  return (
    <Page title={t('app.support.title')} intro={t('app.support.intro')}
      actions={can('openSupportTicket') && !opening ? <Button variant="primary" onClick={() => setOpening(true)}>{t('app.support.open')}</Button> : undefined}>
      {opening && <OpenForm onDone={() => setOpening(false)} />}
      <div className="cp-filters">
        <Select label={t('app.common.status')} value={status} onChange={(e) => setStatus(e.target.value as (typeof STATUSES)[number] | '')}
          options={[{ value: '', label: t('app.common.all') }, ...STATUSES.map((s) => ({ value: s, label: t(`ui.status.${s}`) }))]} />
      </div>
      {list.error ? <ProblemNotice error={list.error} /> : (
        <Table caption={t('app.support.caption')} columns={columns} rows={list.items} rowKey={(x) => x.id} loading={list.loading} pagination={list.pagination} empty={t('app.support.empty')} />
      )}
      {can('listServiceLevelReports') && <Reports />}
    </Page>
  );
}

function OpenForm({ onDone }: { onDone: () => void }) {
  const { t } = useI18n();
  const { api } = useSession();
  const toast = useToast();
  const navigate = useNavigate();
  const [subject, setSubject] = useState('');
  const [description, setDescription] = useState('');
  const [priority, setPriority] = useState<Priority>('sev3');
  const [category, setCategory] = useState<Category>('question');
  const [personal, setPersonal] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [local, setLocal] = useState<Record<string, string | undefined>>({});
  const [busy, setBusy] = useState(false);
  const errors = useFormErrors(error, { subject: 'cp-sup-subject', description: 'cp-sup-description', priority: 'cp-sup-priority', category: 'cp-sup-category' }, local);
  async function submit() {
    const checks = { subject: subject.trim().length >= 5 ? undefined : t('app.support.subjectShort'), description: description.trim().length >= 10 ? undefined : t('app.support.descriptionShort') };
    setLocal(checks);
    if (checks.subject || checks.description) return;
    setBusy(true); setError(null);
    try {
      const x = await api.post('/support/tickets', { body: { subject: subject.trim(), description: description.trim(), priority, category, contains_personal_data: personal } });
      toast.show({ message: t('app.support.opened_toast', { ref: x.reference }), tone: 'success' });
      onDone();
      navigate(`/support/${x.id}`);
    } catch (e) { setError(e); setBusy(false); }
  }
  return (
    <Form onSubmit={() => void submit()} errors={errors} aria-labelledby="cp-sup-new" className="cp-panel">
      <h2 id="cp-sup-new">{t('app.support.openTitle')}</h2>
      <p className="cp-muted">{t('app.support.openHint')}</p>
      <TextField id="cp-sup-subject" label={t('app.support.subject')} required maxLength={200} value={subject} error={errors.fieldError('subject')} onChange={(e) => setSubject(e.target.value)} />
      <TextArea id="cp-sup-description" label={t('app.support.description')} hint={t('app.support.descriptionHint')} required rows={5} maxLength={10000} value={description}
        error={errors.fieldError('description')} onChange={(e) => setDescription(e.target.value)} />
      <Select id="cp-sup-priority" label={t('app.support.priorityLabel')} required value={priority} onChange={(e) => setPriority(e.target.value as Priority)}
        options={SUPPORT_PRIORITIES.map((p) => ({ value: p, label: t(`app.support.priorityLong.${p}`) }))} error={errors.fieldError('priority')} />
      <Select id="cp-sup-category" label={t('app.support.category')} value={category} onChange={(e) => setCategory(e.target.value as Category)}
        options={SUPPORT_CATEGORIES.map((c) => ({ value: c, label: t(`app.support.cat.${c}`) }))} error={errors.fieldError('category')} />
      <Checkbox label={t('app.support.personal')} hint={t('app.support.personalHint')} checked={personal} onChange={(e) => setPersonal(e.target.checked)} />
      <div className="cp-row">
        <Button variant="primary" type="submit" loading={busy}>{t('app.support.open')}</Button>
        <Button onClick={onDone} disabled={busy}>{t('app.common.cancel')}</Button>
      </div>
    </Form>
  );
}

function Reports() {
  const { t, fmt } = useI18n();
  const { api } = useSession();
  const reports = useQuery((signal) => collect(api.paginate('/support/service-level-reports', { signal })), []);
  return (
    <DataCard title={t('app.support.reports')} query={reports} empty={(d) => d.length === 0}>
      {(d: Report[]) => (
        <>
          <p className="cp-muted">{t('app.support.reportsIntro')}</p>
          <Table caption={t('app.support.reports')} rows={d} rowKey={(r) => r.id}
            columns={[
              { key: 'period', header: t('app.support.period'), rowHeader: true, cell: (r) => fmt.calendarDate(r.period_start, 'long') },
              { key: 'objective', header: t('app.support.objective'), cell: (r) => (r.published_objective != null ? fmt.percent(r.published_objective, 3) : t('app.support.objectivePending')) },
              { key: 'measured', header: t('app.support.measured'), cell: (r) => (r.measured_availability != null ? fmt.percent(r.measured_availability, 3) : t('app.support.notMeasured')) },
              { key: 'tickets', header: t('app.support.ticketsInTime'), cell: (r) => t('app.support.ticketsMet', { met: fmt.number(r.tickets_response_met ?? 0), responded: fmt.number(r.tickets_responded ?? 0) }) },
              { key: 'incidents', header: t('app.support.incidents'), cell: (r) => fmt.number(r.status_incidents ?? 0) },
            ]} />
        </>
      )}
    </DataCard>
  );
}

interface TicketEvent { id: string; kind: string; body?: string | null; from_value?: string | null; to_value?: string | null; actor_type?: string; created_at: string }

/** One ticket: its facts, the conversation with THYRON support, a reply and closing it. */
export function SupportTicketScreen() {
  const { t } = useI18n();
  const { ticketId = '' } = useParams();
  const { api, can } = useSession();
  const toast = useToast();
  const [nonce, setNonce] = useState(0);
  const [body, setBody] = useState('');
  const [error, setError] = useState<unknown>(null);
  const errors = useFormErrors(error, { body: 'cp-sup-reply' });
  const ticket = useQuery((signal) => api.get('/support/tickets/{ticketId}', { path: { ticketId }, signal }), [ticketId, nonce]);
  if (ticket.error) return isApiError(ticket.error) && ticket.error.status === 404 ? <NotFoundScreenBody /> : <Page title={t('app.support.title')}><ProblemNotice error={ticket.error} /></Page>;
  if (!ticket.data) return <Page title={t('app.support.title')}><Loading /></Page>;
  const x = ticket.data;
  const events = (x.events ?? []) as TicketEvent[];
  const done = x.status === 'closed';

  async function reply() {
    setError(null);
    if (!body.trim()) { setError(null); return; }
    try {
      await api.post('/support/tickets/{ticketId}/messages', { path: { ticketId }, body: { body: body.trim() } });
      setBody(''); setNonce((n) => n + 1);
      toast.show({ message: t('app.support.sent'), tone: 'success' });
    } catch (e) { setError(e); }
  }
  async function close() {
    try {
      await api.post('/support/tickets/{ticketId}/closure', { path: { ticketId } });
      setNonce((n) => n + 1);
      toast.show({ message: t('app.support.closed'), tone: 'success' });
    } catch (e) { setError(e); }
  }

  return (
    <Page title={`${x.reference} · ${x.subject}`} crumbs={[{ label: t('app.support.title'), href: '/support' }, { label: x.reference }]}
      actions={!done && can('closeSupportTicket') ? <Button onClick={() => void close()}>{t('app.support.close')}</Button> : undefined}>
      <Facts items={[
        [t('app.common.status'), <StatusTag status={x.status} />],
        [t('app.support.priorityLabel'), <Priority value={x.priority} />],
        [t('app.support.category'), t(`app.support.cat.${x.category}`)],
        [t('app.support.response'), <ResponseDue ticket={x} />],
        !!x.next_update_due_at && [t('app.support.nextUpdate'), <When value={x.next_update_due_at} />],
        [t('app.support.opened'), <When value={x.created_at} />],
        !!x.contains_personal_data && [t('app.support.personalShort'), t('app.support.personalYes')],
      ]} />
      <section className="cp-panel" aria-labelledby="cp-sup-desc"><h2 id="cp-sup-desc">{t('app.support.description')}</h2><p className="cp-prewrap">{x.description}</p></section>
      <section className="cp-panel" aria-labelledby="cp-sup-conv">
        <h2 id="cp-sup-conv">{t('app.support.conversation')}</h2>
        <ol className="cp-timeline">
          {events.map((e) => (
            <li key={e.id}>
              <When value={e.created_at} /> <Badge>{t(`app.support.actor.${e.actor_type ?? 'system'}`)}</Badge> {t(`app.support.event.${e.kind}`)}
              {e.kind === 'status' && e.to_value && <> <StatusTag status={e.to_value} /></>}
              {e.body && <p className="cp-prewrap">{e.body}</p>}
            </li>
          ))}
        </ol>
      </section>
      {!done && can('addSupportTicketMessage') && (
        <Form onSubmit={() => void reply()} errors={errors} aria-labelledby="cp-sup-write" className="cp-panel">
          <h2 id="cp-sup-write">{t('app.support.write')}</h2>
          <TextArea id="cp-sup-reply" label={t('app.support.message')} required rows={4} maxLength={10000} value={body} error={errors.fieldError('body')} onChange={(e) => setBody(e.target.value)} />
          <Button type="submit" variant="primary">{t('app.support.send')}</Button>
        </Form>
      )}
    </Page>
  );
}
