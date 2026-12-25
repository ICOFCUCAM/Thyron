import { Bell } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState, type MouseEvent } from 'react';
import { useI18n } from '../i18n/ThyronProvider.js';
import { Badge, type Tone } from './Badge.js';
import { Button } from './Button.js';
import { Dialog } from './Dialog.js';
import { Checkbox } from './fields.js';
import { Spinner } from './Spinner.js';
import { VisuallyHidden } from './util.js';

/** A notice as the API gives it (GET /notifications, GET /global/notifications). */
export interface Notice {
  id: string;
  kind: string;
  severity: 'info' | 'warning' | 'critical' | string;
  subject_type: string;
  subject_id: string | null;
  params?: Record<string, unknown> | null;
  created_at: string;
  read_at?: string | null;
}

export interface NoticeSummary { unread: number; unread_critical: number }

/** Where the notices come from: the application passes its API calls, so the same centre serves customers and staff. */
export interface NoticeSource {
  list(unreadOnly: boolean, signal?: AbortSignal): Promise<readonly Notice[]>;
  summary(signal?: AbortSignal): Promise<NoticeSummary>;
  markRead(id: string): Promise<unknown>;
  markAllRead(): Promise<unknown>;
}

export interface NotificationCenterProps {
  source: NoticeSource;
  /** The address inside the application a notice leads to, if any. */
  hrefFor?: (n: Notice) => string | null;
  /** Follows a link inside the application (the router); default: the browser. */
  onNavigate?: (href: string) => void;
  /** How often the unread count is asked again (default one minute). */
  pollMs?: number;
}

const TONE: Record<string, Tone> = { critical: 'danger', warning: 'warning', info: 'info' };

/** The title of a notice in the session's language; an unknown kind shows a generic title. */
export function useNoticeTitle(): (kind: string) => string {
  const { t, translator } = useI18n();
  return (kind) => (translator.has(`ui.notifications.kind.${kind}`) ? t(`ui.notifications.kind.${kind}`) : t('ui.notifications.kind.other'));
}

/**
 * The notification centre (M18): the bell of the shell's top bar, with a
 * badge of the number of unread notices (critical ones marked), opening a
 * dialog with the latest notices. Opening a notice marks it read and follows its link. The count is
 * announced politely to screen readers when it changes.
 */
export function NotificationCenter({ source, hrefFor, onNavigate, pollMs = 60_000 }: NotificationCenterProps) {
  const { t, fmt } = useI18n();
  const title = useNoticeTitle();
  const [summary, setSummary] = useState<NoticeSummary | null>(null);
  const [open, setOpen] = useState(false);
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [items, setItems] = useState<readonly Notice[] | null>(null);
  const [error, setError] = useState(false);
  const [nonce, setNonce] = useState(0);
  const headingId = useId();
  const sourceRef = useRef(source);
  sourceRef.current = source;

  const refresh = useCallback(() => setNonce((n) => n + 1), []);

  useEffect(() => {
    const ctl = new AbortController();
    sourceRef.current.summary(ctl.signal).then((s) => { if (!ctl.signal.aborted) setSummary(s); }, () => undefined);
    const timer = setInterval(() => { sourceRef.current.summary(ctl.signal).then((s) => { if (!ctl.signal.aborted) setSummary(s); }, () => undefined); }, pollMs);
    return () => { ctl.abort(); clearInterval(timer); };
  }, [pollMs, nonce]);

  useEffect(() => {
    if (!open) return;
    const ctl = new AbortController();
    setError(false);
    sourceRef.current.list(unreadOnly, ctl.signal).then((l) => { if (!ctl.signal.aborted) setItems(l); }, () => { if (!ctl.signal.aborted) setError(true); });
    return () => ctl.abort();
  }, [open, unreadOnly, nonce]);

  async function follow(n: Notice, e: MouseEvent<HTMLAnchorElement>) {
    const href = hrefFor?.(n) ?? null;
    if (!n.read_at) { try { await sourceRef.current.markRead(n.id); } catch { /* still follow */ } }
    if (href && onNavigate) { e.preventDefault(); setOpen(false); onNavigate(href); }
    refresh();
  }

  const unread = summary?.unread ?? 0;
  const critical = summary?.unread_critical ?? 0;
  const label = unread === 0 ? t('ui.notifications.openNone') : t('ui.notifications.open', { count: unread });
  return (
    <>
      <button type="button" className={critical > 0 ? 'thy-icon-button thy-notices__trigger thy-notices__trigger--critical' : 'thy-icon-button thy-notices__trigger'}
        aria-label={label} aria-haspopup="dialog" onClick={() => { setItems(null); setOpen(true); }}>
        <Bell aria-hidden="true" focusable="false" size={20} />
        {unread > 0 && <span aria-hidden="true" className="thy-notices__count">{unread > 99 ? t('ui.notifications.many', { max: fmt.number(99) }) : fmt.number(unread)}</span>}
      </button>
      <span className="thy-visually-hidden" aria-live="polite">{summary && critical > 0 ? t('ui.notifications.critical', { count: critical }) : ''}</span>
      <Dialog open={open} onClose={() => setOpen(false)} title={t('ui.notifications.title')}
        footer={<>
          <Button size="small" disabled={unread === 0} onClick={() => { void sourceRef.current.markAllRead().then(refresh, refresh); }}>{t('ui.notifications.markAllRead')}</Button>
          <Button size="small" variant="primary" onClick={() => setOpen(false)}>{t('ui.dialog.close')}</Button>
        </>}>
        <Checkbox label={t('ui.notifications.unreadOnly')} checked={unreadOnly} onChange={(e) => setUnreadOnly(e.target.checked)} />
        <h3 id={headingId} className="thy-visually-hidden">{t('ui.notifications.latest')}</h3>
        {error ? <p role="alert">{t('ui.notifications.failed')}</p>
          : items === null ? <Spinner />
            : items.length === 0 ? <p>{t('ui.notifications.empty')}</p>
              : (
                <ul className="thy-notices" aria-labelledby={headingId}>
                  {items.map((n) => {
                    const href = hrefFor?.(n) ?? null;
                    return (
                      <li key={n.id} className={n.read_at ? 'thy-notice' : 'thy-notice thy-notice--unread'}>
                        <div className="thy-notice__head">
                          <Badge tone={TONE[n.severity] ?? 'neutral'}>{t(`ui.notifications.severity.${TONE[n.severity] ? n.severity : 'info'}`)}</Badge>
                          {!n.read_at && <span className="thy-notice__new">{t('ui.notifications.unread')}</span>}
                        </div>
                        {href
                          ? <a className="thy-link thy-notice__title" href={href} onClick={(e) => { void follow(n, e); }}>{title(n.kind)}</a>
                          : <span className="thy-notice__title">{title(n.kind)}</span>}
                        <NoticeDetail notice={n} />
                        <div className="thy-notice__meta">
                          <time dateTime={n.created_at}>{fmt.dateTime(n.created_at, 'medium', 'short')}</time>
                          {!n.read_at && !href && <Button size="small" variant="ghost" onClick={() => { void sourceRef.current.markRead(n.id).then(refresh, refresh); }}>{t('ui.notifications.markRead')}</Button>}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
      </Dialog>
    </>
  );
}

/** The few facts a notice carries (never personal data: ids, severities, dates, counts). */
function NoticeDetail({ notice }: { notice: Notice }) {
  const { t, fmt } = useI18n();
  const p = notice.params ?? {};
  const parts: string[] = [];
  if (typeof p.severity === 'string') parts.push(p.severity);
  if (typeof p.reference === 'string') parts.push(p.reference);
  if (typeof p.days_remaining === 'number') parts.push(t('ui.notifications.daysRemaining', { count: p.days_remaining }));
  if (typeof p.expires_at === 'string') parts.push(t('ui.notifications.until', { when: fmt.dateTime(p.expires_at, 'medium', 'short') }));
  if (typeof p.error_code === 'string') parts.push(p.error_code);
  if (parts.length === 0) return null;
  return <p className="thy-notice__detail">{parts.join(' · ')}</p>;
}

/** One kind's preference (GET /notifications/preferences). */
export interface NoticePreference { kind: string; severity: string; mandatory: boolean; in_app: boolean; email: boolean }

/**
 * The person's choices per kind of notice: in the application and by e-mail.
 * A mandatory kind (SEV1/SEV2 incidents, a publishing suspension) stays in
 * the application; e-mail is sent only where the deployment configured it.
 */
export function NotificationPreferences({ load, save, emailAvailable = true }: {
  load: () => Promise<readonly NoticePreference[]>;
  save: (kind: string, choice: { in_app: boolean; email: boolean }) => Promise<unknown>;
  emailAvailable?: boolean;
}) {
  const { t } = useI18n();
  const title = useNoticeTitle();
  const [rows, setRows] = useState<readonly NoticePreference[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState<string | null>(null);
  const prefsId = useId();
  const loadRef = useRef(load);
  loadRef.current = load;
  useEffect(() => { loadRef.current().then(setRows, () => setFailed(true)); }, []);

  async function change(row: NoticePreference, next: { in_app: boolean; email: boolean }) {
    setSaving(row.kind); setFailed(false);
    try {
      await save(row.kind, next);
      setRows((r) => r?.map((x) => (x.kind === row.kind ? { ...x, ...next } : x)) ?? r);
    } catch { setFailed(true); }
    setSaving(null);
  }
  if (rows === null) return failed ? <p role="alert">{t('ui.notifications.failed')}</p> : <Spinner />;
  return (
    <div className="thy-notice-prefs">
      {failed && <p role="alert">{t('ui.notifications.saveFailed')}</p>}
      {!emailAvailable && <p>{t('ui.notifications.emailUnavailable')}</p>}
      {/* On a narrow screen the table scrolls inside its region; the page itself does not scroll sideways. */}
      <div className="thy-table-scroll" role="region" aria-labelledby={`${prefsId}-caption`} tabIndex={0}>
      <table className="thy-table">
        <caption id={`${prefsId}-caption`} className="thy-visually-hidden">{t('ui.notifications.preferences')}</caption>
        <thead><tr><th scope="col">{t('ui.notifications.kind')}</th><th scope="col">{t('ui.notifications.inApp')}</th><th scope="col">{t('ui.notifications.email')}</th></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.kind}>
              <th scope="row">{title(r.kind)}{r.mandatory && <span className="thy-notice__new"> {t('ui.notifications.mandatory')}</span>}</th>
              <td><Checkbox label={<VisuallyHidden>{t('ui.notifications.inAppFor', { kind: title(r.kind) })}</VisuallyHidden>} checked={r.in_app} disabled={r.mandatory || saving === r.kind}
                onChange={(e) => { void change(r, { in_app: e.target.checked, email: r.email }); }} /></td>
              <td><Checkbox label={<VisuallyHidden>{t('ui.notifications.emailFor', { kind: title(r.kind) })}</VisuallyHidden>} checked={r.email} disabled={!emailAvailable || saving === r.kind}
                onChange={(e) => { void change(r, { in_app: r.in_app, email: e.target.checked }); }} /></td>
            </tr>
          ))}
        </tbody>
      </table>
      </div>
    </div>
  );
}
