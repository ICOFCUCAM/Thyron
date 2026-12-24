import type { ReactNode } from 'react';
import { useI18n } from '../i18n/ThyronProvider.js';
import { cx } from './util.js';

export type Tone = 'neutral' | 'info' | 'success' | 'warning' | 'danger';

export function Badge({ tone = 'neutral', children, className }: { tone?: Tone; children: ReactNode; className?: string }) {
  return <span className={cx('thy-badge', `thy-badge--${tone}`, className)}>{children}</span>;
}

const TONES: Record<string, Tone> = {};
const set = (tone: Tone, list: string) => list.split(' ').forEach((s) => { TONES[s] = tone; });
set('success', 'accepted active approved operational passed available collected completed connected decided delivered healthy published ready released resolved signed stabilised supported verified verified_available');
set('info', 'created executing generating identified in_progress investigating invited monitoring onboarding open planned provisioning queued received requested responding started validating verifying');
set('warning', 'aborted action_required ambiguous degraded disputed escalated extended in_review maintenance negotiation paused pending pending_approval pending_review pending_validation pending_customer placeholder preview restricted review_required suspended token_expiring under_review unverified beta');
set('danger', 'down failed outage permission_lost refused rejected revoked terminated unreachable unsupported unavailable');

/** The tone of an API status value; unknown values are neutral. */
export function statusTone(status: string): Tone {
  return TONES[status] ?? 'neutral';
}

/**
 * The status of an API object (draft, in_review, approved, published,
 * withdrawn, queued, failed, ...) as a labelled tag. The label comes from the
 * catalogue (`ui.status.<value>`), so the colour is never the only signal.
 */
export function StatusTag({ status, tone }: { status: string; tone?: Tone }) {
  const { t, translator } = useI18n();
  const key = `ui.status.${status}`;
  return (
    <Badge tone={tone ?? statusTone(status)} className="thy-status-tag">
      <span className="thy-badge__dot" aria-hidden="true" />
      {translator.has(key) ? t(key) : status}
    </Badge>
  );
}
