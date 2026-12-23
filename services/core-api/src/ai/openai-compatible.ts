import { ChatCompletionsProvider, type ChatCompletionsOptions } from './chat-completions';

/** What a deployment sets for a hosted chat-completions provider; the key comes from the secret store. */
export interface HostedProviderOptions extends Omit<ChatCompletionsOptions, 'token' | 'tokenField' | 'temperature'> {
  /** API key, read from the process environment by the caller; never logged or stored. */
  apiKey: string;
}

function hosted(endpoint: string, name: string, apiKey: string) {
  const u = new URL(endpoint);
  if (u.protocol !== 'https:') throw new Error(`the ${name} endpoint must use https`);
  if (!apiKey) throw new Error(`the ${name} provider needs an API key`);
}

/**
 * OpenAI's Chat Completions API (M19, D-37: a fallback for Claude). The
 * endpoint, model and processing region are deployment settings: an
 * OpenAI project with data residency has its own regional endpoint, and the
 * region given must be where that project processes requests. The output is
 * constrained with a strict JSON schema (structured outputs); an explicit
 * refusal (`message.refusal`) or the content filter is a refusal, never an
 * outage, so the chain does not pass the task on. The output limit is sent as
 * `max_completion_tokens` and no temperature is sent, as current models
 * accept only their default.
 */
export class OpenAiProvider extends ChatCompletionsProvider {
  constructor(model: string, region: string, opts: HostedProviderOptions) {
    hosted(opts.endpoint, 'openai', opts.apiKey);
    super('openai', 'OpenAI', model, region, { ...opts, token: opts.apiKey, tokenField: 'max_completion_tokens', temperature: null });
  }
}

/**
 * The Hetzner Inference API (M19, D-37: a fallback for Claude). Hetzner
 * describes it as an experiment, run in Europe only, with an
 * OpenAI-compatible chat-completions interface. UNVERIFIED: Hetzner's
 * documentation could not be read when this was written, so the request is
 * the plain OpenAI-compatible shape (`max_tokens`, temperature 0, bearer
 * key) and the output constraint is configurable (json_schema, json_object
 * or none) in case the service does not accept a JSON schema. Verify the
 * endpoint, the authentication and structured-output support against
 * Hetzner's documentation before a deployment relies on it (spec 03 §6.2).
 */
export class HetznerInferenceProvider extends ChatCompletionsProvider {
  constructor(model: string, region: string, opts: HostedProviderOptions) {
    hosted(opts.endpoint, 'hetzner', opts.apiKey);
    super('hetzner', 'the Hetzner Inference API', model, region, { ...opts, token: opts.apiKey, tokenField: 'max_tokens', temperature: 0 });
  }
}
