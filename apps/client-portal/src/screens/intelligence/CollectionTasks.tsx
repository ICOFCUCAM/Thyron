import { Button, Checkbox, ConfirmAction, Form, Select, StatusTag, Table, TextArea, TextField, useCursorPagination, useFormErrors, useI18n, useToast, type Column } from '@thyron/ui';
import { useState } from 'react';
import { AccessNotice, AppLink, Page, ProblemNotice, useLabel } from '../../app/components.js';
import { useSession } from '../../app/session.js';
import { collect, useQuery } from '../../lib/async.js';
import type { CollectionTask } from '../../lib/types.js';
import { INTEL_MODULES } from '../../lib/vocabulary.js';
import { When } from '../shared.js';
import { instant, IntelNav, terms, useAction } from './common.js';

type Module = (typeof INTEL_MODULES)[number];

/**
 * Collection tasks (specification 19 §2; ADR-0032): a case investigator
 * drafts one with a purpose, a closed query and a period, and activates it,
 * which re-checks the licence and the legal authorisation; the refusal is
 * shown as the API gives it. Investigators and compliance officers stop a
 * task with a reason; auditors read them.
 */
export function CollectionTasksScreen() {
  const { t } = useI18n();
  const label = useLabel();
  const { api, can, access } = useSession();
  const toast = useToast();
  const [creating, setCreating] = useState(false);
  const act = useAction();
  const list = useCursorPagination((cursor) => api.page('/intelligence/collection-tasks', { query: { limit: 20, ...(cursor ? { cursor } : {}) } }), []);
  if (!can('listCollectionTasks')) return <Page title={t('app.intel.tasks.title')}><IntelNav /><AccessNotice access={access('listCollectionTasks')} /></Page>;
  async function activate(task: CollectionTask) {
    if (await act.run(async () => { await api.post('/intelligence/collection-tasks/{taskId}/activation', { path: { taskId: task.id } }); })) {
      toast.show({ message: t('app.intel.tasks.activated'), tone: 'success' }); list.reload();
    }
  }
  const columns: Column<CollectionTask>[] = [
    { key: 'purpose', header: t('app.intel.tasks.purpose'), rowHeader: true, cell: (x) => x.purpose },
    { key: 'module', header: t('app.intel.tasks.module'), cell: (x) => label('module', x.module_code) },
    { key: 'individuals', header: t('app.intel.tasks.individuals'), cell: (x) => t(x.targets_individuals ? 'app.common.yes' : 'app.common.no') },
    { key: 'period', header: t('app.intel.tasks.period'), cell: (x) => <><When value={x.starts_at} style="short" /> – <When value={x.ends_at} style="short" /></> },
    { key: 'status', header: t('app.common.status'), cell: (x) => <StatusTag status={x.status} /> },
    { key: 'actions', header: t('app.common.actions'), cell: (x) => (
      <div className="cp-row">
        {can('getObservationSummary') && <AppLink to={`/intelligence/observations?task=${x.id}`}>{t('app.intel.tasks.observations')}</AppLink>}
        {x.status === 'draft' && can('activateCollectionTask') && <Button size="small" loading={act.busy} onClick={() => void activate(x)}>{t('app.intel.tasks.activate')}</Button>}
        {(x.status === 'active' || x.status === 'paused' || x.status === 'draft') && can('stopCollectionTask') && (
          <ConfirmAction triggerLabel={t('app.intel.tasks.stop')} triggerVariant="secondary" tone="danger" title={t('app.intel.tasks.stopTitle')}
            description={t('app.intel.tasks.stopHelp')} confirmLabel={t('app.intel.tasks.stop')}
            onConfirm={async (reason) => {
              await api.post('/intelligence/collection-tasks/{taskId}/stop', { path: { taskId: x.id }, body: { reason } });
              toast.show({ message: t('app.intel.tasks.stopped'), tone: 'success' }); list.reload();
            }} />
        )}
      </div>) },
  ];
  return (
    <Page title={t('app.intel.tasks.title')} intro={t('app.intel.tasks.intro')}
      actions={can('createCollectionTask') && !creating ? <Button variant="primary" onClick={() => setCreating(true)}>{t('app.intel.tasks.create')}</Button> : undefined}>
      <IntelNav />
      {creating && <CreateForm onDone={() => { setCreating(false); list.reload(); }} />}
      {act.error !== null && <ProblemNotice error={act.error} title={t('app.intel.tasks.activationRefused')} />}
      {list.error ? <ProblemNotice error={list.error} /> : (
        <Table caption={t('app.intel.tasks.caption')} columns={columns} rows={list.items} rowKey={(x) => x.id} loading={list.loading} pagination={list.pagination} empty={t('app.intel.tasks.empty')} />
      )}
    </Page>
  );
}

function CreateForm({ onDone }: { onDone: () => void }) {
  const { t } = useI18n();
  const label = useLabel();
  const { api, can, workspaceId } = useSession();
  const toast = useToast();
  const [module, setModule] = useState<Module | ''>('');
  const [purpose, setPurpose] = useState('');
  const [topics, setTopics] = useState('');
  const [keywords, setKeywords] = useState('');
  const [individuals, setIndividuals] = useState(false);
  const [subjects, setSubjects] = useState('');
  const [authorisation, setAuthorisation] = useState('');
  const [startsAt, setStartsAt] = useState('');
  const [endsAt, setEndsAt] = useState('');
  const auths = useQuery((signal) => collect(api.paginate('/intelligence/legal-authorisations', { signal })), [], can('listLegalAuthorisations'));
  const act = useAction();
  const errors = useFormErrors(act.error, { module_code: 'cp-task-module', purpose: 'cp-task-purpose', query_definition: 'cp-task-topics', authorisation_id: 'cp-task-auth',
    starts_at: 'cp-task-from', ends_at: 'cp-task-until' });
  async function submit() {
    const query: Record<string, string[]> = {};
    if (terms(topics).length) query.topics = terms(topics);
    if (terms(keywords).length) query.keywords = terms(keywords);
    if (individuals && terms(subjects).length) query.subjects = terms(subjects);
    if (await act.run(async () => {
      await api.post('/intelligence/collection-tasks', { body: {
        workspace_id: workspaceId!, module_code: module as Module, purpose: purpose.trim(), query_definition: query, targets_individuals: individuals,
        ...(authorisation.trim() ? { authorisation_id: authorisation.trim() } : {}), ...(instant(startsAt) ? { starts_at: instant(startsAt)! } : {}), ends_at: instant(endsAt) ?? endsAt,
      } });
    })) { toast.show({ message: t('app.intel.tasks.created'), tone: 'success' }); onDone(); }
  }
  const active = (auths.data ?? []).filter((a) => a.status === 'active');
  return (
    <Form onSubmit={() => void submit()} errors={errors} aria-labelledby="cp-task-new" className="cp-panel">
      <h2 id="cp-task-new">{t('app.intel.tasks.createTitle')}</h2>
      <p className="cp-muted">{t('app.intel.tasks.createHelp')}</p>
      <Select id="cp-task-module" label={t('app.intel.tasks.module')} required value={module} placeholder={t('app.intel.tasks.chooseModule')} error={errors.fieldError('module_code')}
        onChange={(e) => setModule(e.target.value as Module)} options={INTEL_MODULES.map((m) => ({ value: m, label: label('module', m) }))} />
      <TextArea id="cp-task-purpose" label={t('app.intel.tasks.purpose')} required rows={2} value={purpose} error={errors.fieldError('purpose')} onChange={(e) => setPurpose(e.target.value)} />
      <TextArea id="cp-task-topics" label={t('app.intel.tasks.topics')} hint={t('app.intel.tasks.termsHint')} rows={2} value={topics} error={errors.fieldError('query_definition')} onChange={(e) => setTopics(e.target.value)} />
      <TextArea id="cp-task-keywords" label={t('app.intel.tasks.keywords')} hint={t('app.intel.tasks.termsHint')} rows={2} value={keywords} onChange={(e) => setKeywords(e.target.value)} />
      <Checkbox id="cp-task-individuals" label={t('app.intel.tasks.targetsIndividuals')} hint={t('app.intel.tasks.targetsIndividualsHint')} checked={individuals} onChange={(e) => setIndividuals(e.target.checked)} />
      {individuals && <TextArea id="cp-task-subjects" label={t('app.intel.tasks.subjects')} hint={t('app.intel.tasks.termsHint')} rows={2} value={subjects} onChange={(e) => setSubjects(e.target.value)} />}
      {active.length > 0
        ? <Select id="cp-task-auth" label={t('app.intel.tasks.authorisation')} hint={t('app.intel.tasks.authorisationHint')} value={authorisation} placeholder={t('app.intel.tasks.noAuthorisation')}
          error={errors.fieldError('authorisation_id')} onChange={(e) => setAuthorisation(e.target.value)} options={active.map((a) => ({ value: a.id, label: a.reference }))} />
        : <TextField id="cp-task-auth" label={t('app.intel.tasks.authorisation')} hint={t('app.intel.tasks.authorisationIdHint')} dir="ltr" value={authorisation}
          error={errors.fieldError('authorisation_id')} onChange={(e) => setAuthorisation(e.target.value)} />}
      <TextField id="cp-task-from" label={t('app.intel.tasks.startsAt')} hint={t('app.intel.tasks.startsAtHint')} type="datetime-local" value={startsAt} error={errors.fieldError('starts_at')} onChange={(e) => setStartsAt(e.target.value)} />
      <TextField id="cp-task-until" label={t('app.intel.tasks.endsAt')} type="datetime-local" required value={endsAt} error={errors.fieldError('ends_at')} onChange={(e) => setEndsAt(e.target.value)} />
      <div className="cp-row">
        <Button variant="primary" type="submit" loading={act.busy}>{t('app.intel.tasks.create')}</Button>
        <Button onClick={onDone} disabled={act.busy}>{t('app.common.cancel')}</Button>
      </div>
    </Form>
  );
}

