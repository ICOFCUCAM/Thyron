import * as http from 'node:http';
import * as https from 'node:https';
import { z } from 'zod';
import type { GenerateRequest, GenerateResult, LlmProvider } from './gateway';

/**
 * The in-country AI provider (spec 10 §6.3 "AI without foreign providers",
 * §6.4 "a self-hosted model pack"; ADR-0029). It calls an inference server
 * that the customer runs inside its own country or premises, through the
 * widely supported chat-completions HTTP interface (served by vLLM, llama.cpp
 * server, Hugging Face TGI, Ollama and others).
 *
 * Everything about the server is deployment configuration: the endpoint, the
 * model name (an opaque string, passed through as configured: THYRON compiles
 * in no model), the location label, an optional bearer token from the secret
 * store, a CA bundle and the limits. The gateway's rules are the same as for
 * any provider:
 *  - the location label is the provider's `region`; the database refuses to
 *    start a task whose region the country or the customer's deployment
 *    registration does not allow (migrations 0017 and 0023), and start-up
 *    refuses a label outside the registered AI locations it is given;
 *  - the answer is parsed and validated against the agent's schema here, so a
 *    malformed reply is `invalid_output`, never trusted;
 *  - only metadata is logged (status, timing, attempt, token counts): never
 *    the prompt, the answer, a response body or the token;
 *  - a request is retried only where that is safe: inference has no side
 *    effects, and a retry is made only when no reply was received because
 *    the connection was refused or reset, or when the server said it is
 *    overloaded (429, 502, 503, 504). A timeout is not retried, as the server
 *    may still be computing, and neither is any other error status;
 *  - a request can be cancelled through its AbortSignal.
 */

export interface SelfHostedOptions {
  /** The chat-completions endpoint, e.g. https://inference.internal:8443/v1/chat/completions. */
  endpoint: string;
  /** Bearer token, read from the secret store by the caller; never logged or stored. */
  token?: string;
  /** PEM CA bundle that signs the server's certificate (a private CA). */
  ca?: string | Buffer;
  /** Whole-request timeout. */
  timeoutMs: number;
  /** Upper bound on output tokens, whatever the task's budget allows. */
  maxTokens: number;
  /** How the output is constrained: a JSON schema (default), JSON only, or by the instructions alone. */
  structuredOutput: 'json_schema' | 'json_object' | 'none';
  /** Retries of a request the server did not process (see above). */
  maxRetries: number;
  /** Base delay between retries; doubled each time. */
  retryDelayMs?: number;
  /** Largest response body accepted. */
  maxResponseBytes?: number;
  /** Metadata-only log of each call. */
  log?: (fields: Record<string, unknown>, msg: string) => void;
}

const DEFAULT_MAX_RESPONSE = 4 * 1024 * 1024;
const RETRY_STATUSES = new Set([429, 502, 503, 504]);
/** Connection errors that happen before the server received the request. */
const RETRY_CODES = new Set(['ECONNREFUSED', 'ECONNRESET', 'EPIPE', 'EHOSTUNREACH', 'ENETUNREACH', 'EAI_AGAIN']);

/** The parts of a chat-completions reply this provider reads. Anything else is ignored. */
const Reply = z.object({
  model: z.string().optional(),
  choices: z.array(z.object({
    finish_reason: z.string().nullable().optional(),
    message: z.object({
      content: z.string().nullable().optional(),
      refusal: z.string().nullable().optional(),
    }),
  })).min(1),
  usage: z.object({ prompt_tokens: z.number().int().nonnegative(), completion_tokens: z.number().int().nonnegative() }).partial().optional(),
});

type Outcome =
  | { kind: 'response'; status: number; body: Buffer }
  | { kind: 'error'; code: 'timeout' | 'cancelled' | 'too_large' | 'network'; retryable: boolean };

export class SelfHostedProvider implements LlmProvider {
  readonly name = 'self_hosted';
  private readonly url: URL;
  private readonly agent: http.Agent;

  constructor(readonly model: string, readonly region: string, private readonly opts: SelfHostedOptions) {
    if (!model.trim()) throw new Error('the self-hosted provider needs a model name from the deployment configuration');
    this.url = new URL(opts.endpoint);
    if (this.url.protocol !== 'https:' && this.url.protocol !== 'http:') throw new Error('the inference endpoint must be an http(s) URL');
    if (this.url.username || this.url.password) throw new Error('the inference endpoint must not carry credentials');
    this.agent = this.url.protocol === 'https:'
      ? new https.Agent({ keepAlive: true, ca: opts.ca, minVersion: 'TLSv1.2' })
      : new http.Agent({ keepAlive: true });
  }

  /** Where requests go, for start-up logs: scheme, host and port only. */
  get target(): string { return `${this.url.protocol}//${this.url.host}`; }

  close() { this.agent.destroy(); }

  async generate<S extends z.ZodType>(r: GenerateRequest<S>): Promise<GenerateResult<z.infer<S>>> {
    const base = { model: this.model, inputTokens: 0, outputTokens: 0 };
    let body: string;
    try {
      body = JSON.stringify(this.requestBody(r));
    } catch {
      return { ok: false, reason: 'unavailable', detail: 'The request could not be prepared for the self-hosted model', ...base };
    }
    const started = Date.now();
    let attempt = 0;
    let out: Outcome;
    for (;;) {
      attempt++;
      out = await this.send(body, r.signal);
      const retry = attempt <= this.opts.maxRetries && !r.signal?.aborted
        && (out.kind === 'error' ? out.retryable : RETRY_STATUSES.has(out.status));
      this.opts.log?.({ provider: this.name, target: this.target, attempt, outcome: out.kind === 'error' ? out.code : out.status,
        duration_ms: Date.now() - started, will_retry: retry }, 'self-hosted model call');
      if (!retry) break;
      await delay((this.opts.retryDelayMs ?? 500) * 2 ** (attempt - 1), r.signal);
    }

    if (out.kind === 'error') {
      const detail = { timeout: `The self-hosted model did not answer within ${this.opts.timeoutMs} ms`, cancelled: 'The request to the self-hosted model was cancelled',
        too_large: 'The self-hosted model\'s reply was larger than allowed', network: 'The self-hosted model could not be reached' }[out.code];
      return { ok: false, reason: out.code === 'too_large' ? 'invalid_output' : 'unavailable', detail, ...base };
    }
    if (out.status === 401 || out.status === 403) return { ok: false, reason: 'unavailable', detail: 'The self-hosted model refused THYRON\'s credentials', ...base };
    if (out.status === 429) return { ok: false, reason: 'unavailable', detail: 'The self-hosted model is overloaded; try again later', ...base };
    if (out.status < 200 || out.status >= 300) return { ok: false, reason: 'unavailable', detail: `The self-hosted model failed (HTTP ${out.status})`, ...base };

    let raw: unknown;
    try { raw = JSON.parse(out.body.toString('utf8')); } catch { raw = undefined; }
    const reply = Reply.safeParse(raw);
    if (!reply.success) return { ok: false, reason: 'invalid_output', detail: 'The self-hosted model\'s reply is not a chat completion', ...base };
    const choice = reply.data.choices[0]!;
    const text = choice.message.content ?? '';
    const usage = {
      model: this.model,
      // Servers that do not report usage are charged an estimate (four characters a token), so budgets still bind.
      inputTokens: reply.data.usage?.prompt_tokens ?? estimate(r.system.length + r.user.length),
      outputTokens: reply.data.usage?.completion_tokens ?? estimate(text.length),
    };
    if (choice.message.refusal || choice.finish_reason === 'content_filter') return { ok: false, reason: 'refused', detail: 'The model declined the request', ...usage };
    if (choice.finish_reason === 'length') return { ok: false, reason: 'truncated', detail: 'The output reached the token limit', ...usage };
    const parsed = r.schema.safeParse(parseJsonAnswer(text));
    if (!parsed.success) return { ok: false, reason: 'invalid_output', detail: 'The output did not match the schema', ...usage };
    return { ok: true, output: parsed.data as z.infer<S>, ...usage };
  }

  private requestBody(r: GenerateRequest<z.ZodType>) {
    const format = this.opts.structuredOutput === 'json_schema'
      ? { response_format: { type: 'json_schema', json_schema: { name: 'thyron_output', strict: true, schema: z.toJSONSchema(r.schema, { target: 'draft-7', io: 'output' }) } } }
      : this.opts.structuredOutput === 'json_object' ? { response_format: { type: 'json_object' } } : {};
    return {
      model: this.model,
      messages: [{ role: 'system', content: r.system }, { role: 'user', content: r.user }],
      max_tokens: Math.max(1, Math.min(r.maxTokens, this.opts.maxTokens)),
      temperature: 0,
      stream: false,
      ...format,
    };
  }

  private send(body: string, signal?: AbortSignal): Promise<Outcome> {
    if (signal?.aborted) return Promise.resolve({ kind: 'error', code: 'cancelled', retryable: false });
    const lib = this.url.protocol === 'https:' ? https : http;
    const max = this.opts.maxResponseBytes ?? DEFAULT_MAX_RESPONSE;
    return new Promise<Outcome>((resolve) => {
      let done = false;
      let replied = false;
      const finish = (o: Outcome) => { if (!done) { done = true; clearTimeout(timer); signal?.removeEventListener('abort', onAbort); resolve(o); } };
      const headers: Record<string, string | number> = { 'content-type': 'application/json', accept: 'application/json', 'content-length': Buffer.byteLength(body) };
      if (this.opts.token) headers.authorization = `Bearer ${this.opts.token}`;
      const req = lib.request(this.url, { method: 'POST', agent: this.agent, headers }, (res) => {
        replied = true;
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (c: Buffer) => {
          size += c.length;
          if (size > max) { finish({ kind: 'error', code: 'too_large', retryable: false }); req.destroy(); return; }
          chunks.push(c);
        });
        res.on('end', () => finish({ kind: 'response', status: res.statusCode ?? 0, body: Buffer.concat(chunks) }));
        res.on('error', () => finish({ kind: 'error', code: 'network', retryable: false }));
      });
      const timer = setTimeout(() => { finish({ kind: 'error', code: 'timeout', retryable: false }); req.destroy(); }, this.opts.timeoutMs);
      const onAbort = () => { finish({ kind: 'error', code: 'cancelled', retryable: false }); req.destroy(); };
      signal?.addEventListener('abort', onAbort, { once: true });
      req.on('error', (e: NodeJS.ErrnoException) => finish({ kind: 'error', code: 'network', retryable: !replied && RETRY_CODES.has(e.code ?? '') }));
      req.end(body);
    });
  }
}

const estimate = (chars: number) => Math.ceil(chars / 4);

/** The model's text as JSON; a reply wrapped in a Markdown code fence is accepted, nothing else is repaired. */
function parseJsonAnswer(text: string): unknown {
  const t = text.trim();
  const fenced = /^```(?:json)?\s*\n([\s\S]*?)\n?```$/.exec(t);
  try { return JSON.parse(fenced ? fenced[1]! : t); } catch { return undefined; }
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const t = setTimeout(done, ms);
    function done() { clearTimeout(t); signal?.removeEventListener('abort', done); resolve(); }
    signal?.addEventListener('abort', done, { once: true });
  });
}
