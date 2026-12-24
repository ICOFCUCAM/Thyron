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
  /**
   * Streaming (M21, spec 03 §6.6): called with each piece of the answer's text as the provider
   * produces it. A provider that does not stream here ignores it and answers whole; the answer is
   * validated against the schema either way, and only the validated answer is ever used.
   */
  onText?: (delta: string) => void;
  /** Called when text already streamed is void: the provider failed and the next one of the chain starts again. */
  onRestart?: () => void;
  /** Media to read (M21, spec 03 §6.10): only a provider the deployment allows for that capability is asked. */
  media?: MediaInput;
}

/** What a provider may be allowed to read besides text (global.ai_provider_offer.media_capabilities). */
export const MEDIA_CAPABILITIES = ['speech_to_text', 'image_text'] as const;
export type MediaCapability = typeof MEDIA_CAPABILITIES[number];
export interface MediaInput {
  capability: MediaCapability;
  /** image/png, image/jpeg, image/webp, image/gif; audio/mpeg, audio/wav. */
  mediaType: string;
  data: Buffer;
}

export type GenerateFailureReason = 'refused' | 'truncated' | 'invalid_output' | 'unavailable';
export type GenerateResult<T> =
  | { ok: true; output: T; inputTokens: number; outputTokens: number; model: string }
  | {
    ok: false; reason: GenerateFailureReason; detail: string; inputTokens: number; outputTokens: number; model: string;
    /**
     * True only for an outage-like failure of the provider itself: no connection, a timeout, a 5xx
     * status, rate limiting or overload (429, 529). Only then may the gateway ask the next provider
     * of the deployment's chain (ProviderChain). Never true for a refusal, a content-policy result,
     * invalid output, a rejected request or refused credentials.
     */
    outage?: boolean;
  };

export interface LlmProvider {
  readonly name: string;
  readonly model: string;
  /** Where the provider processes the request, in the national environments' region vocabulary. */
  readonly region: string;
  generate<S extends z.ZodType>(r: GenerateRequest<S>): Promise<GenerateResult<z.infer<S>>>;
  /** Releases connections at shutdown, where the provider holds any. */
  close?(): void;
  /** Whether the provider streams its answer here (deployment configuration, AI_STREAMING_PROVIDERS). */
  readonly streaming?: boolean;
  /** Media work the deployment allows this provider to do (AI_MEDIA_CAPABILITIES); none by default. */
  readonly mediaCapabilities?: readonly MediaCapability[];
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
  readonly streaming: boolean;
  readonly mediaCapabilities: readonly MediaCapability[];
  constructor(readonly model: string, readonly region: string, private readonly opts: {
    effort: 'low' | 'medium' | 'high' | 'xhigh' | 'max'; fallbacks: boolean; inferenceGeo?: string; timeoutMs?: number; client?: Anthropic;
    streaming?: boolean; mediaCapabilities?: readonly MediaCapability[];
  }) {
    this.client = opts.client ?? new Anthropic({ timeout: opts.timeoutMs ?? 120_000, maxRetries: 2 });
    this.streaming = opts.streaming ?? false;
    // The Messages API reads images; it has no speech input, so speech is never offered here.
    this.mediaCapabilities = (opts.mediaCapabilities ?? []).filter((m) => m === 'image_text');
  }

  async generate<S extends z.ZodType>(r: GenerateRequest<S>): Promise<GenerateResult<z.infer<S>>> {
    const base = { model: this.model, inputTokens: 0, outputTokens: 0 };
    try {
      if (r.media && !this.mediaCapabilities.includes(r.media.capability)) {
        return { ok: false, reason: 'unavailable', detail: 'The provider is not configured for this media', ...base };
      }
      const content = r.media
        ? [{ type: 'image' as const, source: { type: 'base64' as const, media_type: r.media.mediaType as 'image/png', data: r.media.data.toString('base64') } },
          { type: 'text' as const, text: r.user }]
        : r.user;
      const params = {
        model: this.model,
        max_tokens: r.maxTokens,
        system: r.system,
        messages: [{ role: 'user' as const, content }],
        output_config: { effort: this.opts.effort, format: betaZodOutputFormat(r.schema) },
        ...(this.opts.inferenceGeo ? { inference_geo: this.opts.inferenceGeo } : {}),
        ...(this.opts.fallbacks ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const } : {}),
      };
      let res;
      if (this.streaming && r.onText) {
        // Streamed (spec 03 §6.6): each text delta goes to the listener; the final message is parsed and validated as usual.
        const stream = this.client.beta.messages.stream(params as never, { signal: r.signal });
        const onText = r.onText;
        stream.on('text', (delta: string) => { try { onText(delta); } catch { /* a listener never breaks the call */ } });
        res = await stream.finalMessage() as unknown as Awaited<ReturnType<typeof this.client.beta.messages.parse>>;
      } else {
        res = await this.client.beta.messages.parse(params as never, { signal: r.signal });
      }
      const usage = { model: res.model, inputTokens: res.usage.input_tokens + (res.usage.cache_read_input_tokens ?? 0), outputTokens: res.usage.output_tokens };
      if (res.stop_reason === 'refusal') return { ok: false, reason: 'refused', detail: 'The model declined the request', ...usage };
      if (res.stop_reason === 'max_tokens') return { ok: false, reason: 'truncated', detail: 'The output reached the token limit', ...usage };
      if (res.stop_reason !== 'end_turn' || res.parsed_output == null) {
        return { ok: false, reason: 'invalid_output', detail: `The output did not match the schema (${String(res.stop_reason)})`, ...usage };
      }
      return { ok: true, output: res.parsed_output as z.infer<S>, ...usage };
    } catch (e) {
      // Most specific first: the connection errors and the user abort are APIErrors without a status.
      if (e instanceof Anthropic.APIUserAbortError) return { ok: false, reason: 'unavailable', detail: 'The request to the provider was cancelled', ...base };
      if (e instanceof Anthropic.APIConnectionTimeoutError) return { ok: false, reason: 'unavailable', detail: 'The provider did not answer in time', outage: true, ...base };
      if (e instanceof Anthropic.APIConnectionError) return { ok: false, reason: 'unavailable', detail: 'The provider could not be reached', outage: true, ...base };
      if (e instanceof Anthropic.RateLimitError) return { ok: false, reason: 'unavailable', detail: 'The provider is rate limiting; try again later', outage: true, ...base };
      if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) {
        return { ok: false, reason: 'unavailable', detail: 'The provider refused THYRON\'s credentials', ...base };
      }
      if (e instanceof Anthropic.BadRequestError) return { ok: false, reason: 'unavailable', detail: 'The provider rejected the request', ...base };
      if (e instanceof Anthropic.APIError) {
        const status = typeof e.status === 'number' ? e.status : undefined;
        // 5xx (529 is overload) and 408 are the provider's own trouble; other statuses are the request's.
        const outage = status !== undefined && (status >= 500 || status === 408);
        return { ok: false, reason: 'unavailable', detail: `The provider failed (HTTP ${status ?? 'none'})`, outage, ...base };
      }
      // Structured-output parse errors; anything else is unexpected and not treated as an outage.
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
  readonly calls: GenerateRequest<z.ZodType>[] = [];
  private readonly queue: ((r: GenerateRequest<z.ZodType>) => unknown)[] = [];
  /** Tests: stream the scripted answer in pieces, and the media this "provider" may read. */
  streaming = false;
  mediaCapabilities: MediaCapability[] = [];
  constructor(readonly region = 'test-region', private readonly tokens = { input: 500, output: 300 }, readonly name = 'scripted', readonly model = 'scripted') {}

  /** Tests: forgets the calls and any answers still queued. */
  reset() { this.calls.length = 0; this.queue.length = 0; this.streaming = false; }

  /** Queues the next answers ('REFUSE' and 'OUTAGE' script a refusal and an outage): a value is the model's raw output, validated against the agent's schema like a real reply. */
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
    if (raw === 'OUTAGE') return { ok: false, reason: 'unavailable', detail: 'The provider could not be reached', outage: true, model: this.model, inputTokens: 0, outputTokens: 0 };
    if (this.streaming && r.onText) {
      const text = JSON.stringify(raw);
      for (let i = 0; i < text.length; i += 16) r.onText(text.slice(i, i + 16));
    }
    const parsed = r.schema.safeParse(raw);
    if (!parsed.success) return { ok: false, reason: 'invalid_output', detail: 'The output did not match the schema', ...usage };
    return { ok: true, output: parsed.data, ...usage };
  }
}

/** Which provider, model and processing region a call went to. */
export interface ServedBy { provider: string; model: string; region: string }

/**
 * One provider of the chain asked (or passed over) for one call, in chain order. `not_permitted`: the
 * provider's region is not one the customer's country and deployment registration allow, so the task
 * was never sent to it.
 */
export interface ProviderAttempt extends ServedBy {
  position: number;
  outcome: 'served' | 'outage' | 'failed' | 'refused' | 'not_permitted';
  reason?: GenerateFailureReason;
  durationMs: number;
  /** The tokens this attempt used (M21: the workspace budgets read them from ai.provider_calls). */
  inputTokens?: number;
  outputTokens?: number;
}

export type ChainResult<T> = GenerateResult<T> & {
  attempts: ProviderAttempt[]; servedBy: ServedBy | null;
  /** Whether the answer was streamed as it was produced (false: the provider answered whole, the non-streaming fallback). */
  streamed?: boolean;
};

/** The problem code the worker records when no permitted provider could serve a call. */
export const NO_PERMITTED_PROVIDER = 'ai.no_permitted_provider';
export const ALL_PROVIDERS_UNAVAILABLE = 'ai.providers_unavailable';

/**
 * The deployment's ordered AI providers (M19, D-37): the primary first, then its fallbacks, each with
 * its own key, model and processing region from configuration. THYRON names no provider by default.
 *
 * For each call:
 *  - providers whose processing region is not among the regions permitted for the task (the country's
 *    AI processing regions, narrowed to the customer's registered AI locations: ai.permitted_ai_regions,
 *    migration 0040) are passed over, and the task is never sent to them;
 *  - the first permitted provider is asked; the next one only when the failure is outage-like
 *    (`outage` on the result: no connection, timeout, 5xx, 429 or overload). A refusal, a
 *    content-policy result, invalid or truncated output, a rejected request or refused credentials end
 *    the call there: another provider is not asked to do what one has declined or what is wrong with
 *    the request itself;
 *  - with no permitted provider, or every permitted one out, the call fails closed with a clear reason.
 * Every provider asked or passed over is reported in `attempts`, and `servedBy` names the one that
 * answered, so the worker records them (ai.provider_calls) and the customer sees who processed the task.
 */
export class ProviderChain {
  constructor(readonly providers: readonly LlmProvider[]) {
    if (providers.length === 0) throw new Error('the AI provider chain needs at least one provider');
    const names = providers.map((p) => p.name);
    if (new Set(names).size !== names.length) throw new Error('a provider appears twice in the AI provider chain');
  }

  get primary(): LlmProvider { return this.providers[0]!; }

  /**
   * The providers allowed to process a task whose permitted regions are these, in chain order; with
   * `chosen` (the customer's choice of providers, ai.permitted_ai_providers, M21), only those.
   */
  permitted(regions: readonly string[], chosen: readonly string[] | null = null): LlmProvider[] {
    return this.providers.filter((p) => regions.includes(p.region) && (chosen === null || chosen.includes(p.name)));
  }

  /**
   * `chosen` (M21): the providers the customer allows (null: any the platform offers). A provider
   * not chosen is passed over like one in a region that is not permitted (`not_permitted`). With
   * `r.media`, providers not configured for that media are not part of the call at all.
   */
  async generate<S extends z.ZodType>(r: GenerateRequest<S>, permittedRegions: readonly string[],
                                      chosen: readonly string[] | null = null): Promise<ChainResult<z.infer<S>>> {
    const attempts: ProviderAttempt[] = [];
    let last: GenerateResult<z.infer<S>> | null = null;
    let inputTokens = 0;
    let outputTokens = 0;
    let asked = 0;
    let streamed = false;
    const req: GenerateRequest<S> = r.onText ? { ...r, onText: (d) => { streamed = true; r.onText!(d); } } : r;
    for (const [i, p] of this.providers.entries()) {
      const ref = { position: i + 1, provider: p.name, model: p.model, region: p.region };
      if (r.media && !(p.mediaCapabilities ?? []).includes(r.media.capability)) continue;
      if (!permittedRegions.includes(p.region) || (chosen !== null && !chosen.includes(p.name))) {
        const a: ProviderAttempt = { ...ref, outcome: 'not_permitted', durationMs: 0 };
        attempts.push(a);
        continue;
      }
      if (r.signal?.aborted) break;
      const started = Date.now();
      let res: GenerateResult<z.infer<S>>;
      try {
        if (streamed) r.onRestart?.();
        streamed = false;
        res = await p.generate(req);
      } catch {
        res = { ok: false, reason: 'unavailable', detail: 'The provider call failed', model: p.model, inputTokens: 0, outputTokens: 0 };
      }
      asked++;
      inputTokens += res.inputTokens;
      outputTokens += res.outputTokens;
      const outcome = res.ok ? 'served' : res.reason === 'refused' ? 'refused' : res.outage ? 'outage' : 'failed';
      const a: ProviderAttempt = { ...ref, model: res.model || p.model, outcome, ...(res.ok ? {} : { reason: res.reason }), durationMs: Date.now() - started,
        inputTokens: res.inputTokens, outputTokens: res.outputTokens };
      attempts.push(a);
      last = res;
      if (res.ok) return { ...res, inputTokens, outputTokens, attempts, servedBy: { provider: a.provider, model: a.model, region: a.region }, streamed };
      if (!res.outage) return { ...res, inputTokens, outputTokens, attempts, servedBy: null };
    }
    if (last === null) {
      return { ok: false, reason: 'unavailable', outage: false, model: '', inputTokens, outputTokens, attempts, servedBy: null,
        detail: r.media && !this.providers.some((p) => (p.mediaCapabilities ?? []).includes(r.media!.capability))
          ? `${NO_PERMITTED_PROVIDER}: no AI provider of the deployment is configured for this media`
          : `${NO_PERMITTED_PROVIDER}: no configured AI provider processes in a region the customer's country and deployment registration allow, among the providers the customer chose` };
    }
    if (last.ok) throw new Error('unreachable');
    // One provider asked: its own reason stands. Several: say that the chain is exhausted.
    if (asked === 1) return { ...last, inputTokens, outputTokens, attempts, servedBy: null } as ChainResult<z.infer<S>>;
    return { ...last, inputTokens, outputTokens, attempts, servedBy: null,
      detail: `${ALL_PROVIDERS_UNAVAILABLE}: every permitted AI provider is unavailable (${asked} asked); the last said: ${last.detail}` } as ChainResult<z.infer<S>>;
  }

  close() { for (const p of this.providers) p.close?.(); }
}
