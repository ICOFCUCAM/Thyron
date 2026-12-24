import { FirstRunChecklist, useI18n, type ChecklistStep } from '@thyron/ui';
import { useSession } from './session.js';
import { navigationFor } from './Shell.js';

/** The first steps of a staff role, each on a page of its navigation (so a role never sees a step it cannot open). */
const STEPS: readonly { id: string; href: string; key: string }[] = [
  { id: 'env', href: '/countries', key: 'countries' },
  { id: 'reg', href: '/registries', key: 'registries' },
  { id: 'ops', href: '/operations', key: 'operations' },
  { id: 'cust', href: '/tenants', key: 'tenants' },
  { id: 'price', href: '/price-catalogue', key: 'priceCatalogue' },
  { id: 'deploy', href: '/registrations', key: 'registrations' },
  { id: 'renew', href: '/renewals', key: 'renewals' },
  { id: 'appr', href: '/approvers', key: 'approvers' },
  { id: 'ctrl', href: '/controls', key: 'controls' },
  { id: 'part', href: '/partners', key: 'partners' },
];

/** The staff console's first-run checklist (M20), on the overview, by staff role. */
export function FirstRun() {
  const { t } = useI18n();
  const { role } = useSession();
  const pages = new Set(navigationFor(role).map((n) => n.href));
  const steps: ChecklistStep[] = STEPS.filter((s) => pages.has(s.href))
    .map((s) => ({ id: s.id, href: s.href, label: t(`ga.start.${s.key}`), description: t(`ga.start.${s.key}Hint`) }));
  return <FirstRunChecklist id={`global-admin-${role.replace(/_/g, '-')}`} title={t('ga.start.title')} intro={t(`ga.start.intro`)} steps={steps} />;
}
