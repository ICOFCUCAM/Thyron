import { z } from 'zod';
import { parseOrigin } from '../http/browser';

const bool = z.enum(['true', 'false']).transform((v) => v === 'true');

/**
 * RFC 8176 authentication methods that count as a second factor by default.
 * A deployment narrows or widens the list for its identity provider
 * (OIDC_MFA_AMR_VALUES); knowledge-only methods can never be listed.
 */
export const DEFAULT_MFA_AMR = ['mfa', 'otp', 'hwk', 'swk', 'sc', 'fpt', 'face', 'iris', 'retina', 'vbm'] as const;
/**
 * Methods that prove only something the person knows, or are not an
 * authentication factor at all (presence, risk score, location): never a
 * second factor on their own.
 */
export const SINGLE_FACTOR_AMR = ['pwd', 'pin', 'kba', 'user', 'wia', 'rba', 'geo'] as const;

const commaList = (item: z.ZodString, max: number) => z.string()
  .transform((s) => s.split(',').map((x) => x.trim()).filter(Boolean))
  .pipe(z.array(item).max(max));
const amrList = commaList(z.string().regex(/^[A-Za-z0-9._:-]{1,64}$/, 'must be amr values (RFC 8176), comma-separated')
  .refine((v) => !(SINGLE_FACTOR_AMR as readonly string[]).includes(v), 'lists a single-factor method (pwd, pin, kba and the like), which can never count as multi-factor'), 30);
// acr values are strings or URIs (for example a level of assurance); commas separate them, so none may hold one.
const acrList = commaList(z.string().regex(/^[\x21-\x2B\x2D-\x7E]{1,255}$/, 'must be acr values without spaces or commas'), 30);
// A claim name: a plain name or a namespaced URI (some identity providers require namespaced custom claims).
const claimName = z.string().regex(/^[A-Za-z0-9_.:/-]{1,200}$/, 'must be a claim name (letters, digits and _ . : / -)');

/** The AI providers a deployment can configure (M6, M14, M19); none is a default. */
export const AI_PROVIDER_NAMES = ['anthropic', 'openai', 'hetzner', 'self_hosted'] as const;
export type AiProviderName = typeof AI_PROVIDER_NAMES[number];
const modelName = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,199}$/, 'must be a model name without spaces (letters, digits and . _ : / @ + -)');
const regionLabel = z.string().regex(/^[a-z0-9][a-z0-9-]{1,40}$/);
/** Each fallback provider's own model and region variables. */
export const AI_FALLBACK_VARS = {
  anthropic: ['AI_ANTHROPIC_MODEL', 'AI_ANTHROPIC_REGION'],
  openai: ['AI_OPENAI_MODEL', 'AI_OPENAI_REGION'],
  hetzner: ['AI_HETZNER_MODEL', 'AI_HETZNER_REGION'],
  self_hosted: ['AI_SELF_HOSTED_MODEL', 'AI_SELF_HOSTED_REGION'],
} as const satisfies Record<AiProviderName, readonly [string, string]>;
/** Each provider's further models the staff console may choose (M21). */
export const AI_ALTERNATIVE_MODEL_VARS = {
  anthropic: 'AI_ANTHROPIC_ALTERNATIVE_MODELS', openai: 'AI_OPENAI_ALTERNATIVE_MODELS', hetzner: 'AI_HETZNER_ALTERNATIVE_MODELS', self_hosted: 'AI_SELF_HOSTED_ALTERNATIVE_MODELS',
} as const satisfies Record<AiProviderName, string>;
/** Each provider's key variable (self_hosted's only when AI_SELF_HOSTED_AUTH is bearer). Presence is checked; values never enter the configuration. */
export const AI_KEY_VARS = { anthropic: 'ANTHROPIC_API_KEY', openai: 'OPENAI_API_KEY', hetzner: 'HETZNER_INFERENCE_API_KEY', self_hosted: 'AI_SELF_HOSTED_TOKEN' } as const;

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
  /**
   * Production identity providers (M16; docs/identity/requirements.md). How a
   * token shows multi-factor sign-in: an `amr` value in OIDC_MFA_AMR_VALUES,
   * or an `acr` value in OIDC_MFA_ACR_VALUES (identity providers that report
   * a level of assurance instead). OIDC_MAX_AUTH_AGE_SECONDS, when set, also
   * refuses a token whose sign-in (`auth_time`) is older (RFC 9470 max_age);
   * OIDC_MAX_TOKEN_AGE_SECONDS refuses tokens issued longer ago (or in the
   * future), whatever their expiry says. The tenant is read from
   * OIDC_TENANT_CLAIM. Keys: the JWKS is cached for OIDC_JWKS_CACHE_SECONDS
   * and fetched again at once for an unknown key id, at most once per
   * OIDC_JWKS_COOLDOWN_SECONDS (key rotation).
   */
  OIDC_MFA_AMR_VALUES: amrList.default([...DEFAULT_MFA_AMR]),
  OIDC_MFA_ACR_VALUES: acrList.default([]),
  OIDC_MAX_AUTH_AGE_SECONDS: z.coerce.number().int().min(60).max(604800).optional(),
  OIDC_MAX_TOKEN_AGE_SECONDS: z.coerce.number().int().min(60).max(86400).optional(),
  OIDC_TENANT_CLAIM: claimName.default('tenant_id'),
  OIDC_JWKS_CACHE_SECONDS: z.coerce.number().int().min(30).max(86400).default(600),
  OIDC_JWKS_COOLDOWN_SECONDS: z.coerce.number().int().min(0).max(600).default(30),
  OIDC_JWKS_TIMEOUT_MS: z.coerce.number().int().min(500).max(30000).default(5000),
  // Global control plane (M2, ADR-0025). THYRON staff sign in through THYRON's
  // own identity provider and use their own database login, a member of
  // thyron_platform_admin only. All four are set together or not at all; run
  // the instance that has them on an internal network.
  PLATFORM_OIDC_ISSUER: z.string().url().optional(),
  PLATFORM_OIDC_AUDIENCE: z.string().min(1).optional(),
  PLATFORM_OIDC_JWKS_URI: z.string().url().optional(),
  PLATFORM_DATABASE_URL: z.string().url().refine((u) => /^postgres(ql)?:\/\//.test(u), 'must be a postgres:// URL').optional(),
  // Staff sign-in strength (M16). Unset: the customer values above. Staff should accept phishing-resistant factors only (hwk, swk, sc, or such acr values).
  PLATFORM_OIDC_MFA_AMR_VALUES: amrList.optional(),
  PLATFORM_OIDC_MFA_ACR_VALUES: acrList.optional(),
  PLATFORM_OIDC_MAX_AUTH_AGE_SECONDS: z.coerce.number().int().min(60).max(604800).optional(),
  // Partner portal (M21). Certified partners' engineers sign in through the
  // partner identity provider (never the customers' or THYRON staff's); the
  // portal reads through PLATFORM_DATABASE_URL's login as thyron_partner_portal.
  // All three together, or the portal answers 404.
  /** M22 (D-45 open): the academy's partner track in the partner portal. Off unless set; course content is an owner decision. */
  ACADEMY_PARTNER_TRACK: bool.default(false),
  PARTNER_OIDC_ISSUER: z.string().url().optional(),
  PARTNER_OIDC_AUDIENCE: z.string().min(1).optional(),
  PARTNER_OIDC_JWKS_URI: z.string().url().optional(),
  // Account control plane (M5, ADR-0028). Platform tokens live in the
  // credential vault only; 'memory' is for tests and development.
  CREDENTIAL_VAULT: z.enum(['memory', 'kv']).default('memory'),
  VAULT_ADDR: z.string().url().optional(),
  VAULT_TOKEN: z.string().min(1).optional(),
  VAULT_KV_MOUNT: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,62}$/).default('thyron'),
  /**
   * Customer-managed keys (M22, migration 0060; specification 08 §8.2). The
   * key service holding customers' key-encryption keys: 'vault_transit'
   * (HashiCorp Vault's Transit engine at KEY_SERVICE_ADDR, mount
   * KEY_SERVICE_TRANSIT_MOUNT, with its own token) or 'simulator'
   * (development and tests only). No default: unset, no customer can enable
   * its own key, whatever its country's switch says. Which key services each
   * country accepts is an owner decision (D-45).
   */
  KEY_SERVICE: z.enum(['vault_transit', 'simulator']).optional(),
  KEY_SERVICE_ADDR: z.string().url().optional(),
  KEY_SERVICE_TOKEN: z.string().min(1).optional(),
  KEY_SERVICE_TRANSIT_MOUNT: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,62}$/).optional(),
  /**
   * The simulator only (development, tests and the hosted test site; refused
   * in production): customer keys that exist from the start (comma-separated
   * names), for which the simulator also keeps the customer's backup, and a
   * file in which it keeps its keys across restarts.
   */
  KEY_SERVICE_SIMULATOR_KEYS: commaList(z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{2,127}$/, 'must be key names, comma-separated'), 20).optional(),
  KEY_SERVICE_SIMULATOR_STATE_FILE: z.string().regex(/^\/[^\0]{1,4000}$/, 'must be an absolute path').optional(),
  // How long an unwrapped data key stays in memory: a revocation made in the customer's key service takes effect within this time.
  KEY_CACHE_TTL_SECONDS: z.coerce.number().int().min(10).max(3600).default(300),
  // How often the key service's reachability is checked (THY-MON-62); 0 disables the check.
  KEY_SERVICE_HEALTH_INTERVAL_MS: z.coerce.number().int().min(0).max(3600000).default(60000),
  /**
   * Control evidence (M22, migration 0061): the login of the scheduled
   * collectors on the control plane (a member of thyron_platform_admin), how
   * often they run, and the folder of CI and operations artefacts they read
   * (the release-evidence layout: <release>/suites/*.json, <release>/security/,
   * operations/backup-report.json). No default folder: unset, artefact
   * evidence is recorded as missing, never invented.
   */
  CONTROL_EVIDENCE_DATABASE_URL: z.string().url().refine((u) => /^postgres(ql)?:\/\//.test(u), 'must be a postgres:// URL').optional(),
  CONTROL_EVIDENCE_INTERVAL_MS: z.coerce.number().int().min(60000).max(604800000).default(21600000),
  CONTROL_EVIDENCE_ARTEFACTS_DIR: z.string().min(1).optional(),
  // Exact addresses a platform may send the consent result back to (the web application's callback pages).
  OAUTH_REDIRECT_URIS: z.string().default('')
    .transform((s) => s.split(',').map((x) => x.trim()).filter(Boolean))
    .pipe(z.array(z.string().url().refine((u) => u.startsWith('https://'), 'must use https')).max(20)),
  // Web applications (M13): exact browser origins allowed to call the API (CORS), comma-separated.
  // Empty means no browser origin is allowed. Bare origins only (https://portal.example), no path.
  WEB_ALLOWED_ORIGINS: z.string().default('')
    .transform((s) => s.split(',').map((x) => x.trim()).filter(Boolean))
    .pipe(z.array(z.string().refine((o) => parseOrigin(o) !== null, 'must be a bare origin such as https://portal.example (scheme, host, optional port)')).max(50)),
  // AI orchestration (M6, ADR-0029). 'none' turns the AI worker off; tasks then wait in the queue.
  // The provider's API key is read from its own variable (ANTHROPIC_API_KEY) by the provider's SDK,
  // server-side only, and is never part of this configuration.
  // 'self_hosted' (M14) is an inference server the customer runs in its own country or premises (src/ai/self-hosted.ts).
  // 'openai' and 'hetzner' (M19) are OpenAI's API and the Hetzner Inference API (src/ai/openai-compatible.ts).
  // AI_PROVIDER is the deployment's primary provider; nothing is chosen by default.
  AI_PROVIDER: z.enum(['none', ...AI_PROVIDER_NAMES]).default('none'),
  // M19: the primary's fallbacks, in order (comma-separated, at most three). The gateway asks the next one
  // only on an outage (no connection, timeout, 5xx, 429 or overload), never on a refusal or invalid output,
  // and never one whose region the customer's country and registration do not allow (src/ai/gateway.ts).
  // Each fallback's model and region are AI_<PROVIDER>_MODEL and AI_<PROVIDER>_REGION (below); the primary's
  // are AI_MODEL and AI_PROVIDER_REGION. Keys: ANTHROPIC_API_KEY, OPENAI_API_KEY, HETZNER_INFERENCE_API_KEY,
  // AI_SELF_HOSTED_TOKEN, read from the process environment (secret store) and never part of this configuration.
  AI_FALLBACK_PROVIDERS: commaList(z.string(), 3).pipe(z.array(z.enum(AI_PROVIDER_NAMES))).default([]),
  AI_ANTHROPIC_MODEL: modelName.optional(),
  AI_ANTHROPIC_REGION: regionLabel.optional(),
  AI_OPENAI_MODEL: modelName.optional(),
  AI_OPENAI_REGION: regionLabel.optional(),
  AI_HETZNER_MODEL: modelName.optional(),
  AI_HETZNER_REGION: regionLabel.optional(),
  AI_SELF_HOSTED_MODEL: modelName.optional(),
  AI_SELF_HOSTED_REGION: regionLabel.optional(),
  // The hosted chat-completions providers' endpoints (https), e.g. an OpenAI project's regional endpoint.
  // No address is compiled in: the deployment states where its requests go.
  AI_OPENAI_ENDPOINT: z.string().url().optional(),
  AI_HETZNER_ENDPOINT: z.string().url().optional(),
  // Limits for OpenAI and Hetzner calls (each attempt; the chain then moves on after an outage).
  AI_HOSTED_TIMEOUT_MS: z.coerce.number().int().min(1000).max(900000).default(120000),
  AI_HOSTED_MAX_TOKENS: z.coerce.number().int().min(256).max(200000).default(16000),
  AI_HOSTED_MAX_RETRIES: z.coerce.number().int().min(0).max(5).default(2),
  // Hetzner's structured-output support is unverified (spec 03 §6.2); json_object or none if it refuses a schema.
  AI_HETZNER_STRUCTURED_OUTPUT: z.enum(['json_schema', 'json_object', 'none']).default('json_schema'),
  // An opaque name chosen at deployment and passed to the provider as given; no model is named in code.
  // The Anthropic provider keeps its stricter form (checked below); a self-hosted server's names may hold / : @ +.
  AI_MODEL: modelName.optional(),
  // Where the provider processes requests, in the national environments' region vocabulary (ai_processing_regions).
  AI_PROVIDER_REGION: regionLabel.optional(),
  // The AI processing locations of this deployment's registration (commercial.deployment_registrations), comma-separated.
  // When given, start-up refuses an AI_PROVIDER_REGION outside them; required for self_hosted. The database checks
  // each task again against the country's regions and the customer's live registrations.
  AI_REGISTERED_LOCATIONS: z.string().default('')
    .transform((s) => s.split(',').map((x) => x.trim()).filter(Boolean))
    .pipe(z.array(z.string().regex(/^[a-z0-9][a-z0-9-]{1,40}$/, 'must be location labels such as the registration lists')).max(50)),
  // Self-hosted inference server (AI_PROVIDER=self_hosted). Its bearer token, if it needs one, is read from
  // AI_SELF_HOSTED_TOKEN (from the secret store, workers only) and is never part of this configuration.
  AI_SELF_HOSTED_ENDPOINT: z.string().url().optional(),
  AI_SELF_HOSTED_CA_FILE: z.string().min(1).optional(),
  AI_SELF_HOSTED_TIMEOUT_MS: z.coerce.number().int().min(1000).max(900000).default(120000),
  AI_SELF_HOSTED_MAX_TOKENS: z.coerce.number().int().min(256).max(200000).default(8000),
  AI_SELF_HOSTED_MAX_RETRIES: z.coerce.number().int().min(0).max(5).default(2),
  AI_SELF_HOSTED_STRUCTURED_OUTPUT: z.enum(['json_schema', 'json_object', 'none']).default('json_schema'),
  AI_SELF_HOSTED_AUTH: z.enum(['none', 'bearer']).default('none'),
  // M21 (spec 03 §6.3): further models each configured provider may serve, at its own endpoint and region,
  // that the staff console may choose instead of the provider's AI_MODEL / AI_<PROVIDER>_MODEL. The deployment's
  // settings are the upper bound: the console narrows them, never widens them. Comma-separated; none by default.
  AI_ANTHROPIC_ALTERNATIVE_MODELS: commaList(modelName, 10).default([]),
  AI_OPENAI_ALTERNATIVE_MODELS: commaList(modelName, 10).default([]),
  AI_HETZNER_ALTERNATIVE_MODELS: commaList(modelName, 10).default([]),
  AI_SELF_HOSTED_ALTERNATIVE_MODELS: commaList(modelName, 10).default([]),
  // M21 (spec 03 §6.6): the configured providers that stream their answers here (server-sent events to the
  // content studio). None by default; a provider not listed answers whole, and the studio shows the answer when done.
  AI_STREAMING_PROVIDERS: commaList(z.string(), 4).pipe(z.array(z.enum(AI_PROVIDER_NAMES))).default([]),
  // M21 (spec 03 §6.10): media work a configured provider may do, as provider:capability pairs
  // (speech_to_text, image_text), comma-separated. OFF by default (an open owner decision): with none,
  // speech and image text extraction are refused. A country must also make the ai_media_text module
  // available and the customer hold it (migration 0053).
  AI_MEDIA_CAPABILITIES: commaList(z.string().regex(/^[a-z_]+:(speech_to_text|image_text)$/, 'must be provider:capability pairs (speech_to_text, image_text)'), 8).default([]),
  AI_INFERENCE_GEO: z.string().regex(/^[a-z]{2,10}$/).optional(),
  AI_EFFORT: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).default('medium'),
  AI_FALLBACKS: bool.default(true),
  AI_DISCLOSURE_LABEL: z.string().trim().min(5).max(200).default('Prepared with AI assistance and reviewed by people'),
  AI_RUNNER_INTERVAL_MS: z.coerce.number().int().min(500).max(600000).default(5000),
  // Start the worker as soon as a task is asked for, rather than at its next interval.
  AI_RUN_ON_REQUEST: bool.default(true),
  /** Publishing worker (M8): how often it looks for due jobs, and whether a new job wakes it at once. */
  PUBLISHING_INTERVAL_MS: z.coerce.number().int().min(500).max(600000).default(5000),
  PUBLISHING_RUN_ON_REQUEST: bool.default(true),
  /** Monitoring worker (M9): how often it looks for requested reports, whether a request wakes it, and how often the retention and expiry round runs. */
  MONITORING_INTERVAL_MS: z.coerce.number().int().min(500).max(600000).default(5000),
  MONITORING_RUN_ON_REQUEST: bool.default(true),
  MONITORING_MAINTENANCE_INTERVAL_MS: z.coerce.number().int().min(60000).max(86400000).default(3600000),
  /**
   * Enrichment worker (M21): how often it takes observations from its queue and how many, whether entities go through the AI
   * provider chain where one is configured and permitted (otherwise, and always for personal data, by rules), and how often
   * sources are re-scored and the escalation policies run.
   */
  ENRICHMENT_INTERVAL_MS: z.coerce.number().int().min(500).max(600000).default(5000),
  ENRICHMENT_BATCH: z.coerce.number().int().min(1).max(200).default(25),
  ENRICHMENT_AI_EXTRACTION: bool.default(true),
  CREDIBILITY_INTERVAL_MS: z.coerce.number().int().min(60000).max(86400000).default(3600000),
  ESCALATION_INTERVAL_MS: z.coerce.number().int().min(10000).max(3600000).default(60000),
  /** Live updates (M21): how often an open stream polls when nothing wakes it, its heartbeat, and how long one stream lasts before the client reconnects. */
  LIVE_POLL_MS: z.coerce.number().int().min(250).max(60000).default(5000),
  LIVE_HEARTBEAT_MS: z.coerce.number().int().min(1000).max(60000).default(15000),
  LIVE_MAX_SECONDS: z.coerce.number().int().min(5).max(3600).default(600),
  /** Tenant data exports (M10): how often the export worker looks for requests, whether a request starts it at once, and rows read per page. */
  DATA_EXPORT_INTERVAL_MS: z.coerce.number().int().min(1000).max(3600000).default(60000),
  DATA_EXPORT_RUN_ON_REQUEST: bool.default(true),
  DATA_EXPORT_PAGE_SIZE: z.coerce.number().int().min(10).max(5000).default(1000),
  /**
   * Public-information collectors (M17, migration 0034). Off unless the
   * deployment turns them on; then the workers fetch only hosts on
   * COLLECTOR_EGRESS_ALLOWED_HOSTS (exact names, or `*.example.org`), and
   * only for registry entries approved for the tenant's national environment.
   */
  COLLECTORS_ENABLED: bool.default(false),
  COLLECTOR_INTERVAL_MS: z.coerce.number().int().min(1000).max(3600000).default(60000),
  COLLECTOR_BATCH: z.coerce.number().int().min(1).max(100).default(10),
  COLLECTOR_EGRESS_ALLOWED_HOSTS: commaList(z.string().regex(/^(\*\.)?[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/,
    'must be host names or *.domain patterns, comma-separated, lower case'), 500).optional(),
  /** The product token robots.txt groups name (`thyron-collector`), a version and, where the deployment publishes one, a contact page. */
  COLLECTOR_USER_AGENT: z.string().regex(/^thyron-collector\/[0-9][\x20-\x7E]{0,190}$/, 'must start with thyron-collector/<version>').default('thyron-collector/1.0'),
  COLLECTOR_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120000).default(15000),
  COLLECTOR_MAX_BYTES: z.coerce.number().int().min(1024).max(52428800).default(5242880),
  COLLECTOR_MAX_REDIRECTS: z.coerce.number().int().min(0).max(10).default(3),
  /** Development and tests only: plain http, and loopback or private addresses on any port. Refused in production. */
  COLLECTOR_ALLOW_HTTP: bool.default(false),
  COLLECTOR_ALLOW_PRIVATE_ADDRESSES: bool.default(false),
  /** Development and tests only: the platform code (global.platforms) the simulated public-data API answers for. Refused in production. */
  COLLECTOR_SIMULATED_PLATFORM: z.string().regex(/^[a-z][a-z0-9_]{1,40}$/).optional(),
  /**
   * Forensic web capture (M21, migration 0046): off unless set. Captures run
   * only in the capture worker's own process (npm run capture-worker), never
   * in the API, through the collectors' egress policy (allow-listed hosts,
   * robots.txt, no private addresses or redirects into them). A capture also
   * needs the country's evidence legal pack to permit it.
   */
  WEB_CAPTURE_ENABLED: bool.default(false),
  WEB_CAPTURE_INTERVAL_MS: z.coerce.number().int().min(1000).max(3600000).default(30000),
  WEB_CAPTURE_BATCH: z.coerce.number().int().min(1).max(20).default(3),
  /** How the screenshot is taken: none, or a headless browser (scripts off, every request through the egress policy). */
  WEB_CAPTURE_SCREENSHOTS: z.enum(['none', 'headless']).default('none'),
  /**
   * Signed webhooks of case events to customers' systems (M21): off unless
   * set. Sent by the workers' login, https and public addresses only.
   */
  CASE_WEBHOOKS_ENABLED: bool.default(false),
  CASE_WEBHOOKS_INTERVAL_MS: z.coerce.number().int().min(1000).max(3600000).default(15000),
  CASE_WEBHOOKS_BATCH: z.coerce.number().int().min(1).max(100).default(20),
  CASE_WEBHOOKS_TIMEOUT_MS: z.coerce.number().int().min(1000).max(60000).default(10000),
  /** Development and tests only (refused in production): plain http and private addresses for webhook endpoints. */
  CASE_WEBHOOKS_ALLOW_INSECURE: bool.default(false),
  /** Object-lock retention of collected content on the s3 evidence store, in days: required there when collectors run. */
  COLLECTED_CONTENT_RETENTION_DAYS: z.coerce.number().int().min(1).max(3650).optional(),
  /** Deletion after exit (M14; NFR-PO-04): how often the deletion worker looks for due deletions, and the most rows one batch deletes from one table. */
  TENANT_DELETION_INTERVAL_MS: z.coerce.number().int().min(1000).max(86400000).default(3600000),
  TENANT_DELETION_BATCH_SIZE: z.coerce.number().int().min(1).max(10000).default(1000),
  /**
   * Partner certifications (M15; migration 0030): how often the worker runs the
   * expiry check, and how many days before its expiry date a certification is
   * announced as expiring (once).
   */
  PARTNER_EXPIRY_INTERVAL_MS: z.coerce.number().int().min(60000).max(86400000).default(3600000),
  PARTNER_EXPIRY_NOTICE_DAYS: z.coerce.number().int().min(1).max(365).default(60),
  /**
   * The check's own database login (M16, migration 0032), a member of
   * thyron_partner_expiry only. It runs on the global control plane (every
   * region schedules it; the database lets it run once, on the writer) and,
   * in development, wherever this is set; never on a data plane.
   */
  PARTNER_EXPIRY_DATABASE_URL: z.string().url().refine((u) => /^postgres(ql)?:\/\//.test(u), 'must be a postgres:// URL').optional(),
  /**
   * API rate limiting per customer (M18; migration 0036): the licence's
   * api_requests_per_minute, or API_RATE_LIMIT_PER_MINUTE where no licence in
   * force records one. 'postgres' counts each tenant's requests in a shared
   * one-minute window in the database, so every replica enforces one limit
   * (one round trip per request); 'memory' counts in this process only, so
   * N replicas allow up to N times the limit (single-replica and development
   * deployments); 'off' disables it. API_USAGE_FLUSH_MS is how often request
   * counts are written to commercial.usage_records (api_requests).
   */
  API_RATE_LIMIT_BACKEND: z.enum(['postgres', 'memory', 'off']).default('postgres'),
  API_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).max(1000000).default(600),
  API_RATE_LIMIT_CACHE_SECONDS: z.coerce.number().int().min(0).max(3600).default(60),
  API_USAGE_FLUSH_MS: z.coerce.number().int().min(1000).max(3600000).default(60000),
  /**
   * The contract-lifecycle check (M18, migration 0035): renewal alerts at the
   * contracted notice windows, maintenance periods lapsing, amendments applied
   * on their effective date, and the licence metrics. Its own login, a member
   * of thyron_commercial_lifecycle only, on the global control plane (and in
   * development); never on a data plane.
   */
  COMMERCIAL_LIFECYCLE_DATABASE_URL: z.string().url().refine((u) => /^postgres(ql)?:\/\//.test(u), 'must be a postgres:// URL').optional(),
  COMMERCIAL_LIFECYCLE_INTERVAL_MS: z.coerce.number().int().min(60000).max(86400000).default(3600000),
  /**
   * Evidence (M9 part 2, M14; ADR-0033): where evidence objects and data
   * export files are kept, write-once. 'fs' keeps each object read-only under
   * EVIDENCE_STORE_DIR, named by tenant and SHA-256 (development and tests).
   * 's3' keeps them in a versioned bucket with object lock, in compliance
   * mode, through the S3 API (the provider's object storage or an
   * S3-compatible store): required in production. Credentials come from the
   * SDK's standard chain (workload identity, or the AWS_* variables from the
   * secret store), never from this configuration.
   */
  EVIDENCE_STORE: z.enum(['fs', 's3']).default('fs'),
  EVIDENCE_STORE_DIR: z.string().min(1).optional(),
  EVIDENCE_S3_BUCKET: z.string().regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/, 'must be a bucket name').optional(),
  // The bucket's region. There is no default: every deployment names its own.
  EVIDENCE_S3_REGION: z.string().regex(/^[a-z0-9][a-z0-9-]{1,40}$/).optional(),
  // An S3-compatible endpoint (private and sovereign deployments); unset for the provider's own.
  EVIDENCE_S3_ENDPOINT: z.string().url().optional(),
  EVIDENCE_S3_FORCE_PATH_STYLE: bool.default(false),
  // The deployment's key for server-side encryption (SSE-KMS): a key id, alias or ARN. Required in production.
  EVIDENCE_S3_KMS_KEY_ID: z.string().regex(/^[A-Za-z0-9:/_.+=,@-]{1,2048}$/).optional(),
  // Object-lock retention in days (compliance mode: nobody can shorten it). No default: the period is the deployment's legal decision.
  EVIDENCE_RETENTION_DAYS: z.coerce.number().int().min(1).max(36500).optional(),
  DATA_EXPORT_RETENTION_DAYS: z.coerce.number().int().min(1).max(36500).optional(),
  EVIDENCE_MAX_BYTES: z.coerce.number().int().min(1024).max(2147483647).default(26214400),
  EVIDENCE_EXPORT_MAX_BYTES: z.coerce.number().int().min(1024).max(2147483647).default(209715200),
  /**
   * The content studio's media library (M21). Uploads go to the evidence
   * store (the tenant's object storage, in its data region) with their own
   * retention, MEDIA_RETENTION_DAYS (required for the s3 store: the period
   * is the deployment's decision). MEDIA_MAX_BYTES caps one upload.
   * Processing (measuring, re-encoding without metadata, per-platform
   * renditions) runs on the workers with ffmpeg and ffprobe at the absolute
   * paths given; without them, uploads wait as processing and the queue
   * alert (THY-MON-54) fires. Media reach a platform only through signed,
   * expiring addresses under MEDIA_DELIVERY_BASE_URL (this API's own public
   * address), signed with MEDIA_DELIVERY_SIGNING_KEY; without both, versions
   * with media are not published to platforms that need media.
   */
  MEDIA_MAX_BYTES: z.coerce.number().int().min(1024).max(2147483647).default(104857600),
  MEDIA_RETENTION_DAYS: z.coerce.number().int().min(1).max(36500).optional(),
  MEDIA_FFMPEG_PATH: z.string().regex(/^\/[A-Za-z0-9._/-]{1,250}$/, 'must be an absolute path').optional(),
  MEDIA_FFPROBE_PATH: z.string().regex(/^\/[A-Za-z0-9._/-]{1,250}$/, 'must be an absolute path').optional(),
  MEDIA_PROCESS_TIMEOUT_MS: z.coerce.number().int().min(1000).max(3600000).default(600000),
  MEDIA_DELIVERY_BASE_URL: z.string().url().optional(),
  MEDIA_DELIVERY_SIGNING_KEY: z.string().min(32).max(512).optional(),
  MEDIA_DELIVERY_TTL_SECONDS: z.coerce.number().int().min(60).max(86400).default(3600),
  /**
   * The studio worker (M21): media processing, the scheduled token refresh
   * (a token is refreshed TOKEN_REFRESH_WINDOW_SECONDS before it expires) and
   * the social inbox. The inbox reads replies and mentions of connected
   * official accounts only when INBOX_RETENTION_DAYS is set: what people
   * wrote is personal data, kept that many days and then anonymised. No
   * default: the period is the deployment's legal decision, so the inbox is
   * off until it is set.
   */
  STUDIO_INTERVAL_MS: z.coerce.number().int().min(500).max(600000).default(15000),
  TOKEN_REFRESH_WINDOW_SECONDS: z.coerce.number().int().min(60).max(2592000).default(3600),
  INBOX_RETENTION_DAYS: z.coerce.number().int().min(1).max(3650).optional(),
  INBOX_SYNC_INTERVAL_SECONDS: z.coerce.number().int().min(60).max(86400).default(300),
  /**
   * Step-up for approval decisions and withdrawals (M21; RFC 9470): the
   * decider's sign-in must be this recent (and multi-factor where
   * REQUIRE_MFA), else the API answers auth.mfa_required with max_age and
   * the app asks the person to sign in again. 0 turns it off.
   */
  APPROVAL_STEP_UP_MAX_AGE_SECONDS: z.coerce.number().int().min(0).max(86400).default(900),
  /**
   * The customer security centre (M22 workstream A). Sign-in sessions are
   * recorded the first time core-api sees them (identity.record_sign_in) and
   * re-checked every SIGN_IN_RECHECK_SECONDS, so a revoked session is
   * refused within that time on every instance. SIGN_IN_COUNTRY_HEADER names
   * the request header in which this deployment's edge puts the caller's
   * country (ISO 3166-1 alpha-2); unset, no country is recorded and the
   * unusual-country check is skipped. There is no default header and no
   * geolocation service. Risk-based step-up itself is a per-country switch
   * (feature_switches.risk_based_sign_in, off by default).
   */
  SIGN_IN_RECORDING: bool.default(true),
  SIGN_IN_RECHECK_SECONDS: z.coerce.number().int().min(5).max(3600).default(60),
  SIGN_IN_COUNTRY_HEADER: z.string().regex(/^[A-Za-z0-9-]{1,64}$/, 'must be an HTTP header name').transform((h) => h.toLowerCase()).optional(),
  /**
   * Regions (M15, multi-region control plane). THYRON_PLANE says what this
   * process is: 'data' serves the tenants of the national environments whose
   * data region is THYRON_REGION (and, with THYRON_DEPLOYMENT_CODE, whose
   * deployment is this one) and refuses every other tenant; 'control' is the
   * global control plane (staff console and global registries), run active in
   * every region of CONTROL_PLANE_REGIONS, which serves no tenant data and
   * runs no tenant workers. Regions use the national configuration's region
   * vocabulary. No default: each deployment names its own plane and region.
   */
  THYRON_PLANE: z.enum(['data', 'control']).optional(),
  THYRON_REGION: z.string().regex(/^[a-z0-9][a-z0-9-]{1,40}$/, 'must be a region code (lower-case letters, digits and hyphens)').optional(),
  // global.deployments.code of this data plane.
  THYRON_DEPLOYMENT_CODE: z.string().regex(/^[a-z0-9][a-z0-9-]{1,62}$/, 'must be a deployment code').optional(),
  // Every region the global control plane runs in (a control plane only), comma-separated.
  CONTROL_PLANE_REGIONS: z.string().default('')
    .transform((s) => s.split(',').map((x) => x.trim()).filter(Boolean))
    .pipe(z.array(z.string().regex(/^[a-z0-9][a-z0-9-]{1,40}$/, 'must be region codes')).max(20)),
  // How long a data plane remembers where a tenant is homed before it looks again.
  RESIDENCY_CACHE_SECONDS: z.coerce.number().int().min(0).max(3600).default(60),
  /**
   * Prometheus metrics (M15) on their own port, never the API's: the
   * observability namespace scrapes it. Workers publish the queue depths the
   * autoscaler reads (security.queue_depths, migration 0031) every
   * QUEUE_METRICS_INTERVAL_MS. Unset: no metrics port.
   */
  METRICS_PORT: z.coerce.number().int().min(1).max(65535).optional(),
  QUEUE_METRICS_INTERVAL_MS: z.coerce.number().int().min(1000).max(600000).default(15000),
  /**
   * The outbox relay (M18, migration 0038): its own login, a member of
   * thyron_relay only. Unset: no relay in this process (events wait in the
   * outbox). It delivers each event at least once, in order per aggregate, to
   * the in-process subscribers (notifications) and any broker adapter the
   * deployment supplies; after RELAY_MAX_ATTEMPTS failed deliveries
   * (NFR-RL-05: 5) an event is set aside as a dead letter for staff to replay.
   */
  RELAY_DATABASE_URL: z.string().url().refine((u) => /^postgres(ql)?:\/\//.test(u), 'must be a postgres:// URL').optional(),
  RELAY_INTERVAL_MS: z.coerce.number().int().min(100).max(60000).default(1000),
  RELAY_BATCH: z.coerce.number().int().min(1).max(500).default(50),
  RELAY_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(20).default(5),
  RELAY_BACKOFF_SECONDS: z.coerce.number().int().min(1).max(600).default(2),
  /** Scheduled operations (M18) on the workers' login: authorisation expiry warnings, the retention round, notification e-mail. */
  AUTHORISATION_EXPIRY_INTERVAL_MS: z.coerce.number().int().min(60000).max(86400000).default(3600000),
  RETENTION_INTERVAL_MS: z.coerce.number().int().min(60000).max(604800000).default(86400000),
  RETENTION_BATCH: z.coerce.number().int().min(1).max(50000).default(5000),
  NOTIFICATION_EMAIL_INTERVAL_MS: z.coerce.number().int().min(1000).max(3600000).default(60000),
  // Notification e-mail (M19, D-37). 'none' queues and sends no e-mail. 'flyttmail' is the FlyttMail adapter
  // (src/notifications/flyttmail.ts). Its API key (FLYTTMAIL_API_KEY) and webhook signing secret
  // (FLYTTMAIL_WEBHOOK_SECRET) are read from their own variables, server-side, and are never part of this configuration.
  NOTIFICATION_EMAIL_PROVIDER: z.enum(['none', 'flyttmail']).default('none'),
  // The client portal's address: the e-mail's link is this address and the notice's path.
  NOTIFICATION_EMAIL_PORTAL_URL: z.string().url().optional(),
  // FlyttMail's API root, without /v1; the sender on a domain verified there; the template (its id) for every kind,
  // and optionally per kind (kind=template id, comma-separated). No default: each deployment chooses.
  FLYTTMAIL_API_URL: z.string().url().optional(),
  FLYTTMAIL_FROM: z.string().regex(/^(?:[^<>\r\n"]{1,200} <[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+>|[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+)$/, 'must be an address or Name <address>').optional(),
  FLYTTMAIL_TEMPLATE_ID: z.string().uuid().optional(),
  FLYTTMAIL_TEMPLATE_IDS: z.string().default('')
    .transform((s) => s.split(',').map((x) => x.trim()).filter(Boolean))
    .pipe(z.array(z.string().regex(/^[a-z][a-z_]*(\.[a-z_]+)+=[0-9a-fA-F-]{36}$/, 'must be kind=template id pairs')).max(100))
    .transform((pairs) => Object.fromEntries(pairs.map((p) => p.split('=') as [string, string]))),
  FLYTTMAIL_TIMEOUT_MS: z.coerce.number().int().min(1000).max(60000).default(10000),
  // M21 integrations worker: how often it sends Web Push and webhook deliveries, and how many per round.
  INTEGRATIONS_INTERVAL_MS: z.coerce.number().int().min(1000).max(600000).default(5000),
  INTEGRATIONS_BATCH: z.coerce.number().int().min(1).max(500).default(50),
  // How far a webhook's timestamp may be from this clock; FlyttMail's proposed tolerance is 5 minutes.
  FLYTTMAIL_WEBHOOK_TOLERANCE_SECONDS: z.coerce.number().int().min(30).max(900).default(300),
  // M22 reliability and operations (src/reliability/): how often the worker refreshes the reliability gauges, the status page's
  // component health and the support SLA timers; and how many status e-mails it sends per round.
  RELIABILITY_INTERVAL_MS: z.coerce.number().int().min(5000).max(3600000).default(60000),
  STATUS_EMAIL_BATCH: z.coerce.number().int().min(1).max(200).default(20),
  // The customer-facing status page (D-45: where it is hosted is the owner's decision). Off: the public status routes answer 404 and
  // nothing is published. STATUS_PAGE_URL is the page's public address, for the links in subscription e-mails; the key the links are
  // derived from (STATUS_LINK_SECRET) is read from its own variable, server-side, and is never part of this configuration.
  STATUS_PAGE_ENABLED: bool.default(false),
  STATUS_PAGE_URL: z.string().url().refine((u) => u.startsWith('https://'), 'must be an https:// URL').optional(),
  // Where the worker publishes the page's content (status.feed()) as JSON with PUT; unset: nothing is published. Its bearer token,
  // if the host needs one, is read from STATUS_PUBLISH_TOKEN, server-side.
  STATUS_PUBLISH_URL: z.string().url().refine((u) => u.startsWith('https://'), 'must be an https:// URL').optional(),
  STATUS_PUBLISH_TIMEOUT_MS: z.coerce.number().int().min(1000).max(60000).default(10000),
  // At shutdown (scale-down, rollout), workers stop taking new work and give work in hand this long to finish.
  WORKER_SHUTDOWN_GRACE_MS: z.coerce.number().int().min(0).max(3600000).default(25000),
  /**
   * Performance and scale (M22 workstream C). Every setting is off by default.
   * DATABASE_READ_URL: a read replica (the same thyron_app login) for the
   * read-only dashboard and analytics routes; the primary answers when it is
   * unset, unreachable or behind by more than READ_REPLICA_MAX_LAG_SECONDS.
   * DASHBOARD_CACHE_TTL_SECONDS: how long a dashboard aggregate is kept, per
   * tenant, workspace, scope and roles (0: not cached).
   */
  DATABASE_READ_URL: z.string().url().refine((u) => /^postgres(ql)?:\/\//.test(u), 'must be a postgres:// URL').optional(),
  DATABASE_READ_POOL_MAX: z.coerce.number().int().min(1).max(200).default(10),
  READ_REPLICA_MAX_LAG_SECONDS: z.coerce.number().int().min(1).max(3600).default(10),
  DASHBOARD_CACHE_TTL_SECONDS: z.coerce.number().int().min(0).max(300).default(0),
  DASHBOARD_CACHE_MAX_ENTRIES: z.coerce.number().int().min(10).max(1000000).default(5000),
  /**
   * Real-user monitoring of page speed (M22; an owner decision per national environment, specification 20 §15.2):
   * off unless RUM_ENABLED. RUM_COUNTRY_HEADER names the edge's country header
   * (none: every beacon counts as country "unknown"); RUM_COUNTRIES, when set,
   * keeps only beacons from those countries (ISO 3166-1 alpha-2). No default
   * country, header or provider.
   */
  RUM_ENABLED: bool.default(false),
  RUM_COUNTRY_HEADER: z.string().regex(/^[A-Za-z][A-Za-z0-9-]{0,63}$/, 'must be an HTTP header name').optional(),
  RUM_COUNTRIES: z.string().default('')
    .transform((s) => s.split(',').map((x) => x.trim().toUpperCase()).filter(Boolean))
    .pipe(z.array(z.string().regex(/^[A-Z]{2}$/, 'must be ISO 3166-1 alpha-2 codes, comma-separated')).max(300)),
  RUM_MAX_BEACONS_PER_SECOND: z.coerce.number().int().min(1).max(100000).default(200),
  /**
   * A message broker for the outbox relay's events (M22; the broker is an owner
   * decision, specification 20 §15.5): 'none' (the default) keeps delivery in-process; 'nats'
   * publishes every event to NATS JetStream as well, de-duplicated by event id.
   * The broker's credentials (NATS_TOKEN, or NATS_USER and NATS_PASSWORD) are
   * read from their own variables and never enter this configuration.
   */
  EVENT_BROKER: z.enum(['none', 'nats']).default('none'),
  NATS_URL: z.string().regex(/^(nats|tls):\/\/[A-Za-z0-9.-]+(:[0-9]{1,5})?$/, 'must be nats://host:port or tls://host:port').optional(),
  NATS_STREAM: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).default('THYRON_EVENTS'),
  NATS_SUBJECT_PREFIX: z.string().regex(/^[a-z0-9_-]+(\.[a-z0-9_-]+)*$/).default('thyron.events'),
  NATS_TIMEOUT_MS: z.coerce.number().int().min(100).max(60000).default(5000),
  NATS_ENSURE_STREAM: bool.default(false),
  NATS_DUPLICATE_WINDOW_SECONDS: z.coerce.number().int().min(60).max(604800).default(7200),
  NATS_STREAM_REPLICAS: z.coerce.number().int().min(1).max(5).default(1),
  // The AI worker's own database login, a member of thyron_worker only.
  WORKER_DATABASE_URL: z.string().url().refine((u) => /^postgres(ql)?:\/\//.test(u), 'must be a postgres:// URL').optional(),
}).superRefine((c, ctx) => {
  if (c.EVENT_BROKER === 'nats' && c.NATS_URL === undefined) ctx.addIssue({ code: 'custom', path: ['NATS_URL'], message: 'is required when EVENT_BROKER is nats' });
  if (c.OIDC_MFA_AMR_VALUES.length === 0 && c.OIDC_MFA_ACR_VALUES.length === 0) {
    ctx.addIssue({ code: 'custom', path: ['OIDC_MFA_AMR_VALUES'], message: 'no amr or acr value would count as multi-factor sign-in: list at least one' });
  }
  if (c.PLATFORM_OIDC_MFA_AMR_VALUES !== undefined || c.PLATFORM_OIDC_MFA_ACR_VALUES !== undefined) {
    const amr = c.PLATFORM_OIDC_MFA_AMR_VALUES ?? c.OIDC_MFA_AMR_VALUES;
    const acr = c.PLATFORM_OIDC_MFA_ACR_VALUES ?? c.OIDC_MFA_ACR_VALUES;
    if (amr.length === 0 && acr.length === 0) ctx.addIssue({ code: 'custom', path: ['PLATFORM_OIDC_MFA_AMR_VALUES'], message: 'no amr or acr value would count as multi-factor sign-in for staff: list at least one' });
  }
  const platform = ['PLATFORM_OIDC_ISSUER', 'PLATFORM_OIDC_AUDIENCE', 'PLATFORM_OIDC_JWKS_URI', 'PLATFORM_DATABASE_URL'] as const;
  const set = platform.filter((k) => c[k] !== undefined);
  if (set.length > 0 && set.length < platform.length) {
    for (const k of platform.filter((p) => c[p] === undefined)) ctx.addIssue({ code: 'custom', path: [k], message: 'the global control plane needs all four PLATFORM_* settings' });
  }
  if (c.PLATFORM_OIDC_ISSUER !== undefined && c.PLATFORM_OIDC_ISSUER === c.OIDC_ISSUER) {
    ctx.addIssue({ code: 'custom', path: ['PLATFORM_OIDC_ISSUER'], message: 'staff must sign in through a different identity provider from customers' });
  }
  const partner = ['PARTNER_OIDC_ISSUER', 'PARTNER_OIDC_AUDIENCE', 'PARTNER_OIDC_JWKS_URI'] as const;
  const partnerSet = partner.filter((k) => c[k] !== undefined);
  if (partnerSet.length > 0 && partnerSet.length < partner.length) {
    for (const k of partner.filter((p) => c[p] === undefined)) ctx.addIssue({ code: 'custom', path: [k], message: 'the partner portal needs all three PARTNER_OIDC_* settings' });
  }
  if (partnerSet.length > 0 && c.PLATFORM_DATABASE_URL === undefined) {
    ctx.addIssue({ code: 'custom', path: ['PARTNER_OIDC_ISSUER'], message: 'the partner portal reads the global control plane: set the PLATFORM_* settings' });
  }
  if (c.PARTNER_OIDC_ISSUER !== undefined && (c.PARTNER_OIDC_ISSUER === c.OIDC_ISSUER || c.PARTNER_OIDC_ISSUER === c.PLATFORM_OIDC_ISSUER)) {
    ctx.addIssue({ code: 'custom', path: ['PARTNER_OIDC_ISSUER'], message: 'partners sign in through their own identity provider, not the customers\' or staff\'s' });
  }
  if (c.STATUS_PAGE_ENABLED) {
    for (const k of ['STATUS_PAGE_URL', 'WORKER_DATABASE_URL'] as const) {
      if (c[k] === undefined) ctx.addIssue({ code: 'custom', path: [k], message: 'required when STATUS_PAGE_ENABLED: the status page links and its subscriptions need it' });
    }
  }
  if (c.STATUS_PUBLISH_URL !== undefined && !c.STATUS_PAGE_ENABLED) {
    ctx.addIssue({ code: 'custom', path: ['STATUS_PUBLISH_URL'], message: 'the status page is published only when STATUS_PAGE_ENABLED' });
  }
  if (c.THYRON_PLANE !== undefined && c.THYRON_REGION === undefined) {
    ctx.addIssue({ code: 'custom', path: ['THYRON_REGION'], message: 'required when THYRON_PLANE is set: the region this process runs in' });
  }
  if (c.THYRON_PLANE === 'control') {
    if (!c.PLATFORM_OIDC_ISSUER) ctx.addIssue({ code: 'custom', path: ['THYRON_PLANE'], message: 'the control plane needs the PLATFORM_* settings of the global control plane' });
    if (c.THYRON_REGION !== undefined && !c.CONTROL_PLANE_REGIONS.includes(c.THYRON_REGION)) {
      ctx.addIssue({ code: 'custom', path: ['CONTROL_PLANE_REGIONS'], message: 'must list THYRON_REGION, the region this control plane runs in' });
    }
    if (new Set(c.CONTROL_PLANE_REGIONS).size !== c.CONTROL_PLANE_REGIONS.length) ctx.addIssue({ code: 'custom', path: ['CONTROL_PLANE_REGIONS'], message: 'lists a region twice' });
    if (c.THYRON_DEPLOYMENT_CODE !== undefined) ctx.addIssue({ code: 'custom', path: ['THYRON_DEPLOYMENT_CODE'], message: 'names a data plane; the control plane serves no tenant' });
    if (c.AI_PROVIDER !== 'none') ctx.addIssue({ code: 'custom', path: ['AI_PROVIDER'], message: 'must be none on the control plane, which runs no tenant work' });
    if (c.EVIDENCE_STORE === 's3') ctx.addIssue({ code: 'custom', path: ['EVIDENCE_STORE'], message: 'the control plane holds no evidence: no evidence bucket is configured there' });
  }
  if (c.THYRON_PLANE === 'data' && c.PARTNER_EXPIRY_DATABASE_URL !== undefined) {
    ctx.addIssue({ code: 'custom', path: ['PARTNER_EXPIRY_DATABASE_URL'], message: 'the partner-expiry check runs on the global control plane, not a data plane' });
  }
  if (c.THYRON_PLANE === 'data' && c.COMMERCIAL_LIFECYCLE_DATABASE_URL !== undefined) {
    ctx.addIssue({ code: 'custom', path: ['COMMERCIAL_LIFECYCLE_DATABASE_URL'], message: 'the contract-lifecycle check runs on the global control plane, not a data plane' });
  }
  if (c.THYRON_PLANE !== 'control' && c.CONTROL_PLANE_REGIONS.length > 0) {
    ctx.addIssue({ code: 'custom', path: ['CONTROL_PLANE_REGIONS'], message: 'only the control plane runs in several regions; a data plane stays in its own region' });
  }
  for (const k of ['KEY_SERVICE_SIMULATOR_KEYS', 'KEY_SERVICE_SIMULATOR_STATE_FILE'] as const) {
    if (c[k] !== undefined && c.KEY_SERVICE !== 'simulator') ctx.addIssue({ code: 'custom', path: [k], message: 'only for the simulator key service' });
  }
  if (c.KEY_SERVICE === 'vault_transit') {
    for (const k of ['KEY_SERVICE_ADDR', 'KEY_SERVICE_TOKEN', 'KEY_SERVICE_TRANSIT_MOUNT'] as const) {
      if (c[k] === undefined) ctx.addIssue({ code: 'custom', path: [k], message: 'required for the vault_transit key service' });
    }
  }
  if (c.CREDENTIAL_VAULT === 'kv') {
    for (const k of ['VAULT_ADDR', 'VAULT_TOKEN'] as const) if (c[k] === undefined) ctx.addIssue({ code: 'custom', path: [k], message: 'required for the kv credential vault' });
  }
  if (c.AI_PROVIDER !== 'none') {
    for (const k of ['AI_MODEL', 'AI_PROVIDER_REGION', 'WORKER_DATABASE_URL'] as const) {
      if (c[k] === undefined) ctx.addIssue({ code: 'custom', path: [k], message: 'required when an AI provider is configured' });
    }
    if (c.AI_PROVIDER_REGION !== undefined && c.AI_REGISTERED_LOCATIONS.length > 0 && !c.AI_REGISTERED_LOCATIONS.includes(c.AI_PROVIDER_REGION)) {
      ctx.addIssue({ code: 'custom', path: ['AI_PROVIDER_REGION'], message: 'is not one of the AI processing locations of the deployment registration (AI_REGISTERED_LOCATIONS)' });
    }
  }
  if (c.AI_PROVIDER === 'none' && c.AI_FALLBACK_PROVIDERS.length > 0) {
    ctx.addIssue({ code: 'custom', path: ['AI_FALLBACK_PROVIDERS'], message: 'needs a primary provider (AI_PROVIDER)' });
  }
  const chain = aiChain(c);
  if (new Set(chain.map((e) => e.provider)).size !== chain.length) {
    ctx.addIssue({ code: 'custom', path: ['AI_FALLBACK_PROVIDERS'], message: 'lists a provider twice, or the primary provider' });
  }
  for (const p of AI_PROVIDER_NAMES) {
    if (c.AI_FALLBACK_PROVIDERS.includes(p)) continue;
    for (const k of AI_FALLBACK_VARS[p]) {
      if (c[k] !== undefined) ctx.addIssue({ code: 'custom', path: [k], message: `is only for ${p} as a fallback (AI_FALLBACK_PROVIDERS); the primary's settings are AI_MODEL and AI_PROVIDER_REGION` });
    }
  }
  for (const p of c.AI_FALLBACK_PROVIDERS) {
    const [m, r] = AI_FALLBACK_VARS[p];
    for (const k of [m, r]) if (c[k] === undefined) ctx.addIssue({ code: 'custom', path: [k], message: `required when ${p} is a fallback provider` });
    const region = c[r];
    if (region !== undefined && c.AI_REGISTERED_LOCATIONS.length > 0 && !c.AI_REGISTERED_LOCATIONS.includes(region)) {
      ctx.addIssue({ code: 'custom', path: [r], message: 'is not one of the AI processing locations of the deployment registration (AI_REGISTERED_LOCATIONS)' });
    }
  }
  for (const e of chain) {
    const modelVar = e.primary ? 'AI_MODEL' : AI_FALLBACK_VARS[e.provider][0];
    if (e.provider === 'anthropic' && e.model !== undefined && !/^[a-z0-9][a-z0-9._-]{1,100}$/.test(e.model)) {
      ctx.addIssue({ code: 'custom', path: [modelVar], message: 'is not a valid model name for this provider' });
    }
    if (e.provider === 'openai' || e.provider === 'hetzner') {
      const k = e.provider === 'openai' ? 'AI_OPENAI_ENDPOINT' : 'AI_HETZNER_ENDPOINT';
      const url = c[k];
      if (url === undefined) ctx.addIssue({ code: 'custom', path: [k], message: `required when ${e.provider} is configured` });
      else {
        const u = new URL(url);
        if (u.protocol !== 'https:') ctx.addIssue({ code: 'custom', path: [k], message: 'must use https' });
        if (u.username || u.password) ctx.addIssue({ code: 'custom', path: [k], message: `must not carry credentials; use ${AI_KEY_VARS[e.provider]}` });
      }
    }
  }
  const inChain = new Set(chain.map((e) => e.provider));
  for (const p of AI_PROVIDER_NAMES) {
    const k = AI_ALTERNATIVE_MODEL_VARS[p];
    if (c[k].length > 0 && !inChain.has(p)) ctx.addIssue({ code: 'custom', path: [k], message: `is only for ${p} when it is configured (AI_PROVIDER or AI_FALLBACK_PROVIDERS)` });
  }
  if (c.AI_ANTHROPIC_ALTERNATIVE_MODELS.some((m) => !/^[a-z0-9][a-z0-9._-]{1,100}$/.test(m))) {
    ctx.addIssue({ code: 'custom', path: ['AI_ANTHROPIC_ALTERNATIVE_MODELS'], message: 'lists a name that is not a valid model name for this provider' });
  }
  for (const p of c.AI_STREAMING_PROVIDERS) {
    if (!inChain.has(p)) ctx.addIssue({ code: 'custom', path: ['AI_STREAMING_PROVIDERS'], message: `lists ${p}, which is not configured (AI_PROVIDER or AI_FALLBACK_PROVIDERS)` });
  }
  for (const pair of c.AI_MEDIA_CAPABILITIES) {
    const p = pair.split(':')[0]!;
    if (!inChain.has(p as AiProviderName)) ctx.addIssue({ code: 'custom', path: ['AI_MEDIA_CAPABILITIES'], message: `names ${p}, which is not a configured provider` });
    if (pair === 'anthropic:speech_to_text') ctx.addIssue({ code: 'custom', path: ['AI_MEDIA_CAPABILITIES'], message: 'anthropic reads images, not speech' });
  }
  if (chain.some((e) => e.provider === 'self_hosted')) {
    if (c.AI_SELF_HOSTED_ENDPOINT === undefined) ctx.addIssue({ code: 'custom', path: ['AI_SELF_HOSTED_ENDPOINT'], message: 'required when AI_PROVIDER is self_hosted' });
    if (c.AI_REGISTERED_LOCATIONS.length === 0) {
      ctx.addIssue({ code: 'custom', path: ['AI_REGISTERED_LOCATIONS'], message: 'required when AI_PROVIDER is self_hosted: the registration\'s AI processing locations' });
    }
    const e = c.AI_SELF_HOSTED_ENDPOINT;
    if (e !== undefined) {
      const u = new URL(e);
      if (u.protocol !== 'https:' && u.protocol !== 'http:') ctx.addIssue({ code: 'custom', path: ['AI_SELF_HOSTED_ENDPOINT'], message: 'must be an http(s) URL' });
      if (u.username || u.password) ctx.addIssue({ code: 'custom', path: ['AI_SELF_HOSTED_ENDPOINT'], message: 'must not carry credentials; use AI_SELF_HOSTED_TOKEN' });
      if (c.NODE_ENV === 'production' && u.protocol !== 'https:') ctx.addIssue({ code: 'custom', path: ['AI_SELF_HOSTED_ENDPOINT'], message: 'must use https in production' });
    }
  }
  if (c.NOTIFICATION_EMAIL_PROVIDER === 'flyttmail') {
    for (const k of ['FLYTTMAIL_API_URL', 'FLYTTMAIL_FROM', 'FLYTTMAIL_TEMPLATE_ID', 'NOTIFICATION_EMAIL_PORTAL_URL', 'WORKER_DATABASE_URL'] as const) {
      if (c[k] === undefined) ctx.addIssue({ code: 'custom', path: [k], message: 'required when NOTIFICATION_EMAIL_PROVIDER is flyttmail' });
    }
    if (c.THYRON_PLANE === 'control') ctx.addIssue({ code: 'custom', path: ['NOTIFICATION_EMAIL_PROVIDER'], message: 'must be none on the control plane, which sends no tenant notices' });
    for (const k of ['FLYTTMAIL_API_URL', 'NOTIFICATION_EMAIL_PORTAL_URL'] as const) {
      const v = c[k];
      if (v === undefined) continue;
      const u = new URL(v);
      if (u.protocol !== 'https:' && u.protocol !== 'http:') ctx.addIssue({ code: 'custom', path: [k], message: 'must be an http(s) URL' });
      if (u.username || u.password || u.search || u.hash) ctx.addIssue({ code: 'custom', path: [k], message: 'must not carry credentials, a query or a fragment' });
      if (c.NODE_ENV === 'production' && u.protocol !== 'https:') ctx.addIssue({ code: 'custom', path: [k], message: 'must use https in production' });
    }
    if (c.FLYTTMAIL_API_URL !== undefined && /\/v1\/?$/.test(new URL(c.FLYTTMAIL_API_URL).pathname)) {
      ctx.addIssue({ code: 'custom', path: ['FLYTTMAIL_API_URL'], message: 'is the API root, without /v1' });
    }
  }
  if (c.COLLECTORS_ENABLED) {
    if (c.WORKER_DATABASE_URL === undefined) ctx.addIssue({ code: 'custom', path: ['WORKER_DATABASE_URL'], message: 'required when COLLECTORS_ENABLED: collectors run on the workers\' login' });
    if ((c.COLLECTOR_EGRESS_ALLOWED_HOSTS ?? []).length === 0) ctx.addIssue({ code: 'custom', path: ['COLLECTOR_EGRESS_ALLOWED_HOSTS'], message: 'required when COLLECTORS_ENABLED: the hosts collectors may reach' });
    if (c.THYRON_PLANE === 'control') ctx.addIssue({ code: 'custom', path: ['COLLECTORS_ENABLED'], message: 'the control plane runs no tenant work: collectors run on data planes' });
    if (c.EVIDENCE_STORE === 's3' && c.COLLECTED_CONTENT_RETENTION_DAYS === undefined) {
      ctx.addIssue({ code: 'custom', path: ['COLLECTED_CONTENT_RETENTION_DAYS'], message: 'required for the s3 evidence store when collectors run' });
    }
  }
  if (c.WEB_CAPTURE_ENABLED) {
    if (c.WORKER_DATABASE_URL === undefined) ctx.addIssue({ code: 'custom', path: ['WORKER_DATABASE_URL'], message: 'required when WEB_CAPTURE_ENABLED: captures run on the workers\' login' });
    if ((c.COLLECTOR_EGRESS_ALLOWED_HOSTS ?? []).length === 0) ctx.addIssue({ code: 'custom', path: ['COLLECTOR_EGRESS_ALLOWED_HOSTS'], message: 'required when WEB_CAPTURE_ENABLED: the hosts captures may reach' });
    if (c.THYRON_PLANE === 'control') ctx.addIssue({ code: 'custom', path: ['WEB_CAPTURE_ENABLED'], message: 'the control plane runs no tenant work: captures run on data planes' });
  }
  if (c.CASE_WEBHOOKS_ENABLED) {
    if (c.WORKER_DATABASE_URL === undefined) ctx.addIssue({ code: 'custom', path: ['WORKER_DATABASE_URL'], message: 'required when CASE_WEBHOOKS_ENABLED: webhooks are sent on the workers\' login' });
    if (c.THYRON_PLANE === 'control') ctx.addIssue({ code: 'custom', path: ['CASE_WEBHOOKS_ENABLED'], message: 'the control plane runs no tenant work' });
  }
  if ((c.MEDIA_DELIVERY_BASE_URL === undefined) !== (c.MEDIA_DELIVERY_SIGNING_KEY === undefined)) {
    ctx.addIssue({ code: 'custom', path: ['MEDIA_DELIVERY_SIGNING_KEY'], message: 'MEDIA_DELIVERY_BASE_URL and MEDIA_DELIVERY_SIGNING_KEY are set together' });
  }
  if (c.NODE_ENV === 'production' && c.MEDIA_DELIVERY_BASE_URL !== undefined && !c.MEDIA_DELIVERY_BASE_URL.startsWith('https://')) {
    ctx.addIssue({ code: 'custom', path: ['MEDIA_DELIVERY_BASE_URL'], message: 'must use https in production' });
  }
  if ((c.MEDIA_FFMPEG_PATH === undefined) !== (c.MEDIA_FFPROBE_PATH === undefined)) {
    ctx.addIssue({ code: 'custom', path: ['MEDIA_FFPROBE_PATH'], message: 'MEDIA_FFMPEG_PATH and MEDIA_FFPROBE_PATH are set together' });
  }
  if (c.EVIDENCE_STORE === 's3') {
    for (const k of ['EVIDENCE_S3_BUCKET', 'EVIDENCE_S3_REGION', 'EVIDENCE_RETENTION_DAYS', 'DATA_EXPORT_RETENTION_DAYS'] as const) {
      if (c[k] === undefined) ctx.addIssue({ code: 'custom', path: [k], message: 'required for the s3 evidence store' });
    }
  }
  if (c.NODE_ENV === 'production') {
    if (c.CREDENTIAL_VAULT !== 'kv') ctx.addIssue({ code: 'custom', path: ['CREDENTIAL_VAULT'], message: 'must be kv in production' });
    if (c.KEY_SERVICE === 'simulator') ctx.addIssue({ code: 'custom', path: ['KEY_SERVICE'], message: 'the simulator is for development and tests only, never production' });
    for (const k of ['KEY_SERVICE_SIMULATOR_KEYS', 'KEY_SERVICE_SIMULATOR_STATE_FILE'] as const) {
      if (c[k] !== undefined) ctx.addIssue({ code: 'custom', path: [k], message: 'is for development and tests only, never production' });
    }
    if (c.KEY_SERVICE_ADDR !== undefined && !c.KEY_SERVICE_ADDR.startsWith('https://')) ctx.addIssue({ code: 'custom', path: ['KEY_SERVICE_ADDR'], message: 'must use https in production' });
    if (c.VAULT_ADDR !== undefined && !c.VAULT_ADDR.startsWith('https://')) ctx.addIssue({ code: 'custom', path: ['VAULT_ADDR'], message: 'must use https in production' });
    for (const k of ['PLATFORM_OIDC_ISSUER', 'PLATFORM_OIDC_JWKS_URI'] as const) {
      const v = c[k];
      if (v !== undefined && !v.startsWith('https://')) ctx.addIssue({ code: 'custom', path: [k], message: 'must use https in production' });
    }
    for (const k of ['OIDC_ISSUER', 'OIDC_JWKS_URI'] as const) {
      if (!c[k].startsWith('https://')) ctx.addIssue({ code: 'custom', path: [k], message: 'must use https in production' });
    }
    if (c.WEB_ALLOWED_ORIGINS.some((o) => !o.startsWith('https://'))) ctx.addIssue({ code: 'custom', path: ['WEB_ALLOWED_ORIGINS'], message: 'must use https in production' });
    if (c.THYRON_PLANE === undefined) ctx.addIssue({ code: 'custom', path: ['THYRON_PLANE'], message: 'is required in production (data or control)' });
    if (!c.REQUIRE_MFA) ctx.addIssue({ code: 'custom', path: ['REQUIRE_MFA'], message: 'cannot be disabled in production' });
    // The control plane holds no evidence (M15); every data plane keeps it on object-locked storage.
    if (c.EVIDENCE_STORE !== 's3' && c.THYRON_PLANE !== 'control') ctx.addIssue({ code: 'custom', path: ['EVIDENCE_STORE'], message: 'must be s3 (object-locked storage) in production' });
    if (c.EVIDENCE_STORE === 's3' && c.EVIDENCE_S3_KMS_KEY_ID === undefined) ctx.addIssue({ code: 'custom', path: ['EVIDENCE_S3_KMS_KEY_ID'], message: 'is required in production' });
    if (c.EVIDENCE_S3_ENDPOINT !== undefined && !c.EVIDENCE_S3_ENDPOINT.startsWith('https://')) ctx.addIssue({ code: 'custom', path: ['EVIDENCE_S3_ENDPOINT'], message: 'must use https in production' });
    for (const k of ['COLLECTOR_ALLOW_HTTP', 'COLLECTOR_ALLOW_PRIVATE_ADDRESSES', 'CASE_WEBHOOKS_ALLOW_INSECURE'] as const) {
      if (c[k]) ctx.addIssue({ code: 'custom', path: [k], message: 'is for development and tests only, never production' });
    }
    if (c.EVENT_BROKER === 'nats' && c.NATS_URL !== undefined && !c.NATS_URL.startsWith('tls://')) ctx.addIssue({ code: 'custom', path: ['NATS_URL'], message: 'must use tls:// in production' });
    if (c.COLLECTOR_SIMULATED_PLATFORM !== undefined) ctx.addIssue({ code: 'custom', path: ['COLLECTOR_SIMULATED_PLATFORM'], message: 'the simulated platform is for development and tests only' });
  }
});

export type AppConfig = z.infer<typeof schema>;

export function platformEnabled(c: AppConfig): boolean {
  return c.PLATFORM_OIDC_ISSUER !== undefined;
}

/** The global control plane (M15): staff routes only, no tenant data, no tenant workers. */
export function isControlPlane(c: AppConfig): boolean {
  return c.THYRON_PLANE === 'control';
}

/**
 * The partner-expiry check's spacing (M16): no second run within 90% of the
 * interval, whichever control-plane region asks, so the regions together run
 * it about once per interval.
 */
export function partnerExpirySpacingSeconds(c: AppConfig): number {
  return Math.min(86400, Math.floor((c.PARTNER_EXPIRY_INTERVAL_MS * 0.9) / 1000));
}

/** The contract-lifecycle check's spacing (M18): as the partner-expiry check's, about once per interval across regions. */
export function commercialLifecycleSpacingSeconds(c: AppConfig): number {
  return Math.min(86400, Math.floor((c.COMMERCIAL_LIFECYCLE_INTERVAL_MS * 0.9) / 1000));
}

/** One provider of the deployment's AI chain, from the configuration: the primary first, then the fallbacks in order. */
export interface AiChainEntry { provider: AiProviderName; model: string | undefined; region: string | undefined; primary: boolean }

/** The configured AI provider chain (empty when AI_PROVIDER is none). */
export function aiChain(c: Pick<AppConfig, 'AI_PROVIDER' | 'AI_MODEL' | 'AI_PROVIDER_REGION' | 'AI_FALLBACK_PROVIDERS'> & Partial<AppConfig>): AiChainEntry[] {
  if (c.AI_PROVIDER === 'none') return [];
  return [
    { provider: c.AI_PROVIDER, model: c.AI_MODEL, region: c.AI_PROVIDER_REGION, primary: true },
    ...c.AI_FALLBACK_PROVIDERS.map((p) => ({ provider: p, model: c[AI_FALLBACK_VARS[p][0]], region: c[AI_FALLBACK_VARS[p][1]], primary: false })),
  ];
}

/** Validates the environment at start-up. Error text names fields, never values. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const r = schema.safeParse(env);
  const issues = r.success ? [] : [...r.error.issues];
  // Checked for presence only: the key itself never enters the configuration.
  for (const e of r.success ? aiChain(r.data) : []) {
    const k = AI_KEY_VARS[e.provider];
    if (e.provider === 'self_hosted' && r.data!.AI_SELF_HOSTED_AUTH !== 'bearer') continue;
    if (!env[k]) {
      const why = e.provider === 'self_hosted' ? 'required when AI_SELF_HOSTED_AUTH is bearer' : e.primary ? `required when AI_PROVIDER is ${e.provider}` : `required when ${e.provider} is a fallback provider`;
      issues.push({ code: 'custom', path: [k], message: why, input: undefined } as never);
    }
  }
  // FlyttMail's key and webhook secret: checked for presence and form only; they never enter the configuration.
  if (r.success && r.data.NOTIFICATION_EMAIL_PROVIDER === 'flyttmail') {
    if (!/^fm_(live|test)_[A-Za-z0-9_-]{8,}$/.test(env.FLYTTMAIL_API_KEY ?? '')) {
      issues.push({ code: 'custom', path: ['FLYTTMAIL_API_KEY'], message: 'required when NOTIFICATION_EMAIL_PROVIDER is flyttmail: a FlyttMail API key (fm_live_… or fm_test_…)', input: undefined } as never);
    }
    if (env.FLYTTMAIL_WEBHOOK_SECRET && !/^whsec_[A-Za-z0-9+/]+={0,2}$/.test(env.FLYTTMAIL_WEBHOOK_SECRET)) {
      issues.push({ code: 'custom', path: ['FLYTTMAIL_WEBHOOK_SECRET'], message: 'must be a FlyttMail signing secret (whsec_…)', input: undefined } as never);
    }
  }
  if (!r.success || issues.length > 0) {
    const fields = issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`invalid configuration: ${fields}`);
  }
  return r.data!;
}

export const APP_CONFIG = Symbol('APP_CONFIG');
