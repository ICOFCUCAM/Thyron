import { Select, TextField, useI18n, useToast } from '@thyron/ui';
import { useState } from 'react';
import { can } from '../../app/access.js';
import { useSession } from '../../app/session.js';
import { ActionForm } from '../../components/ActionForm.js';
import { Code, Loading, Section } from '../../components/Layout.js';
import { LoadError } from '../../components/Problem.js';
import { all, useLoad } from '../../lib/load.js';
import type { Jurisdiction, NationalEnvironment } from '../../lib/types.js';

export const LEVELS = ['supranational', 'national', 'state', 'province', 'region', 'district', 'municipality'] as const;

export function useJurisdictions(environmentId: string) {
  const { api } = useSession();
  return useLoad(() => all(api.paginate('/national/environments/{environmentId}/jurisdictions', { path: { environmentId } })), [environmentId]);
}

function Tree({ items, parent, label }: { items: Jurisdiction[]; parent: string | null; label?: string }) {
  const { t } = useI18n();
  const children = items.filter((j) => (j.parent_id ?? null) === parent).sort((a, b) => a.code.localeCompare(b.code));
  if (children.length === 0) return null;
  return (
    <ul className={parent === null ? 'ga-tree' : 'ga-tree__group'} aria-label={label}>
      {children.map((j) => (
        <li key={j.id} className="ga-tree__item">
          <span className="ga-tree__label"><strong>{j.name}</strong> <Code>{j.code}</Code> <span className="ga-muted">{t(`ga.level.${j.level}`)}</span></span>
          <Tree items={items} parent={j.id} />
        </li>
      ))}
    </ul>
  );
}

function AddJurisdiction({ environmentId, items, onDone }: { environmentId: string; items: Jurisdiction[]; onDone: () => void }) {
  const { api } = useSession();
  const { t } = useI18n();
  const toast = useToast();
  const empty = { code: '', name: '', level: '', parent: '' };
  const [f, setF] = useState(empty);
  const ids = { code: 'ga-j-code', name: 'ga-j-name', level: 'ga-j-level', parent_id: 'ga-j-parent' };
  return (
    <ActionForm triggerLabel={t('ga.jurisdictions.add')} title={t('ga.jurisdictions.add')} submitLabel={t('ga.jurisdictions.addSubmit')} fields={ids} onOpen={() => setF(empty)}
      validate={() => ({ code: f.code.trim() ? undefined : t('ga.form.required'), name: f.name.trim() ? undefined : t('ga.form.required'), level: f.level ? undefined : t('ga.form.required') })}
      onSubmit={async (reason) => {
        await api.post('/national/environments/{environmentId}/jurisdictions', { path: { environmentId },
          body: { code: f.code.trim(), name: f.name.trim(), level: f.level as Jurisdiction['level'], parent_id: f.parent || null, reason } });
        toast.show({ message: t('ga.jurisdictions.added', { name: f.name.trim() }), tone: 'success' });
      }} onDone={onDone}>
      {(errors) => (
        <>
          <TextField id={ids.code} label={t('ga.field.code')} required dir="ltr" value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} error={errors.fieldError('code')} />
          <TextField id={ids.name} label={t('ga.field.name')} required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} error={errors.fieldError('name')} />
          <Select id={ids.level} label={t('ga.field.level')} required value={f.level} onChange={(e) => setF({ ...f, level: e.target.value })} placeholder={t('ga.form.choose')}
            options={LEVELS.map((l) => ({ value: l, label: t(`ga.level.${l}`) }))} error={errors.fieldError('level')} />
          <Select id={ids.parent_id} label={t('ga.field.parent')} value={f.parent} onChange={(e) => setF({ ...f, parent: e.target.value })} placeholder={t('ga.form.none')}
            options={items.map((j) => ({ value: j.id, label: `${j.name} (${j.code})` }))} error={errors.fieldError('parent_id')} />
        </>
      )}
    </ActionForm>
  );
}

export function JurisdictionsTab({ environment, onChanged }: { environment: NationalEnvironment; onChanged: () => void }) {
  const { role } = useSession();
  const { t } = useI18n();
  const loaded = useJurisdictions(environment.id);
  const done = () => { loaded.reload(); onChanged(); };
  return (
    <Section id="ga-jur" title={t('ga.jurisdictions.title')}
      actions={can.editNational(role) && environment.status !== 'retired' && loaded.data && <AddJurisdiction environmentId={environment.id} items={loaded.data} onDone={done} />}>
      {loaded.loading && <Loading />}
      {loaded.error !== null && <LoadError error={loaded.error} onRetry={loaded.reload} />}
      {loaded.data && (loaded.data.length === 0 ? <p>{t('ga.jurisdictions.none')}</p> : <Tree items={loaded.data} parent={null} label={t('ga.jurisdictions.tree')} />)}
    </Section>
  );
}
