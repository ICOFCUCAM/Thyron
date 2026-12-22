import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import type { z } from 'zod';

/**
 * The LLM Provider Gateway (ADR-0007, ADR-0029). Every model call goes
 * through it; no agent or service calls a provider directly. A provider
 * returns output already validated against the agent's schema, with the
 * tokens it used. The gateway knows the model's processing region, which the
 * database checks against the country's allowed AI processing regions before
 * a task runs.
 */
export interface GenerateRequest<S extends z.ZodType> {
  /** The agent's instructions: written by THYRON, never by a customer or a source. */
  system: string;
  /** The task: the customer's brief and, separated and marked as data, any untrusted material. */
  user: string;
  schema: S;
  maxTokens: number;
  /** Cancels the call (worker shutdown). Providers that cannot cancel ignore it. */
  signal?: AbortSignal;
}

export type GenerateResult<T> =
  | { ok: true; output: T; inputTokens: number; outputTokens: number; model: string }
  | { ok: false; reason: 'refused' | 'truncated' | 'invalid_output' | 'unavailable'; detail: string; inputTokens: number; outputTokens: number; model: string };

export interface LlmProvider {
  readonly name: string;
  readonly model: string;
  /** Where the provider processes the request, in the national environments' region vocabulary. */
  readonly region: string;
  generate<S extends z.ZodType>(r: GenerateRequest<S>): Promise<GenerateResult<z.infer<S>>>;
  /** Releases connections at shutdown, where the provider holds any. */
  close?(): void;
}

export const LLM_PROVIDER = Symbol('LLM_PROVIDER');

/**
 * Anthropic's Messages API through the official SDK. The API key is read by
 * the SDK from the server's environment (ANTHROPIC_API_KEY); it is never
 * logged, stored or sent anywhere else. Output is constrained to the agent's
 * schema with structured outputs, and server-side fallbacks retry a refused
 * request on another model where the deployment allows it.
 */
export class AnthropicProvider implements LlmProvider {
  readonly name = 'anthropic';
  private readonly client: Anthropic;
  constructor(readonly model: string, readonly region: string, private readonly opts: {
    effort: 'low' | 'medium' | 'high' | 'xhigh' | 'max'; fallbacks: boolean; inferenceGeo?: string; timeoutMs?: number; client?: Anthropic;
  }) {
    this.client = opts.client ?? new Anthropic({ timeout: opts.timeoutMs ?? 120_000, maxRetries: 2 });
  }

  async generate<S extends z.ZodType>(r: GenerateRequest<S>): Promise<GenerateResult<z.infer<S>>> {
    const base = { model: this.model, inputTokens: 0, outputTokens: 0 };
    try {
      const res = await this.client.beta.messages.parse({
        model: this.model,
        max_tokens: r.maxTokens,
        system: r.system,
        messages: [{ role: 'user', content: r.user }],
        output_config: { effort: this.opts.effort, format: betaZodOutputFormat(r.schema) },
        ...(this.opts.inferenceGeo ? { inference_geo: this.opts.inferenceGeo } : {}),
        ...(this.opts.fallbacks ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const } : {}),
      });
      const usage = { model: res.model, inputTokens: res.usage.input_tokens + (res.usage.cache_read_input_tokens ?? 0), outputTokens: res.usage.output_tokens };
      if (res.stop_reason === 'refusal') return { ok: false, reason: 'refused', detail: 'The model declined the request', ...usage };
      if (res.stop_reason === 'max_tokens') return { ok: false, reason: 'truncated', detail: 'The output reached the token limit', ...usage };
      if (res.stop_reason !== 'end_turn' || res.parsed_output == null) {
        return { ok: false, reason: 'invalid_output', detail: `The output did not match the schema (${String(res.stop_reason)})`, ...usage };
      }
      return { ok: true, output: res.parsed_output as z.infer<S>, ...usage };
    } catch (e) {
      if (e instanceof Anthropic.RateLimitError) return { ok: false, reason: 'unavailable', detail: 'The provider is rate limiting; try again later', ...base };
      if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) {
        return { ok: false, reason: 'unavailable', detail: 'The provider refused THYRON\'s credentials', ...base };
      }
      if (e instanceof Anthropic.BadRequestError) return { ok: false, reason: 'unavailable', detail: 'The provider rejected the request', ...base };
      if (e instanceof Anthropic.APIError) return { ok: false, reason: 'unavailable', detail: `The provider failed (HTTP ${e.status ?? 'none'})`, ...base };
      // Structured-output parse errors and network failures.
      return { ok: false, reason: e instanceof SyntaxError ? 'invalid_output' : 'unavailable', detail: 'The provider call failed', ...base };
    }
  }
}

/**
 * For tests and local development only (start-up refuses it in production):
 * answers from a script, in order, so a test controls exactly what the
 * "model" says, including attempts to break out of its instructions.
 */
export class ScriptedProvider implements LlmProvider {
  readonly name = 'scripted';
  readonly model = 'scripted';
  readonly calls: GenerateRequest<z.ZodType>[] = [];
  private readonly queue: ((r: GenerateRequest<z.ZodType>) => unknown)[] = [];
  constructor(readonly region = 'test-region', private readonly tokens = { input: 500, output: 300 }) {}

  /** Queues the next answers: a value is the model's raw output, validated against the agent's schema like a real reply. */
  answer(...outputs: (unknown | ((r: GenerateRequest<z.ZodType>) => unknown))[]) {
    for (const o of outputs) this.queue.push(typeof o === 'function' ? (o as (r: GenerateRequest<z.ZodType>) => unknown) : () => o);
    return this;
  }

  async generate<S extends z.ZodType>(r: GenerateRequest<S>): Promise<GenerateResult<z.infer<S>>> {
    this.calls.push(r);
    const usage = { model: this.model, inputTokens: this.tokens.input, outputTokens: this.tokens.output };
    const next = this.queue.shift();
    if (!next) return { ok: false, reason: 'unavailable', detail: 'No scripted answer left', ...usage };
    const raw = next(r);
    if (raw === 'REFUSE') return { ok: false, reason: 'refused', detail: 'The model declined the request', ...usage };
    const parsed = r.schema.safeParse(raw);
    if (!parsed.success) return { ok: false, reason: 'invalid_output', detail: 'The output did not match the schema', ...usage };
    return { ok: true, output: parsed.data, ...usage };
  }
}
