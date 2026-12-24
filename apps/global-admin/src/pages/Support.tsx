import { Badge, Checkbox, Link, Select, StatusTag, Table, TextArea, TextField, useI18n, type Tone } from '@thyron/ui';
import { useEffect, useState } from 'react';
import { useParams } from 'react-router';
import { useSession } from '../app/session.js';
import { ActionForm } from '../components/ActionForm.js';
import { Code, Facts, PageHeader, Section } from '../components/Layout.js';
import { LoadError } from '../components/Problem.js';
import { all, useLoad } from '../lib/load.js';
import type { SupportAssignee, SupportTicketStaff } from '../lib/types.js';

export const PRIORITIES = ['sev1', 'sev2', 'sev3', 'sev4'] as const;
export const TICKET_STATUSES = ['new', 'open', 'pending_customer', 'resolved', 'closed'] as const;
const CATEGORIES = ['outage', 'defect', 'question', 'access', 'data_request', 'security'] as const;
type Priority = (typeof PRIORITIES)[number];
type TicketStatus = (typeof TICKET_STATUSES)[number];

const SLA_TONE: Record<string, Tone> = { response_running: 'info', update_running: 'info', response_breached: 'danger', update_breached: 'danger', met: 'success', stopped: 'neutral' };
const PRIORITY_TONE: Record<string, Tone> = { sev1: 'danger', sev2: 'warning', sev3: 'info', sev4: 'neutral' };

export function PriorityTag({ priority }: { priority: string }) {
  const { t } = useI18n();
  return <Badge tone={PRIORITY_TONE[priority] ?? 'neutral'}>{t(`ga.sup.priority.${priority}`)}</Badge>;
}

/** The SLA state as words and colour; a due time is shown with it. */
function SlaState({ ticket }: { ticket: SupportTicketStaff }) {
  const { t, fmt } = useI18n();
  const due = ticket.sla_state === 'response_running' ? ticket.response_due_at : ticket.sla_state === 'update_running' ? ticket.next_update_due_at : null;
  return (
    <span>
      <Badge tone={SLA_TONE[ticket.sla_state] ?? 'neutral'}>{t(`ga.sup.sla.${ticket.sla_state}`)}</Badge>
      {due && <> <span className="ga-muted">{t('ga.sup.due', { when: fmt.dateTime(due, 'medium', 'short') })}</span></>}
      {ticket.service_level_status === 'placeholder' && <> <span className="ga-muted">{t('ga.sup.placeholderTimers')}</span></>}
    </span>
  );
}

/**
 * Support (M22): every customer's tickets with priority, the SLA timers of
 * their edition, assignment and escalation. Customers open tickets in the
 * client portal; staff can open one for a customer. Every change is a ticket
 * event and audited.
 */
export function Support() {
  const { t } = useI18n();
  const { api } = useSession();
  const [status, setStatus] = useState('active');
  const [priority, setPriority] = useState('');
  const [mine, setMine] = useState('');
  const loaded = useLoad(async () => {
    const [tickets, tenants, assignees] = await Promise.all([
      all(api.paginate('/global/support/tickets', { query: {
        ...(status ? { status: status as 'active' | TicketStatus } : {}), ...(priority ? { priority: priority as Priority } : {}), ...(mine ? { assigned_to: mine } : {}),
      } }), 500),
      all(api.paginate('/global/tenants')),
      api.get('/global/support/assignees'),
    ]);
    return { tickets, tenants, assignees };
  }, [status, priority, mine]);
  const assignees = loaded.data?.assignees ?? [];
  const who = (id?: string | null) => (id ? assignees.find((a) => a.operator_id === id)?.display_name ?? id.slice(0, 8) : t('ga.sup.unassigned'));
  return (
    <div className="ga-page">
      <PageHeader title={t('ga.sup.title')} intro={t('ga.sup.intro')} />
      <Section id="ga-sup-tickets" title={t('ga.sup.tickets')} actions={loaded.data && <OpenTicket tenants={loaded.data.tenants} onDone={loaded.reload} />}>
        <div className="ga-filters">
          <Select id="ga-sup-status" label={t('ga.field.status')} value={status} onChange={(e) => setStatus(e.target.value)} placeholder={t('ga.rules.filterAll')}
            options={[{ value: 'active', label: t('ga.sup.active') }, ...TICKET_STATUSES.map((s) => ({ value: s, label: t(`ui.status.${s}`) }))]} />
          <Select id="ga-sup-priority" label={t('ga.sup.priority')} value={priority} onChange={(e) => setPriority(e.target.value)} placeholder={t('ga.rules.filterAll')}
            options={PRIORITIES.map((p) => ({ value: p, label: t(`ga.sup.priority.${p}`) }))} />
          <Select id="ga-sup-assignee" label={t('ga.sup.assignee')} value={mine} onChange={(e) => setMine(e.target.value)} placeholder={t('ga.rules.filterAll')}
            options={assignees.map((a) => ({ value: a.operator_id, label: a.display_name }))} />
        </div>
        {loaded.error !== null && <LoadError error={loaded.error} onRetry={loaded.reload} />}
        <Table caption={t('ga.sup.tickets')} rows={loaded.data?.tickets ?? []} rowKey={(x) => x.id} loading={loaded.loading} empty={t('ga.sup.noTickets')}
          columns={[
            { key: 'ref', header: t('ga.sup.reference'), rowHeader: true, cell: (x) => <Link href={`/support/${x.id}`}><span className="ga-nowrap"><Code>{x.reference}</Code></span></Link> },
            { key: 'subject', header: t('ga.sup.subject'), cell: (x) => <>{x.subject}{x.contains_personal_data && <> <Badge tone="warning">{t('ga.sup.personalData')}</Badge></>}</> },
            { key: 'customer', header: t('ga.ops.tenant'), cell: (x) => <Link href={`/tenants/${x.tenant_id}`}>{x.tenant_name}</Link> },
            { key: 'priority', header: t('ga.sup.priority'), cell: (x) => <PriorityTag priority={x.priority} /> },
            { key: 'status', header: t('ga.field.status'), cell: (x) => <StatusTag status={x.status} /> },
            { key: 'sla', header: t('ga.sup.sla'), cell: (x) => <SlaState ticket={x} /> },
            { key: 'assignee', header: t('ga.sup.assignee'), cell: (x) => who(x.assigned_to) },
            { key: 'level', header: t('ga.sup.escalation'), cell: (x) => (x.escalation_level ? t('ga.sup.level', { n: x.escalation_level }) : '—') },
          ]} />
      </Section>
    </div>
  );
}

function OpenTicket({ tenants, onDone }: { tenants: readonly { id: string; legal_name: string }[]; onDone: () => void }) {
  const { t } = useI18n();
  const { api } = useSession();
  const [tenant, setTenant] = useState('');
  const [subject, setSubject] = useState('');
  const [description, setDescription] = useState('');
  const [priority, setPriority] = useState<Priority>('sev3');
  const [category, setCategory] = useState<(typeof CATEGORIES)[number]>('question');
  const [personal, setPersonal] = useState(false);
  return (
    <ActionForm triggerLabel={t('ga.sup.open')} title={t('ga.sup.openTitle')} description={t('ga.sup.openHint')} submitLabel={t('ga.sup.open')} reason="none"
      fields={{ tenant_id: 'ga-st-tenant', subject: 'ga-st-subject', description: 'ga-st-description', priority: 'ga-st-priority', category: 'ga-st-category' }}
      onOpen={() => { setTenant(''); setSubject(''); setDescription(''); setPriority('sev3'); setCategory('question'); setPersonal(false); }}
      validate={() => ({ tenant_id: tenant ? undefined : t('ga.form.required'), subject: subject.trim().length >= 5 ? undefined : t('ga.sup.subjectShort'),
        description: description.trim().length >= 10 ? undefined : t('ga.sup.descriptionShort') })}
      onSubmit={async () => {
        await api.post('/global/support/tickets', { body: { tenant_id: tenant, subject: subject.trim(), description: description.trim(), priority, category, contains_personal_data: personal } });
      }} onDone={onDone}>
      {(errors) => (
        <>
          <Select id="ga-st-tenant" label={t('ga.ops.tenant')} required value={tenant} onChange={(e) => setTenant(e.target.value)} placeholder={t('ga.form.choose')}
            options={tenants.map((x) => ({ value: x.id, label: x.legal_name }))} error={errors.fieldError('tenant_id')} />
          <TextField id="ga-st-subject" label={t('ga.sup.subject')} required maxLength={200} value={subject} onChange={(e) => setSubject(e.target.value)} error={errors.fieldError('subject')} />
          <TextArea id="ga-st-description" label={t('ga.sup.description')} required maxLength={10000} value={description} onChange={(e) => setDescription(e.target.value)} error={errors.fieldError('description')} />
          <Select id="ga-st-priority" label={t('ga.sup.priority')} value={priority} onChange={(e) => setPriority(e.target.value as Priority)}
            options={PRIORITIES.map((p) => ({ value: p, label: t(`ga.sup.priorityLong.${p}`) }))} error={errors.fieldError('priority')} />
          <Select id="ga-st-category" label={t('ga.sup.category')} value={category} onChange={(e) => setCategory(e.target.value as (typeof CATEGORIES)[number])}
            options={CATEGORIES.map((c) => ({ value: c, label: t(`ga.sup.cat.${c}`) }))} error={errors.fieldError('category')} />
          <Checkbox label={t('ga.sup.personalDataLabel')} hint={t('ga.sup.personalDataHint')} checked={personal} onChange={(e) => setPersonal(e.target.checked)} />
        </>
      )}
    </ActionForm>
  );
}

interface TicketEvent { id: string; kind: string; body?: string | null; from_value?: string | null; to_value?: string | null; actor_type: string; created_at: string }
interface TicketNote { id: string; body: string; operator_id: string; created_at: string }

/** One ticket: facts, the conversation with the customer, internal notes and every change. */
export function SupportTicketPage() {
  const { t, fmt } = useI18n();
  const { api } = useSession();
  const { ticketId = '' } = useParams();
  const loaded = useLoad(async () => {
    const [ticket, assignees, incidents] = await Promise.all([
      api.get('/global/support/tickets/{ticketId}', { path: { ticketId } }),
      api.get('/global/support/assignees'),
      all(api.paginate('/global/status/incidents', { query: { state: 'open' } }), 100),
    ]);
    return { ticket, assignees, incidents };
  }, [ticketId]);
  const x = loaded.data?.ticket;
  const title = x ? `${x.reference} · ${x.subject}` : t('ga.sup.ticket');
  useEffect(() => { document.title = `${title} · ${t('ga.brand.title')}`; }, [title, t]);
  const who = (id?: string | null) => (id ? loaded.data?.assignees.find((a) => a.operator_id === id)?.display_name ?? id.slice(0, 8) : t('ga.sup.unassigned'));
  const events = ((x?.events ?? []) as unknown as TicketEvent[]);
  const notes = ((x?.notes ?? []) as unknown as TicketNote[]);
  const incident = loaded.data?.incidents.find((i) => i.id === x?.status_incident_id);
  return (
    <div className="ga-page">
      <PageHeader title={title} crumbs={[{ label: t('ga.nav.supportTickets'), href: '/support' }, { label: x?.reference ?? '…' }]}
        intro={x && <><PriorityTag priority={x.priority} /> <StatusTag status={x.status} /></>} />
      {loaded.error !== null && <LoadError error={loaded.error} onRetry={loaded.reload} />}
      {x && loaded.data && (
        <>
          <Section id="ga-tk-facts" title={t('ga.sup.facts')} actions={<>
            <Answer ticket={x} onDone={loaded.reload} />
            <Change ticket={x} assignees={loaded.data.assignees} onDone={loaded.reload} />
            {(x.escalation_level ?? 0) < 3 && x.status !== 'closed' && <Escalate ticket={x} onDone={loaded.reload} />}
            <LinkIncident ticket={x} incidents={loaded.data.incidents} onDone={loaded.reload} />
          </>}>
            <Facts items={[
              { label: t('ga.ops.tenant'), value: <Link href={`/tenants/${x.tenant_id}`}>{x.tenant_name ?? x.tenant_id.slice(0, 8)}</Link> },
              { label: t('ga.sup.category'), value: t(`ga.sup.cat.${x.category}`) },
              { label: t('ga.rel.edition'), value: <>{t(`ga.rel.editionName.${x.edition}`)} {x.service_level_status && <StatusTag status={x.service_level_status} />}</> },
              { label: t('ga.sup.sla'), value: <SlaState ticket={x} /> },
              { label: t('ga.sup.firstResponse'), value: x.first_response_at ? fmt.dateTime(x.first_response_at, 'medium', 'short') : null },
              { label: t('ga.sup.assignee'), value: who(x.assigned_to) },
              { label: t('ga.sup.escalation'), value: x.escalation_level ? t('ga.sup.level', { n: x.escalation_level }) : null },
              { label: t('ga.sup.incident'), value: x.status_incident_id ? <Link href={`/status-page/${x.status_incident_id}`}><Code>{incident?.reference ?? x.status_incident_id.slice(0, 8)}</Code></Link> : null },
              { label: t('ga.sup.personalData'), value: x.contains_personal_data ? t('ga.sup.personalDataYes') : t('ga.sup.personalDataNo') },
              { label: t('ga.sup.opened'), value: x.created_at ? fmt.dateTime(x.created_at, 'medium', 'short') : null },
            ]} />
            <h3>{t('ga.sup.description')}</h3>
            <p className="ga-prewrap">{x.description}</p>
          </Section>
          <Section id="ga-tk-history" title={t('ga.sup.history')}>
            <ol className="ga-timeline">
              {events.map((e) => (
                <li key={e.id}>
                  <span className="ga-muted">{fmt.dateTime(e.created_at, 'medium', 'short')} · {t(`ga.sup.actor.${e.actor_type}`)}</span>{' '}
                  <strong>{t(`ga.sup.event.${e.kind}`)}</strong>
                  {e.kind !== 'message' && e.kind !== 'opened' && (e.from_value || e.to_value) && <> <ChangeValue kind={e.kind} value={e.from_value} who={who} /> → <ChangeValue kind={e.kind} value={e.to_value} who={who} /></>}
                  {e.body && <p className="ga-prewrap">{e.body}</p>}
                </li>
              ))}
            </ol>
          </Section>
          <Section id="ga-tk-notes" title={t('ga.sup.notes')}>
            <p className="ga-muted">{t('ga.sup.notesIntro')}</p>
            {notes.length === 0 ? <p>{t('ga.sup.noNotes')}</p> : (
              <ol className="ga-timeline">
                {notes.map((n) => <li key={n.id}><span className="ga-muted">{fmt.dateTime(n.created_at, 'medium', 'short')} · {who(n.operator_id)}</span><p className="ga-prewrap">{n.body}</p></li>)}
              </ol>
            )}
          </Section>
        </>
      )}
    </div>
  );
}

/** A changed value in words: a status or priority label, a person's name, a reference. */
function ChangeValue({ kind, value, who }: { kind: string; value?: string | null; who: (id?: string | null) => string }) {
  const { t } = useI18n();
  if (!value) return <>—</>;
  if (kind === 'status') return <StatusTag status={value} />;
  if (kind === 'priority') return <PriorityTag priority={value} />;
  if (kind === 'assignment') return <>{who(value)}</>;
  if (kind === 'escalation') return <>{t('ga.sup.level', { n: value })}</>;
  return <Code>{value}</Code>;
}

function Answer({ ticket, onDone }: { ticket: SupportTicketStaff; onDone: () => void }) {
  const { t } = useI18n();
  const { api } = useSession();
  const [body, setBody] = useState('');
  const [internal, setInternal] = useState(false);
  return (
    <ActionForm triggerLabel={t('ga.sup.answer')} title={t('ga.sup.answerTitle', { ref: ticket.reference })} description={t('ga.sup.answerHint')} submitLabel={t('ga.sup.send')}
      reason="none" triggerVariant="primary" fields={{ body: 'ga-ta-body' }} onOpen={() => { setBody(''); setInternal(false); }}
      validate={() => ({ body: body.trim() ? undefined : t('ga.form.required') })}
      onSubmit={async () => { await api.post('/global/support/tickets/{ticketId}/messages', { path: { ticketId: ticket.id }, body: { body: body.trim(), internal } }); }} onDone={onDone}>
      {(errors) => (
        <>
          <TextArea id="ga-ta-body" label={t('ga.sup.message')} required maxLength={10000} value={body} onChange={(e) => setBody(e.target.value)} error={errors.fieldError('body')} />
          <Checkbox label={t('ga.sup.internal')} hint={t('ga.sup.internalHint')} checked={internal} onChange={(e) => setInternal(e.target.checked)} />
        </>
      )}
    </ActionForm>
  );
}

function Change({ ticket, assignees, onDone }: { ticket: SupportTicketStaff; assignees: readonly SupportAssignee[]; onDone: () => void }) {
  const { t } = useI18n();
  const { api } = useSession();
  const [status, setStatus] = useState<TicketStatus>(ticket.status);
  const [priority, setPriority] = useState<Priority>(ticket.priority);
  const [assignee, setAssignee] = useState(ticket.assigned_to ?? '');
  return (
    <ActionForm triggerLabel={t('ga.sup.change')} title={t('ga.sup.changeTitle', { ref: ticket.reference })} submitLabel={t('ga.action.save')} reason="none"
      fields={{ status: 'ga-tc-status', priority: 'ga-tc-priority', assigned_to: 'ga-tc-assignee' }}
      onOpen={() => { setStatus(ticket.status); setPriority(ticket.priority); setAssignee(ticket.assigned_to ?? ''); }}
      onSubmit={async () => {
        const body: { status?: TicketStatus; priority?: Priority; assigned_to?: string | null } = {};
        if (status !== ticket.status) body.status = status;
        if (priority !== ticket.priority) body.priority = priority;
        if ((assignee || null) !== (ticket.assigned_to ?? null)) body.assigned_to = assignee || null;
        if (Object.keys(body).length) await api.post('/global/support/tickets/{ticketId}/changes', { path: { ticketId: ticket.id }, body });
      }} onDone={onDone}>
      {(errors) => (
        <>
          <Select id="ga-tc-status" label={t('ga.field.status')} value={status} onChange={(e) => setStatus(e.target.value as TicketStatus)}
            options={TICKET_STATUSES.map((s) => ({ value: s, label: t(`ui.status.${s}`) }))} error={errors.fieldError('status')} />
          <Select id="ga-tc-priority" label={t('ga.sup.priority')} value={priority} onChange={(e) => setPriority(e.target.value as Priority)}
            options={PRIORITIES.map((p) => ({ value: p, label: t(`ga.sup.priorityLong.${p}`) }))} error={errors.fieldError('priority')} />
          <Select id="ga-tc-assignee" label={t('ga.sup.assignee')} value={assignee} onChange={(e) => setAssignee(e.target.value)} placeholder={t('ga.sup.unassigned')}
            options={assignees.map((a) => ({ value: a.operator_id, label: a.display_name }))} error={errors.fieldError('assigned_to')} />
        </>
      )}
    </ActionForm>
  );
}

function Escalate({ ticket, onDone }: { ticket: SupportTicketStaff; onDone: () => void }) {
  const { t } = useI18n();
  const { api } = useSession();
  return (
    <ActionForm triggerLabel={t('ga.sup.escalate')} title={t('ga.sup.escalateTitle', { ref: ticket.reference, n: (ticket.escalation_level ?? 0) + 1 })} description={t('ga.sup.escalateHint')}
      submitLabel={t('ga.sup.escalate')} tone="danger" triggerVariant="secondary"
      onSubmit={async (reason) => { await api.post('/global/support/tickets/{ticketId}/escalation', { path: { ticketId: ticket.id }, body: { reason } }); }} onDone={onDone} />
  );
}

function LinkIncident({ ticket, incidents, onDone }: { ticket: SupportTicketStaff; incidents: readonly { id: string; reference: string; title: Record<string, string | undefined> }[]; onDone: () => void }) {
  const { t, locale } = useI18n();
  const { api } = useSession();
  const [incident, setIncident] = useState(ticket.status_incident_id ?? '');
  const lang = locale.language.split('-')[0]!;
  return (
    <ActionForm triggerLabel={t('ga.sup.linkIncident')} title={t('ga.sup.linkTitle', { ref: ticket.reference })} description={t('ga.sup.linkHint')} submitLabel={t('ga.action.save')}
      reason="none" triggerVariant="ghost" fields={{ status_incident_id: 'ga-tl-incident' }} onOpen={() => setIncident(ticket.status_incident_id ?? '')}
      onSubmit={async () => { await api.put('/global/support/tickets/{ticketId}/status-incident', { path: { ticketId: ticket.id }, body: { status_incident_id: incident || null } }); }}
      onDone={onDone}>
      {(errors) => (
        <Select id="ga-tl-incident" label={t('ga.sup.incident')} value={incident} onChange={(e) => setIncident(e.target.value)} placeholder={t('ga.sup.noIncident')}
          options={incidents.map((i) => ({ value: i.id, label: `${i.reference} · ${i.title[lang] ?? Object.values(i.title)[0] ?? ''}` }))} error={errors.fieldError('status_incident_id')} />
      )}
    </ActionForm>
  );
}
