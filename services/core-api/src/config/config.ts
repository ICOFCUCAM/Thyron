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
}).superRefine((c, ctx) => {
  if (c.NODE_ENV === 'production') {
    for (const k of ['OIDC_ISSUER', 'OIDC_JWKS_URI'] as const) {
      if (!c[k].startsWith('https://')) ctx.addIssue({ code: 'custom', path: [k], message: 'must use https in production' });
    }
    if (!c.REQUIRE_MFA) ctx.addIssue({ code: 'custom', path: ['REQUIRE_MFA'], message: 'cannot be disabled in production' });
  }
});

export type AppConfig = z.infer<typeof schema>;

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
