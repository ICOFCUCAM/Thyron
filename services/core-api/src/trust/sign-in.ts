import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { recordAudit } from '@thyron/audit-sdk';
import type { Logger } from '@thyron/observability';
import type { Request } from 'express';
import type { Principal } from '../auth/principal';
import type { VerifiedToken } from '../auth/token-verifier';
import { APP_CONFIG, type AppConfig } from '../config/config';
import { DbService } from '../db/db.service';
import { ApiProblem, Problems } from '../http/problem';
import { LOGGER } from '../logger.provider';
import { METRICS, type MetricsRegistry } from '../metrics/registry';

/** The browser's own random device id, sent by the portals (never a fingerprint). */
export const DEVICE_HEADER = 'x-thyron-device';
const DEVICE_ID = /^[A-Za-z0-9_-]{16,64}$/;

const sha256 = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

/**
 * A coarse, non-identifying name for a device from its User-Agent:
 * "Firefox on Linux". No version numbers, no model names.
 */
export function deviceLabel(userAgent: string | undefined): string {
  const ua = userAgent ?? '';
  const browser = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Firefox\//.test(ua) ? 'Firefox'
    : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : /^Thyron-Mobile|okhttp|Dart\//i.test(ua) ? 'App' : null;
  const os = /Windows/.test(ua) ? 'Windows' : /Android/.test(ua) ? 'Android' : /iPhone|iPad|iPod/.test(ua) ? 'iOS'
    : /Mac OS X|Macintosh/.test(ua) ? 'macOS' : /CrOS/.test(ua) ? 'ChromeOS' : /Linux/.test(ua) ? 'Linux' : null;
  if (browser && os) return `${browser} on ${os}`;
  return browser ?? os ?? 'Unknown device';
}

/** The caller's country from the deployment's edge header, if it names one and the value is an ISO 3166-1 alpha-2 code. */
export function edgeCountry(req: Pick<Request, 'header'>, header: string | undefined): string | null {
  if (!header) return null;
  const v = req.header(header);
  return typeof v === 'string' && /^[A-Za-z]{2}$/.test(v.trim()) ? v.trim().toUpperCase() : null;
}

/** The key of a sign-in session: the identity provider's sid, else the subject and sign-in time; null when neither is known. */
export function sessionKey(v: Pick<VerifiedToken, 'subject' | 'sessionId' | 'authTime'>): string | null {
  if (v.sessionId) return `sid:${v.sessionId}`;
  if (v.authTime !== null) return `auth:${v.subject}|${v.authTime}`;
  return null;
}

interface SessionState { eventId: string; stepUpRequired: boolean; satisfied: boolean; revoked: boolean; at: number }

/**
 * Sign-in history, revocation and risk-based step-up (M22; migration 0057).
 * The first time an instance sees a session (and again every
 * SIGN_IN_RECHECK_SECONDS), it records it in the person's own context. A
 * revoked session is refused (auth.session_revoked). Where the country
 * switched risk_based_sign_in on and the sign-in came from a new device or
 * an unusual country, the session needs a step-up through the existing
 * RFC 9470 challenge (auth.mfa_required with max_age): a multi-factor
 * sign-in within the step-up period. The database notifies the person.
 */
@Injectable()
export class SignInRecorder {
  private readonly cache = new Map<string, SessionState>();

  constructor(@Inject(APP_CONFIG) private readonly cfg: AppConfig, private readonly db: DbService,
              @Inject(METRICS) private readonly metrics: MetricsRegistry, @Inject(LOGGER) private readonly log: Logger) {}

  private get maxAge(): number { return this.cfg.APPROVAL_STEP_UP_MAX_AGE_SECONDS || 900; }

  /** True when this token proves a multi-factor sign-in within the step-up period. */
  fresh(v: Pick<VerifiedToken, 'mfa' | 'authTime'>, nowMs = Date.now()): boolean {
    const now = Math.floor(nowMs / 1000);
    return v.mfa && v.authTime !== null && v.authTime <= now + 60 && now - v.authTime <= this.maxAge;
  }

  async observe(req: Request, p: Principal, v: VerifiedToken): Promise<void> {
    if (!this.cfg.SIGN_IN_RECORDING) return;
    const key = sessionKey(v);
    if (key === null) return;
    const cacheKey = `${p.tenantId}|${p.userId}|${key}`;
    const fresh = this.fresh(v);
    let st = this.cache.get(cacheKey);
    const stale = !st || Date.now() - st.at > this.cfg.SIGN_IN_RECHECK_SECONDS * 1000 || (st.stepUpRequired && !st.satisfied && fresh);
    if (stale) {
      const wasPending = !!st && st.stepUpRequired && !st.satisfied;
      try {
        st = await this.record(req, p, v, key, fresh, wasPending);
      } catch (e) {
        if (e instanceof ApiProblem) throw e;
        // Recording must not take sign-in down; the failure is logged and retried on the next request.
        this.log.error({ err: e, request_id: req.requestId }, 'could not record a sign-in');
        return;
      }
      if (this.cache.size >= 50000) this.cache.clear();
      this.cache.set(cacheKey, st);
    }
    if (st!.revoked) throw Problems.sessionRevoked();
    if (st!.stepUpRequired && !st!.satisfied) throw Problems.mfaRequired(this.maxAge);
  }

  /** Forgets cached state so a revocation applies on this instance at once. */
  forget(tenantId: string, userId: string) {
    const prefix = `${tenantId}|${userId}|`;
    for (const k of this.cache.keys()) if (k.startsWith(prefix)) this.cache.delete(k);
  }

  private async record(req: Request, p: Principal, v: VerifiedToken, key: string, fresh: boolean, wasPending: boolean): Promise<SessionState> {
    const device = req.header(DEVICE_HEADER);
    const deviceKey = typeof device === 'string' && DEVICE_ID.test(device) ? `id:${device}` : `ua:${deviceLabel(req.header('user-agent'))}`;
    const country = edgeCountry(req, this.cfg.SIGN_IN_COUNTRY_HEADER);
    return this.db.withContext({ tenantId: p.tenantId, workspaceId: null, actorId: p.userId, scope: 'tenant' }, async (c) => {
      const r = (await c.query<{ event_id: string; created: boolean; risk: string[]; step_up_required: boolean; step_up_satisfied: boolean; revoked: boolean }>(
        'SELECT * FROM identity.record_sign_in($1, $2, $3, $4, $5, $6, $7, $8, $9)',
        [sha256(`${p.tenantId}|${key}`), v.sessionId ?? null, sha256(`${p.userId}|${deviceKey}`), deviceLabel(req.header('user-agent')), country,
          v.amr.slice(0, 10), v.mfa, v.authTime === null ? null : new Date(v.authTime * 1000).toISOString(), fresh])).rows[0]!;
      if (r.created && r.risk.length > 0) {
        for (const risk of r.risk) this.metrics.counter('thyron_sign_in_risk_total', 'Sign-ins that needed a step-up, by risk (M22, THY-MON-60)', { risk }).inc();
        await recordAudit(c, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'identity.sign_in.risk_detected', objectType: 'sign_in',
          objectId: r.event_id, outcome: 'success', requestId: req.requestId ?? null,
          details: { risk: r.risk, step_up_satisfied: r.step_up_satisfied, country_known: country !== null } });
      } else if (!r.created && wasPending && r.step_up_satisfied) {
        await recordAudit(c, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'identity.sign_in.stepped_up', objectType: 'sign_in',
          objectId: r.event_id, outcome: 'success', requestId: req.requestId ?? null, details: {} });
      }
      return { eventId: r.event_id, stepUpRequired: r.step_up_required, satisfied: r.step_up_satisfied, revoked: r.revoked, at: Date.now() };
    });
  }
}
