import { createRemoteJWKSet, errors, jwtVerify, type JWTPayload, type JWTVerifyGetKey } from 'jose';
import type { AppConfig } from '../config/config';
import { Problems } from '../http/problem';

/** Authentication methods (RFC 8176 amr values) that count as multi-factor. */
const MFA_AMR = new Set(['mfa', 'otp', 'hwk', 'swk', 'sc', 'fpt', 'face', 'iris', 'retina', 'vbm']);
const MAX_TOKEN_BYTES = 8 * 1024;

export interface VerifiedToken {
  subject: string;
  /** Tenant the identity provider issued the token for, if it says. */
  tenantId: string | null;
  mfa: boolean;
  /** The e-mail address, only when the identity provider says it verified it (email_verified: true). */
  verifiedEmail: string | null;
  /** The person's name, if the token carries one. */
  name: string | null;
  claims: JWTPayload;
}

export type VerifierConfig = Pick<AppConfig, 'OIDC_ISSUER' | 'OIDC_AUDIENCE' | 'OIDC_JWKS_URI' | 'OIDC_ALGORITHMS' | 'OIDC_CLOCK_TOLERANCE_SECONDS'>;

/** The staff verifier: the same rules, against THYRON's own identity provider. */
export function staffVerifierConfig(c: AppConfig): VerifierConfig {
  return { ...c, OIDC_ISSUER: c.PLATFORM_OIDC_ISSUER!, OIDC_AUDIENCE: c.PLATFORM_OIDC_AUDIENCE!, OIDC_JWKS_URI: c.PLATFORM_OIDC_JWKS_URI! };
}

export const TENANT_CLAIM = 'tenant_id';

/**
 * Verifies OIDC access tokens: signature against the issuer's JWKS (cached,
 * refreshed on unknown key id), issuer, audience, expiry, not-before and an
 * allowlist of asymmetric algorithms. `alg: none` and HMAC never pass.
 */
export class TokenVerifier {
  private readonly keys: JWTVerifyGetKey;

  constructor(private readonly cfg: VerifierConfig, keys?: JWTVerifyGetKey) {
    this.keys = keys ?? createRemoteJWKSet(new URL(cfg.OIDC_JWKS_URI), { cacheMaxAge: 10 * 60_000, cooldownDuration: 30_000, timeoutDuration: 5_000 });
  }

  async verify(token: string): Promise<VerifiedToken> {
    if (!token || Buffer.byteLength(token) > MAX_TOKEN_BYTES) throw Problems.tokenInvalid();
    let payload: JWTPayload;
    try {
      ({ payload } = await jwtVerify(token, this.keys, {
        issuer: this.cfg.OIDC_ISSUER,
        audience: this.cfg.OIDC_AUDIENCE,
        algorithms: [...this.cfg.OIDC_ALGORITHMS],
        clockTolerance: this.cfg.OIDC_CLOCK_TOLERANCE_SECONDS,
        requiredClaims: ['sub', 'exp', 'iat'],
      }));
    } catch (e) {
      if (e instanceof errors.JWTExpired) throw Problems.tokenExpired();
      throw Problems.tokenInvalid();
    }
    if (typeof payload.sub !== 'string' || payload.sub.length === 0 || payload.sub.length > 255) throw Problems.tokenInvalid();
    const amr = Array.isArray(payload.amr) ? (payload.amr as unknown[]) : [];
    const tenant = payload[TENANT_CLAIM];
    return {
      subject: payload.sub,
      tenantId: typeof tenant === 'string' ? tenant : null,
      mfa: amr.some((m) => typeof m === 'string' && MFA_AMR.has(m)),
      verifiedEmail: payload.email_verified === true && typeof payload.email === 'string' && payload.email.length <= 320 ? payload.email.toLowerCase() : null,
      name: typeof payload.name === 'string' ? payload.name.slice(0, 200) : null,
      claims: payload,
    };
  }
}

/** Which issuer a token claims, read without trusting it, only to pick the verifier. */
export function claimedIssuer(token: string): string | null {
  try {
    const payload = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')) as { iss?: unknown };
    return typeof payload.iss === 'string' ? payload.iss : null;
  } catch {
    return null;
  }
}

export function bearerToken(header: string | undefined): string | null {
  if (!header) return null;
  const m = /^Bearer[ ]+([A-Za-z0-9\-._~+/]+=*)$/i.exec(header.trim());
  return m ? m[1]! : null;
}
