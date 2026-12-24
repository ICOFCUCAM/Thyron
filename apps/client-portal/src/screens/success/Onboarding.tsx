import { Badge, Button, Form, Select, TextField, useFormErrors, useI18n, useToast } from '@thyron/ui';
import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';
import { AppLink, DataCard, Page, ProblemNotice } from '../../app/components.js';
import { useSession } from '../../app/session.js';
import { useQuery } from '../../lib/async.js';
import type { OperationId } from '../../generated/operation-rules.js';
import type { Onboarding, OnboardingStep } from '../../lib/types.js';

/** Organisation types a customer may record here (the API's list). */
const ORG_TYPES = ['government', 'ministry', 'agency_body', 'regulator', 'public_institution', 'enterprise', 'subsidiary', 'ngo', 'international_organisation', 'political_organisation', 'other'] as const;
/** Workspace roles a first invitation usually grants; the API decides what the inviter may grant. */
const INVITE_ROLES = ['client_admin', 'editorial_manager', 'content_creator', 'publishing_operator', 'analyst', 'case_investigator', 'compliance_officer'] as const;

/**
 * The onboarding wizard (M22, review item 232): five steps, each done when the
 * customer's own records show it, each using an existing operation. It
 * resumes at the first open step the member may do; a step the member's roles
 * cannot do is shown with who can, never as an action. A tenant owner or client
 * administrator may skip a step and bring it back. It complements the
 * first-run checklist on the dashboard and replaces nothing.
 */
export function OnboardingScreen() {
  const { t } = useI18n();
  const { api, can } = useSession();
  const [nonce, setNonce] = useState(0);
  const q = useQuery((signal) => api.get('/onboarding', { signal }), [nonce], can('getOnboarding'));
  const [params, setParams] = useSearchParams();
  const asked = params.get('step');
  const reload = () => setNonce((n) => n + 1);
  return (
    <Page title={t('app.onboarding.title')} intro={t('app.onboarding.intro')} ready={q.data !== undefined}>
      <DataCard title={t('app.onboarding.steps')} query={q}>
        {(o) => <Wizard onboarding={o} selected={asked ?? o.next ?? o.steps[0]!.code} select={(code) => setParams({ step: code }, { replace: true })} onChanged={reload} />}
      </DataCard>
    </Page>
  );
}

function Wizard({ onboarding: o, selected, select, onChanged }: { onboarding: Onboarding; selected: string; select: (code: string) => void; onChanged: () => void }) {
  const { t, fmt } = useI18n();
  const { can } = useSession();
  const done = o.steps.filter((s) => s.done || s.skipped).length;
  const current = o.steps.find((s) => s.code === selected) ?? o.steps[0]!;
  const panel = useRef<HTMLElement>(null);
  return (
    <div className="cp-stack">
      <p role="status">{o.complete ? t('app.onboarding.complete') : t('app.onboarding.progress', { done: fmt.number(done), total: fmt.number(o.steps.length) })}</p>
      <ol className="cp-wizard" aria-label={t('app.onboarding.steps')}>
        {o.steps.map((s, i) => {
          const mayDo = s.allowed && can(s.operation as OperationId);
          return (
            <li key={s.code} className="cp-wizard__step" data-state={s.done ? 'done' : s.skipped ? 'skipped' : 'open'}>
              <button type="button" className="cp-wizard__button" aria-current={s.code === current.code ? 'step' : undefined}
                onClick={() => { select(s.code); requestAnimationFrame(() => panel.current?.focus()); }}>
                <span className="cp-wizard__number" aria-hidden="true">{fmt.number(i + 1)}</span>
                <span>{t(`app.onboarding.step.${s.code}`)}</span>
              </button>
              <span className="cp-wizard__state">
                {s.done ? <Badge tone="success">{t('app.onboarding.done')}</Badge>
                  : s.skipped ? <Badge tone="neutral">{t('app.onboarding.skipped')}</Badge>
                    : !mayDo ? <Badge tone="info">{t('app.onboarding.notYours')}</Badge> : <Badge tone="warning">{t('app.onboarding.open')}</Badge>}
              </span>
            </li>
          );
        })}
      </ol>
      <section ref={panel} tabIndex={-1} className="cp-panel" aria-labelledby="cp-onb-step">
        <h3 id="cp-onb-step">{t(`app.onboarding.step.${current.code}`)}</h3>
        <StepPanel step={current} canSkip={o.can_skip} onChanged={onChanged} next={() => { const n = nextOpen(o, current.code); if (n) select(n); }} />
      </section>
    </div>
  );
}

function nextOpen(o: Onboarding, after: string): string | null {
  const i = o.steps.findIndex((s) => s.code === after);
  return o.steps.slice(i + 1).find((s) => !s.done && !s.skipped)?.code ?? null;
}

function StepPanel({ step: s, canSkip, onChanged, next }: { step: OnboardingStep; canSkip: boolean; onChanged: () => void; next: () => void }) {
  const { t } = useI18n();
  const { api, can } = useSession();
  const toast = useToast();
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const mayDo = s.allowed && can(s.operation as OperationId);
  useEffect(() => { setError(null); }, [s.code]);
  async function skip(on: boolean) {
    setBusy(true); setError(null);
    try {
      if (on) await api.put('/onboarding/skips/{stepCode}', { path: { stepCode: s.code } });
      else await api.delete('/onboarding/skips/{stepCode}', { path: { stepCode: s.code } });
      toast.show({ message: t(on ? 'app.onboarding.skippedToast' : 'app.onboarding.resumedToast'), tone: 'info' });
      onChanged();
      if (on) next();
    } catch (e) { setError(e); }
    setBusy(false);
  }
  return (
    <div className="cp-stack">
      <p>{t(`app.onboarding.hint.${s.code}`)}</p>
      {s.done ? <p className="cp-notice">{t('app.onboarding.doneHint')}</p>
        : !mayDo ? <p className="cp-muted">{t(`app.onboarding.who.${s.code}`)}</p>
          : s.code === 'organisation' ? <OrganisationStep onDone={() => { onChanged(); next(); }} />
            : s.code === 'people' ? <PeopleStep onDone={() => { onChanged(); next(); }} />
              : <p><AppLink to={s.href ?? '/'}>{t(`app.onboarding.go.${s.code}`)}</AppLink></p>}
      {canSkip && !s.done && (
        <div className="cp-row">
          {s.skipped
            ? <Button variant="secondary" loading={busy} onClick={() => void skip(false)}>{t('app.onboarding.resume')}</Button>
            : <Button variant="secondary" loading={busy} onClick={() => void skip(true)}>{t('app.onboarding.skip')}</Button>}
        </div>
      )}
      {error !== null && <ProblemNotice error={error} />}
    </div>
  );
}

function OrganisationStep({ onDone }: { onDone: () => void }) {
  const { t } = useI18n();
  const { api } = useSession();
  const [name, setName] = useState('');
  const [type, setType] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const errors = useFormErrors(error, { legal_name: 'cp-onb-org-name', organisation_type: 'cp-onb-org-type' });
  async function save() {
    setBusy(true); setError(null);
    try {
      await api.post('/organisations', { body: { legal_name: name.trim(), organisation_type: type as (typeof ORG_TYPES)[number] } });
      onDone();
    } catch (e) { setError(e); }
    setBusy(false);
  }
  return (
    <Form onSubmit={() => void save()} aria-label={t('app.onboarding.step.organisation')} errors={errors}>
      <TextField id="cp-onb-org-name" label={t('app.onboarding.orgName')} value={name} required onChange={(e) => setName(e.target.value)} error={errors.fieldError('legal_name')} />
      <Select id="cp-onb-org-type" label={t('app.onboarding.orgType')} value={type} required placeholder={t('app.onboarding.choose')} onChange={(e) => setType(e.target.value)}
        options={ORG_TYPES.map((x) => ({ value: x, label: t(`app.onboarding.orgTypes.${x}`) }))} error={errors.fieldError('organisation_type')} />
      <Button type="submit" variant="primary" loading={busy} disabled={!name.trim() || !type}>{t('app.onboarding.orgSave')}</Button>
    </Form>
  );
}

function PeopleStep({ onDone }: { onDone: () => void }) {
  const { t } = useI18n();
  const { api, workspaceId } = useSession();
  const toast = useToast();
  const [email, setEmail] = useState('');
  const [role, setRole] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const errors = useFormErrors(error, { email: 'cp-onb-email', role_code: 'cp-onb-role' });
  async function invite() {
    setBusy(true); setError(null);
    try {
      await api.post('/memberships', { body: { email: email.trim(), role_code: role as (typeof INVITE_ROLES)[number], ...(workspaceId ? { workspace_id: workspaceId } : {}) } });
      toast.show({ message: t('app.onboarding.invited'), tone: 'success' });
      onDone();
    } catch (e) { setError(e); }
    setBusy(false);
  }
  return (
    <Form onSubmit={() => void invite()} aria-label={t('app.onboarding.step.people')} errors={errors}>
      <TextField id="cp-onb-email" type="email" autoComplete="off" label={t('app.onboarding.email')} hint={t('app.onboarding.emailHint')} value={email} required
        onChange={(e) => setEmail(e.target.value)} error={errors.fieldError('email')} />
      <Select id="cp-onb-role" label={t('app.onboarding.role')} value={role} required placeholder={t('app.onboarding.choose')} onChange={(e) => setRole(e.target.value)}
        options={INVITE_ROLES.map((r) => ({ value: r, label: t(`app.role.${r}`) }))} error={errors.fieldError('role_code')} />
      <Button type="submit" variant="primary" loading={busy} disabled={!email.trim() || !role}>{t('app.onboarding.invite')}</Button>
    </Form>
  );
}
