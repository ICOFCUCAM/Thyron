import { Button, Form, Select, StatusTag, Table, TextArea, TextField, useFormErrors, useI18n, useToast, type Column } from '@thyron/ui';
import type { components } from '@thyron/web-core';
import { useState } from 'react';
import { DataCard, Facts, Id, ProblemNotice } from '../../app/components.js';
import { useSession } from '../../app/session.js';
import { useQuery } from '../../lib/async.js';
import { When } from '../shared.js';

type S = components['schemas'];
type Protection = S['KeyProtection'];
type Operation = S['KeyOperation'];
type OpKind = Operation['operation'];

/** What the customer may ask for in each state of its key. */
const NEXT: Record<Protection['status'], readonly OpKind[]> = { off: ['enable'], active: ['rotate', 'revoke'], revoked: ['restore'] };
const KEY_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{2,127}$/;

/**
 * Customer-managed keys (M22, review item 204; migration 0060). Off unless
 * the country's environment switches them on; enabled, rotated, revoked and
 * restored by two people (a tenant owner asks, another tenant owner or the
 * compliance officer approves; revoke and restore with the key's name typed).
 * The screen says exactly what a revoked key makes unreadable, and what
 * stays readable because the key does not protect it.
 */
export function KeyProtection() {
  const { t } = useI18n();
  const { api, can } = useSession();
  const status = useQuery(() => api.get('/key-protection'), []);
  const ops = useQuery(() => api.get('/key-protection/operations'), []);
  const reload = () => { status.reload(); ops.reload(); };
  return (
    <div className="cp-stack">
      <DataCard title={t('app.cmk.title')} query={status}>
        {(p) => <Status p={p} />}
      </DataCard>
      <DataCard title={t('app.cmk.scope')} query={status}>
        {(p) => <Scope p={p} />}
      </DataCard>
      {status.data?.open_operation && <OpenOperation op={status.data.open_operation} keyName={status.data.key ? String((status.data.key as { key_name?: string }).key_name ?? '') : status.data.open_operation.key_name ?? ''} onDone={reload} />}
      {status.data && !status.data.open_operation && can('requestKeyOperation') && <RequestOperation p={status.data} onDone={reload} />}
      <DataCard title={t('app.cmk.history')} query={ops}>
        {(list) => <History list={list as Operation[]} />}
      </DataCard>
    </div>
  );
}

function Status({ p }: { p: Protection }) {
  const { t, fmt } = useI18n();
  const k = (p.key ?? null) as null | { key_name: string; kek_version: number; data_keys: number; enabled_at: string | null; rotated_at: string | null; revoked_at: string | null; restored_at: string | null };
  return (
    <>
      {!p.switched_on && <p className="cp-notice" role="note">{t('app.cmk.notSwitchedOn')}</p>}
      {p.switched_on && !p.key_service_configured && <p className="cp-notice" role="note">{t('app.cmk.noKeyService')}</p>}
      {p.status === 'revoked' && <p className="cp-danger-zone" role="alert">{t('app.cmk.revokedNow')}</p>}
      <Facts items={[
        [t('app.cmk.state'), t(`app.cmk.state.${p.status}`)],
        k && [t('app.cmk.keyName'), <code key="k" dir="ltr">{k.key_name}</code>],
        k && [t('app.cmk.keyVersion'), fmt.number(k.kek_version)],
        k && [t('app.cmk.dataKeys'), fmt.number(k.data_keys)],
        k?.enabled_at ? [t('app.cmk.enabledAt'), <When key="e" value={k.enabled_at} />] : null,
        k?.rotated_at ? [t('app.cmk.rotatedAt'), <When key="r" value={k.rotated_at} />] : null,
        k?.revoked_at ? [t('app.cmk.revokedAt'), <When key="v" value={k.revoked_at} />] : null,
        k?.restored_at ? [t('app.cmk.restoredAt'), <When key="s" value={k.restored_at} />] : null,
      ]} />
    </>
  );
}

function Scope({ p }: { p: Protection }) {
  const { t } = useI18n();
  return (
    <>
      <p>{t('app.cmk.scopeIntro')}</p>
      <div className="cp-grid">
        <section aria-labelledby="cp-keys-protects">
          <h3 id="cp-keys-protects">{t('app.cmk.protects')}</h3>
          <ul>{p.protects.map((x) => <li key={x}><strong>{t(`app.cmk.store.${x}`)}</strong> {t(`app.cmk.store.${x}.detail`)}</li>)}</ul>
        </section>
        <section aria-labelledby="cp-keys-readable">
          <h3 id="cp-keys-readable">{t('app.cmk.staysReadable')}</h3>
          <ul>{p.stays_readable.map((x) => <li key={x}><strong>{t(`app.cmk.readable.${x}`)}</strong> {t(`app.cmk.readable.${x}.detail`)}</li>)}</ul>
        </section>
      </div>
      <p className="cp-muted">{t('app.cmk.staffNote')}</p>
    </>
  );
}

function RequestOperation({ p, onDone }: { p: Protection; onDone: () => void }) {
  const { t } = useI18n();
  const { api } = useSession();
  const toast = useToast();
  const options = NEXT[p.status];
  const [operation, setOperation] = useState<OpKind>(options[0]!);
  const [keyName, setKeyName] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [local, setLocal] = useState<Record<string, string | undefined>>({});
  const errors = useFormErrors(error, { operation: 'cp-keys-op', key_name: 'cp-keys-name', reason: 'cp-keys-reason' }, local);
  if (!p.switched_on || !p.key_service_configured) return null;
  async function submit() {
    const checks = { key_name: operation === 'enable' && !KEY_NAME.test(keyName.trim()) ? t('app.cmk.keyNameFormat') : undefined,
      reason: reason.trim().length < 10 ? t('app.cmk.reasonTooShort') : undefined };
    const failing = Object.fromEntries(Object.entries(checks).filter(([, v]) => v));
    setLocal(failing);
    if (Object.keys(failing).length) return;
    setBusy(true); setError(null);
    try {
      await api.post('/key-protection/operations', { body: { operation, reason: reason.trim(), ...(operation === 'enable' ? { key_name: keyName.trim() } : {}) } });
      toast.show({ message: t('app.cmk.requested'), tone: 'success' });
      setReason(''); setKeyName(''); onDone();
    } catch (e) { setError(e); }
    setBusy(false);
  }
  return (
    <Form onSubmit={() => void submit()} errors={errors} aria-labelledby="cp-keys-request" className="cp-panel">
      <h3 id="cp-keys-request">{t('app.cmk.request')}</h3>
      <p>{t('app.cmk.requestIntro')}</p>
      <Select id="cp-keys-op" label={t('app.cmk.operation')} value={operation} onChange={(e) => setOperation(e.target.value as OpKind)}
        options={options.map((o) => ({ value: o, label: t(`app.cmk.op.${o}`) }))} error={errors.fieldError('operation')} />
      <p className="cp-muted" id="cp-keys-op-effect">{t(`app.cmk.op.${operation}.effect`)}</p>
      {operation === 'enable' && (
        <TextField id="cp-keys-name" label={t('app.cmk.keyName')} hint={t('app.cmk.keyNameHint')} required dir="ltr" autoComplete="off" value={keyName}
          onChange={(e) => setKeyName(e.target.value)} error={errors.fieldError('key_name')} />
      )}
      <TextArea id="cp-keys-reason" label={t('app.cmk.reason')} required value={reason} onChange={(e) => setReason(e.target.value)} error={errors.fieldError('reason')} />
      <Button variant={operation === 'revoke' ? 'danger' : 'primary'} type="submit" loading={busy}>{t('app.cmk.ask')}</Button>
    </Form>
  );
}

function OpenOperation({ op, keyName, onDone }: { op: Operation; keyName: string; onDone: () => void }) {
  const { t } = useI18n();
  const { api, can, me } = useSession();
  const toast = useToast();
  const [reason, setReason] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [local, setLocal] = useState<Record<string, string | undefined>>({});
  const errors = useFormErrors(error, { reason: 'cp-keys-decision-reason', confirmation: 'cp-keys-confirm' }, local);
  const mine = op.requested_by === me.user.id;
  const typed = op.operation === 'revoke' || op.operation === 'restore';
  async function decide(decision: 'approve' | 'refuse') {
    const checks = { reason: reason.trim().length < 5 ? t('app.cmk.decisionReasonTooShort') : undefined,
      confirmation: decision === 'approve' && typed && confirmation !== keyName ? t('app.cmk.confirmMismatch') : undefined };
    const failing = Object.fromEntries(Object.entries(checks).filter(([, v]) => v));
    setLocal(failing);
    if (Object.keys(failing).length) return;
    setBusy(true); setError(null);
    try {
      const r = await api.post('/key-protection/operations/{operationId}/decision', { path: { operationId: op.id },
        body: { decision, reason: reason.trim(), ...(typed && decision === 'approve' ? { confirmation } : {}) } });
      toast.show({ message: t(`app.cmk.decided.${r.status}`), tone: r.status === 'failed' ? 'danger' : 'success' });
      onDone();
    } catch (e) { setError(e); }
    setBusy(false);
  }
  async function act(path: 'retry' | 'cancel') {
    setBusy(true); setError(null);
    try {
      if (path === 'retry') await api.post('/key-protection/operations/{operationId}/retry', { path: { operationId: op.id } });
      else await api.post('/key-protection/operations/{operationId}/cancel', { path: { operationId: op.id }, body: { reason: t('app.cmk.cancelledByRequester') } });
      onDone();
    } catch (e) { setError(e); }
    setBusy(false);
  }
  return (
    <section className="cp-panel" aria-labelledby="cp-keys-open">
      <h3 id="cp-keys-open">{t('app.cmk.open', { operation: t(`app.cmk.op.${op.operation}`) })}</h3>
      <Facts items={[
        [t('app.common.status'), <StatusTag key="s" status={op.status} />],
        [t('app.cmk.reason'), op.reason],
        [t('app.cmk.requestedAt'), <When key="w" value={op.requested_at} />],
        [t('app.cmk.requestedBy'), mine ? t('app.cmk.you') : <Id key="i" value={op.requested_by} />],
      ]} />
      <p>{t(`app.cmk.op.${op.operation}.effect`)}</p>
      {error ? <ProblemNotice error={error} /> : null}
      {op.status === 'requested' && mine && <p className="cp-muted">{t('app.cmk.waitingForSecond')}</p>}
      {op.status === 'requested' && !mine && can('decideKeyOperation') && (
        <Form onSubmit={() => void decide('approve')} errors={errors} aria-labelledby="cp-keys-open">
          {typed && (
            <TextField id="cp-keys-confirm" label={t('app.cmk.confirmLabel', { name: keyName })} hint={t('app.cmk.confirmHint')} required dir="ltr" autoComplete="off"
              value={confirmation} onChange={(e) => setConfirmation(e.target.value)} error={errors.fieldError('confirmation')} />
          )}
          <TextArea id="cp-keys-decision-reason" label={t('app.cmk.decisionReason')} required value={reason} onChange={(e) => setReason(e.target.value)} error={errors.fieldError('reason')} />
          <div className="cp-row">
            <Button variant={op.operation === 'revoke' ? 'danger' : 'primary'} type="submit" loading={busy}>{t('app.cmk.approve')}</Button>
            <Button variant="secondary" onClick={() => void decide('refuse')} disabled={busy}>{t('app.cmk.refuse')}</Button>
          </div>
        </Form>
      )}
      {op.status === 'requested' && mine && can('cancelKeyOperation') && <Button variant="secondary" onClick={() => void act('cancel')} loading={busy}>{t('app.cmk.cancel')}</Button>}
      {op.status === 'approved' && can('retryKeyOperation') && (
        <>
          <p className="cp-muted">{t('app.cmk.approvedNotDone')}</p>
          <Button onClick={() => void act('retry')} loading={busy}>{t('app.cmk.retry')}</Button>
        </>
      )}
    </section>
  );
}

function History({ list }: { list: Operation[] }) {
  const { t } = useI18n();
  const columns: Column<Operation>[] = [
    { key: 'op', header: t('app.cmk.operation'), rowHeader: true, cell: (o) => t(`app.cmk.op.${o.operation}`) },
    { key: 'status', header: t('app.common.status'), cell: (o) => <StatusTag status={o.status} /> },
    { key: 'asked', header: t('app.cmk.requestedAt'), cell: (o) => <When value={o.requested_at} /> },
    { key: 'decided', header: t('app.cmk.decidedAt'), cell: (o) => <When value={o.decided_at ?? null} /> },
    { key: 'failure', header: t('app.cmk.outcome'), cell: (o) => (o.failure_code ? <code dir="ltr">{o.failure_code}</code> : o.status === 'completed' ? t('app.cmk.done') : '') },
  ];
  return <Table caption={t('app.cmk.history')} columns={columns} rows={list} rowKey={(o) => o.id} empty={t('app.cmk.noHistory')} />;
}
