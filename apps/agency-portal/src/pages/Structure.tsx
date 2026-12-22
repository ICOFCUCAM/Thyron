import { Button, Card, DateField, EmptyState, Select, StatusTag, Table, TextArea, TextField, useI18n, useToast, type Column } from '@thyron/ui';
import { useState } from 'react';
import { Loading, Notice, SectionProblem } from '../app/components.js';
import { FormDialog, useRequired } from '../app/forms.js';
import { useSession } from '../app/Session.js';
import { Page } from '../app/Shell.js';
import type { ClientEngagement, Organisation, OrganisationHierarchy, OrganisationType, Workspace } from '../app/types.js';
import { collect } from '../lib/collect.js';
import { allows } from '../lib/roles.js';
import { useAsync } from '../lib/useAsync.js';

export const ORGANISATION_TYPES: OrganisationType[] = ['government', 'ministry', 'agency_body', 'regulator', 'public_institution', 'enterprise', 'subsidiary',
  'agency', 'client', 'ngo', 'international_organisation', 'political_organisation', 'other'];

/** Organisations, their levels and units, workspaces and an agency's clients (specification 02 §1.3, ADR-0003, ADR-0027 decision 4). */
export function StructurePage() {
  const { t } = useI18n();
  const s = useSession();
  const owner = allows('createOrganisation', s.tenantRoles);
  const orgs = useAsync<Organisation[]>(async () => (await collect(s.api.paginate('/organisations', { query: { limit: 200 } }), 1000)).items, [s.api]);
  const engagements = useAsync<ClientEngagement[]>(async () => (await collect(s.api.paginate('/agency/engagements', { query: { limit: 200 } }), 1000)).items, [s.api]);
  const [selected, setSelected] = useState<string | null>(null);
  const reloadAll = () => { orgs.reload(); engagements.reload(); s.reload(); };

  if (!allows('listOrganisations', s.tenantRoles)) {
    return <Page title={t('app.structure.title')}><Notice>{t('app.structure.notPermitted')}</Notice></Page>;
  }
  const list = orgs.data ?? [];
  const current = list.find((o) => o.id === selected) ?? null;
  const isAgency = s.me.tenant_type === 'agency' || list.some((o) => o.organisation_type === 'agency');
  const typeLabel = (ty: string) => t(`app.orgType.${ty}`);
  const columns: Column<Organisation>[] = [
    { key: 'legal_name', header: t('app.structure.name'), rowHeader: true, cell: (o) => o.legal_name },
    { key: 'type', header: t('app.structure.type'), cell: (o) => typeLabel(o.organisation_type) },
    { key: 'parent', header: t('app.structure.parent'), cell: (o) => (o.parent_organisation_id ? s.organisationName(o.parent_organisation_id) : '—') },
    { key: 'client', header: t('app.structure.agencyClient'), cell: (o) => (o.is_agency_client ? t('app.common.yes') : t('app.common.no')) },
    { key: 'status', header: t('app.structure.status'), cell: (o) => <StatusTag status={o.status} /> },
    { key: 'open', header: t('app.structure.actions'), cell: (o) => (
      <Button size="small" aria-pressed={selected === o.id} onClick={() => setSelected(o.id)}>{t('app.structure.show', { name: o.legal_name })}</Button>
    ) },
  ];

  return (
    <Page title={t('app.structure.title')} description={t('app.structure.description')}
      actions={owner ? <CreateOrganisation organisations={list} onDone={reloadAll} /> : undefined}>
      {!owner && <Notice>{t('app.structure.readOnly')}</Notice>}
      <Card title={t('app.structure.organisations')}>
        {orgs.loading ? <Loading /> : orgs.error ? <SectionProblem error={orgs.error} onRetry={orgs.reload} /> : (
          <Table caption={t('app.structure.organisationsCaption')} columns={columns} rows={list} rowKey={(o) => o.id}
            empty={<EmptyState title={t('app.structure.noOrganisations')} headingLevel={3} />} />
        )}
      </Card>
      {current && <OrganisationDetail organisation={current} owner={owner} onChanged={reloadAll} />}
      <Card title={t('app.structure.clients')}>
        {!isAgency && <Notice>{t('app.structure.clientsAgencyOnly')}</Notice>}
        {isAgency && owner && <RegisterClient onDone={reloadAll} />}
        {engagements.loading ? <Loading /> : engagements.error ? <SectionProblem error={engagements.error} onRetry={engagements.reload} /> : (
          <EngagementTable engagements={engagements.data ?? []} />
        )}
      </Card>
    </Page>
  );
}

function EngagementTable({ engagements }: { engagements: ClientEngagement[] }) {
  const { t, fmt } = useI18n();
  const s = useSession();
  const columns: Column<ClientEngagement>[] = [
    { key: 'client', header: t('app.structure.client'), rowHeader: true, cell: (e) => s.organisationName(e.client_organisation_id) },
    { key: 'scope', header: t('app.structure.scope'), cell: (e) => e.scope },
    { key: 'resp', header: t('app.structure.responsibility'), cell: (e) => t(`app.responsibility.${e.content_responsibility ?? 'client'}`) },
    { key: 'starts', header: t('app.structure.startsOn'), cell: (e) => fmt.calendarDate(e.starts_on) },
    { key: 'ends', header: t('app.structure.endsOn'), cell: (e) => (e.ends_on ? fmt.calendarDate(e.ends_on) : '—') },
    { key: 'status', header: t('app.structure.status'), cell: (e) => <StatusTag status={e.status} /> },
  ];
  return <Table caption={t('app.structure.clientsCaption')} columns={columns} rows={engagements} rowKey={(e) => e.id}
    empty={<EmptyState title={t('app.structure.noClients')} headingLevel={3} />} />;
}

function OrganisationDetail({ organisation, owner, onChanged }: { organisation: Organisation; owner: boolean; onChanged: () => void }) {
  const { t } = useI18n();
  const s = useSession();
  const h = useAsync<OrganisationHierarchy>(() => s.api.get('/organisations/{organisationId}/hierarchy', { path: { organisationId: organisation.id } }), [s.api, organisation.id]);
  const workspaces = s.workspaces.filter((w) => w.organisation_id === organisation.id);
  const levelLabel = (id: string) => h.data?.levels.find((l) => l.id === id)?.label ?? '';
  const unitName = (id: string | null | undefined) => (id ? h.data?.units.find((u) => u.id === id)?.name ?? id : '—');

  function UnitTree({ parent }: { parent: string | null }) {
    const children = (h.data?.units ?? []).filter((u) => (u.parent_id ?? null) === parent);
    if (children.length === 0) return null;
    return (
      <ul className="app-tree">
        {children.map((u) => (
          <li key={u.id}><span>{u.name}</span> <span className="app-muted">({levelLabel(u.level_id)})</span><UnitTree parent={u.id} /></li>
        ))}
      </ul>
    );
  }

  const wsColumns: Column<Workspace>[] = [
    { key: 'name', header: t('app.structure.workspace'), rowHeader: true, cell: (w) => w.name },
    { key: 'unit', header: t('app.structure.unit'), cell: (w) => unitName(w.unit_id) },
    { key: 'purpose', header: t('app.structure.purpose'), cell: (w) => w.purpose ?? '—' },
    { key: 'status', header: t('app.structure.status'), cell: (w) => <StatusTag status={w.status} /> },
    ...(owner ? [{ key: 'actions', header: t('app.structure.actions'), cell: (w: Workspace) => <EditWorkspace workspace={w} onDone={onChanged} /> }] : []),
  ];

  return (
    <Card title={t('app.structure.detailTitle', { name: organisation.legal_name })}>
      {h.loading ? <Loading /> : h.error ? <SectionProblem error={h.error} onRetry={h.reload} /> : (
        <div className="app-columns">
          <section aria-labelledby="levels-heading">
            <h3 id="levels-heading" className="app-subheading">{t('app.structure.levels')}</h3>
            {h.data!.levels.length === 0 ? <p>{t('app.structure.noLevels')}</p> : (
              <ol className="app-list">{h.data!.levels.map((l) => <li key={l.id}>{l.label}</li>)}</ol>
            )}
            {owner && <CreateLevel organisationId={organisation.id} nextOrder={(h.data!.levels.at(-1)?.level_order ?? 0) + 1} onDone={h.reload} />}
          </section>
          <section aria-labelledby="units-heading">
            <h3 id="units-heading" className="app-subheading">{t('app.structure.units')}</h3>
            {h.data!.units.length === 0 ? <p>{t('app.structure.noUnits')}</p> : <UnitTree parent={null} />}
            {owner && h.data!.levels.length > 0 && <CreateUnit hierarchy={h.data!} onDone={h.reload} />}
          </section>
        </div>
      )}
      <h3 className="app-subheading">{t('app.structure.workspaces')}</h3>
      <Table caption={t('app.structure.workspacesCaption', { name: organisation.legal_name })} columns={wsColumns} rows={workspaces} rowKey={(w) => w.id}
        empty={<EmptyState title={t('app.structure.noWorkspaces')} headingLevel={4} />} />
      {owner && <CreateWorkspace organisationId={organisation.id} units={h.data?.units ?? []} onDone={onChanged} />}
    </Card>
  );
}

function CreateOrganisation({ organisations, onDone }: { organisations: Organisation[]; onDone: () => void }) {
  const { t } = useI18n();
  const s = useSession();
  const toast = useToast();
  const required = useRequired();
  const [name, setName] = useState('');
  const [type, setType] = useState('');
  const [parent, setParent] = useState('');
  const [disclosure, setDisclosure] = useState('');
  return (
    <FormDialog triggerLabel={t('app.structure.createOrganisation')} triggerVariant="primary" title={t('app.structure.createOrganisation')} submitLabel={t('app.common.create')}
      fields={{ legal_name: 'org-name', organisation_type: 'org-type', parent_organisation_id: 'org-parent', funding_disclosure: 'org-disclosure' }}
      onOpen={() => { setName(''); setType(''); setParent(''); setDisclosure(''); }}
      validate={() => ({ legal_name: required(name, t('app.structure.name')), organisation_type: required(type, t('app.structure.type')) })}
      onSubmit={async () => {
        await s.api.post('/organisations', { body: { legal_name: name.trim(), organisation_type: type as OrganisationType,
          ...(parent ? { parent_organisation_id: parent } : {}), ...(disclosure.trim() ? { funding_disclosure: disclosure.trim() } : {}) } });
        toast.show({ message: t('app.structure.organisationCreated', { name: name.trim() }), tone: 'success' });
        onDone();
      }}>
      {(e) => (
        <>
          <TextField id="org-name" label={t('app.structure.name')} required value={name} onChange={(ev) => setName(ev.target.value)} error={e.fieldError('legal_name')} />
          <Select id="org-type" label={t('app.structure.type')} required placeholder={t('app.form.choose')} value={type} onChange={(ev) => setType(ev.target.value)}
            options={ORGANISATION_TYPES.map((ty) => ({ value: ty, label: t(`app.orgType.${ty}`) }))} error={e.fieldError('organisation_type')} />
          <Select id="org-parent" label={t('app.structure.parent')} hint={t('app.form.optional')} placeholder={t('app.structure.noParent')} value={parent}
            onChange={(ev) => setParent(ev.target.value)} options={organisations.map((o) => ({ value: o.id, label: o.legal_name }))} error={e.fieldError('parent_organisation_id')} />
          <TextArea id="org-disclosure" label={t('app.structure.fundingDisclosure')} hint={t('app.form.optional')} value={disclosure} onChange={(ev) => setDisclosure(ev.target.value)}
            error={e.fieldError('funding_disclosure')} />
        </>
      )}
    </FormDialog>
  );
}

function CreateLevel({ organisationId, nextOrder, onDone }: { organisationId: string; nextOrder: number; onDone: () => void }) {
  const { t, fmt } = useI18n();
  const s = useSession();
  const required = useRequired();
  const [label, setLabel] = useState('');
  return (
    <FormDialog triggerLabel={t('app.structure.addLevel')} title={t('app.structure.addLevel')} description={t('app.structure.levelOrder', { order: fmt.number(nextOrder) })}
      submitLabel={t('app.common.create')} fields={{ label: 'level-label', level_order: 'level-label' }} onOpen={() => setLabel('')}
      validate={() => ({ label: required(label, t('app.structure.levelLabel')) })}
      onSubmit={async () => { await s.api.post('/organisations/unit-levels', { body: { organisation_id: organisationId, level_order: nextOrder, label: label.trim() } }); onDone(); }}>
      {(e) => <TextField id="level-label" label={t('app.structure.levelLabel')} hint={t('app.structure.levelHint')} required value={label} onChange={(ev) => setLabel(ev.target.value)} error={e.fieldError('label')} />}
    </FormDialog>
  );
}

function CreateUnit({ hierarchy, onDone }: { hierarchy: OrganisationHierarchy; onDone: () => void }) {
  const { t } = useI18n();
  const s = useSession();
  const required = useRequired();
  const [name, setName] = useState('');
  const [level, setLevel] = useState('');
  const [parent, setParent] = useState('');
  return (
    <FormDialog triggerLabel={t('app.structure.addUnit')} title={t('app.structure.addUnit')} submitLabel={t('app.common.create')}
      fields={{ level_id: 'unit-level', parent_id: 'unit-parent', name: 'unit-name' }} onOpen={() => { setName(''); setLevel(''); setParent(''); }}
      validate={() => ({ level_id: required(level, t('app.structure.level')), name: required(name, t('app.structure.unitName')) })}
      onSubmit={async () => {
        await s.api.post('/organisations/units', { body: { organisation_id: hierarchy.organisation_id, level_id: level, name: name.trim(), ...(parent ? { parent_id: parent } : {}) } });
        onDone();
      }}>
      {(e) => (
        <>
          <Select id="unit-level" label={t('app.structure.level')} required placeholder={t('app.form.choose')} value={level} onChange={(ev) => setLevel(ev.target.value)}
            options={hierarchy.levels.map((l) => ({ value: l.id, label: l.label }))} error={e.fieldError('level_id')} />
          <Select id="unit-parent" label={t('app.structure.parentUnit')} hint={t('app.form.optional')} placeholder={t('app.structure.noParent')} value={parent}
            onChange={(ev) => setParent(ev.target.value)} options={hierarchy.units.map((u) => ({ value: u.id, label: u.name }))} error={e.fieldError('parent_id')} />
          <TextField id="unit-name" label={t('app.structure.unitName')} required value={name} onChange={(ev) => setName(ev.target.value)} error={e.fieldError('name')} />
        </>
      )}
    </FormDialog>
  );
}

function CreateWorkspace({ organisationId, units, onDone }: { organisationId: string; units: OrganisationHierarchy['units']; onDone: () => void }) {
  const { t } = useI18n();
  const s = useSession();
  const toast = useToast();
  const required = useRequired();
  const [name, setName] = useState('');
  const [unit, setUnit] = useState('');
  const [purpose, setPurpose] = useState('');
  return (
    <FormDialog triggerLabel={t('app.structure.createWorkspace')} title={t('app.structure.createWorkspace')} submitLabel={t('app.common.create')}
      fields={{ name: 'ws-name', unit_id: 'ws-unit', purpose: 'ws-purpose' }} onOpen={() => { setName(''); setUnit(''); setPurpose(''); }}
      validate={() => ({ name: required(name, t('app.structure.workspaceName')) })}
      onSubmit={async () => {
        await s.api.post('/workspaces', { body: { organisation_id: organisationId, name: name.trim(), ...(unit ? { unit_id: unit } : {}), ...(purpose.trim() ? { purpose: purpose.trim() } : {}) } });
        toast.show({ message: t('app.structure.workspaceCreated', { name: name.trim() }), tone: 'success' });
        onDone();
      }}>
      {(e) => (
        <>
          <TextField id="ws-name" label={t('app.structure.workspaceName')} required value={name} onChange={(ev) => setName(ev.target.value)} error={e.fieldError('name')} />
          <Select id="ws-unit" label={t('app.structure.unit')} hint={t('app.form.optional')} placeholder={t('app.structure.noUnit')} value={unit}
            onChange={(ev) => setUnit(ev.target.value)} options={units.map((u) => ({ value: u.id, label: u.name }))} error={e.fieldError('unit_id')} />
          <TextArea id="ws-purpose" label={t('app.structure.purpose')} hint={t('app.form.optional')} value={purpose} onChange={(ev) => setPurpose(ev.target.value)} error={e.fieldError('purpose')} />
        </>
      )}
    </FormDialog>
  );
}

function EditWorkspace({ workspace, onDone }: { workspace: Workspace; onDone: () => void }) {
  const { t } = useI18n();
  const s = useSession();
  const required = useRequired();
  const [name, setName] = useState(workspace.name);
  const [purpose, setPurpose] = useState(workspace.purpose ?? '');
  const [status, setStatus] = useState<Workspace['status']>(workspace.status);
  const [reason, setReason] = useState('');
  if (workspace.status === 'archived') return <span className="app-muted">{t('app.structure.archivedFinal')}</span>;
  return (
    <FormDialog triggerLabel={t('app.structure.editWorkspace', { name: workspace.name })} title={t('app.structure.editWorkspace', { name: workspace.name })}
      submitLabel={t('app.common.save')} fields={{ name: 'wse-name', purpose: 'wse-purpose', status: 'wse-status', reason: 'wse-reason' }}
      onOpen={() => { setName(workspace.name); setPurpose(workspace.purpose ?? ''); setStatus(workspace.status); setReason(''); }}
      validate={() => ({ name: required(name, t('app.structure.workspaceName')), reason: reason.trim().length < 5 ? t('ui.confirm.reasonTooShort', { min: 5 }) : undefined })}
      onSubmit={async () => {
        const body: { name?: string; purpose?: string | null; status?: Workspace['status']; reason: string } = { reason: reason.trim() };
        if (name.trim() !== workspace.name) body.name = name.trim();
        if ((purpose.trim() || null) !== (workspace.purpose ?? null)) body.purpose = purpose.trim() || null;
        if (status !== workspace.status) body.status = status;
        await s.api.patch('/workspaces/{workspaceId}', { path: { workspaceId: workspace.id }, body });
        onDone();
      }}>
      {(e) => (
        <>
          <TextField id="wse-name" label={t('app.structure.workspaceName')} required value={name} onChange={(ev) => setName(ev.target.value)} error={e.fieldError('name')} />
          <TextArea id="wse-purpose" label={t('app.structure.purpose')} value={purpose} onChange={(ev) => setPurpose(ev.target.value)} error={e.fieldError('purpose')} />
          <Select id="wse-status" label={t('app.structure.status')} hint={t('app.structure.archiveHint')} value={status} onChange={(ev) => setStatus(ev.target.value as Workspace['status'])}
            options={(['active', 'suspended', 'archived'] as const).map((v) => ({ value: v, label: t(`ui.status.${v}`) }))} error={e.fieldError('status')} />
          <TextArea id="wse-reason" label={t('ui.confirm.reasonLabel')} hint={t('ui.confirm.reasonHint', { min: 5 })} required value={reason} onChange={(ev) => setReason(ev.target.value)} error={e.fieldError('reason')} />
        </>
      )}
    </FormDialog>
  );
}

function RegisterClient({ onDone }: { onDone: () => void }) {
  const { t } = useI18n();
  const s = useSession();
  const toast = useToast();
  const required = useRequired();
  const [name, setName] = useState('');
  const [type, setType] = useState('');
  const [workspace, setWorkspace] = useState('');
  const [scope, setScope] = useState('');
  const [services, setServices] = useState('');
  const [resp, setResp] = useState<'client' | 'agency' | 'shared'>('client');
  const [starts, setStarts] = useState('');
  const [ends, setEnds] = useState('');
  return (
    <FormDialog triggerLabel={t('app.structure.registerClient')} triggerVariant="primary" title={t('app.structure.registerClient')} description={t('app.structure.registerClientHint')}
      submitLabel={t('app.structure.register')}
      fields={{ legal_name: 'cl-name', organisation_type: 'cl-type', workspace_name: 'cl-ws', engagement: 'cl-scope', 'engagement/scope': 'cl-scope', 'engagement/services': 'cl-services',
        'engagement/content_responsibility': 'cl-resp', 'engagement/starts_on': 'cl-starts', 'engagement/ends_on': 'cl-ends' }}
      onOpen={() => { setName(''); setType(''); setWorkspace(''); setScope(''); setServices(''); setResp('client'); setStarts(''); setEnds(''); }}
      validate={() => ({ legal_name: required(name, t('app.structure.name')), organisation_type: required(type, t('app.structure.type')),
        engagement: required(scope, t('app.structure.scope')) ?? (starts ? undefined : t('app.form.required', { field: t('app.structure.startsOn') })) })}
      onSubmit={async () => {
        const list = services.split(/[\s,]+/).map((x) => x.trim()).filter(Boolean);
        await s.api.post('/clients', { body: { legal_name: name.trim(), organisation_type: type as OrganisationType, ...(workspace.trim() ? { workspace_name: workspace.trim() } : {}),
          engagement: { scope: scope.trim(), content_responsibility: resp, starts_on: starts, ...(ends ? { ends_on: ends } : {}), ...(list.length ? { services: list } : {}) } } });
        toast.show({ message: t('app.structure.clientRegistered', { name: name.trim() }), tone: 'success' });
        onDone();
      }}>
      {(e) => (
        <>
          <TextField id="cl-name" label={t('app.structure.name')} required value={name} onChange={(ev) => setName(ev.target.value)} error={e.fieldError('legal_name')} />
          <Select id="cl-type" label={t('app.structure.type')} required placeholder={t('app.form.choose')} value={type} onChange={(ev) => setType(ev.target.value)}
            options={ORGANISATION_TYPES.map((ty) => ({ value: ty, label: t(`app.orgType.${ty}`) }))} error={e.fieldError('organisation_type')} />
          <TextField id="cl-ws" label={t('app.structure.clientWorkspace')} hint={t('app.form.optional')} value={workspace} onChange={(ev) => setWorkspace(ev.target.value)} error={e.fieldError('workspace_name')} />
          <TextArea id="cl-scope" label={t('app.structure.scope')} required value={scope} onChange={(ev) => setScope(ev.target.value)} error={e.fieldError('engagement/scope') ?? e.fieldError('engagement')} />
          <TextField id="cl-services" label={t('app.structure.services')} hint={t('app.structure.servicesHint')} value={services} onChange={(ev) => setServices(ev.target.value)} error={e.fieldError('engagement/services')} />
          <Select id="cl-resp" label={t('app.structure.responsibility')} value={resp} onChange={(ev) => setResp(ev.target.value as typeof resp)}
            options={(['client', 'agency', 'shared'] as const).map((v) => ({ value: v, label: t(`app.responsibility.${v}`) }))} />
          <DateField id="cl-starts" label={t('app.structure.startsOn')} required value={starts} onChange={setStarts} error={e.fieldError('engagement/starts_on')} />
          <DateField id="cl-ends" label={t('app.structure.endsOn')} hint={t('app.form.optional')} value={ends} onChange={setEnds} error={e.fieldError('engagement/ends_on')} />
        </>
      )}
    </FormDialog>
  );
}

