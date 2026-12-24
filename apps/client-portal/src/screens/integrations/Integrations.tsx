import { Badge, Button, Checkbox, ConfirmAction, Form, Select, StatusTag, Table, Tabs, TextArea, TextField, useFormErrors, useI18n, useToast, type Column, type TabItem } from '@thyron/ui';
import { useState } from 'react';
import { AppLink, DataCard, Facts, Id, Page, useLabel } from '../../app/components.js';
import { useSession } from '../../app/session.js';
import { useQuery } from '../../lib/async.js';
import type { ApiKey, AutomationRule, ExternalAccessSettings, FederationOverview, GuestGrant, IdentityProvider, WebhookDelivery, WebhookEndpoint, WorkplaceConnector } from '../../lib/types.js';
import { When } from '../shared.js';
import { ShownOnce } from './shown-once.js';

const SCOPES = ['alerts:read', 'incidents:read', 'cases:read', 'publications:read'] as const;
const TRIGGERS = ['intelligence.alert.raised', 'incident.declared', 'incident.severity.changed', 'intelligence.threat_indicator.detected',
  'publishing.job.failed', 'content.approved', 'intelligence.authorisation.expiring'] as const;
const ACTIONS = ['notify_role', 'post_to_channel', 'deliver_webhook'] as const;
const WEBHOOK_EVENTS = ['incident.declared', 'incident.severity.changed', 'intelligence.alert.raised', 'intelligence.threat_indicator.detected',
  'publishing.job.completed', 'publishing.job.failed', 'content.approved'] as const;

/**
 * Integrations (M21): workspace API keys for the public API (v1 preview),
 * signed webhooks, governed automation, workplace connectors, single sign-on
 * and SCIM, and the limits for guests and share links. Each tab is shown to
 * the roles the API lets read it.
 */
export function IntegrationsScreen() {
  const { t } = useI18n();
  const { can } = useSession();
  const tabs: TabItem[] = [];
  if (can('listApiKeys')) tabs.push({ id: 'keys', label: t('app.integrations.tab.keys'), content: <ApiKeys /> });
  if (can('listWebhookEndpoints')) tabs.push({ id: 'webhooks', label: t('app.integrations.tab.webhooks'), content: <Webhooks /> });
  if (can('listAutomationRules')) tabs.push({ id: 'automation', label: t('app.integrations.tab.automation'), content: <Automation /> });
  if (can('listWorkplaceConnectors')) tabs.push({ id: 'workplace', label: t('app.integrations.tab.workplace'), content: <Workplace /> });
  if (can('getFederation')) tabs.push({ id: 'sso', label: t('app.integrations.tab.sso'), content: <SignIn /> });
  if (can('getExternalAccessSettings')) tabs.push({ id: 'external', label: t('app.integrations.tab.external'), content: <ExternalAccess /> });
  return (
    <Page title={t('app.integrations.title')} intro={t('app.integrations.intro')}>
      <p className="cp-breadcrumb"><AppLink to="/settings">{t('app.personal.back')}</AppLink></p>
      {tabs.length === 0 ? <p>{t('app.integrations.nothing')}</p> : <Tabs label={t('app.integrations.title')} tabs={tabs} />}
    </Page>
  );
}

function useNonce(): [number, () => void] {
  const [n, setN] = useState(0);
  return [n, () => setN((x) => x + 1)];
}

// ---------------------------------------------------------------- API keys
/** Workspace API keys (M21); also shown in the trust centre's security part (M22). */
export function ApiKeys() {
  const { t, fmt } = useI18n();
  const { api, workspaceId } = useSession();
  const [nonce, bump] = useNonce();
  const data = useQuery((signal) => api.get('/integrations/api-keys', { signal }), [nonce]);
  const [name, setName] = useState('');
  const [scopes, setScopes] = useState<string[]>(['alerts:read']);
  const [rate, setRate] = useState('');
  const [days, setDays] = useState('90');
  const [shown, setShown] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const errors = useFormErrors(error, { name: 'cp-key-name', scopes: 'cp-key-scopes', rate_limit_per_minute: 'cp-key-rate', expires_in_days: 'cp-key-days' });

  async function create() {
    setError(null);
    try {
      const k = await api.post('/integrations/api-keys', { body: {
        workspace_id: workspaceId ?? '', name: name.trim(), scopes: scopes as ApiKey['scopes'],
        ...(rate ? { rate_limit_per_minute: Number(rate) } : {}), ...(days ? { expires_in_days: Number(days) } : {}),
      } });
      setShown(k.key ?? null); setName(''); bump();
    } catch (e) { setError(e); }
  }
  async function rotate(id: string) {
    try { const k = await api.post('/integrations/api-keys/{keyId}/rotate', { path: { keyId: id }, body: { grace_hours: 24 } }); setShown(k.key ?? null); bump(); } catch (e) { setError(e); }
  }
  const columns: Column<ApiKey>[] = [
    { key: 'name', header: t('app.keys.name'), rowHeader: true, cell: (k) => <>{k.name} <code dir="ltr">{k.key_prefix}…</code></> },
    { key: 'scopes', header: t('app.keys.scopes'), cell: (k) => fmt.list(k.scopes.map((s) => t(`app.keys.scope.${s.replace(':', '_')}`))) },
    { key: 'rate', header: t('app.keys.rate'), align: 'end', cell: (k) => (k.rate_limit_per_minute ? fmt.number(k.rate_limit_per_minute) : t('app.keys.licenceRate')) },
    { key: 'used', header: t('app.keys.lastUsed'), cell: (k) => <When value={k.last_used_at} /> },
    { key: 'expires', header: t('app.keys.expires'), cell: (k) => <When value={k.expires_at} /> },
    { key: 'status', header: t('app.common.status'), cell: (k) => <StatusTag status={k.live ? 'active' : k.revoked_at ? 'revoked' : 'expired'} /> },
    { key: 'act', header: t('app.common.actions'), cell: (k) => (k.live ? (
      <div className="cp-row">
        <Button variant="secondary" onClick={() => void rotate(k.id)}>{t('app.keys.rotate')}</Button>
        <ConfirmAction triggerLabel={t('app.keys.revoke')} title={t('app.keys.revoke')} description={t('app.keys.revokeIntro')} confirmLabel={t('app.keys.revoke')} tone="danger" triggerVariant="secondary"
          onConfirm={async (reason) => { await api.post('/integrations/api-keys/{keyId}/revoke', { path: { keyId: k.id }, body: { reason } }); bump(); }} />
      </div>
    ) : '') },
  ];
  return (
    <DataCard title={t('app.keys.title')} query={data}>
      {(d) => (
        <>
          <p>{t('app.keys.intro')} <Badge>{t('app.keys.preview')}</Badge></p>
          {!d.public_api_switched_on && <p className="cp-notice" role="status">{t('app.keys.switchedOff')}</p>}
          {shown && <ShownOnce label={t('app.keys.newKey')} value={shown} onDone={() => setShown(null)} />}
          {d.keys.length > 0 && <Table caption={t('app.keys.title')} columns={columns} rows={d.keys} rowKey={(k) => k.id} />}
          {d.public_api_switched_on && (
            <Form onSubmit={() => void create()} errors={errors} aria-labelledby="cp-key-new">
              <h3 id="cp-key-new">{t('app.keys.create')}</h3>
              <TextField id="cp-key-name" label={t('app.keys.name')} required maxLength={100} value={name} error={errors.fieldError('name')} onChange={(e) => setName(e.target.value)} />
              <fieldset id="cp-key-scopes" className="cp-fieldset">
                <legend>{t('app.keys.scopes')}</legend>
                {SCOPES.map((s) => <Checkbox key={s} label={t(`app.keys.scope.${s.replace(':', '_')}`)} checked={scopes.includes(s)}
                  onChange={(e) => setScopes((c) => (e.target.checked ? [...c, s] : c.filter((x) => x !== s)))} />)}
              </fieldset>
              <TextField id="cp-key-rate" label={t('app.keys.rate')} hint={t('app.keys.rateHint')} type="number" inputMode="numeric" min={1} value={rate}
                error={errors.fieldError('rate_limit_per_minute')} onChange={(e) => setRate(e.target.value)} />
              <Select id="cp-key-days" label={t('app.keys.expires')} value={days} onChange={(e) => setDays(e.target.value)}
                options={['30', '90', '180', '365'].map((v) => ({ value: v, label: t('app.guests.daysOption', { n: Number(v) }) }))} />
              <Button variant="primary" type="submit">{t('app.keys.createButton')}</Button>
            </Form>
          )}
          <p className="cp-muted">{t('app.keys.docs')}</p>
        </>
      )}
    </DataCard>
  );
}

// ---------------------------------------------------------------- webhooks
function Webhooks() {
  const { t } = useI18n();
  const { api, workspaceId } = useSession();
  const toast = useToast();
  const [nonce, bump] = useNonce();
  const list = useQuery((signal) => api.get('/integrations/webhooks', { signal }), [nonce]);
  const [url, setUrl] = useState('');
  const [description, setDescription] = useState('');
  const [events, setEvents] = useState<string[]>(['incident.declared']);
  const [shown, setShown] = useState<string | null>(null);
  const [log, setLog] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const errors = useFormErrors(error, { url: 'cp-wh-url', event_types: 'cp-wh-events', description: 'cp-wh-desc' });

  async function create() {
    setError(null);
    try {
      const w = await api.post('/integrations/webhooks', { body: { workspace_id: workspaceId, url: url.trim(), event_types: events, ...(description.trim() ? { description: description.trim() } : {}) } });
      setShown(w.signing_secret ?? null); setUrl(''); setDescription(''); bump();
    } catch (e) { setError(e); }
  }
  async function act(fn: () => Promise<unknown>, message?: string) {
    setError(null);
    try { await fn(); bump(); if (message) toast.show({ message, tone: 'success' }); } catch (e) { setError(e); }
  }
  const columns: Column<WebhookEndpoint>[] = [
    { key: 'url', header: t('app.webhooks.url'), rowHeader: true, cell: (w) => <><code dir="ltr">{w.url}</code>{w.description ? <> · {w.description}</> : null}</> },
    { key: 'events', header: t('app.webhooks.events'), cell: (w) => <span dir="ltr">{w.event_types.join(', ')}</span> },
    { key: 'status', header: t('app.common.status'), cell: (w) => <><StatusTag status={w.status} />{w.status_reason ? <span className="cp-muted"> {w.status_reason}</span> : null}</> },
    { key: 'pending', header: t('app.webhooks.pending'), align: 'end', cell: (w) => String(w.pending ?? 0) },
    { key: 'act', header: t('app.common.actions'), cell: (w) => (
      <div className="cp-row">
        <Button variant="secondary" onClick={() => void act(() => api.post('/integrations/webhooks/{endpointId}/test', { path: { endpointId: w.id } }), t('app.webhooks.testQueued'))}>{t('app.webhooks.test')}</Button>
        <Button variant="secondary" onClick={() => void act(async () => { const r = await api.post('/integrations/webhooks/{endpointId}/rotate-secret', { path: { endpointId: w.id }, body: { overlap_hours: 24 } }); setShown(r.signing_secret ?? null); })}>{t('app.webhooks.rotate')}</Button>
        {w.status !== 'active'
          ? <Button variant="secondary" onClick={() => void act(() => api.patch('/integrations/webhooks/{endpointId}', { path: { endpointId: w.id }, body: { status: 'active' } }))}>{t('app.webhooks.resume')}</Button>
          : <Button variant="secondary" onClick={() => void act(() => api.patch('/integrations/webhooks/{endpointId}', { path: { endpointId: w.id }, body: { status: 'paused', reason: t('app.webhooks.pausedByAdmin') } }))}>{t('app.webhooks.pause')}</Button>}
        <Button variant="secondary" aria-expanded={log === w.id} onClick={() => setLog((l) => (l === w.id ? null : w.id))}>{t('app.webhooks.log')}</Button>
      </div>
    ) },
  ];
  return (
    <section className="cp-panel" aria-labelledby="cp-webhooks">
      <h2 id="cp-webhooks">{t('app.webhooks.title')}</h2>
      <p>{t('app.webhooks.intro')}</p>
      {shown && <ShownOnce label={t('app.webhooks.secret')} value={shown} onDone={() => setShown(null)} />}
      {error !== null && <p className="cp-notice" role="alert">{t('app.integrations.failed')}</p>}
      <DataCard title={t('app.webhooks.list')} headingLevel={3} query={list} empty={(d) => d.length === 0}>
        {(d) => <Table caption={t('app.webhooks.list')} columns={columns} rows={d} rowKey={(w) => w.id} />}
      </DataCard>
      {log && <DeliveryLog endpointId={log} />}
      <Form onSubmit={() => void create()} errors={errors} aria-labelledby="cp-wh-new">
        <h3 id="cp-wh-new">{t('app.webhooks.create')}</h3>
        <TextField id="cp-wh-url" label={t('app.webhooks.url')} hint={t('app.webhooks.urlHint')} required type="url" dir="ltr" value={url} error={errors.fieldError('url')} onChange={(e) => setUrl(e.target.value)} />
        <TextField id="cp-wh-desc" label={t('app.webhooks.description')} maxLength={200} value={description} onChange={(e) => setDescription(e.target.value)} />
        <fieldset id="cp-wh-events" className="cp-fieldset">
          <legend>{t('app.webhooks.events')}</legend>
          {WEBHOOK_EVENTS.map((ev) => <Checkbox key={ev} label={<span dir="ltr">{ev}</span>} checked={events.includes(ev)}
            onChange={(e) => setEvents((c) => (e.target.checked ? [...c, ev] : c.filter((x) => x !== ev)))} />)}
        </fieldset>
        <Button variant="primary" type="submit">{t('app.webhooks.createButton')}</Button>
      </Form>
    </section>
  );
}

function DeliveryLog({ endpointId }: { endpointId: string }) {
  const { t } = useI18n();
  const { api } = useSession();
  const list = useQuery((signal) => api.get('/integrations/webhooks/{endpointId}/deliveries', { path: { endpointId }, signal }), [endpointId]);
  const columns: Column<WebhookDelivery>[] = [
    { key: 'at', header: t('app.webhooks.created'), rowHeader: true, cell: (d) => <When value={d.created_at} /> },
    { key: 'type', header: t('app.webhooks.eventType'), cell: (d) => <span dir="ltr">{d.event_type}</span> },
    { key: 'status', header: t('app.common.status'), cell: (d) => <StatusTag status={d.status} /> },
    { key: 'attempts', header: t('app.webhooks.attempts'), align: 'end', cell: (d) => String(d.attempts) },
    { key: 'code', header: t('app.webhooks.lastCode'), cell: (d) => (d.last_status_code ? String(d.last_status_code) : '') },
    { key: 'next', header: t('app.webhooks.next'), cell: (d) => (d.status === 'pending' ? <When value={d.next_attempt_at} /> : '') },
  ];
  return (
    <DataCard title={t('app.webhooks.log')} headingLevel={3} query={list} empty={(d) => d.length === 0}>
      {(d) => <Table caption={t('app.webhooks.log')} columns={columns} rows={d} rowKey={(x) => x.id} />}
    </DataCard>
  );
}

// ---------------------------------------------------------------- automation
function Automation() {
  const { t } = useI18n();
  const { api, can, workspaceId, me } = useSession();
  const [nonce, bump] = useNonce();
  const list = useQuery((signal) => api.get('/integrations/automation-rules', { signal }), [nonce]);
  const [name, setName] = useState('');
  const [trigger, setTrigger] = useState<(typeof TRIGGERS)[number]>('incident.declared');
  const [action, setAction] = useState<(typeof ACTIONS)[number]>('notify_role');
  const [param, setParam] = useState('');
  const [error, setError] = useState<unknown>(null);
  const errors = useFormErrors(error, { name: 'cp-au-name', trigger_event: 'cp-au-trigger', action: 'cp-au-action', action_params: 'cp-au-param' });
  const paramKey = action === 'notify_role' ? 'role' : action === 'post_to_channel' ? 'message' : 'endpoint_id';

  async function draft() {
    setError(null);
    try {
      await api.post('/integrations/automation-rules', { body: { workspace_id: workspaceId ?? '', name: name.trim(), trigger_event: trigger, action, action_params: { [paramKey]: param.trim() } } });
      setName(''); setParam(''); bump();
    } catch (e) { setError(e); }
  }
  const columns: Column<AutomationRule>[] = [
    { key: 'name', header: t('app.automation.name'), rowHeader: true, cell: (r) => r.name },
    { key: 'when', header: t('app.automation.when'), cell: (r) => t(`app.automation.trigger.${r.trigger_event.replace(/\./g, '_')}`) },
    { key: 'then', header: t('app.automation.then'), cell: (r) => t(`app.automation.action.${r.action}`) },
    { key: 'status', header: t('app.common.status'), cell: (r) => <StatusTag status={r.status} /> },
    { key: 'runs', header: t('app.automation.runs'), align: 'end', cell: (r) => String(r.run_count ?? 0) },
    { key: 'act', header: t('app.common.actions'), cell: (r) => (
      <div className="cp-row">
        {r.status === 'draft' && can('activateAutomationRule') && r.created_by !== me.user.id && (
          <Button variant="secondary" onClick={() => void api.post('/integrations/automation-rules/{ruleId}/activate', { path: { ruleId: r.id } }).then(bump, setError)}>{t('app.automation.activate')}</Button>
        )}
        {r.status === 'draft' && r.created_by === me.user.id && <span className="cp-muted">{t('app.automation.otherActivates')}</span>}
        {r.status !== 'retired' && can('retireAutomationRule') && (
          <ConfirmAction triggerLabel={t('app.automation.retire')} title={t('app.automation.retire')} confirmLabel={t('app.automation.retire')} tone="danger" triggerVariant="secondary"
            onConfirm={async (reason) => { await api.post('/integrations/automation-rules/{ruleId}/retire', { path: { ruleId: r.id }, body: { reason } }); bump(); }} />
        )}
      </div>
    ) },
  ];
  return (
    <section className="cp-panel" aria-labelledby="cp-automation">
      <h2 id="cp-automation">{t('app.automation.title')}</h2>
      <p>{t('app.automation.intro')}</p>
      <DataCard title={t('app.automation.list')} headingLevel={3} query={list} empty={(d) => d.length === 0}>
        {(d) => <Table caption={t('app.automation.list')} columns={columns} rows={d} rowKey={(r) => r.id} />}
      </DataCard>
      {can('draftAutomationRule') && (
        <Form onSubmit={() => void draft()} errors={errors} aria-labelledby="cp-au-new">
          <h3 id="cp-au-new">{t('app.automation.draft')}</h3>
          <TextField id="cp-au-name" label={t('app.automation.name')} required maxLength={100} value={name} error={errors.fieldError('name')} onChange={(e) => setName(e.target.value)} />
          <Select id="cp-au-trigger" label={t('app.automation.when')} value={trigger} onChange={(e) => setTrigger(e.target.value as typeof trigger)}
            options={TRIGGERS.map((x) => ({ value: x, label: t(`app.automation.trigger.${x.replace(/\./g, '_')}`) }))} />
          <Select id="cp-au-action" label={t('app.automation.then')} value={action} onChange={(e) => setAction(e.target.value as typeof action)}
            options={ACTIONS.map((x) => ({ value: x, label: t(`app.automation.action.${x}`) }))} />
          <TextField id="cp-au-param" label={t(`app.automation.param.${paramKey}`)} required value={param} error={errors.fieldError('action_params')} onChange={(e) => setParam(e.target.value)}
            {...(paramKey !== 'message' ? { dir: 'ltr' } : {})} />
          <Button variant="primary" type="submit">{t('app.automation.draftButton')}</Button>
        </Form>
      )}
    </section>
  );
}

// ---------------------------------------------------------------- workplace connectors
function Workplace() {
  const { t } = useI18n();
  const { api } = useSession();
  const list = useQuery((signal) => api.get('/integrations/workplace-connectors', { signal }), []);
  const columns: Column<WorkplaceConnector>[] = [
    { key: 'name', header: t('app.workplace.name'), rowHeader: true, cell: (c) => c.name },
    { key: 'caps', header: t('app.workplace.capabilities'), cell: (c) => c.capabilities.map((x) => t(`app.workplace.capability.${x}`)).join(', ') },
    { key: 'state', header: t('app.common.status'), cell: (c) => <StatusTag status={c.configured ? 'connected' : 'disconnected'} /> },
    { key: 'sim', header: t('app.workplace.mode'), cell: (c) => (c.simulated ? <Badge>{t('app.workplace.simulated')}</Badge> : '') },
  ];
  return (
    <DataCard title={t('app.workplace.title')} query={list}>
      {(d) => (
        <>
          <p>{t('app.workplace.intro')}</p>
          <Table caption={t('app.workplace.title')} columns={columns} rows={d} rowKey={(c) => c.code} />
        </>
      )}
    </DataCard>
  );
}

// ---------------------------------------------------------------- single sign-on and SCIM
function SignIn() {
  const { t } = useI18n();
  const { api, can } = useSession();
  const [nonce, bump] = useNonce();
  const data = useQuery((signal) => api.get('/organisation/identity-providers', { signal }), [nonce]);
  const [shown, setShown] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  return (
    <DataCard title={t('app.sso.title')} query={data}>
      {(d: FederationOverview) => (
        <>
          <p>{t('app.sso.intro')}</p>
          {shown && <ShownOnce label={t('app.sso.token')} value={shown} onDone={() => setShown(null)} />}
          {error !== null && <p className="cp-notice" role="alert">{t('app.integrations.failed')}</p>}
          {d.providers.length === 0 ? <p>{t('app.sso.none')}</p> : (
            <ul className="cp-list">
              {d.providers.map((p) => <Provider key={p.id} p={p} onToken={(tok) => { setShown(tok); bump(); }} onChanged={bump} onError={setError} />)}
            </ul>
          )}
          {d.providers.some((p) => p.status === 'active') && (
            <>
              <h3>{t('app.sso.scim')}</h3>
              <Facts items={[[t('app.sso.scimBase'), <code dir="ltr">{d.scim_base_url}</code>]]} />
              <ul className="cp-list" aria-label={t('app.sso.tokens')}>
                {d.scim_tokens.filter((x) => !x.revoked_at).map((x) => (
                  <li key={x.id} className="cp-row">
                    <code dir="ltr">{x.token_prefix}…</code> <When value={x.last_used_at} />
                    {can('revokeScimToken') && <ConfirmAction triggerLabel={t('app.sso.revokeToken')} title={t('app.sso.revokeToken')} confirmLabel={t('app.sso.revokeToken')} tone="danger" triggerVariant="secondary"
                      onConfirm={async (reason) => { await api.post('/organisation/scim-tokens/{tokenId}/revoke', { path: { tokenId: x.id }, body: { reason } }); bump(); }} />}
                  </li>
                ))}
              </ul>
              <ScimGroups groups={d.scim_groups} onChanged={bump} />
            </>
          )}
          {can('requestIdentityProvider') && <RequestProvider onDone={bump} />}
        </>
      )}
    </DataCard>
  );
}

function Provider({ p, onToken, onChanged, onError }: { p: IdentityProvider; onToken: (t: string) => void; onChanged: () => void; onError: (e: unknown) => void }) {
  const { t } = useI18n();
  const { api, can } = useSession();
  return (
    <li>
      <Facts items={[
        [t('app.sso.provider'), <>{p.display_name} <Badge>{p.protocol.toUpperCase()}</Badge></>],
        [t('app.common.status'), <StatusTag status={p.status} />],
        [t('app.sso.domains'), <span dir="ltr">{(p.email_domains ?? []).join(', ')}</span>],
        !!p.decision_note && [t('app.sso.decision'), p.decision_note],
        !!p.last_error && [t('app.sso.lastError'), p.last_error],
      ]} />
      <div className="cp-row">
        {p.status === 'active' && can('issueScimToken') && (
          <Button variant="secondary" onClick={() => void api.post('/organisation/identity-providers/{providerId}/scim-tokens', { path: { providerId: p.id } })
            .then((r) => onToken(String((r as { token?: string }).token ?? '')), onError)}>{t('app.sso.issueToken')}</Button>
        )}
        {['requested', 'approved', 'active', 'failed'].includes(p.status) && can('disableIdentityProvider') && (
          <ConfirmAction triggerLabel={t('app.sso.disable')} title={t('app.sso.disable')} description={t('app.sso.disableIntro')} confirmLabel={t('app.sso.disable')} tone="danger" triggerVariant="secondary"
            onConfirm={async (reason) => { await api.post('/organisation/identity-providers/{providerId}/disable', { path: { providerId: p.id }, body: { reason } }); onChanged(); }} />
        )}
      </div>
    </li>
  );
}

function RequestProvider({ onDone }: { onDone: () => void }) {
  const { t } = useI18n();
  const { api } = useSession();
  const toast = useToast();
  const [protocol, setProtocol] = useState<'oidc' | 'saml'>('oidc');
  const [name, setName] = useState('');
  const [issuer, setIssuer] = useState('');
  const [clientId, setClientId] = useState('');
  const [secret, setSecret] = useState('');
  const [domains, setDomains] = useState('');
  const [error, setError] = useState<unknown>(null);
  const errors = useFormErrors(error, { display_name: 'cp-idp-name', settings: 'cp-idp-issuer', email_domains: 'cp-idp-domains', client_secret: 'cp-idp-secret' });

  async function request() {
    setError(null);
    try {
      const settings = protocol === 'oidc' ? { issuer: issuer.trim(), client_id: clientId.trim() } : { metadata_url: issuer.trim() };
      await api.post('/organisation/identity-providers', { body: { protocol, display_name: name.trim(), settings,
        ...(secret ? { client_secret: secret } : {}), email_domains: domains.split(/[\s,]+/).filter(Boolean) } });
      setName(''); setIssuer(''); setClientId(''); setSecret(''); setDomains('');
      toast.show({ message: t('app.sso.requested'), tone: 'success' }); onDone();
    } catch (e) { setError(e); }
  }
  return (
    <Form onSubmit={() => void request()} errors={errors} aria-labelledby="cp-idp-new">
      <h3 id="cp-idp-new">{t('app.sso.request')}</h3>
      <p className="cp-muted">{t('app.sso.requestIntro')}</p>
      <Select id="cp-idp-protocol" label={t('app.sso.protocol')} value={protocol} onChange={(e) => setProtocol(e.target.value as 'oidc' | 'saml')}
        options={[{ value: 'oidc', label: 'OpenID Connect' }, { value: 'saml', label: 'SAML 2.0' }]} />
      <TextField id="cp-idp-name" label={t('app.sso.displayName')} required value={name} error={errors.fieldError('display_name')} onChange={(e) => setName(e.target.value)} />
      <TextField id="cp-idp-issuer" label={t(protocol === 'oidc' ? 'app.sso.issuer' : 'app.sso.metadata')} required type="url" dir="ltr" value={issuer}
        error={errors.fieldError('settings')} onChange={(e) => setIssuer(e.target.value)} />
      {protocol === 'oidc' && <TextField id="cp-idp-client" label={t('app.sso.clientId')} required dir="ltr" value={clientId} onChange={(e) => setClientId(e.target.value)} />}
      {protocol === 'oidc' && <TextField id="cp-idp-secret" label={t('app.sso.clientSecret')} hint={t('app.sso.clientSecretHint')} type="password" autoComplete="off" dir="ltr"
        value={secret} error={errors.fieldError('client_secret')} onChange={(e) => setSecret(e.target.value)} />}
      <TextArea id="cp-idp-domains" label={t('app.sso.domains')} hint={t('app.sso.domainsHint')} rows={2} dir="ltr" value={domains} error={errors.fieldError('email_domains')} onChange={(e) => setDomains(e.target.value)} />
      <Button variant="primary" type="submit">{t('app.sso.requestButton')}</Button>
    </Form>
  );
}

const MAPPABLE_ROLES = ['analyst', 'incident_coordinator', 'case_investigator', 'content_creator', 'editorial_manager', 'auditor', 'compliance_officer', 'client_admin'] as const;

function ScimGroups({ groups, onChanged }: { groups: FederationOverview['scim_groups']; onChanged: () => void }) {
  const { t } = useI18n();
  const { api, can, workspaces } = useSession();
  const label = useLabel();
  const [error, setError] = useState<unknown>(null);
  if (groups.length === 0) return <p>{t('app.sso.noGroups')}</p>;
  return (
    <section aria-labelledby="cp-scim-groups">
      <h3 id="cp-scim-groups">{t('app.sso.groups')}</h3>
      <p className="cp-muted">{t('app.sso.groupsIntro')}</p>
      {error !== null && <p className="cp-notice" role="alert">{t('app.integrations.failed')}</p>}
      <ul className="cp-list">
        {groups.map((g) => (
          <li key={g.id} className="cp-filters">
            <strong>{g.display_name}</strong> <span className="cp-muted">{t('app.sso.members', { count: g.members ?? 0 })}</span>
            {can('mapScimGroup') ? (
              <>
                <Select label={t('app.sso.role')} value={g.role_code ?? ''} placeholder={t('app.sso.noRole')}
                  onChange={(e) => void api.put('/organisation/scim-groups/{groupId}/mapping', { path: { groupId: g.id }, body: { role_code: e.target.value || null, workspace_id: e.target.value ? (g.workspace_id ?? workspaces[0]?.id ?? null) : null } }).then(onChanged, setError)}
                  options={MAPPABLE_ROLES.map((r) => ({ value: r, label: label('role', r) }))} />
                <Select label={t('app.sso.workspace')} value={g.workspace_id ?? ''} placeholder={t('app.sso.noWorkspace')} disabled={!g.role_code}
                  onChange={(e) => void api.put('/organisation/scim-groups/{groupId}/mapping', { path: { groupId: g.id }, body: { role_code: g.role_code ?? null, workspace_id: e.target.value || null } }).then(onChanged, setError)}
                  options={workspaces.map((w) => ({ value: w.id, label: w.name }))} />
              </>
            ) : <span>{g.role_code ? label('role', g.role_code) : t('app.sso.noRole')}</span>}
          </li>
        ))}
      </ul>
    </section>
  );
}

// ---------------------------------------------------------------- external access
function ExternalAccess() {
  const { t } = useI18n();
  const { api, can } = useSession();
  const toast = useToast();
  const [nonce, bump] = useNonce();
  const data = useQuery((signal) => api.get('/organisation/external-access', { signal }), [nonce]);
  return (
    <div className="cp-stack">
      <DataCard title={t('app.external.title')} query={data}>
        {(s) => <ExternalForm s={s} canEdit={can('setExternalAccessSettings')} onSaved={() => { bump(); toast.show({ message: t('app.external.saved'), tone: 'success' }); }} />}
      </DataCard>
      {can('listGuestRequests') && <GuestRequests />}
    </div>
  );
}

function ExternalForm({ s, canEdit, onSaved }: { s: ExternalAccessSettings; canEdit: boolean; onSaved: () => void }) {
  const { t } = useI18n();
  const { api } = useSession();
  const [guests, setGuests] = useState(s.guest_access_enabled);
  const [guestDays, setGuestDays] = useState(String(s.guest_max_days ?? ''));
  const [links, setLinks] = useState(s.share_links_enabled);
  const [linkDays, setLinkDays] = useState(String(s.share_link_max_days ?? ''));
  const [error, setError] = useState<unknown>(null);
  const errors = useFormErrors(error, { guest_max_days: 'cp-ext-gdays', share_link_max_days: 'cp-ext-ldays' });
  async function save() {
    setError(null);
    try {
      await api.put('/organisation/external-access', { body: { guest_access_enabled: guests, guest_max_days: guestDays ? Number(guestDays) : null,
        share_links_enabled: links, share_link_max_days: linkDays ? Number(linkDays) : null } });
      onSaved();
    } catch (e) { setError(e); }
  }
  return (
    <Form onSubmit={() => void save()} errors={errors} aria-label={t('app.external.title')}>
      <p>{t('app.external.intro')}</p>
      {!s.country_allows_guests && <p className="cp-notice" role="status">{t('app.external.countryNoGuests')}</p>}
      {!s.country_allows_share_links && <p className="cp-notice" role="status">{t('app.external.countryNoLinks')}</p>}
      <Checkbox label={t('app.external.guests')} checked={guests} disabled={!canEdit || !s.country_allows_guests} onChange={(e) => setGuests(e.target.checked)} />
      <TextField id="cp-ext-gdays" label={t('app.external.guestDays')} type="number" min={1} max={90} disabled={!canEdit || !guests} value={guestDays}
        error={errors.fieldError('guest_max_days')} onChange={(e) => setGuestDays(e.target.value)} />
      <Checkbox label={t('app.external.links')} checked={links} disabled={!canEdit || !s.country_allows_share_links} onChange={(e) => setLinks(e.target.checked)} />
      <TextField id="cp-ext-ldays" label={t('app.external.linkDays')} type="number" min={1} max={90} disabled={!canEdit || !links} value={linkDays}
        error={errors.fieldError('share_link_max_days')} onChange={(e) => setLinkDays(e.target.value)} />
      {canEdit && <Button variant="primary" type="submit">{t('app.external.save')}</Button>}
      {s.updated_at && <p className="cp-muted">{t('app.external.updated')} <When value={s.updated_at} /> <Id value={s.updated_by} /></p>}
    </Form>
  );
}

function GuestRequests() {
  const { t } = useI18n();
  const { api, me } = useSession();
  const [nonce, bump] = useNonce();
  const list = useQuery((signal) => api.get('/intelligence/guest-requests', { signal }), [nonce]);
  const [shown, setShown] = useState<string | null>(null);
  const columns: Column<GuestGrant>[] = [
    { key: 'case', header: t('app.guests.case'), rowHeader: true, cell: (g) => g.case_number ?? <Id value={g.case_id} /> },
    { key: 'who', header: t('app.guests.guest'), cell: (g) => <>{g.guest_name} <span dir="ltr">{g.guest_email}</span></> },
    { key: 'purpose', header: t('app.guests.purpose'), cell: (g) => g.purpose ?? '' },
    { key: 'days', header: t('app.guests.days'), align: 'end', cell: (g) => String(g.days ?? '') },
    { key: 'act', header: t('app.common.actions'), cell: (g) => (g.requested_by === me.user.id ? <span className="cp-muted">{t('app.guests.otherDecides')}</span> : (
      <div className="cp-row">
        <ConfirmAction triggerLabel={t('app.guests.approve')} title={t('app.guests.approve')} description={t('app.guests.approveIntro')} confirmLabel={t('app.guests.approve')} triggerVariant="secondary"
          reasonLabel={t('app.guests.note')}
          onConfirm={async (note) => { const r = await api.post('/intelligence/guest-grants/{grantId}/decision', { path: { grantId: g.id }, body: { approve: true, note } }); setShown(r.invitation_token ?? null); bump(); }} />
        <ConfirmAction triggerLabel={t('app.guests.refuse')} title={t('app.guests.refuse')} confirmLabel={t('app.guests.refuse')} tone="danger" triggerVariant="secondary" reasonLabel={t('app.guests.note')}
          onConfirm={async (note) => { await api.post('/intelligence/guest-grants/{grantId}/decision', { path: { grantId: g.id }, body: { approve: false, note } }); bump(); }} />
      </div>
    )) },
  ];
  return (
    <section className="cp-panel" aria-labelledby="cp-guest-requests">
      <h2 id="cp-guest-requests">{t('app.guests.requests')}</h2>
      {shown && <ShownOnce label={t('app.guests.invitation')} value={shown} onDone={() => setShown(null)} />}
      <DataCard title={t('app.guests.requests')} headingLevel={3} query={list} empty={(d) => d.length === 0}>
        {(d) => <Table caption={t('app.guests.requests')} columns={columns} rows={d} rowKey={(g) => g.id} />}
      </DataCard>
    </section>
  );
}
