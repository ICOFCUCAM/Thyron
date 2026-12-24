import { givePushText, pushSupported, subscribePush, unsubscribePush } from '@thyron/web-core';
import { Button, Checkbox, ConfirmAction, Form, Select, StatusTag, Table, TextField, useFormErrors, useI18n, useToast, type Column } from '@thyron/ui';
import { useEffect, useState } from 'react';
import { AppLink, DataCard, Page } from '../../app/components.js';
import { useLocaleControl } from '../../app/LocaleRoot.js';
import { useSession } from '../../app/session.js';
import { useQuery } from '../../lib/async.js';
import type { CalendarFeed, PushSettings, PushStatus } from '../../lib/types.js';
import { When } from '../shared.js';
import { ShownOnce } from './shown-once.js';

/** The member's own alerts on this device and their calendar feeds (M21). */
export function PersonalAlertsScreen() {
  const { t } = useI18n();
  return (
    <Page title={t('app.personal.title')} intro={t('app.personal.intro')}>
      <p className="cp-breadcrumb"><AppLink to="/settings">{t('app.personal.back')}</AppLink></p>
      <div className="cp-stack">
        <PushPanel />
        <CalendarFeeds />
      </div>
    </Page>
  );
}

function PushPanel() {
  const { t } = useI18n();
  const { api } = useSession();
  const toast = useToast();
  const [nonce, setNonce] = useState(0);
  const status = useQuery((signal) => api.get('/notifications/push', { signal }), [nonce]);
  const [error, setError] = useState<unknown>(null);
  const supported = pushSupported();

  // The words a push shows on this device, in the member's language: the push itself carries only an identifier.
  useEffect(() => {
    if (!supported) return;
    void navigator.serviceWorker.ready.then((reg) => givePushText(reg, { title: t('app.push.noticeTitle'), body: t('app.push.noticeBody') })).catch(() => undefined);
  }, [supported, t]);

  async function enable(s: PushStatus) {
    setError(null);
    try {
      if (!s.vapid_public_key) return;
      if ((await Notification.requestPermission()) !== 'granted') { toast.show({ message: t('app.push.permissionRefused'), tone: 'warning' }); return; }
      const reg = await navigator.serviceWorker.ready;
      const sub = await subscribePush(reg, s.vapid_public_key);
      await api.post('/notifications/push/devices', { body: { ...sub, device_label: t('app.push.thisDevice') } });
      setNonce((n) => n + 1);
      toast.show({ message: t('app.push.enabled'), tone: 'success' });
    } catch (e) { setError(e); }
  }
  async function remove(id: string) {
    setError(null);
    try {
      await api.delete('/notifications/push/devices/{deviceId}', { path: { deviceId: id } });
      if (supported) await navigator.serviceWorker.ready.then(unsubscribePush).catch(() => undefined);
      setNonce((n) => n + 1);
    } catch (e) { setError(e); }
  }

  return (
    <DataCard title={t('app.push.title')} query={status}>
      {(s) => (
        <>
          <p>{t('app.push.intro')}</p>
          {!s.switched_on ? <p className="cp-notice" role="status">{t('app.push.switchedOff')}</p>
            : !s.available ? <p className="cp-notice" role="status">{t('app.push.notConfigured')}</p>
              : !supported ? <p className="cp-notice" role="status">{t('app.push.unsupported')}</p>
                : <Button variant="primary" onClick={() => void enable(s)}>{t('app.push.enable')}</Button>}
          {error !== null && <ErrorLine error={error} />}
          {s.devices.filter((d) => !d.revoked_at).length > 0 && (
            <ul className="cp-list" aria-label={t('app.push.devices')}>
              {s.devices.filter((d) => !d.revoked_at).map((d) => (
                <li key={d.id} className="cp-row">
                  <span>{d.device_label ?? t('app.push.device')} · <When value={d.created_at} /></span>
                  <Button variant="secondary" onClick={() => void remove(d.id)}>{t('app.push.remove')}</Button>
                </li>
              ))}
            </ul>
          )}
          <QuietHours settings={s.settings} onSaved={() => setNonce((n) => n + 1)} />
        </>
      )}
    </DataCard>
  );
}

function ErrorLine({ error }: { error: unknown }) {
  const { t } = useI18n();
  const code = typeof error === 'object' && error && 'code' in error ? String((error as { code: unknown }).code) : '';
  return <p className="cp-notice" role="alert">{t('app.integrations.failed')} {code && <code dir="ltr">{code}</code>}</p>;
}

const HOURS = Array.from({ length: 24 }, (_, h) => `${String(h).padStart(2, '0')}:00`);

/** Quiet hours in a zone the member chooses (never assumed): critical notices still arrive unless they say otherwise. */
function QuietHours({ settings, onSaved }: { settings: PushSettings; onSaved: () => void }) {
  const { t } = useI18n();
  const { api } = useSession();
  const { settings: locale } = useLocaleControl();
  const toast = useToast();
  const [start, setStart] = useState(settings.quiet_start ?? '');
  const [end, setEnd] = useState(settings.quiet_end ?? '');
  const [zone, setZone] = useState(settings.time_zone ?? '');
  const [critical, setCritical] = useState(settings.mandatory_breaks_quiet);
  const [error, setError] = useState<unknown>(null);
  const errors = useFormErrors(error, { quiet_start: 'cp-q-start', quiet_end: 'cp-q-end', time_zone: 'cp-q-zone' });
  const zones = [...new Set([...(settings.time_zone ? [settings.time_zone] : []), ...locale.timeZones])];

  async function save() {
    setError(null);
    try {
      const on = !!(start && end);
      await api.put('/notifications/push/settings', { body: { quiet_start: on ? start : null, quiet_end: on ? end : null, time_zone: on ? zone || null : null, mandatory_breaks_quiet: critical } });
      toast.show({ message: t('app.push.saved'), tone: 'success' }); onSaved();
    } catch (e) { setError(e); }
  }
  return (
    <Form onSubmit={() => void save()} errors={errors} aria-labelledby="cp-quiet">
      <h3 id="cp-quiet">{t('app.push.quietHours')}</h3>
      <p className="cp-muted">{t('app.push.quietIntro')}</p>
      <div className="cp-filters">
        <Select id="cp-q-start" label={t('app.push.quietStart')} value={start} placeholder={t('app.push.none')} onChange={(e) => setStart(e.target.value)} options={HOURS.map((h) => ({ value: h, label: h }))} />
        <Select id="cp-q-end" label={t('app.push.quietEnd')} value={end} placeholder={t('app.push.none')} onChange={(e) => setEnd(e.target.value)} options={HOURS.map((h) => ({ value: h, label: h }))} />
        <Select id="cp-q-zone" label={t('app.push.timeZone')} value={zone} placeholder={t('app.push.chooseZone')} onChange={(e) => setZone(e.target.value)} options={zones.map((z) => ({ value: z, label: z }))} />
      </div>
      <Checkbox label={t('app.push.criticalInQuiet')} checked={critical} onChange={(e) => setCritical(e.target.checked)} />
      <Button type="submit">{t('app.push.save')}</Button>
    </Form>
  );
}

type FeedKind = CalendarFeed['kinds'][number];
const FEED_KINDS: readonly FeedKind[] = ['publications', 'authorisation_expiries'];

/** iCalendar feeds: a secret address per feed, titles only, revocable and rotatable. */
function CalendarFeeds() {
  const { t } = useI18n();
  const { api } = useSession();
  const [nonce, setNonce] = useState(0);
  const list = useQuery((signal) => api.get('/calendar-feeds', { signal }), [nonce]);
  const [name, setName] = useState('');
  const [kinds, setKinds] = useState<FeedKind[]>(['publications']);
  const [shown, setShown] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const errors = useFormErrors(error, { name: 'cp-feed-name', kinds: 'cp-feed-kinds' });

  async function create() {
    setError(null);
    try {
      const f = await api.post('/calendar-feeds', { body: { name: name.trim(), kinds } });
      setShown(f.url ?? null); setName(''); setNonce((n) => n + 1);
    } catch (e) { setError(e); }
  }
  async function rotate(id: string) {
    try { const f = await api.post('/calendar-feeds/{feedId}/rotate', { path: { feedId: id } }); setShown(f.url ?? null); setNonce((n) => n + 1); } catch (e) { setError(e); }
  }
  const columns: Column<CalendarFeed>[] = [
    { key: 'name', header: t('app.feeds.name'), rowHeader: true, cell: (f) => f.name },
    { key: 'kinds', header: t('app.feeds.kinds'), cell: (f) => f.kinds.map((k) => t(`app.feeds.kind.${k}`)).join(', ') },
    { key: 'used', header: t('app.feeds.lastUsed'), cell: (f) => <When value={f.last_used_at} /> },
    { key: 'status', header: t('app.common.status'), cell: (f) => <StatusTag status={f.revoked_at ? 'revoked' : 'active'} /> },
    { key: 'act', header: t('app.common.actions'), cell: (f) => (f.revoked_at ? '' : (
      <div className="cp-row">
        <Button variant="secondary" onClick={() => void rotate(f.id)}>{t('app.feeds.rotate')}</Button>
        <ConfirmAction triggerLabel={t('app.feeds.revoke')} title={t('app.feeds.revoke')} description={t('app.feeds.revokeIntro')} confirmLabel={t('app.feeds.revoke')}
          tone="danger" triggerVariant="secondary" minLength={0}
          onConfirm={async () => { await api.delete('/calendar-feeds/{feedId}', { path: { feedId: f.id } }); setNonce((n) => n + 1); }} />
      </div>
    )) },
  ];
  return (
    <section className="cp-panel" aria-labelledby="cp-feeds">
      <h2 id="cp-feeds">{t('app.feeds.title')}</h2>
      <p>{t('app.feeds.intro')}</p>
      {shown && <ShownOnce label={t('app.feeds.address')} value={shown} onDone={() => setShown(null)} />}
      <DataCard title={t('app.feeds.list')} headingLevel={3} query={list} empty={(d) => d.length === 0}>
        {(d) => <Table caption={t('app.feeds.list')} columns={columns} rows={d} rowKey={(f) => f.id} />}
      </DataCard>
      <Form onSubmit={() => void create()} errors={errors} aria-labelledby="cp-feed-new">
        <h3 id="cp-feed-new">{t('app.feeds.create')}</h3>
        <TextField id="cp-feed-name" label={t('app.feeds.name')} required maxLength={100} value={name} error={errors.fieldError('name')} onChange={(e) => setName(e.target.value)} />
        <fieldset id="cp-feed-kinds" className="cp-fieldset">
          <legend>{t('app.feeds.kinds')}</legend>
          {FEED_KINDS.map((k) => (
            <Checkbox key={k} label={t(`app.feeds.kind.${k}`)} checked={kinds.includes(k)}
              onChange={(e) => setKinds((c) => (e.target.checked ? [...c, k] : c.filter((x) => x !== k)))} />
          ))}
        </fieldset>
        <Button type="submit">{t('app.feeds.createButton')}</Button>
      </Form>
    </section>
  );
}
