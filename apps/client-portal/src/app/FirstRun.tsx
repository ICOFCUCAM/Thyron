import { FirstRunChecklist, useI18n, type ChecklistStep } from '@thyron/ui';
import { useQuery } from '../lib/async.js';
import { useSession } from './session.js';

/**
 * The first-run checklist of the client portal (M20), on the dashboard: the
 * first things this member's roles and modules allow, each linking to its
 * page. Dismissed or ticked steps are remembered per person.
 */
export function FirstRun() {
  const { t } = useI18n();
  const { api, can } = useSession();
  // The onboarding wizard (M22) is the first step where the member may see it; it is done when the customer's records show every step.
  const onboarding = useQuery((signal) => api.get('/onboarding', { signal }), [], can('getOnboarding'));
  const reviewer = can('decideApproval');
  const steps = ([
    can('getOnboarding') && { id: 'onboard', label: t('app.start.onboarding'), description: t('app.start.onboardingHint'), href: '/onboarding', done: onboarding.data?.complete === true },
    can('createContent') && { id: 'draft', label: t('app.start.draft'), description: t('app.start.draftHint'), href: '/content/new' },
    reviewer && { id: 'review', label: t('app.start.review'), description: t('app.start.reviewHint'), href: '/content' },
    can('connectAccount') && { id: 'account', label: t('app.start.account'), description: t('app.start.accountHint'), href: '/accounts' },
    can('createPublishingJobs') && { id: 'publish', label: t('app.start.publish'), description: t('app.start.publishHint'), href: '/publishing' },
    can('listAlerts') && { id: 'alerts', label: t('app.start.alerts'), description: t('app.start.alertsHint'), href: '/intelligence/alerts' },
    can('listIncidents') && { id: 'incidents', label: t('app.start.incidents'), description: t('app.start.incidentsHint'), href: '/incidents' },
    can('listComplianceCases') && { id: 'comply', label: t('app.start.compliance'), description: t('app.start.complianceHint'), href: '/compliance' },
    { id: 'prefs', label: t('app.start.preferences'), description: t('app.start.preferencesHint'), href: '/settings' },
  ] as (ChecklistStep | false)[]).filter((x): x is ChecklistStep => !!x);
  return <FirstRunChecklist id="client-portal" title={t('app.start.title')} intro={t('app.start.intro')} steps={steps} />;
}
