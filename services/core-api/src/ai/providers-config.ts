import type { Logger } from '@thyron/observability';
import { aiChain, AI_ALTERNATIVE_MODEL_VARS, AI_KEY_VARS, type AiProviderName, type AppConfig } from '../config/config';
import type { MetricsRegistry } from '../metrics/registry';
import { AiChainResolver, type OfferEntry } from './chain-resolver';
import { AnthropicProvider, NO_PERMITTED_PROVIDER, ProviderChain, type ChainResult, type LlmProvider, type MediaCapability } from './gateway';
import { HetznerInferenceProvider, OpenAiProvider } from './openai-compatible';
import { selfHostedFromConfig } from './self-hosted-config';

/** The media each configured provider may read (AI_MEDIA_CAPABILITIES); none by default. */
function mediaOf(c: AppConfig, provider: AiProviderName): MediaCapability[] {
  return c.AI_MEDIA_CAPABILITIES.filter((x) => x.startsWith(`${provider}:`)).map((x) => x.split(':')[1] as MediaCapability);
}

/** One provider at one model and region, with its key from the process environment (never logged or stored). */
export function providerFromConfig(c: AppConfig, env: NodeJS.ProcessEnv, logger: Logger | undefined, e: { provider: AiProviderName; model: string; region: string }): LlmProvider {
  const streaming = c.AI_STREAMING_PROVIDERS.includes(e.provider);
  const mediaCapabilities = mediaOf(c, e.provider);
  const hosted = { timeoutMs: c.AI_HOSTED_TIMEOUT_MS, maxTokens: c.AI_HOSTED_MAX_TOKENS, maxRetries: c.AI_HOSTED_MAX_RETRIES, streaming, mediaCapabilities,
    log: logger ? (fields: Record<string, unknown>, msg: string) => logger.info(fields, msg) : undefined };
  switch (e.provider) {
    case 'anthropic':
      return new AnthropicProvider(e.model, e.region, { effort: c.AI_EFFORT, fallbacks: c.AI_FALLBACKS, inferenceGeo: c.AI_INFERENCE_GEO, streaming, mediaCapabilities });
    case 'openai':
      return new OpenAiProvider(e.model, e.region, { ...hosted, endpoint: c.AI_OPENAI_ENDPOINT!, apiKey: env[AI_KEY_VARS.openai] ?? '', structuredOutput: 'json_schema' });
    case 'hetzner':
      return new HetznerInferenceProvider(e.model, e.region, { ...hosted, endpoint: c.AI_HETZNER_ENDPOINT!, apiKey: env[AI_KEY_VARS.hetzner] ?? '',
        structuredOutput: c.AI_HETZNER_STRUCTURED_OUTPUT });
    case 'self_hosted':
      return selfHostedFromConfig(c, env, logger, { model: e.model, region: e.region }, { streaming, mediaCapabilities });
  }
}

/**
 * What the deployment offers the staff console (M21, spec 03 §6.3): each configured provider at its
 * own model and region (the deployment's chain), and at each of its AI_<PROVIDER>_ALTERNATIVE_MODELS.
 * Whether its key is configured is presence only; the key itself is never part of the offer.
 */
export function aiOfferFromConfig(c: AppConfig, env: NodeJS.ProcessEnv): OfferEntry[] {
  return aiChain(c).flatMap((e, i) => {
    const keyed = e.provider === 'self_hosted' && c.AI_SELF_HOSTED_AUTH !== 'bearer' ? true : Boolean(env[AI_KEY_VARS[e.provider]]);
    const base = { provider: e.provider, region: e.region!, position: i + 1, key_configured: keyed,
      streaming: c.AI_STREAMING_PROVIDERS.includes(e.provider), media_capabilities: mediaOf(c, e.provider) };
    const models = [e.model!, ...c[AI_ALTERNATIVE_MODEL_VARS[e.provider]].filter((m) => m !== e.model)];
    return models.map((model, j) => ({ ...base, model, is_default: j === 0 }));
  });
}

/**
 * Builds the deployment's AI provider chain from validated configuration
 * (M19): the primary (AI_PROVIDER, AI_MODEL, AI_PROVIDER_REGION), then each
 * fallback of AI_FALLBACK_PROVIDERS in order with its AI_<PROVIDER>_MODEL and
 * AI_<PROVIDER>_REGION. Each provider's key is read here from the process
 * environment (put there from the secret store, API process only) and handed
 * to that provider alone; Anthropic's SDK reads ANTHROPIC_API_KEY itself.
 * Keys are never logged: start-up logs name each provider, its endpoint host
 * and region. Null when AI is off.
 */
export function llmChainFromConfig(c: AppConfig, env: NodeJS.ProcessEnv, logger?: Logger): ProviderChain | null {
  const entries = aiChain(c);
  if (entries.length === 0) return null;
  const providers: LlmProvider[] = entries.map((e) => providerFromConfig(c, env, logger, { provider: e.provider, model: e.model!, region: e.region! }));
  const chain = new ProviderChain(providers);
  logger?.info({ providers: providers.map((p, i) => ({ position: i + 1, provider: p.name, region: p.region, streaming: p.streaming ?? false,
    media: p.mediaCapabilities ?? [] })) }, 'AI provider chain configured');
  return chain;
}

/**
 * The deployment's chain as a resolver (M21, spec 03 §6.3): the staff console's approved
 * configuration, within this deployment's offer, applies from the next task without a restart.
 */
export function aiResolverFromConfig(c: AppConfig, env: NodeJS.ProcessEnv, logger?: Logger): AiChainResolver | null {
  const chain = llmChainFromConfig(c, env, logger);
  if (!chain) return null;
  return new AiChainResolver(aiOfferFromConfig(c, env), (e) => providerFromConfig(c, env, logger, e as { provider: AiProviderName; model: string; region: string }),
    chain.providers);
}

/**
 * The gateway's metrics for one model call (infra/monitoring/METRICS.md;
 * THY-MON-13, THY-MON-48, THY-MON-49), recorded by the AI worker, which knows
 * the customer's country. Labels are configuration values (provider name,
 * processing region), the outcome and the country code: never a tenant's
 * content.
 *   thyron_ai_gateway_requests_total{provider, provider_region, outcome, result, national_environment}
 *     outcome: allowed (sent and served), error (sent, not served), blocked_residency (never sent:
 *     the region is not permitted); result: served, outage, failed, refused, not_permitted
 *   thyron_ai_provider_fallback_served_total{provider, provider_region, national_environment}
 *   thyron_ai_provider_unavailable_total{reason, national_environment}
 */
export function recordGatewayMetrics(metrics: MetricsRegistry, r: ChainResult<unknown>, nationalEnvironment: string) {
  for (const a of r.attempts) {
    const outcome = a.outcome === 'served' ? 'allowed' : a.outcome === 'not_permitted' ? 'blocked_residency' : 'error';
    metrics.counter('thyron_ai_gateway_requests_total', 'AI provider calls through the gateway, by provider, processing region and outcome',
      { provider: a.provider, provider_region: a.region, outcome, result: a.outcome, national_environment: nationalEnvironment }).inc();
  }
  const served = r.attempts.find((a) => a.outcome === 'served');
  if (served && r.attempts.some((a) => a.outcome === 'outage')) {
    metrics.counter('thyron_ai_provider_fallback_served_total', 'AI calls served by a fallback provider after an earlier one was out',
      { provider: served.provider, provider_region: served.region, national_environment: nationalEnvironment }).inc();
  }
  if (!r.ok && r.detail.startsWith(`${NO_PERMITTED_PROVIDER}:`)) {
    metrics.counter('thyron_ai_provider_unavailable_total', UNAVAILABLE_HELP, { reason: 'no_permitted_provider', national_environment: nationalEnvironment }).inc();
  } else if (!r.ok && r.outage && !r.attempts.some((a) => a.outcome === 'served')) {
    metrics.counter('thyron_ai_provider_unavailable_total', UNAVAILABLE_HELP, { reason: 'providers_unavailable', national_environment: nationalEnvironment }).inc();
  }
}
const UNAVAILABLE_HELP = 'AI calls no provider could serve: none permitted for the task, or every permitted one out';
