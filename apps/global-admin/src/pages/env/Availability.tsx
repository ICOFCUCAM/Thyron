import { Select, StatusTag, Table, TextField, useI18n } from '@thyron/ui';
import { useState } from 'react';
import { can } from '../../app/access.js';
import { useSession } from '../../app/session.js';
import { ActionForm } from '../../components/ActionForm.js';
import { Code, Loading, Section } from '../../components/Layout.js';
import { LoadError } from '../../components/Problem.js';
import { all, useLoad } from '../../lib/load.js';
import type { Platform, ServiceModule } from '../../lib/types.js';
import type { EnvironmentData } from '../Environment.js';

const PLATFORM_STATUSES = ['unverified', 'verified_available', 'restricted', 'unavailable'] as const;
const SERVICE_STATUSES = ['available', 'restricted', 'unavailable'] as const;

function SetPlatform({ environmentId, platform, current, onDone }: { environmentId: string; platform: Platform; current?: string; onDone: () => void }) {
  const { api } = useSession();
  const { t } = useI18n();
  const [status, setStatus] = useState(current ?? '');
  const [note, setNote] = useState('');
  const base = `ga-pa-${platform.id}`;
  return (
    <ActionForm triggerLabel={t('ga.action.change')} title={t('ga.availability.platformTitle', { name: platform.name })} submitLabel={t('ga.action.save')}
      fields={{ status: `${base}-s`, note: `${base}-n` }} onOpen={() => { setStatus(current ?? ''); setNote(''); }}
      validate={() => ({ status: status ? undefined : t('ga.form.required'), note: ['restricted', 'unavailable'].includes(status) && !note.trim() ? t('ga.availability.noteRequired') : undefined })}
      onSubmit={async (reason) => {
        await api.put('/national/environments/{environmentId}/platforms/{platformId}', { path: { environmentId, platformId: platform.id },
          body: { status: status as (typeof PLATFORM_STATUSES)[number], note: note.trim() || null, reason } });
      }} onDone={onDone}>
      {(errors) => (
        <>
          <Select id={`${base}-s`} label={t('ga.field.status')} required value={status} onChange={(e) => setStatus(e.target.value)} placeholder={t('ga.form.choose')}
            options={PLATFORM_STATUSES.map((s) => ({ value: s, label: t(`ui.status.${s}`) }))} error={errors.fieldError('status')} />
          <TextField id={`${base}-n`} label={t('ga.field.note')} hint={t('ga.availability.noteHint')} value={note} onChange={(e) => setNote(e.target.value)} error={errors.fieldError('note')} />
        </>
      )}
    </ActionForm>
  );
}

function SetService({ environmentId, module, current, onDone }: { environmentId: string; module: ServiceModule; current?: string; onDone: () => void }) {
  const { api } = useSession();
  const { t } = useI18n();
  const [status, setStatus] = useState(current ?? '');
  const [note, setNote] = useState('');
  const base = `ga-sa-${module.code}`;
  return (
    <ActionForm triggerLabel={t('ga.action.change')} title={t('ga.availability.serviceTitle', { name: module.name })} submitLabel={t('ga.action.save')}
      description={module.requires_legal_authorisation ? t('ga.availability.legalHint') : undefined}
      fields={{ status: `${base}-s`, restriction_note: `${base}-n` }} onOpen={() => { setStatus(current ?? ''); setNote(''); }}
      validate={() => ({ status: status ? undefined : t('ga.form.required') })}
      onSubmit={async (reason) => {
        await api.put('/national/environments/{environmentId}/modules/{moduleId}', { path: { environmentId, moduleId: module.id! },
          body: { status: status as (typeof SERVICE_STATUSES)[number], restriction_note: note.trim() || null, reason } });
      }} onDone={onDone}>
      {(errors) => (
        <>
          <Select id={`${base}-s`} label={t('ga.field.status')} required value={status} onChange={(e) => setStatus(e.target.value)} placeholder={t('ga.form.choose')}
            options={SERVICE_STATUSES.map((s) => ({ value: s, label: t(`ui.status.${s}`) }))} error={errors.fieldError('status')} />
          <TextField id={`${base}-n`} label={t('ga.field.restrictionNote')} value={note} onChange={(e) => setNote(e.target.value)} error={errors.fieldError('restriction_note')} />
        </>
      )}
    </ActionForm>
  );
}

/** Platform (connector) and service module availability in the country, as the configuration package records it. */
export function AvailabilityTab({ data, onChanged }: { data: EnvironmentData; onChanged: () => void }) {
  const { api, role } = useSession();
  const { t, fmt } = useI18n();
  const env = data.environment;
  const editable = can.editNational(role) && env.status !== 'retired';
  const catalogue = useLoad(async () => {
    const [platforms, modules] = await Promise.all([all(api.paginate('/global/platforms')), all(api.paginate('/global/modules'))]);
    return { platforms, modules };
  }, []);
  const pa = new Map((data.pkg.platform_availability ?? []).map((p) => [p.platform, p]));
  const sa = new Map((data.pkg.service_availability ?? []).map((s) => [s.module, s]));
  return (
    <>
      {catalogue.loading && <Loading />}
      {catalogue.error !== null && <LoadError error={catalogue.error} onRetry={catalogue.reload} />}
      {catalogue.data && (
        <>
          <Section id="ga-av-platforms" title={t('ga.availability.platforms')}>
            <Table caption={t('ga.availability.platformsCaption')} rows={catalogue.data.platforms} rowKey={(r) => r.id} empty={t('ga.registries.none')}
              columns={[
                { key: 'name', header: t('ga.field.name'), rowHeader: true, cell: (r) => <>{r.name} <Code>{r.code}</Code></> },
                { key: 'global', header: t('ga.availability.globalStatus'), cell: (r) => <StatusTag status={r.status} /> },
                { key: 'here', header: t('ga.availability.here'), cell: (r) => <StatusTag status={pa.get(r.code)?.status ?? 'unverified'} /> },
                { key: 'verified', header: t('ga.field.verifiedAt'), cell: (r) => { const v = pa.get(r.code)?.verified_at; return v ? fmt.dateTime(v, 'medium', 'short') : '—'; } },
                ...(editable ? [{ key: 'act', header: t('ga.field.actions'), cell: (r: Platform) => <SetPlatform environmentId={env.id} platform={r} current={pa.get(r.code)?.status} onDone={onChanged} /> }] : []),
              ]} />
          </Section>
          <Section id="ga-av-services" title={t('ga.availability.services')}>
            <Table caption={t('ga.availability.servicesCaption')} rows={catalogue.data.modules} rowKey={(r) => r.id ?? r.code} empty={t('ga.registries.none')}
              columns={[
                { key: 'name', header: t('ga.field.name'), rowHeader: true, cell: (r) => <>{r.name} <Code>{r.code}</Code></> },
                { key: 'legal', header: t('ga.field.legalAuthorisation'), cell: (r) => (r.requires_legal_authorisation ? t('ga.common.yes') : t('ga.common.no')) },
                { key: 'here', header: t('ga.availability.here'), cell: (r) => { const s = sa.get(r.code); return s ? <StatusTag status={s.status} /> : <span className="ga-muted">{t('ga.availability.notSet')}</span>; } },
                { key: 'note', header: t('ga.field.restrictionNote'), cell: (r) => sa.get(r.code)?.restriction_note ?? '—' },
                ...(editable ? [{ key: 'act', header: t('ga.field.actions'), cell: (r: ServiceModule) => <SetService environmentId={env.id} module={r} current={sa.get(r.code)?.status} onDone={onChanged} /> }] : []),
              ]} />
          </Section>
        </>
      )}
    </>
  );
}
