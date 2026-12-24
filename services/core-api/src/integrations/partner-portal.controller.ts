import { Controller, Get, Headers, Inject, Optional, Req } from '@nestjs/common';
import type { Request } from 'express';
import { createHash } from 'node:crypto';
import { Credential } from '../auth/decorators';
import { TokenVerifier } from '../auth/token-verifier';
import type { AppConfig } from '../config/config';
import { StaffDbService } from '../db/staff-db.service';
import { envelope } from '../http/envelope';
import { ApiProblem, Problems } from '../http/problem';
import { bearer } from './secrets';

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
  constructor(@Optional() @Inject(PARTNER_VERIFIER) private readonly verifier: TokenVerifier | null, private readonly db: StaffDbService) {}

  @Get('overview')
  @Credential('partner_portal')
  async overview(@Req() req: Request, @Headers('authorization') auth?: string) {
    if (!this.verifier || !this.db.enabled) throw Problems.notFound();
    const token = bearer(auth);
    if (!token) throw Problems.tokenMissing();
    const verified = await this.verifier.verify(token).catch(() => { throw Problems.tokenInvalid(); });
    const subject = createHash('sha256').update(verified.subject).digest('hex');
    return envelope(req, await this.db.partnerPortal(async (c) => {
      const me = (await c.query('SELECT * FROM global.resolve_partner_engineer($1)', [subject])).rows[0];
      if (!me) throw new ApiProblem(403, 'partners.portal_access_required', 'No portal access', 'This sign-in is not a certified partner engineer with portal access.');
      const overview = (await c.query('SELECT global.partner_portal_overview($1) AS o', [me.engineer_id])).rows[0].o;
      return { engineer: { id: me.engineer_id, display_name: me.display_name }, ...overview };
    }));
  }
}
