import { Badge, Button, Form, Switch, TextArea, useFormErrors, useI18n, useToast } from '@thyron/ui';
import { useState } from 'react';
import { AccessNotice, DataCard, Facts, Page } from '../../app/components.js';
import { useSession } from '../../app/session.js';
import { useQuery } from '../../lib/async.js';
import type { IntelligenceFeature } from '../../lib/types.js';
import { When } from '../shared.js';
import { IntelNav, useAction } from './common.js';

/**
 * Detection settings (M21): the two capabilities that are off unless they
 * are switched on on purpose: coordinated-activity detection, only where
 * the approved intelligence-law profile of the country permits it and never
 * about private individuals; and machine translation through the AI provider
 * chain, which keeps the original and marks every translation. Everyone who
 * reads intelligence sees whether each is on and why; only the tenant owner
 * switches them, with a reason that is audited.
 */
export function FeaturesScreen() {
  const { t } = useI18n();
  const { api, can, access } = useSession();
  const [nonce, setNonce] = useState(0);
  const q = useQuery((signal) => api.get('/intelligence/features', { signal }), [nonce], can('listIntelligenceFeatures'));
  if (!can('listIntelligenceFeatures')) return <Page title={t('app.intel.features.title')}><IntelNav /><AccessNotice access={access('listIntelligenceFeatures')} /></Page>;
  return (
    <Page title={t('app.intel.features.title')} intro={t('app.intel.features.intro')}>
      <IntelNav />
      <DataCard title={t('app.intel.features.list')} query={q}>
        {(d) => <div className="cp-stack">{d.map((f) => <Feature key={f.feature} feature={f} onChanged={() => setNonce((n) => n + 1)} />)}</div>}
      </DataCard>
    </Page>
  );
}

function Feature({ feature: f, onChanged }: { feature: IntelligenceFeature; onChanged: () => void }) {
  const { t } = useI18n();
  const { api, can } = useSession();
  const toast = useToast();
  const [enabled, setEnabled] = useState(f.tenant_enabled);
  const [reason, setReason] = useState('');
  const act = useAction();
  const errors = useFormErrors(act.error, { reason: `cp-feat-reason-${f.feature}`, enabled: `cp-feat-on-${f.feature}` });
  const blocked = f.feature === 'coordinated_activity' && f.country_permits === false;
  async function save() {
    if (await act.run(async () => {
      await api.put('/intelligence/features/{featureCode}', { path: { featureCode: f.feature }, body: { enabled, reason: reason.trim() } });
    })) { toast.show({ message: t(enabled ? 'app.intel.features.switchedOn' : 'app.intel.features.switchedOff'), tone: 'success' }); setReason(''); onChanged(); }
  }
  const id = `cp-feat-${f.feature}`;
  return (
    <section className="cp-panel cp-stack" aria-labelledby={id}>
      <h3 id={id}>{t(`app.intel.features.${f.feature}.name`)} <Badge tone={f.enabled ? 'success' : 'neutral'}>{t(f.enabled ? 'app.intel.features.on' : 'app.intel.features.off')}</Badge></h3>
      <p>{t(`app.intel.features.${f.feature}.what`)}</p>
      <p className="cp-muted">{t(`app.intel.features.${f.feature}.limits`)}</p>
      <Facts items={[
        [t('app.intel.features.tenant'), t(f.tenant_enabled ? 'app.intel.features.on' : 'app.intel.features.off')],
        f.feature === 'coordinated_activity' && [t('app.intel.features.country'),
          t(f.country_permits ? 'app.intel.features.permitted' : 'app.intel.features.notPermitted')],
        !!f.environment && [t('app.intel.features.environment'), t(`app.intel.features.env.${f.environment}`)],
        !!f.changed_at && [t('app.intel.features.changed'), <When value={f.changed_at} />],
        !!f.reason && [t('app.common.reason'), f.reason],
      ]} />
      {can('setIntelligenceFeature') && (
        <Form onSubmit={() => void save()} errors={errors} aria-label={t(`app.intel.features.${f.feature}.name`)}>
          {blocked && <p className="cp-notice" role="note">{t('app.intel.features.blocked')}</p>}
          <Switch id={`cp-feat-on-${f.feature}`} label={t('app.intel.features.switch')} checked={enabled} onChange={setEnabled} disabled={blocked && !f.tenant_enabled} />
          <TextArea id={`cp-feat-reason-${f.feature}`} label={t('app.common.reason')} hint={t('app.intel.features.reasonHint')} required rows={2} value={reason}
            error={errors.fieldError('reason')} onChange={(e) => setReason(e.target.value)} />
          <Button type="submit" loading={act.busy} disabled={enabled === f.tenant_enabled}>{t('app.intel.features.save')}</Button>
        </Form>
      )}
    </section>
  );
}
