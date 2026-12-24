import { Body, Controller, Get, HttpCode, Inject, Optional, Param, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { z } from 'zod';
import { CurrentPrincipal } from '../auth/decorators';
import type { Principal } from '../auth/principal';
import { APP_CONFIG, type AppConfig } from '../config/config';
import { DbService, type DbContext } from '../db/db.service';
import { envelope } from '../http/envelope';
import { isUuid } from '../http/pagination';
import { ApiProblem, Problems } from '../http/problem';
import { parseBody } from '../http/validation';
import { IDENTITY_BROKER, type IdentityBroker } from '../integrations/identity-broker';
import { METRICS, type MetricsRegistry } from '../metrics/registry';
import { auditCustomer } from '../organisation/customer-actions';
import { SignInRecorder } from './sign-in';

const ctxOf = (p: Principal): DbContext => ({ tenantId: p.tenantId, workspaceId: p.workspaceId, actorId: p.userId, scope: p.scope });
const Reason = z.strictObject({ reason: z.string().trim().min(5).max(500) });
const SessionRevoke = z.strictObject({ session_id: z.string().regex(/^[A-Za-z0-9._:-]{1,200}$/), user_id: z.guid().optional(), reason: z.string().trim().min(5).max(500) });
const SIGN_IN = `e.id, e.user_id, u.display_name AS user_name, e.device_id, d.label AS device, e.country, e.methods, e.multi_factor, e.signed_in_at, e.seen_at, e.risk,
  e.step_up_required, e.step_up_satisfied_at, e.revoked_at, e.revoke_reason, (e.broker_session_id IS NOT NULL) AS revocable_at_identity_provider`;
const DEVICE = `d.id, d.user_id, u.display_name AS user_name, d.label, d.first_seen_at, d.last_seen_at, d.trusted_at, d.revoked_at, d.revoke_reason,
  (SELECT count(*)::int FROM identity.sign_in_events e WHERE e.device_id = d.id AND e.revoked_at IS NULL) AS open_sessions`;

function uuidParam(field: string, v: unknown): string {
  if (typeof v !== 'string' || !isUuid(v)) throw Problems.validation([{ field, message: 'must be a UUID' }]);
  return v;
}

/**
 * The customer security centre (M22 workstream A; review items 201-202;
 * migration 0057). Everyone sees their own part: their sign-ins, devices,
 * live sessions and passkeys; a tenant owner the tenant's, a client admin
 * the people of the workspaces they administer (the database decides, by
 * row-level security and identity.actor_oversees_user). Revocation ends the
 * session at the identity provider (Keycloak's admin API behind the identity
 * broker) and in THYRON at once; each one is audited. The workspace API keys
 * (M21) and THYRON staff access grants are their existing operations
 * (listApiKeys / revokeApiKey, listTenantStaffAccess), shown in the same
 * centre rather than copied here.
 */
@Controller('api/v1/security')
export class SecurityCentreController {
  constructor(private readonly db: DbService, @Inject(APP_CONFIG) private readonly cfg: AppConfig, @Inject(METRICS) private readonly metrics: MetricsRegistry,
              @Optional() @Inject(SignInRecorder) private readonly signIns: SignInRecorder | null = null,
              @Optional() @Inject(IDENTITY_BROKER) private readonly broker: IdentityBroker | null = null) {}

  private revoked(by: 'self' | 'overseer', what: 'session' | 'device') {
    this.metrics.counter('thyron_session_revocations_total', 'Sign-in sessions and devices revoked in the security centre (M22, THY-MON-60)', { by, what }).inc();
  }

  /** What the centre offers here: the switches and whether the identity provider can be reached. */
  @Get('overview')
  async overview(@Req() req: Request, @CurrentPrincipal() p: Principal) {
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const r = (await c.query<{ risk: boolean; passkeys: boolean; owner: boolean; admin: boolean }>(
        `SELECT national.feature_switch($1, 'risk_based_sign_in') AS risk, national.feature_switch($1, 'passkeys') AS passkeys,
                identity.actor_is_tenant_owner($1) AS owner, identity.actor_holds_role($1, $2, ARRAY['client_admin']) AS admin`,
        [p.tenantId, p.workspaceId])).rows[0]!;
      return {
        risk_based_sign_in: r.risk,
        passkeys_offered: r.passkeys && this.broker !== null,
        identity_provider: this.broker ? this.broker.kind : null,
        country_from_edge: this.cfg.SIGN_IN_COUNTRY_HEADER !== undefined,
        recording: this.cfg.SIGN_IN_RECORDING,
        oversees_others: r.owner || r.admin,
      };
    }));
  }

  @Get('sign-ins')
  async signInList(@Req() req: Request, @CurrentPrincipal() p: Principal, @Query() q: Record<string, unknown>) {
    const who = this.who(p, q);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => (await c.query(
      `SELECT ${SIGN_IN} FROM identity.sign_in_events e JOIN identity.known_devices d ON d.id = e.device_id JOIN identity.users u ON u.id = e.user_id
        WHERE ($1::uuid IS NULL OR e.user_id = $1) ORDER BY e.seen_at DESC LIMIT 200`, [who])).rows));
  }

  @Get('devices')
  async deviceList(@Req() req: Request, @CurrentPrincipal() p: Principal, @Query() q: Record<string, unknown>) {
    const who = this.who(p, q);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => (await c.query(
      `SELECT ${DEVICE} FROM identity.known_devices d JOIN identity.users u ON u.id = d.user_id
        WHERE ($1::uuid IS NULL OR d.user_id = $1) ORDER BY d.last_seen_at DESC LIMIT 200`, [who])).rows));
  }

  /** `user_id` names someone the caller oversees; `people=all` lists everyone they oversee; else their own. */
  private who(p: Principal, q: Record<string, unknown>): string | null {
    if (q.people === 'all') return null;
    if (q.user_id !== undefined) return uuidParam('/user_id', q.user_id);
    return p.userId;
  }

  @Post('sign-ins/:signInId/revoke')
  @HttpCode(200)
  async revokeSignIn(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('signInId') id: string, @Body() body: unknown) {
    uuidParam('signInId', id);
    const b = parseBody(Reason, body);
    const r = await this.db.withContext(ctxOf(p), async (c) => {
      const x = (await c.query<{ id: string; user_id: string; subject: string; broker_session_id: string | null; already_revoked: boolean }>(
        'SELECT * FROM identity.revoke_sign_in($1, $2)', [id, b.reason])).rows[0]!;
      if (!x.already_revoked) {
        await auditCustomer(c, req, p, { action: 'identity.session.revoked', objectType: 'sign_in', objectId: id,
          details: { user_id: x.user_id, by: x.user_id === p.userId ? 'self' : 'overseer', reason: b.reason } });
      }
      return x;
    });
    if (!r.already_revoked) this.revoked(r.user_id === p.userId ? 'self' : 'overseer', 'session');
    this.signIns?.forget(p.tenantId, r.user_id);
    const atIdp = await this.endAtBroker(r.subject, r.broker_session_id ? [r.broker_session_id] : []);
    return envelope(req, { id, revoked: true, identity_provider: atIdp });
  }

  @Post('devices/:deviceId/revoke')
  @HttpCode(200)
  async revokeDevice(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('deviceId') id: string, @Body() body: unknown) {
    uuidParam('deviceId', id);
    const b = parseBody(Reason, body);
    const r = await this.db.withContext(ctxOf(p), async (c) => {
      const x = (await c.query<{ user_id: string; subject: string; broker_session_ids: string[]; sessions: number }>(
        'SELECT * FROM identity.revoke_device($1, $2)', [id, b.reason])).rows[0]!;
      await auditCustomer(c, req, p, { action: 'identity.device.revoked', objectType: 'device', objectId: id,
        details: { user_id: x.user_id, sessions: x.sessions, by: x.user_id === p.userId ? 'self' : 'overseer', reason: b.reason } });
      return x;
    });
    this.revoked(r.user_id === p.userId ? 'self' : 'overseer', 'device');
    this.signIns?.forget(p.tenantId, r.user_id);
    const atIdp = await this.endAtBroker(r.subject, r.broker_session_ids);
    return envelope(req, { id, revoked: true, sessions: r.sessions, identity_provider: atIdp });
  }

  private async endAtBroker(subject: string, ids: string[]): Promise<'ended' | 'none' | 'not_configured' | 'failed'> {
    if (ids.length === 0) return 'none';
    if (!this.broker) return 'not_configured';
    try {
      for (const s of ids) await this.broker.endSession(subject, s);
      return 'ended';
    } catch {
      // THYRON already refuses the session; the identity provider's copy ends with its own idle limit.
      this.metrics.counter('thyron_identity_federation_failures_total', 'Failures applying single sign-on or SCIM changes to the identity broker (THY-MON-59)', { kind: 'session' }).inc();
      return 'failed';
    }
  }

  /** The person's live sessions at the identity provider (no IP address). */
  @Get('sessions')
  async sessions(@Req() req: Request, @CurrentPrincipal() p: Principal, @Query() q: Record<string, unknown>) {
    const subject = await this.subjectOf(p, q.user_id === undefined ? p.userId : uuidParam('/user_id', q.user_id));
    if (!this.broker) return envelope(req, { available: false, sessions: [] });
    const list = await this.broker.listSessions(subject).catch(() => null);
    if (list === null) return envelope(req, { available: false, sessions: [] });
    return envelope(req, { available: true, sessions: list.map((s) => ({ id: s.id, started_at: s.startedAt, last_access_at: s.lastAccessAt, clients: s.clients })) });
  }

  @Post('sessions/revoke')
  @HttpCode(200)
  async endSession(@Req() req: Request, @CurrentPrincipal() p: Principal, @Body() body: unknown) {
    const b = parseBody(SessionRevoke, body);
    const userId = b.user_id ?? p.userId;
    const subject = await this.subjectOf(p, userId);
    if (!this.broker) throw new ApiProblem(409, 'security.identity_provider_unavailable', 'No identity provider is connected here',
      'Sessions are listed and ended at the identity provider; this deployment has none configured.');
    const ended = await this.broker.endSession(subject, b.session_id);
    if (!ended) throw Problems.notFound();
    await this.db.withContext(ctxOf(p), async (c) => {
      // The matching sign-in, if THYRON recorded it, is revoked too, so its tokens are refused at once.
      const ev = (await c.query<{ id: string }>('SELECT id FROM identity.sign_in_events WHERE user_id = $1 AND broker_session_id = $2 AND revoked_at IS NULL',
        [userId, b.session_id])).rows;
      for (const e of ev) await c.query('SELECT * FROM identity.revoke_sign_in($1, $2)', [e.id, b.reason]);
      await auditCustomer(c, req, p, { action: 'identity.session.revoked', objectType: 'user', objectId: userId,
        details: { at: 'identity_provider', sign_ins: ev.length, by: userId === p.userId ? 'self' : 'overseer', reason: b.reason } });
    });
    this.revoked(userId === p.userId ? 'self' : 'overseer', 'session');
    this.signIns?.forget(p.tenantId, userId);
    return envelope(req, { revoked: true });
  }

  // ---------------------------------------------------------------- passkeys (WebAuthn), the caller's own
  @Get('passkeys')
  async passkeys(@Req() req: Request, @CurrentPrincipal() p: Principal) {
    const offered = await this.passkeysOffered(p);
    if (!offered || !this.broker) return envelope(req, { offered: false, register_action: null, passkeys: [] });
    const list = await this.broker.listPasskeys(p.subject).catch(() => null);
    return envelope(req, { offered: true, available: list !== null, register_action: 'webauthn-register',
      passkeys: (list ?? []).map((k) => ({ id: k.id, label: k.label, created_at: k.createdAt, passwordless: k.type === 'webauthn-passwordless' })) });
  }

  @Post('passkeys/:passkeyId/remove')
  @HttpCode(200)
  async removePasskey(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('passkeyId') id: string, @Body() body: unknown) {
    if (!/^[A-Za-z0-9-]{1,100}$/.test(id)) throw Problems.validation([{ field: 'passkeyId', message: 'must be a credential id' }]);
    const b = parseBody(Reason, body);
    if (!(await this.passkeysOffered(p)) || !this.broker) throw Problems.notFound();
    if (!(await this.broker.removePasskey(p.subject, id))) throw Problems.notFound();
    await this.db.withContext(ctxOf(p), (c) => auditCustomer(c, req, p, { action: 'identity.passkey.removed', objectType: 'user', objectId: p.userId,
      details: { credential: id, reason: b.reason } }));
    return envelope(req, { removed: true });
  }

  private async passkeysOffered(p: Principal): Promise<boolean> {
    return this.db.withContext(ctxOf(p), async (c) =>
      (await c.query<{ on: boolean }>(`SELECT national.feature_switch($1, 'passkeys') AS on`, [p.tenantId])).rows[0]!.on);
  }

  /** The person's sign-in subject, when the caller may see their sessions (themselves or someone they oversee). */
  private async subjectOf(p: Principal, userId: string): Promise<string> {
    if (userId === p.userId) return p.subject;
    const s = await this.db.withContext(ctxOf(p), async (c) =>
      (await c.query<{ s: string | null }>('SELECT identity.overseen_subject($1) AS s', [userId])).rows[0]!.s);
    if (!s) throw Problems.notFound();
    return s;
  }
}
