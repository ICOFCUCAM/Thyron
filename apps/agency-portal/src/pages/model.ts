import type { PublishingJob, SocialAccount } from '../app/types.js';

/** Why an account needs attention, as status values (each has a label): empty when it does not. */
export function attentionReasons(a: SocialAccount): string[] {
  if (a.connection_status === 'revoked') return [];
  const out: string[] = [];
  if (a.ownership_status !== 'verified') out.push(a.ownership_status === 'rejected' ? 'rejected' : 'unverified');
  if (a.connection_status !== 'connected') out.push(a.connection_status);
  if (a.last_health_status && a.last_health_status !== 'healthy') out.push(a.last_health_status);
  if (a.publishing_suspended) out.push('suspended');
  return [...new Set(out)];
}

/** When a job belongs in the calendar: its schedule, else when it ran, else when it was queued. */
export function jobWhen(j: PublishingJob): string | null {
  return j.scheduled_at ?? j.finished_at ?? j.started_at ?? j.created_at ?? null;
}
