import { Badge, Button, Checkbox, ConfirmAction, Form, Select, StatusTag, Table, TextArea, TextField, useFormErrors, useI18n, useToast, type Column } from '@thyron/ui';
import { useEffect, useMemo, useState } from 'react';
import { DataCard, Facts } from '../../app/components.js';
import { useRuntime } from '../../app/context.js';
import { useSession } from '../../app/session.js';
import { useQuery } from '../../lib/async.js';
import type { ChannelMessage, GuestGrant, Meeting, MeetingMinutes } from '../../lib/types.js';
import { When } from '../shared.js';
import { followChannel } from './live.js';
import { downloadFrom } from './shown-once.js';

type Subject = 'incident' | 'case';

/**
 * The recorded team channel of an incident or a case (M21): messages are kept
 * with the record and under its retention, mentions notify the people named,
 * and new messages arrive live. An export is watermarked with the person and time.
 */
export function TeamChannel({ subject, id, closed }: { subject: Subject; id: string; closed?: boolean }) {
  const { t } = useI18n();
  const { api, can, me } = useSession();
  const runtime = useRuntime();
  const toast = useToast();
  const [nonce, setNonce] = useState(0);
  const list = useQuery((signal) => subject === 'incident'
    ? api.get('/intelligence/incidents/{incidentId}/channel', { path: { incidentId: id }, signal })
    : api.get('/intelligence/cases/{caseId}/channel', { path: { caseId: id }, signal }), [subject, id, nonce]);
  const [body, setBody] = useState('');
  const [mentions, setMentions] = useState<string[]>([]);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const errors = useFormErrors(error, { body: `cp-ch-${subject}-body`, mentions: `cp-ch-${subject}-mentions` });
  const canPost = can(subject === 'incident' ? 'postIncidentChannelMessage' : 'postCaseChannelMessage') && !closed;
  const canExport = can(subject === 'incident' ? 'exportIncidentChannel' : 'exportCaseChannel');

  useEffect(() => followChannel(runtime, `/intelligence/${subject === 'incident' ? 'incidents' : 'cases'}/${id}/channel/stream`, () => setNonce((n) => n + 1)),
    [runtime, subject, id]);

  // People who can be mentioned: those who have written in this channel (the API checks each is a member).
  const people = useMemo(() => {
    const m = new Map<string, string>();
    for (const x of list.data ?? []) if (x.author_id && x.author_kind === 'person' && x.author_id !== me.user.id) m.set(x.author_id, x.author_name ?? x.author_id);
    return [...m];
  }, [list.data, me.user.id]);

  async function post() {
    setBusy(true); setError(null);
    try {
      const b = { body: body.trim(), mentions };
      if (subject === 'incident') await api.post('/intelligence/incidents/{incidentId}/channel', { path: { incidentId: id }, body: b });
      else await api.post('/intelligence/cases/{caseId}/channel', { path: { caseId: id }, body: b });
      setBody(''); setMentions([]); setNonce((n) => n + 1);
    } catch (e) { setError(e); }
    setBusy(false);
  }
  async function exportIt() {
    try {
      await downloadFrom(runtime, `/intelligence/${subject === 'incident' ? 'incidents' : 'cases'}/${id}/channel/export?format=csv`, `${subject}-${id}-channel.csv`);
      toast.show({ message: t('app.channel.exported'), tone: 'success' });
    } catch (e) { setError(e); }
  }

  const heading = `cp-ch-${subject}`;
  return (
    <section className="cp-panel" aria-labelledby={heading}>
      <h2 id={heading}>{t('app.channel.title')}</h2>
      <p className="cp-muted">{t('app.channel.intro')}</p>
      <DataCard title={t('app.channel.messages')} headingLevel={3} query={list} empty={(d) => d.length === 0}>
        {(d) => (
          <ol className="cp-timeline" aria-live="polite" aria-relevant="additions">
            {[...d].sort((a, b) => a.created_at.localeCompare(b.created_at)).map((m) => <Message key={m.id} m={m} />)}
          </ol>
        )}
      </DataCard>
      {canPost && (
        <Form onSubmit={() => void post()} errors={errors} aria-label={t('app.channel.post')}>
          <TextArea id={`cp-ch-${subject}-body`} label={t('app.channel.message')} required rows={3} maxLength={4000} showCount value={body}
            error={errors.fieldError('body')} onChange={(e) => setBody(e.target.value)} />
          {people.length > 0 && (
            <fieldset id={`cp-ch-${subject}-mentions`} className="cp-fieldset">
              <legend>{t('app.channel.mention')}</legend>
              {people.map(([uid, name]) => (
                <Checkbox key={uid} label={name} checked={mentions.includes(uid)}
                  onChange={(e) => setMentions((m) => (e.target.checked ? [...m, uid] : m.filter((x) => x !== uid)))} />
              ))}
            </fieldset>
          )}
          <div className="cp-row">
            <Button variant="primary" type="submit" loading={busy}>{t('app.channel.send')}</Button>
            {canExport && <Button type="button" variant="secondary" onClick={() => void exportIt()}>{t('app.channel.export')}</Button>}
          </div>
        </Form>
      )}
      {!canPost && canExport && <Button variant="secondary" onClick={() => void exportIt()}>{t('app.channel.export')}</Button>}
    </section>
  );
}

function Message({ m }: { m: ChannelMessage }) {
  const { t } = useI18n();
  const who = m.author_kind === 'person' ? (m.author_name ?? t('app.channel.someone')) : t(`app.channel.author.${m.author_kind}`);
  return (
    <li>
      <When value={m.created_at} /> <strong>{who}</strong>{m.author_kind !== 'person' && <> <Badge>{t(`app.channel.author.${m.author_kind}`)}</Badge></>}
      {(m.mentions ?? []).length > 0 && <> <Badge>{t('app.channel.mentions', { count: (m.mentions ?? []).length })}</Badge></>}
      <p className="cp-prewrap">{m.body}</p>
    </li>
  );
}

/** Meeting links and minutes of an incident (M21). Minutes are versioned: a correction is a new version, the earlier ones stay. */
export function Meetings({ incidentId, closed }: { incidentId: string; closed?: boolean }) {
  const { t } = useI18n();
  const { api, can } = useSession();
  const toast = useToast();
  const [nonce, setNonce] = useState(0);
  const list = useQuery((signal) => api.get('/intelligence/incidents/{incidentId}/meetings', { path: { incidentId }, signal }), [incidentId, nonce]);
  const [title, setTitle] = useState('');
  const [url, setUrl] = useState('');
  const [starts, setStarts] = useState('');
  const [error, setError] = useState<unknown>(null);
  const errors = useFormErrors(error, { title: 'cp-mt-title', join_url: 'cp-mt-url', starts_at: 'cp-mt-starts' });
  const writer = can('addIncidentMeeting') && !closed;

  async function add() {
    setError(null);
    try {
      const at = starts ? new Date(starts) : null;
      await api.post('/intelligence/incidents/{incidentId}/meetings', { path: { incidentId }, body: { title: title.trim(), join_url: url.trim(), starts_at: at && !Number.isNaN(at.getTime()) ? at.toISOString() : '' } });
      setTitle(''); setUrl(''); setStarts(''); setNonce((n) => n + 1);
      toast.show({ message: t('app.meetings.added'), tone: 'success' });
    } catch (e) { setError(e); }
  }

  return (
    <section className="cp-panel" aria-labelledby="cp-meetings">
      <h2 id="cp-meetings">{t('app.meetings.title')}</h2>
      <DataCard title={t('app.meetings.list')} headingLevel={3} query={list} empty={(d) => d.length === 0}>
        {(d) => (
          <ul className="cp-list">
            {d.map((m) => <MeetingItem key={m.id} m={m} writer={writer} onChanged={() => setNonce((n) => n + 1)} />)}
          </ul>
        )}
      </DataCard>
      {writer && (
        <Form onSubmit={() => void add()} errors={errors} aria-labelledby="cp-mt-new">
          <h3 id="cp-mt-new">{t('app.meetings.add')}</h3>
          <TextField id="cp-mt-title" label={t('app.meetings.meetingTitle')} required maxLength={200} value={title} error={errors.fieldError('title')} onChange={(e) => setTitle(e.target.value)} />
          <TextField id="cp-mt-url" label={t('app.meetings.link')} hint={t('app.meetings.linkHint')} required type="url" dir="ltr" value={url} error={errors.fieldError('join_url')} onChange={(e) => setUrl(e.target.value)} />
          <TextField id="cp-mt-starts" label={t('app.meetings.starts')} required type="datetime-local" value={starts} error={errors.fieldError('starts_at')} onChange={(e) => setStarts(e.target.value)} />
          <Button type="submit">{t('app.meetings.addButton')}</Button>
        </Form>
      )}
    </section>
  );
}

function MeetingItem({ m, writer, onChanged }: { m: Meeting; writer: boolean; onChanged: () => void }) {
  const { t } = useI18n();
  const { api } = useSession();
  const [open, setOpen] = useState(false);
  const [nonce, setNonce] = useState(0);
  const minutes = useQuery((signal) => api.get('/intelligence/meetings/{meetingId}/minutes', { path: { meetingId: m.id }, signal }), [m.id, nonce], open);
  const [text, setText] = useState('');
  const [error, setError] = useState<unknown>(null);
  const errors = useFormErrors(error, { body: `cp-min-${m.id}` });

  async function write() {
    setError(null);
    try {
      await api.post('/intelligence/meetings/{meetingId}/minutes', { path: { meetingId: m.id }, body: { body: text.trim() } });
      setText(''); setNonce((n) => n + 1); onChanged();
    } catch (e) { setError(e); }
  }
  async function mark(status: 'held' | 'cancelled') {
    try { await api.patch('/intelligence/meetings/{meetingId}', { path: { meetingId: m.id }, body: { status } }); onChanged(); } catch (e) { setError(e); }
  }
  const latest = (list: MeetingMinutes[]) => [...list].sort((a, b) => b.version - a.version);
  return (
    <li>
      <Facts items={[
        [t('app.meetings.meetingTitle'), m.title],
        [t('app.meetings.starts'), <When value={m.starts_at} />],
        [t('app.common.status'), <StatusTag status={m.status} />],
        [t('app.meetings.link'), <a className="thy-link" href={m.join_url} target="_blank" rel="noopener noreferrer" dir="ltr">{t('app.meetings.join')}</a>],
      ]} />
      <div className="cp-row">
        <Button variant="secondary" aria-expanded={open} onClick={() => setOpen((o) => !o)}>{t(open ? 'app.meetings.hideMinutes' : 'app.meetings.showMinutes')}</Button>
        {writer && m.status === 'scheduled' && <Button variant="secondary" onClick={() => void mark('held')}>{t('app.meetings.markHeld')}</Button>}
        {writer && m.status === 'scheduled' && <Button variant="secondary" onClick={() => void mark('cancelled')}>{t('app.meetings.cancel')}</Button>}
      </div>
      {open && (
        <>
          <DataCard title={t('app.meetings.minutes')} headingLevel={3} query={minutes} empty={(d) => d.length === 0}>
            {(d) => (
              <ol className="cp-list">
                {latest(d).map((x) => (
                  <li key={x.id}><Badge>{t('app.meetings.version', { n: x.version })}</Badge> <When value={x.recorded_at} /><p className="cp-prewrap">{x.body}</p></li>
                ))}
              </ol>
            )}
          </DataCard>
          {writer && (
            <Form onSubmit={() => void write()} errors={errors} aria-label={t('app.meetings.writeMinutes')}>
              <TextArea id={`cp-min-${m.id}`} label={t('app.meetings.writeMinutes')} hint={t('app.meetings.minutesHint')} required rows={4} value={text}
                error={errors.fieldError('body')} onChange={(e) => setText(e.target.value)} />
              <Button type="submit">{t('app.meetings.saveMinutes')}</Button>
            </Form>
          )}
        </>
      )}
    </li>
  );
}

/**
 * External counsel on one case (M21, D-43): an investigator asks, the tenant
 * owner or the compliance officer decides, and access ends by itself. Off
 * unless the country and the organisation both allow guests.
 */
export function CaseGuests({ caseId }: { caseId: string }) {
  const { t } = useI18n();
  const { api, can } = useSession();
  const toast = useToast();
  const [nonce, setNonce] = useState(0);
  const list = useQuery((signal) => api.get('/intelligence/cases/{caseId}/guests', { path: { caseId }, signal }), [caseId, nonce]);
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [purpose, setPurpose] = useState('');
  const [days, setDays] = useState('14');
  const [error, setError] = useState<unknown>(null);
  const errors = useFormErrors(error, { email: 'cp-g-email', name: 'cp-g-name', purpose: 'cp-g-purpose', days: 'cp-g-days' });

  async function request() {
    setError(null);
    try {
      await api.post('/intelligence/cases/{caseId}/guests', { path: { caseId }, body: { email: email.trim(), name: name.trim(), purpose: purpose.trim(), days: Number(days) } });
      setEmail(''); setName(''); setPurpose(''); setNonce((n) => n + 1);
      toast.show({ message: t('app.guests.requested'), tone: 'success' });
    } catch (e) { setError(e); }
  }
  const columns: Column<GuestGrant>[] = [
    { key: 'who', header: t('app.guests.guest'), rowHeader: true, cell: (g) => <>{g.guest_name} <span dir="ltr">{g.guest_email}</span></> },
    { key: 'status', header: t('app.common.status'), cell: (g) => <StatusTag status={g.status} /> },
    { key: 'until', header: t('app.guests.until'), cell: (g) => <When value={g.expires_at} /> },
    { key: 'act', header: t('app.common.actions'), cell: (g) => (can('revokeGuestAccess') && ['requested', 'approved', 'active'].includes(g.status) ? (
      <ConfirmAction triggerLabel={t('app.guests.revoke')} title={t('app.guests.revoke')} confirmLabel={t('app.guests.revoke')} tone="danger" triggerVariant="secondary"
        onConfirm={async (reason) => { await api.post('/intelligence/guest-grants/{grantId}/revoke', { path: { grantId: g.id }, body: { reason } }); setNonce((n) => n + 1); }} />
    ) : '') },
  ];
  return (
    <section className="cp-panel" aria-labelledby="cp-guests">
      <h2 id="cp-guests">{t('app.guests.title')}</h2>
      <p className="cp-muted">{t('app.guests.intro')}</p>
      <DataCard title={t('app.guests.list')} headingLevel={3} query={list} empty={(d) => d.length === 0}>
        {(d) => <Table caption={t('app.guests.list')} columns={columns} rows={d} rowKey={(g) => g.id} />}
      </DataCard>
      {can('requestGuestAccess') && (
        <Form onSubmit={() => void request()} errors={errors} aria-labelledby="cp-g-new">
          <h3 id="cp-g-new">{t('app.guests.request')}</h3>
          <TextField id="cp-g-name" label={t('app.guests.name')} required value={name} error={errors.fieldError('name')} onChange={(e) => setName(e.target.value)} />
          <TextField id="cp-g-email" label={t('app.guests.email')} required type="email" dir="ltr" value={email} error={errors.fieldError('email')} onChange={(e) => setEmail(e.target.value)} />
          <TextArea id="cp-g-purpose" label={t('app.guests.purpose')} required rows={2} value={purpose} error={errors.fieldError('purpose')} onChange={(e) => setPurpose(e.target.value)} />
          <Select id="cp-g-days" label={t('app.guests.days')} value={days} onChange={(e) => setDays(e.target.value)}
            options={['7', '14', '30', '60', '90'].map((d) => ({ value: d, label: t('app.guests.daysOption', { n: Number(d) }) }))} />
          <Button type="submit">{t('app.guests.requestButton')}</Button>
        </Form>
      )}
    </section>
  );
}
