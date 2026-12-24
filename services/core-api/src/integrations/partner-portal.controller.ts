import { Body, Controller, Get, Headers, HttpCode, Inject, Optional, Param, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { createHash } from 'node:crypto';
import { Credential } from '../auth/decorators';
import { TokenVerifier } from '../auth/token-verifier';
import { APP_CONFIG, type AppConfig } from '../config/config';
import { StaffDbService } from '../db/staff-db.service';
import { envelope } from '../http/envelope';
import { ApiProblem, Problems } from '../http/problem';
import { parseBody } from '../http/validation';
import { certificatePdf } from '../success/success-pdf';
import { sendPdf } from '../success/success.controller';
import { bearer } from './secrets';

const Lesson = z.strictObject({ lesson_id: z.string().regex(/^[a-z][a-z0-9_]{0,30}$/) });
const Quiz = z.strictObject({ answers: z.record(z.string().regex(/^[a-z][a-z0-9_]{0,30}$/), z.number().int().min(0).max(20)) });

/**
 * The partner portal's API (M21; review item 200): a certified partner's
 * named engineer, signed in through the partner identity provider, reads
 * their partner's certifications, countries and support arrangements
 * (deployments). Never commercial terms; nothing to change. Off (404)
 * unless the PARTNER_OIDC_* settings are configured; THYRON's super
 * administrator gives each engineer access (global.set_partner_portal_access).
 */
export const PARTNER_VERIFIER = Symbol('PARTNER_VERIFIER');

/** The partner identity provider's verifier, or null when the portal is not configured here. */
export function partnerVerifierFromConfig(cfg: AppConfig): TokenVerifier | null {
  if (!cfg.PARTNER_OIDC_ISSUER || !cfg.PARTNER_OIDC_AUDIENCE || !cfg.PARTNER_OIDC_JWKS_URI) return null;
  return new TokenVerifier({ ...cfg, OIDC_ISSUER: cfg.PARTNER_OIDC_ISSUER, OIDC_AUDIENCE: cfg.PARTNER_OIDC_AUDIENCE, OIDC_JWKS_URI: cfg.PARTNER_OIDC_JWKS_URI,
    OIDC_TENANT_CLAIM: undefined });
}

@Controller('api/v1/partner-portal')
export class PartnerPortalController {
  constructor(@Optional() @Inject(PARTNER_VERIFIER) private readonly verifier: TokenVerifier | null, private readonly db: StaffDbService,
              @Optional() @Inject(APP_CONFIG) private readonly cfg: AppConfig | null = null) {}

  @Get('overview')
  @Credential('partner_portal')
  async overview(@Req() req: Request, @Headers('authorization') auth?: string) {
    if (!this.verifier || !this.db.enabled) throw Problems.notFound();
    const subject = await this.subject(auth);
    return envelope(req, await this.db.partnerPortal(async (c) => {
      const me = await this.engineer(c, subject);
      const overview = (await c.query('SELECT global.partner_portal_overview($1) AS o', [me.engineer_id])).rows[0].o;
      return { engineer: { id: me.engineer_id, display_name: me.display_name }, ...overview };
    }));
  }

  private async subject(auth?: string): Promise<string> {
    if (!this.verifier || !this.db.enabled) throw Problems.notFound();
    const token = bearer(auth);
    if (!token) throw Problems.tokenMissing();
    const verified = await this.verifier.verify(token).catch(() => { throw Problems.tokenInvalid(); });
    return createHash('sha256').update(verified.subject).digest('hex');
  }

  private async engineer(c: PoolClient, subject: string): Promise<{ engineer_id: string; display_name: string }> {
    const me = (await c.query('SELECT * FROM global.resolve_partner_engineer($1)', [subject])).rows[0];
    if (!me) throw new ApiProblem(403, 'partners.portal_access_required', 'No portal access', 'This sign-in is not a certified partner engineer with portal access.');
    return me;
  }

  /** The academy's partner track is off unless the deployment switches it on (ACADEMY_PARTNER_TRACK, D-45 open). */
  private academyOn() {
    if (!this.cfg?.ACADEMY_PARTNER_TRACK) throw Problems.notFound();
  }

  // ---------------------------------------------------------------- the academy's partner track (M22)
  @Get('academy')
  @Credential('partner_portal')
  async academy(@Req() req: Request, @Headers('authorization') auth?: string) {
    this.academyOn();
    const subject = await this.subject(auth);
    return envelope(req, await this.db.partnerPortal(async (c) => {
      const me = await this.engineer(c, subject);
      return (await c.query('SELECT global.partner_academy_overview($1) AS o', [me.engineer_id])).rows[0].o;
    }));
  }

  @Post('academy/courses/:versionId/lessons')
  @Credential('partner_portal')
  @HttpCode(200)
  async lesson(@Req() req: Request, @Param('versionId') id: string, @Body() body: unknown, @Headers('authorization') auth?: string) {
    this.academyOn();
    if (!isUuidLike(id)) throw Problems.validation([{ field: '/versionId', message: 'must be a UUID' }]);
    const b = parseBody(Lesson, body);
    const subject = await this.subject(auth);
    return envelope(req, await this.db.partnerPortalWrite(async (c) => {
      const me = await this.engineer(c, subject);
      const done = (await c.query('SELECT global.partner_academy_complete_lesson($1, $2, $3) AS l', [me.engineer_id, id, b.lesson_id])).rows[0].l as string[];
      return { completed_lessons: done };
    }));
  }

  @Post('academy/courses/:versionId/quiz')
  @Credential('partner_portal')
  @HttpCode(200)
  async quiz(@Req() req: Request, @Param('versionId') id: string, @Body() body: unknown, @Headers('authorization') auth?: string) {
    this.academyOn();
    if (!isUuidLike(id)) throw Problems.validation([{ field: '/versionId', message: 'must be a UUID' }]);
    const b = parseBody(Quiz, body);
    const subject = await this.subject(auth);
    return envelope(req, await this.db.partnerPortalWrite(async (c) => {
      const me = await this.engineer(c, subject);
      return (await c.query('SELECT global.partner_academy_submit_quiz($1, $2, $3::jsonb) AS r', [me.engineer_id, id, JSON.stringify(b.answers)])).rows[0].r;
    }));
  }

  @Get('academy/certificates/:certificateId/pdf')
  @Credential('partner_portal')
  async certificate(@Res() res: Response, @Param('certificateId') id: string, @Headers('authorization') auth?: string) {
    this.academyOn();
    const subject = await this.subject(auth);
    const x = await this.db.partnerPortal(async (c) => {
      const me = await this.engineer(c, subject);
      const o = (await c.query('SELECT global.partner_academy_overview($1) AS o', [me.engineer_id])).rows[0].o as { certificates: Record<string, any>[]; courses: Record<string, any>[] };
      const cert = o.certificates.find((k) => k.id === id);
      return cert ? { cert, language: o.courses.find((k) => k.version_id === cert.course_version_id)?.language ?? 'en' } : null;
    });
    if (!x) throw Problems.notFound();
    sendPdf(res, certificatePdf({ language: x.language, holder_name: x.cert.holder_name, course_title: x.cert.course_title, track: 'partner',
      issued_at: new Date(x.cert.issued_at).toISOString(), verification_code: x.cert.verification_code, score_pct: 0, revoked: x.cert.revoked_at !== null, organisation: null }),
      `${x.cert.verification_code}.pdf`);
  }
}

const isUuidLike = (v: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
