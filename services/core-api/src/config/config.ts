import { z } from 'zod';

const bool = z.enum(['true', 'false']).transform((v) => v === 'true');

/** Asymmetric algorithms only: `none` and shared-secret HMAC are never accepted. */
export const ALLOWED_ALGS = ['RS256', 'RS384', 'RS512', 'PS256', 'PS384', 'PS512', 'ES256', 'ES384', 'EdDSA'] as const;

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(8080),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  DATABASE_URL: z.string().url().refine((u) => /^postgres(ql)?:\/\//.test(u), 'must be a postgres:// URL'),
  DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(200).default(10),
  OIDC_ISSUER: z.string().url(),
  OIDC_AUDIENCE: z.string().min(1),
  OIDC_JWKS_URI: z.string().url(),
  OIDC_ALGORITHMS: z.string()
    .transform((s) => s.split(',').map((x) => x.trim()).filter(Boolean))
    .pipe(z.array(z.enum(ALLOWED_ALGS)).min(1)).default(['RS256', 'ES256']),
  OIDC_CLOCK_TOLERANCE_SECONDS: z.coerce.number().int().min(0).max(120).default(5),
  REQUIRE_MFA: bool.default(true),
  // Global control plane (M2, ADR-0025). THYRON staff sign in through THYRON's
  // own identity provider and use their own database login, a member of
  // thyron_platform_admin only. All four are set together or not at all; run
  // the instance that has them on an internal network.
  PLATFORM_OIDC_ISSUER: z.string().url().optional(),
  PLATFORM_OIDC_AUDIENCE: z.string().min(1).optional(),
  PLATFORM_OIDC_JWKS_URI: z.string().url().optional(),
  PLATFORM_DATABASE_URL: z.string().url().refine((u) => /^postgres(ql)?:\/\//.test(u), 'must be a postgres:// URL').optional(),
}).superRefine((c, ctx) => {
  const platform = ['PLATFORM_OIDC_ISSUER', 'PLATFORM_OIDC_AUDIENCE', 'PLATFORM_OIDC_JWKS_URI', 'PLATFORM_DATABASE_URL'] as const;
  const set = platform.filter((k) => c[k] !== undefined);
  if (set.length > 0 && set.length < platform.length) {
    for (const k of platform.filter((p) => c[p] === undefined)) ctx.addIssue({ code: 'custom', path: [k], message: 'the global control plane needs all four PLATFORM_* settings' });
  }
  if (c.PLATFORM_OIDC_ISSUER !== undefined && c.PLATFORM_OIDC_ISSUER === c.OIDC_ISSUER) {
    ctx.addIssue({ code: 'custom', path: ['PLATFORM_OIDC_ISSUER'], message: 'staff must sign in through a different identity provider from customers' });
  }
  if (c.NODE_ENV === 'production') {
    for (const k of ['PLATFORM_OIDC_ISSUER', 'PLATFORM_OIDC_JWKS_URI'] as const) {
      const v = c[k];
      if (v !== undefined && !v.startsWith('https://')) ctx.addIssue({ code: 'custom', path: [k], message: 'must use https in production' });
    }
    for (const k of ['OIDC_ISSUER', 'OIDC_JWKS_URI'] as const) {
      if (!c[k].startsWith('https://')) ctx.addIssue({ code: 'custom', path: [k], message: 'must use https in production' });
    }
    if (!c.REQUIRE_MFA) ctx.addIssue({ code: 'custom', path: ['REQUIRE_MFA'], message: 'cannot be disabled in production' });
  }
});

export type AppConfig = z.infer<typeof schema>;

export function platformEnabled(c: AppConfig): boolean {
  return c.PLATFORM_OIDC_ISSUER !== undefined;
}

/** Validates the environment at start-up. Error text names fields, never values. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const r = schema.safeParse(env);
  if (!r.success) {
    const fields = r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`invalid configuration: ${fields}`);
  }
  return r.data;
}

export const APP_CONFIG = Symbol('APP_CONFIG');
