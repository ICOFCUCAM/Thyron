import { readFileSync } from 'node:fs';
import type { Logger } from '@thyron/observability';
import type { AppConfig } from '../config/config';
import type { MediaCapability } from './gateway';
import { SelfHostedProvider } from './self-hosted';

/**
 * Builds the self-hosted provider from validated configuration. The token is
 * read from the process environment (AI_SELF_HOSTED_TOKEN, put there from the
 * secret store, workers only) and handed to the provider alone; the CA bundle
 * is read once at start-up. Start-up fails if the bundle cannot be read.
 */
export function selfHostedFromConfig(c: AppConfig, env: NodeJS.ProcessEnv, logger?: Logger,
                                     at: { model: string; region: string } = { model: c.AI_MODEL!, region: c.AI_PROVIDER_REGION! },
                                     extra: { streaming?: boolean; mediaCapabilities?: readonly MediaCapability[] } = {}): SelfHostedProvider {
  let ca: Buffer | undefined;
  if (c.AI_SELF_HOSTED_CA_FILE !== undefined) {
    try {
      ca = readFileSync(c.AI_SELF_HOSTED_CA_FILE);
    } catch {
      throw new Error('invalid configuration: AI_SELF_HOSTED_CA_FILE: cannot be read');
    }
  }
  const p = new SelfHostedProvider(at.model, at.region, {
    endpoint: c.AI_SELF_HOSTED_ENDPOINT!,
    token: c.AI_SELF_HOSTED_AUTH === 'bearer' ? env.AI_SELF_HOSTED_TOKEN : undefined,
    ca,
    timeoutMs: c.AI_SELF_HOSTED_TIMEOUT_MS,
    maxTokens: c.AI_SELF_HOSTED_MAX_TOKENS,
    maxRetries: c.AI_SELF_HOSTED_MAX_RETRIES,
    structuredOutput: c.AI_SELF_HOSTED_STRUCTURED_OUTPUT,
    log: logger ? (fields, msg) => logger.info(fields, msg) : undefined,
    streaming: extra.streaming, mediaCapabilities: extra.mediaCapabilities,
  });
  logger?.info({ provider: p.name, target: p.target, region: p.region, structured_output: c.AI_SELF_HOSTED_STRUCTURED_OUTPUT }, 'self-hosted AI provider configured');
  return p;
}
