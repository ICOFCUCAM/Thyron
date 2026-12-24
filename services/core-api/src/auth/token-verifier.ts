import { createRemoteJWKSet, errors, jwtVerify, type JWTPayload, type JWTVerifyGetKey } from 'jose';
import { DEFAULT_MFA_AMR, type AppConfig } from '../config/config';
import { Problems } from '../http/problem';

const MAX_TOKEN_BYTES = 8 * 1024;

export interface VerifiedToken {
  subject: string;
  /** Tenant the identity provider issued the token for, if it says. */
  tenantId: string | null;
  /** The sign-in used a factor this deployment counts as multi-factor (an accepted amr or acr value). */
  mfa: boolean;
  /** RFC 8176 methods the token lists (strings only). */
  amr: string[];
  /** The token's level of assurance, if it names one. */
  acr: string | null;
  /** When the person signed in (seconds since the epoch), if the token says. */
  authTime: number | null;
  /** The e-mail address, only when the identity provider says it verified it (email_verified: true). */
  verifiedEmail: string | null;
  /** The person's name, if the token carries one. */
  name: string | null;
  /** The identity provider's session id (OIDC `sid`), if the token names one (M22: sign-in history and revocation). */
  sessionId?: string | null;
  claims: JWTPayload;
}

/**
 * What one verifier checks. The four required settings come from the
 * configuration; the others have the configuration's defaults when absent
 * (tests and tools may give only what they need).
 */
export interface VerifierConfig {
  OIDC_ISSUER: string;
  OIDC_AUDIENCE: string;
  OIDC_JWKS_URI: string;
  OIDC_ALGORITHMS: readonly AppConfig['OIDC_ALGORITHMS'][number][];
  OIDC_CLOCK_TOLERANCE_SECONDS: number;
  OIDC_MFA_AMR_VALUES?: readonly string[];
  OIDC_MFA_ACR_VALUES?: readonly string[];
  OIDC_MAX_AUTH_AGE_SECONDS?: number;
  OIDC_MAX_TOKEN_AGE_SECONDS?: number;
  OIDC_TENANT_CLAIM?: string;
  OIDC_JWKS_CACHE_SECONDS?: number;
  OIDC_JWKS_COOLDOWN_SECONDS?: number;
  OIDC_JWKS_TIMEOUT_MS?: number;
}

/**
 * The staff verifier: the same rules, against THYRON's own identity provider,
 * with the staff sign-in strength where it is set (PLATFORM_OIDC_MFA_*).
 * The tenant claim is never read for staff (a staff token has no tenant context).
 */
export function staffVerifierConfig(c: AppConfig): VerifierConfig {
  return {
    ...c, OIDC_ISSUER: c.PLATFORM_OIDC_ISSUER!, OIDC_AUDIENCE: c.PLATFORM_OIDC_AUDIENCE!, OIDC_JWKS_URI: c.PLATFORM_OIDC_JWKS_URI!,
    OIDC_MFA_AMR_VALUES: c.PLATFORM_OIDC_MFA_AMR_VALUES ?? c.OIDC_MFA_AMR_VALUES,
    OIDC_MFA_ACR_VALUES: c.PLATFORM_OIDC_MFA_ACR_VALUES ?? c.OIDC_MFA_ACR_VALUES,
    OIDC_MAX_AUTH_AGE_SECONDS: c.PLATFORM_OIDC_MAX_AUTH_AGE_SECONDS ?? c.OIDC_MAX_AUTH_AGE_SECONDS,
  };
}

/** The default tenant claim; a deployment may name another (OIDC_TENANT_CLAIM). */
export const TENANT_CLAIM = 'tenant_id';

export interface VerifierOptions {
  /** The keys to verify against, instead of fetching the JWKS (tests). */
  keys?: JWTVerifyGetKey;
  /** The current time in milliseconds (tests and the conformance checker; defaults to the clock). */
  now?: () => number;
}

/**
 * Verifies OIDC access tokens: signature against the issuer's JWKS (cached,
 * fetched again on an unknown key id so a rotated key is picked up), issuer,
 * audience, expiry, not-before and an allowlist of asymmetric algorithms.
 * `alg: none` and HMAC never pass. Whether the sign-in was strong enough is
 * decided separately (assertSignInStrength), by the caller's rule.
 */
export class TokenVerifier {
  private readonly keys: JWTVerifyGetKey;
  private readonly now: () => number;
  private readonly mfaAmr: ReadonlySet<string>;
  private readonly mfaAcr: ReadonlySet<string>;
  private readonly tenantClaim: string;

  constructor(private readonly cfg: VerifierConfig, keysOrOptions?: JWTVerifyGetKey | VerifierOptions) {
    const o: VerifierOptions = typeof keysOrOptions === 'function' ? { keys: keysOrOptions } : (keysOrOptions ?? {});
    this.now = o.now ?? Date.now;
    this.keys = o.keys ?? createRemoteJWKSet(new URL(cfg.OIDC_JWKS_URI), {
      cacheMaxAge: (cfg.OIDC_JWKS_CACHE_SECONDS ?? 600) * 1000,
      cooldownDuration: (cfg.OIDC_JWKS_COOLDOWN_SECONDS ?? 30) * 1000,
      timeoutDuration: cfg.OIDC_JWKS_TIMEOUT_MS ?? 5000,
    });
    this.mfaAmr = new Set(cfg.OIDC_MFA_AMR_VALUES ?? DEFAULT_MFA_AMR);
    this.mfaAcr = new Set(cfg.OIDC_MFA_ACR_VALUES ?? []);
    this.tenantClaim = cfg.OIDC_TENANT_CLAIM ?? TENANT_CLAIM;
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
        currentDate: new Date(this.now()),
        ...(this.cfg.OIDC_MAX_TOKEN_AGE_SECONDS !== undefined ? { maxTokenAge: this.cfg.OIDC_MAX_TOKEN_AGE_SECONDS } : {}),
      }));
    } catch (e) {
      if (e instanceof errors.JWTExpired) throw Problems.tokenExpired();
      throw Problems.tokenInvalid();
    }
    if (typeof payload.sub !== 'string' || payload.sub.length === 0 || payload.sub.length > 255) throw Problems.tokenInvalid();
    const amr = Array.isArray(payload.amr) ? (payload.amr as unknown[]).filter((m): m is string => typeof m === 'string') : [];
    const acr = typeof payload.acr === 'string' ? payload.acr : null;
    const authTime = typeof payload.auth_time === 'number' && Number.isFinite(payload.auth_time) ? payload.auth_time : null;
    const tenant = payload[this.tenantClaim];
    return {
      subject: payload.sub,
      tenantId: typeof tenant === 'string' ? tenant : null,
      mfa: amr.some((m) => this.mfaAmr.has(m)) || (acr !== null && this.mfaAcr.has(acr)),
      amr,
      acr,
      authTime,
      verifiedEmail: payload.email_verified === true && typeof payload.email === 'string' && payload.email.length <= 320 ? payload.email.toLowerCase() : null,
      name: typeof payload.name === 'string' ? payload.name.slice(0, 200) : null,
      sessionId: typeof payload.sid === 'string' && /^[A-Za-z0-9._:-]{1,200}$/.test(payload.sid) ? payload.sid : null,
      claims: payload,
    };
  }

  /**
   * Refuses (auth.mfa_required, RFC 9470) a sign-in without an accepted
   * second factor, and, when the deployment sets a maximum sign-in age, one
   * without `auth_time` or older than that (the challenge then says max_age).
   */
  assertSignInStrength(v: VerifiedToken): void {
    if (!v.mfa) throw Problems.mfaRequired();
    const maxAge = this.cfg.OIDC_MAX_AUTH_AGE_SECONDS;
    if (maxAge === undefined) return;
    const nowSeconds = Math.floor(this.now() / 1000);
    const tolerance = this.cfg.OIDC_CLOCK_TOLERANCE_SECONDS;
    if (v.authTime === null || v.authTime > nowSeconds + tolerance || nowSeconds - v.authTime > maxAge + tolerance) {
      throw Problems.mfaRequired(maxAge);
    }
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
