import { Card, EmptyState, Select, StatusTag, Table, TextArea, TextField, useI18n, useToast, type Column } from '@thyron/ui';
import { isApiError } from '@thyron/web-core';
import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { across, type AcrossResult } from '../app/across.js';
import { AcrossNotes, Loading, Notice, SectionProblem } from '../app/components.js';
import { FormDialog, useRequired } from '../app/forms.js';
import { useSession } from '../app/Session.js';
import { Page } from '../app/Shell.js';
import type { AccountType, ConnectionStatus, Platform, PlatformRateLimit, SocialAccount, SocialAccountCreate } from '../app/types.js';
import { collect } from '../lib/collect.js';
import { useAsync } from '../lib/useAsync.js';
import { attentionReasons } from './model.js';
import { parseBulk, type BulkLineError } from './bulk.js';

export const ACCOUNT_TYPES: AccountType[] = ['official_page', 'organisation_profile', 'channel', 'professional_account'];
const CONNECTION: ConnectionStatus[] = ['connected', 'disconnected', 'expired', 'revoked', 'suspended'];

export function usePlatforms() {
  const s = useSession();
  return useAsync<Platform[]>(async () => (await collect(s.api.paginate('/global/platforms', { query: { limit: 200 } }), 500)).items, [s.api]);
}

/** The Account Manager (specification 05 §3.1, 04 §1–7, ADR-0028): official accounts across workspaces. */
export function AccountsPage() {
  const { t, fmt } = useI18n();
  const s = useSession();
  const platforms = usePlatforms();
  const limits = useAsync<PlatformRateLimit[]>(async () => (await collect(s.api.paginate('/global/rate-limits', { query: { limit: 200 } }), 1000)).items, [s.api]);
  const accounts = useAsync<AcrossResult<SocialAccount>>(
    () => across(s, 'listAccounts', (ws) => s.api.paginate('/accounts', { query: { limit: 200 }, workspaceId: ws })), [s.api, s.workspaceId, s.workspaces]);
  const [platform, setPlatform] = useState('');
  const [connection, setConnection] = useState('');
  const [attentionOnly, setAttentionOnly] = useState(false);
  const registerIn = s.workspacesFor('registerAccount').filter((w) => w.status === 'active');
  // Registration refuses only a suspended platform; connecting needs it available globally and nationally (the API checks both).
  const available = (platforms.data ?? []).filter((p) => p.status !== 'suspended');

  const rows = useMemo(() => (accounts.data?.items ?? []).filter((a) =>
    (!platform || a.platform_code === platform) && (!connection || a.connection_status === connection) && (!attentionOnly || attentionReasons(a).length > 0)),
  [accounts.data, platform, connection, attentionOnly]);
  const platformName = (code: string | undefined) => (platforms.data ?? []).find((p) => p.code === code)?.name ?? code ?? '';

  const columns: Column<SocialAccount>[] = [
    { key: 'name', header: t('app.accounts.name'), rowHeader: true, cell: (a) => <Link className="thy-link" to={`/accounts/${a.workspace_id}/${a.id}`}>{a.account_name}</Link> },
    { key: 'platform', header: t('app.accounts.platform'), cell: (a) => platformName(a.platform_code) },
    { key: 'workspace', header: t('app.accounts.workspace'), cell: (a) => s.workspaceName(a.workspace_id) },
    { key: 'ownership', header: t('app.accounts.ownership'), cell: (a) => <StatusTag status={a.ownership_status === 'pending' ? 'unverified' : a.ownership_status} /> },
    { key: 'connection', header: t('app.accounts.connection'), cell: (a) => <StatusTag status={a.connection_status} /> },
    { key: 'health', header: t('app.accounts.health'), cell: (a) => (a.last_health_status ? <StatusTag status={a.last_health_status} /> : <span className="app-muted">{t('app.accounts.notChecked')}</span>) },
    { key: 'publishing', header: t('app.accounts.publishing'), cell: (a) => (a.publishing_suspended ? <StatusTag status="suspended" /> : <StatusTag status="active" />) },
    { key: 'checked', header: t('app.accounts.lastCheck'), cell: (a) => (a.last_health_check ? fmt.relativeTime(a.last_health_check) : '—') },
  ];

  return (
    <Page title={t('app.accounts.title')} description={t('app.accounts.description')}
      actions={registerIn.length > 0 ? (
        <>
          <RegisterAccount workspaces={registerIn} platforms={available} onDone={accounts.reload} />
          <RegisterBulk workspaces={registerIn} platforms={available} onDone={accounts.reload} />
        </>
      ) : undefined}>
      <div className="app-toolbar" role="group" aria-label={t('app.accounts.filters')}>
        <Select id="acc-platform" label={t('app.accounts.platform')} value={platform} onChange={(e) => setPlatform(e.target.value)}
          options={[{ value: '', label: t('app.common.all') }, ...(platforms.data ?? []).map((p) => ({ value: p.code, label: p.name }))]} />
        <Select id="acc-connection" label={t('app.accounts.connection')} value={connection} onChange={(e) => setConnection(e.target.value)}
          options={[{ value: '', label: t('app.common.all') }, ...CONNECTION.map((c) => ({ value: c, label: t(`ui.status.${c}`) }))]} />
        <label className="app-check"><input type="checkbox" checked={attentionOnly} onChange={(e) => setAttentionOnly(e.target.checked)} /> {t('app.accounts.attentionOnly')}</label>
      </div>
      <Card title={t('app.accounts.listTitle')}>
        {accounts.loading ? <Loading /> : accounts.error ? <SectionProblem error={accounts.error} onRetry={accounts.reload} /> : (
          <>
            <Table caption={t('app.accounts.caption', { count: rows.length })} columns={columns} rows={rows} rowKey={(a) => a.id}
              empty={<EmptyState title={t('app.accounts.none')} headingLevel={3} />} />
            <AcrossNotes result={accounts.data!} />
          </>
        )}
      </Card>
      <Card title={t('app.accounts.rateLimits')}>
        <p>{t('app.accounts.rateLimitsHint')}</p>
        {limits.loading ? <Loading /> : limits.error ? <SectionProblem error={limits.error} onRetry={limits.reload} /> : <RateLimitTable limits={limits.data ?? []} platformName={platformName} />}
      </Card>
    </Page>
  );
}

export function RateLimitTable({ limits, platformName }: { limits: PlatformRateLimit[]; platformName: (code: string | undefined) => string }) {
  const { t, fmt } = useI18n();
  const columns: Column<PlatformRateLimit>[] = [
    { key: 'platform', header: t('app.accounts.platform'), rowHeader: true, cell: (l) => platformName(l.platform_code) },
    { key: 'operation', header: t('app.accounts.operation'), cell: (l) => <code dir="ltr">{l.operation}</code> },
    { key: 'scope', header: t('app.accounts.limitScope'), cell: (l) => t(`app.limitScope.${l.scope}`) },
    { key: 'limit', header: t('app.accounts.limit'), align: 'end', cell: (l) => t('app.accounts.limitValue', { max: fmt.number(l.max_requests), window: fmt.number(l.window_seconds) }) },
    { key: 'source', header: t('app.accounts.limitSource'), cell: (l) => l.source },
  ];
  return <Table caption={t('app.accounts.rateLimitsCaption')} columns={columns} rows={limits} rowKey={(l) => l.id}
    empty={<EmptyState title={t('app.accounts.noRateLimits')} headingLevel={3} />} />;
}

function RegisterAccount({ workspaces, platforms, onDone }: { workspaces: { id: string; name: string }[]; platforms: Platform[]; onDone: () => void }) {
  const { t } = useI18n();
  const s = useSession();
  const toast = useToast();
  const required = useRequired();
  const empty = { workspace_id: s.workspaceId ?? (workspaces.length === 1 ? workspaces[0]!.id : ''), platform: '', account_name: '', account_type: '', public_identity: '', external_account_id: '' };
  const [v, setV] = useState(empty);
  const set = (k: keyof typeof empty) => (e: { target: { value: string } }) => setV((o) => ({ ...o, [k]: e.target.value }));
  return (
    <FormDialog triggerLabel={t('app.accounts.register')} triggerVariant="primary" title={t('app.accounts.register')} description={t('app.accounts.registerHint')} submitLabel={t('app.accounts.registerSubmit')}
      fields={{ workspace_id: 'acc-ws', platform: 'acc-pf', account_name: 'acc-name', account_type: 'acc-type', public_identity: 'acc-identity', external_account_id: 'acc-ext' }}
      onOpen={() => setV(empty)}
      validate={() => ({ workspace_id: required(v.workspace_id, t('app.accounts.workspace')), platform: required(v.platform, t('app.accounts.platform')),
        account_name: required(v.account_name, t('app.accounts.name')), account_type: required(v.account_type, t('app.accounts.type')),
        public_identity: required(v.public_identity, t('app.accounts.publicIdentity')) })}
      onSubmit={async () => {
        const body: SocialAccountCreate = { workspace_id: v.workspace_id, platform: v.platform, account_name: v.account_name.trim(), account_type: v.account_type as AccountType,
          public_identity: v.public_identity.trim(), ...(v.external_account_id.trim() ? { external_account_id: v.external_account_id.trim() } : {}) };
        const created = await s.api.post('/accounts', { body, workspaceId: v.workspace_id });
        toast.show({ message: t('app.accounts.registered', { name: created.account_name }), tone: 'success' });
        onDone();
      }}>
      {(e) => (
        <>
          <Select id="acc-ws" label={t('app.accounts.workspace')} required placeholder={t('app.form.choose')} value={v.workspace_id} onChange={set('workspace_id')}
            options={workspaces.map((w) => ({ value: w.id, label: w.name }))} error={e.fieldError('workspace_id')} />
          <Select id="acc-pf" label={t('app.accounts.platform')} required placeholder={t('app.form.choose')} value={v.platform} onChange={set('platform')}
            options={platforms.map((p) => ({ value: p.code, label: p.name }))} error={e.fieldError('platform')} />
          <TextField id="acc-name" label={t('app.accounts.name')} required value={v.account_name} onChange={set('account_name')} error={e.fieldError('account_name')} />
          <Select id="acc-type" label={t('app.accounts.type')} required placeholder={t('app.form.choose')} value={v.account_type} onChange={set('account_type')}
            options={ACCOUNT_TYPES.map((ty) => ({ value: ty, label: t(`app.accountType.${ty}`) }))} error={e.fieldError('account_type')} />
          <TextField id="acc-identity" label={t('app.accounts.publicIdentity')} hint={t('app.accounts.publicIdentityHint')} required value={v.public_identity} onChange={set('public_identity')} error={e.fieldError('public_identity')} />
          <TextField id="acc-ext" label={t('app.accounts.externalId')} hint={t('app.form.optional')} value={v.external_account_id} onChange={set('external_account_id')} error={e.fieldError('external_account_id')} />
        </>
      )}
    </FormDialog>
  );
}

function RegisterBulk({ workspaces, platforms, onDone }: { workspaces: { id: string; name: string }[]; platforms: Platform[]; onDone: () => void }) {
  const { t, fmt } = useI18n();
  const s = useSession();
  const toast = useToast();
  const required = useRequired();
  const [workspaceId, setWorkspaceId] = useState('');
  const [text, setText] = useState('');
  const [lineErrors, setLineErrors] = useState<BulkLineError[]>([]);
  const parsed = parseBulk(text, workspaceId);
  const describe = (le: BulkLineError) => t('app.bulk.lineError', { line: fmt.number(le.line), problem: t(`app.bulk.problem.${le.problem}`, { field: le.field ?? '' }) });
  return (
    <FormDialog triggerLabel={t('app.bulk.trigger')} title={t('app.bulk.title')} description={t('app.bulk.hint', { max: fmt.number(100) })} submitLabel={t('app.bulk.submit', { count: parsed.accounts.length })}
      fields={{ workspace: 'bulk-ws', accounts: 'bulk-text' }}
      onOpen={() => { setWorkspaceId(s.workspaceId ?? (workspaces.length === 1 ? workspaces[0]!.id : '')); setText(''); setLineErrors([]); }}
      validate={() => {
        setLineErrors(parsed.errors);
        const known = new Set(platforms.map((p) => p.code));
        const unknown = parsed.accounts.findIndex((a) => !known.has(a.platform));
        return {
          workspace: required(workspaceId, t('app.accounts.workspace')),
          accounts: parsed.errors.length ? describe(parsed.errors[0]!) : parsed.accounts.length === 0 ? t('app.bulk.empty')
            : parsed.accounts.length > 100 ? t('app.bulk.tooMany', { max: fmt.number(100) })
              : unknown >= 0 ? describe({ line: parsed.lines[unknown]!, problem: 'unknown_platform' }) : undefined,
        };
      }}
      onSubmit={async () => {
        try {
          const created = await s.api.post('/accounts/bulk', { body: { accounts: parsed.accounts }, workspaceId });
          toast.show({ message: t('app.bulk.done', { count: created.length }), tone: 'success' });
          onDone();
        } catch (e) {
          // Field errors name the row (/accounts/3/platform): show the line of the text instead.
          if (isApiError(e)) {
            const m = e.fieldErrors.map((f) => /^\/?accounts\/(\d+)\/?([a-z_]*)/.exec(f.field)).find(Boolean);
            if (m) setLineErrors([{ line: parsed.lines[Number(m[1])] ?? Number(m[1]) + 1, problem: 'rejected', field: m[2] || undefined }]);
          }
          throw e;
        }
      }}>
      {(e) => (
        <>
          <Select id="bulk-ws" label={t('app.accounts.workspace')} required placeholder={t('app.form.choose')} value={workspaceId} onChange={(ev) => setWorkspaceId(ev.target.value)}
            options={workspaces.map((w) => ({ value: w.id, label: w.name }))} error={e.fieldError('workspace')} />
          <TextArea id="bulk-text" label={t('app.bulk.label')} hint={t('app.bulk.format', { types: ACCOUNT_TYPES.join(', '), platforms: platforms.map((p) => p.code).join(', ') })}
            required rows={8} dir="ltr" value={text} onChange={(ev) => setText(ev.target.value)} error={e.fieldError('accounts')} />
          {lineErrors.length > 0 && <ul className="app-list" aria-label={t('app.bulk.problems')}>{lineErrors.map((le, i) => <li key={i}>{describe(le)}</li>)}</ul>}
          <p role="status">{t('app.bulk.count', { count: parsed.accounts.length })}</p>
          <Notice>{t('app.bulk.allOrNone')}</Notice>
        </>
      )}
    </FormDialog>
  );
}
