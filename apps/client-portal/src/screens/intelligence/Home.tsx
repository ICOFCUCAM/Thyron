import { Card, useI18n } from '@thyron/ui';
import { AppLink, Page } from '../../app/components.js';
import { useSession } from '../../app/session.js';
import { INTEL_PARTS, IntelNav, oversightRole } from './common.js';

/** The intelligence workspace's entry: what each part is for, for the parts the member's roles open. */
export function IntelligenceHomeScreen() {
  const { t } = useI18n();
  const { can, me } = useSession();
  const parts = INTEL_PARTS.filter((p) => can(p.op) && (p.href !== '/intelligence/oversight' || oversightRole(me.roles)));
  return (
    <Page title={t('app.intel.title')} intro={t('app.intel.intro')}>
      <IntelNav />
      {parts.length === 0 ? <p className="cp-muted">{t('app.access.roleMissing')}</p> : (
        <div className="cp-grid">
          {parts.map((p) => (
            <Card key={p.href} title={<AppLink to={p.href}>{t(p.key)}</AppLink>} headingLevel={2}>
              <p>{t(`${p.key}Help`)}</p>
            </Card>
          ))}
        </div>
      )}
    </Page>
  );
}
