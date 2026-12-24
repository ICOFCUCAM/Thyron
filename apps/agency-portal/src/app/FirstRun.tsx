import { FirstRunChecklist, useI18n, type ChecklistStep } from '@thyron/ui';
import { allows } from '../lib/roles.js';
import { useSession } from './Session.js';

/**
 * The first-run checklist of the agency portal (M20), on the dashboard: the
 * first things this person's roles and modules allow, each linking to its
 * page. Dismissed or ticked steps are remembered per person.
 */
export function FirstRun() {
  const { t } = useI18n();
  const s = useSession();
  const steps = ([
    s.can('listOrganisations') && { id: 'org', label: t('app.start.structure'), description: t('app.start.structureHint'), href: '/structure' },
    s.can('inviteMember') && { id: 'team', label: t('app.start.people'), description: t('app.start.peopleHint'), href: '/people' },
    s.can('registerAccount') && { id: 'acct', label: t('app.start.accounts'), description: t('app.start.accountsHint'), href: '/accounts' },
    s.moduleAvailable('comms_ops') && s.can('listPublishingJobs') && { id: 'plan', label: t('app.start.calendar'), description: t('app.start.calendarHint'), href: '/calendar' },
    allows('getCapacity', s.tenantRoles) && { id: 'lic', label: t('app.start.licence'), description: t('app.start.licenceHint'), href: '/licence' },
    { id: 'notes', label: t('app.start.notifications'), description: t('app.start.notificationsHint'), href: '/notifications' },
  ] as (ChecklistStep | false)[]).filter((x): x is ChecklistStep => !!x);
  return <FirstRunChecklist id="agency-portal" title={t('app.start.title')} intro={t('app.start.intro')} steps={steps} />;
}
