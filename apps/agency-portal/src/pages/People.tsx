import { Button, Card, ConfirmAction, Dialog, EmptyState, Select, StatusTag, Table, TextField, useI18n, useToast, type Column } from '@thyron/ui';
import { useState } from 'react';
import { Loading, Notice, SectionProblem, useRoleLabel } from '../app/components.js';
import { FormDialog, useRequired } from '../app/forms.js';
import { useSession } from '../app/Session.js';
import { Page } from '../app/Shell.js';
import type { Invitation, InvitationCreated, Membership } from '../app/types.js';
import { collect } from '../lib/collect.js';
import { allows, grantableRoles, isWorkspaceRole, type InvitableRole } from '../lib/roles.js';
import { useAsync } from '../lib/useAsync.js';

/** The place the People screen shows: organisation-wide (tenant roles) or one workspace. */
type Place = { kind: 'tenant' } | { kind: 'workspace'; id: string };

/**
 * Memberships and invitations, per workspace and organisation-wide
 * (ADR-0027 decisions 2 and 3): people join only by accepting an
 * invitation, and nobody grants more than they hold.
 */
export function PeoplePage() {
  const { t } = useI18n();
  const s = useSession();
  const places: { value: string; label: string }[] = [
    ...(s.tenantRoles.length ? [{ value: 'tenant', label: t('app.people.tenantWide') }] : []),
    ...s.workspaces.filter((w) => w.status !== 'archived' && (allows('listMemberships', s.rolesIn(w.id)) || allows('listInvitations', s.rolesIn(w.id))))
      .map((w) => ({ value: w.id, label: w.name })),
  ];
  const [placeValue, setPlaceValue] = useState(() => s.workspaceId && places.some((p) => p.value === s.workspaceId) ? s.workspaceId : places[0]?.value ?? '');
  const place: Place | null = !placeValue ? null : placeValue === 'tenant' ? { kind: 'tenant' } : { kind: 'workspace', id: placeValue };
  const wsId = place?.kind === 'workspace' ? place.id : null;
  const roles = s.rolesIn(wsId);

  const memberships = useAsync<Membership[] | null>(async () => {
    if (!place || !allows('listMemberships', roles)) return null;
    return (await collect(s.api.paginate('/memberships', { query: { limit: 200 }, workspaceId: wsId }), 2000)).items
      .filter((m) => (wsId ? m.workspace_id === wsId : true));
  }, [s.api, placeValue]);
  const invitations = useAsync<Invitation[] | null>(async () => {
    if (!place || !allows('listInvitations', roles)) return null;
    return (await collect(s.api.paginate('/invitations', { query: { limit: 200 }, workspaceId: wsId }), 2000)).items
      .filter((i) => (wsId ? i.workspace_id === wsId : true));
  }, [s.api, placeValue]);

  const grantable = grantableRoles(s.tenantRoles, wsId ? s.rolesByWorkspace[wsId] ?? [] : [], wsId);
  const reload = () => { memberships.reload(); invitations.reload(); };

  if (places.length === 0) return <Page title={t('app.people.title')}><Notice>{t('app.people.notPermitted')}</Notice></Page>;

  return (
    <Page title={t('app.people.title')} description={t('app.people.description')}>
      <div className="app-toolbar">
        <Select id="people-place" label={t('app.people.place')} value={placeValue} onChange={(e) => setPlaceValue(e.target.value)} options={places} />
        {place && grantable.length > 0 && <InviteForm workspaceId={wsId} roles={grantable} onDone={reload} />}
      </div>
      {place && grantable.length === 0 && <Notice>{t('app.people.cannotGrant')}</Notice>}
      <Card title={t('app.people.memberships')}>
        {memberships.loading ? <Loading /> : memberships.error ? <SectionProblem error={memberships.error} onRetry={memberships.reload} />
          : memberships.data === null ? <Notice>{t('app.people.membershipsNotPermitted')}</Notice>
            : <MembershipTable rows={memberships.data!} workspaceId={wsId} canChange={allows('revokeMembership', roles)} onDone={reload} />}
      </Card>
      <Card title={t('app.people.invitations')}>
        {invitations.loading ? <Loading /> : invitations.error ? <SectionProblem error={invitations.error} onRetry={invitations.reload} />
          : invitations.data === null ? <Notice>{t('app.people.invitationsNotPermitted')}</Notice>
            : <InvitationTable rows={invitations.data!} workspaceId={wsId} canChange={allows('revokeInvitation', roles)} onDone={reload} />}
      </Card>
    </Page>
  );
}

function MembershipTable({ rows, workspaceId, canChange, onDone }: { rows: Membership[]; workspaceId: string | null; canChange: boolean; onDone: () => void }) {
  const { t, fmt } = useI18n();
  const s = useSession();
  const roleLabel = useRoleLabel();
  const toast = useToast();
  const columns: Column<Membership>[] = [
    { key: 'user', header: t('app.people.person'), rowHeader: true, cell: (m) => (m.user_id === s.me.user.id ? t('app.people.you', { name: s.me.user.display_name }) : <code dir="ltr" className="app-id">{m.user_id}</code>) },
    { key: 'role', header: t('app.people.role'), cell: (m) => roleLabel(m.role_code) },
    { key: 'where', header: t('app.people.where'), cell: (m) => (m.workspace_id ? s.workspaceName(m.workspace_id) : t('app.people.tenantWide')) },
    { key: 'status', header: t('app.people.status'), cell: (m) => <StatusTag status={m.status} /> },
    { key: 'granted', header: t('app.people.granted'), cell: (m) => (m.granted_at ? fmt.date(m.granted_at) : '—') },
    { key: 'actions', header: t('app.people.actions'), cell: (m) => {
      if (!canChange || m.status === 'revoked' || m.status === 'invited') return null;
      if (m.user_id === s.me.user.id) return <span className="app-muted">{t('app.people.ownMembership')}</span>;
      const ctx = { workspaceId: m.workspace_id ?? workspaceId };
      return (
        <div className="app-actions">
          <ConfirmAction triggerLabel={m.status === 'active' ? t('app.people.suspend') : t('app.people.restore')}
            title={t(m.status === 'active' ? 'app.people.suspendTitle' : 'app.people.restoreTitle', { role: roleLabel(m.role_code) })}
            confirmLabel={m.status === 'active' ? t('app.people.suspend') : t('app.people.restore')} tone={m.status === 'active' ? 'danger' : 'primary'}
            onConfirm={async (reason) => {
              await s.api.patch('/memberships/{membershipId}', { path: { membershipId: m.id }, body: { status: m.status === 'active' ? 'suspended' : 'active', reason }, ...ctx });
              toast.show({ message: t('app.people.changed'), tone: 'success' });
              onDone();
            }} />
          <ConfirmAction triggerLabel={t('app.people.revoke')} title={t('app.people.revokeTitle', { role: roleLabel(m.role_code) })}
            description={t('app.people.revokeHint')} confirmLabel={t('app.people.revoke')} tone="danger"
            onConfirm={async (reason) => {
              await s.api.post('/memberships/{membershipId}/revoke', { path: { membershipId: m.id }, body: { reason }, ...ctx });
              toast.show({ message: t('app.people.changed'), tone: 'success' });
              onDone();
            }} />
        </div>
      );
    } },
  ];
  return <Table caption={t('app.people.membershipsCaption', { place: workspaceId ? s.workspaceName(workspaceId) : t('app.people.tenantWide') })} columns={columns} rows={rows} rowKey={(m) => m.id}
    empty={<EmptyState title={t('app.people.noMemberships')} headingLevel={3} />} />;
}

/** Resend is offered where the caller may grant the invitation's role in the invitation's own place (ADR-0027). */
function InvitationTable({ rows, workspaceId, canChange, onDone }: { rows: Invitation[]; workspaceId: string | null; canChange: boolean; onDone: () => void }) {
  const { t, fmt } = useI18n();
  const s = useSession();
  const roleLabel = useRoleLabel();
  const toast = useToast();
  const [issued, setIssued] = useState<InvitationCreated | null>(null);
  const columns: Column<Invitation>[] = [
    { key: 'email', header: t('app.people.email'), rowHeader: true, cell: (i) => <span dir="ltr">{i.email}</span> },
    { key: 'role', header: t('app.people.role'), cell: (i) => roleLabel(i.role_code) },
    { key: 'where', header: t('app.people.where'), cell: (i) => (i.workspace_id ? s.workspaceName(i.workspace_id) : t('app.people.tenantWide')) },
    { key: 'status', header: t('app.people.status'), cell: (i) => <StatusTag status={i.status} /> },
    { key: 'expires', header: t('app.people.expires'), cell: (i) => fmt.dateTime(i.expires_at) },
    { key: 'actions', header: t('app.people.actions'), cell: (i) => {
      if (!canChange || i.status !== 'pending') return null;
      const ctx = { workspaceId: i.workspace_id ?? workspaceId };
      return (
        <div className="app-actions">
          {grantableRoles(s.tenantRoles, s.rolesIn(i.workspace_id ?? null), i.workspace_id ?? null).includes(i.role_code) && (
            <ConfirmAction triggerLabel={t('app.people.resend')} title={t('app.people.resendTitle', { email: i.email })} description={t('app.people.resendHint')}
              confirmLabel={t('app.people.resend')}
              onConfirm={async (reason) => {
                await s.api.post('/invitations/{invitationId}/revoke', { path: { invitationId: i.id }, body: { reason }, ...ctx });
                const fresh = await s.api.post('/memberships', { body: { email: i.email, role_code: i.role_code, ...(i.workspace_id ? { workspace_id: i.workspace_id } : {}) }, ...ctx });
                setIssued(fresh);
                onDone();
              }} />
          )}
          <ConfirmAction triggerLabel={t('app.people.revoke')} title={t('app.people.revokeInvitationTitle', { email: i.email })} confirmLabel={t('app.people.revoke')} tone="danger"
            onConfirm={async (reason) => {
              await s.api.post('/invitations/{invitationId}/revoke', { path: { invitationId: i.id }, body: { reason }, ...ctx });
              toast.show({ message: t('app.people.invitationRevoked'), tone: 'success' });
              onDone();
            }} />
        </div>
      );
    } },
  ];
  return (
    <>
      <Table caption={t('app.people.invitationsCaption', { place: workspaceId ? s.workspaceName(workspaceId) : t('app.people.tenantWide') })} columns={columns} rows={rows} rowKey={(i) => i.id}
        empty={<EmptyState title={t('app.people.noInvitations')} headingLevel={3} />} />
      <InvitationToken invitation={issued} onClose={() => setIssued(null)} />
    </>
  );
}

function InviteForm({ workspaceId, roles, onDone }: { workspaceId: string | null; roles: InvitableRole[]; onDone: () => void }) {
  const { t } = useI18n();
  const s = useSession();
  const roleLabel = useRoleLabel();
  const required = useRequired();
  const [email, setEmail] = useState('');
  const [role, setRole] = useState('');
  const [issued, setIssued] = useState<InvitationCreated | null>(null);
  return (
    <>
      <FormDialog triggerLabel={t('app.people.invite')} triggerVariant="primary" title={t('app.people.inviteTitle', { place: workspaceId ? s.workspaceName(workspaceId) : t('app.people.tenantWide') })}
        description={t('app.people.inviteHint')} submitLabel={t('app.people.sendInvitation')}
        fields={{ email: 'inv-email', role_code: 'inv-role', workspace_id: 'inv-role' }} onOpen={() => { setEmail(''); setRole(''); }}
        validate={() => ({ email: required(email, t('app.people.email')) ?? (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim()) ? undefined : t('app.people.emailInvalid')),
          role_code: required(role, t('app.people.role')) })}
        onSubmit={async () => {
          const body = { email: email.trim(), role_code: role as InvitableRole, ...(workspaceId && isWorkspaceRole(role) ? { workspace_id: workspaceId } : {}) };
          setIssued(await s.api.post('/memberships', { body, workspaceId }));
          onDone();
        }}>
        {(e) => (
          <>
            <TextField id="inv-email" type="email" autoComplete="off" label={t('app.people.email')} required value={email} onChange={(ev) => setEmail(ev.target.value)} error={e.fieldError('email')} />
            <Select id="inv-role" label={t('app.people.role')} hint={t('app.people.roleHint')} required placeholder={t('app.form.choose')} value={role}
              onChange={(ev) => setRole(ev.target.value)} options={roles.map((r) => ({ value: r, label: roleLabel(r) }))} error={e.fieldError('role_code') ?? e.fieldError('workspace_id')} />
          </>
        )}
      </FormDialog>
      <InvitationToken invitation={issued} onClose={() => setIssued(null)} />
    </>
  );
}

/** The one-time token, shown once: there is no e-mail service yet, so the inviter hands it over (ADR-0027 consequences). */
function InvitationToken({ invitation, onClose }: { invitation: InvitationCreated | null; onClose: () => void }) {
  const { t, fmt } = useI18n();
  const [copied, setCopied] = useState(false);
  return (
    <Dialog open={!!invitation} onClose={() => { setCopied(false); onClose(); }} title={t('app.people.tokenTitle')}
      description={invitation ? t('app.people.tokenHint', { email: invitation.email, expires: fmt.dateTime(invitation.expires_at) }) : undefined}
      footer={<Button variant="primary" onClick={() => { setCopied(false); onClose(); }}>{t('app.common.done')}</Button>}>
      {invitation && (
        <>
          <p><code dir="ltr" className="app-token" data-testid="invitation-token">{invitation.token}</code></p>
          <Button size="small" onClick={() => { void navigator.clipboard?.writeText(invitation.token).then(() => setCopied(true), () => setCopied(false)); }}>{t('app.people.copyToken')}</Button>
          <p role="status">{copied ? t('app.people.copied') : ''}</p>
        </>
      )}
    </Dialog>
  );
}
