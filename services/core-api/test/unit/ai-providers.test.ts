import { Writable } from 'node:stream';
import Anthropic from '@anthropic-ai/sdk';
import { createLogger } from '@thyron/observability';
import { z } from 'zod';
import { AnthropicProvider, ProviderChain, ScriptedProvider, type GenerateRequest, type LlmProvider } from '../../src/ai/gateway';
import { HetznerInferenceProvider, OpenAiProvider, type HostedProviderOptions } from '../../src/ai/openai-compatible';
import { llmChainFromConfig, recordGatewayMetrics } from '../../src/ai/providers-config';
import { aiChain, loadConfig } from '../../src/config/config';
import { MetricsRegistry } from '../../src/metrics/registry';
import {
  anthropicError, completion, drop, hang, message, startAnthropicSimulator, startChatCompletionsSimulator, status, type Simulator,
} from '../support/ai-simulators';

// M19: the OpenAI and Hetzner adapters, the Anthropic adapter through the
// official SDK, and the ordered provider chain, against local simulators of
// each API. No test calls a real provider. Keys, models and regions are fake.
const OPENAI_KEY = 'sk-fake-openai-key-0123456789abcdef';
const HETZNER_KEY = 'fake-hetzner-key-fedcba9876543210';
const ANTHROPIC_KEY = 'sk-ant-fake-anthropic-key-00112233';
const schema = z.object({ answer: z.string(), requested_tools: z.array(z.string()) });
const ok = { answer: 'yes', requested_tools: [] };
const ask = (p: { generate: ProviderChain['primary']['generate'] }, signal?: AbortSignal) =>
  p.generate({ system: 'THYRON instructions', user: 'the task', schema, maxTokens: 9000, signal });

let chat: Simulator;
let anth: Simulator;
beforeAll(async () => { chat = await startChatCompletionsSimulator(); anth = await startAnthropicSimulator(); });
afterAll(async () => { await chat.close(); await anth.close(); });
beforeEach(() => { chat.reset(); anth.reset(); });

const closers: { close(): void }[] = [];
afterEach(() => { while (closers.length) closers.pop()!.close(); });
const hosted = (o: Partial<HostedProviderOptions> = {}): HostedProviderOptions => ({
  endpoint: chat.url, ca: chat.ca, apiKey: OPENAI_KEY, timeoutMs: 1500, maxTokens: 4000, maxRetries: 0, retryDelayMs: 5, structuredOutput: 'json_schema', ...o });
const openai = (o: Partial<HostedProviderOptions> = {}) => { const p = new OpenAiProvider('sim-openai-model', 'eu-test-1', hosted(o)); closers.push(p); return p; };
const hetzner = (o: Partial<HostedProviderOptions> = {}) => {
  const p = new HetznerInferenceProvider('sim-hetzner-model', 'eu-test-2', hosted({ apiKey: HETZNER_KEY, ...o })); closers.push(p); return p;
};
const anthropic = (maxRetries = 0) => new AnthropicProvider('sim-claude-model', 'eu-test-3', {
  effort: 'medium', fallbacks: true, client: new Anthropic({ apiKey: ANTHROPIC_KEY, baseURL: anth.url, maxRetries, timeout: 1500 }) });

describe('OpenAI provider', () => {
  it('sends the configured model, its key, a strict JSON schema and max_completion_tokens without a temperature, and validates the answer', async () => {
    chat.replies.push(completion(ok, { usage: { prompt_tokens: 700, completion_tokens: 90 } }));
    const p = openai();
    expect(p.name).toBe('openai');
    expect(await ask(p)).toEqual({ ok: true, output: ok, model: 'sim-openai-model', inputTokens: 700, outputTokens: 90 });
    const r = chat.received[0]!;
    expect(r.headers.authorization).toBe(`Bearer ${OPENAI_KEY}`);
    expect(r.body).toMatchObject({ model: 'sim-openai-model', max_completion_tokens: 4000, stream: false,
      messages: [{ role: 'system', content: 'THYRON instructions' }, { role: 'user', content: 'the task' }],
      response_format: { type: 'json_schema', json_schema: { name: 'thyron_output', strict: true } } });
    expect(r.body).not.toHaveProperty('max_tokens');
    expect(r.body).not.toHaveProperty('temperature');
  });

  it('reports a refusal and the content filter as refusals, not outages', async () => {
    chat.replies.push(completion(null, { refusal: 'I cannot help with that' }), completion('x', { finish: 'content_filter' }));
    const p = openai();
    for (let i = 0; i < 2; i++) {
      const r = await ask(p);
      expect(r).toMatchObject({ ok: false, reason: 'refused' });
      expect(r.ok === false && r.outage).toBeFalsy();
    }
  });

  it.each([
    ['429', status(429), true], ['500', status(500), true], ['503', status(503), true], ['a dropped connection', drop, true],
    ['400', status(400), false], ['401', status(401), false], ['403', status(403), false], ['404', status(404), false],
  ])('marks %s as an outage only when it is one', async (_n, reply, outage) => {
    chat.replies.push(reply);
    const r = await ask(openai());
    expect(r).toMatchObject({ ok: false, reason: 'unavailable' });
    expect(r.ok === false && r.outage === true).toBe(outage);
  });

  it('marks a timeout as an outage, and invalid output as not one', async () => {
    chat.replies.push(hang);
    const t = await ask(openai({ timeoutMs: 300 }));
    expect(t).toMatchObject({ ok: false, reason: 'unavailable', outage: true, detail: 'OpenAI did not answer within 300 ms' });
    chat.replies.push(completion({ wrong: true }));
    const v = await ask(openai());
    expect(v).toMatchObject({ ok: false, reason: 'invalid_output' });
    expect(v.ok === false && v.outage).toBeFalsy();
  });

  it('refuses an http endpoint, credentials in the endpoint and a missing key', () => {
    expect(() => new OpenAiProvider('m', 'r1', hosted({ endpoint: 'http://api.example.invalid/v1/chat/completions' }))).toThrow(/https/);
    expect(() => new OpenAiProvider('m', 'r1', hosted({ endpoint: 'https://u:p@api.example.invalid/v1/chat/completions' }))).toThrow(/credentials/);
    expect(() => new OpenAiProvider('m', 'r1', hosted({ apiKey: '' }))).toThrow(/API key/);
    expect(() => new OpenAiProvider(' ', 'r1', hosted())).toThrow(/model name/);
  });
});

describe('Hetzner Inference API provider (OpenAI-compatible; unverified against Hetzner\'s documentation)', () => {
  it('sends its own key, max_tokens and temperature 0, with the configured output constraint', async () => {
    chat.replies.push(completion(ok), completion(ok));
    const p = hetzner();
    expect(p.name).toBe('hetzner');
    expect(await ask(p)).toMatchObject({ ok: true, output: ok, model: 'sim-hetzner-model' });
    expect(chat.received[0]!.headers.authorization).toBe(`Bearer ${HETZNER_KEY}`);
    expect(chat.received[0]!.body).toMatchObject({ model: 'sim-hetzner-model', max_tokens: 4000, temperature: 0, response_format: { type: 'json_schema' } });
    await ask(hetzner({ structuredOutput: 'json_object' }));
    expect(chat.received[1]!.body.response_format).toEqual({ type: 'json_object' });
  });

  it('marks overload as an outage and a refusal as a refusal', async () => {
    chat.replies.push(status(503), completion(null, { refusal: 'no' }));
    expect(await ask(hetzner())).toMatchObject({ ok: false, outage: true, detail: 'The Hetzner Inference API failed (HTTP 503)' });
    expect(await ask(hetzner())).toMatchObject({ ok: false, reason: 'refused' });
  });
});

describe('Anthropic provider through the official SDK, against a Messages API simulator', () => {
  it('sends the configured model with its key and returns the validated answer', async () => {
    anth.replies.push(message(ok, { usage: { input_tokens: 500, output_tokens: 60 } }));
    const r = await ask(anthropic());
    expect(r).toEqual({ ok: true, output: ok, model: 'sim-claude-model', inputTokens: 500, outputTokens: 60 });
    const got = anth.received[0]!;
    expect(got.path).toMatch(/^\/v1\/messages/);
    expect(got.headers.authorization ?? got.headers['x-api-key']).toMatch(new RegExp(`^(Bearer )?${ANTHROPIC_KEY}$`));
    expect(got.body).toMatchObject({ model: 'sim-claude-model', system: 'THYRON instructions', messages: [{ role: 'user', content: 'the task' }],
      output_config: { effort: 'medium', format: { type: 'json_schema' } } });
  });

  it('reports a refusal as a refusal, never an outage', async () => {
    anth.replies.push(message('', { stop: 'refusal' }));
    const r = await ask(anthropic());
    expect(r).toMatchObject({ ok: false, reason: 'refused' });
    expect(r.ok === false && r.outage).toBeFalsy();
  });

  it.each([
    ['529 overloaded', anthropicError(529, 'overloaded_error'), true], ['500', anthropicError(500, 'api_error'), true],
    ['429 rate limited', anthropicError(429, 'rate_limit_error'), true], ['400 invalid request', anthropicError(400, 'invalid_request_error'), false],
    ['401 authentication', anthropicError(401, 'authentication_error'), false], ['404 unknown model', anthropicError(404, 'not_found_error'), false],
  ])('marks %s as an outage only when it is one', async (_n, reply, outage) => {
    anth.replies.push(reply);
    const r = await ask(anthropic());
    expect(r).toMatchObject({ ok: false, reason: 'unavailable' });
    expect(r.ok === false && r.outage === true).toBe(outage);
  });

  it('marks an unreachable API and a timeout as outages', async () => {
    const gone = new AnthropicProvider('m', 'r1', { effort: 'low', fallbacks: false,
      client: new Anthropic({ apiKey: ANTHROPIC_KEY, baseURL: 'http://127.0.0.1:9', maxRetries: 0, timeout: 1000 }) });
    expect(await ask(gone)).toMatchObject({ ok: false, reason: 'unavailable', outage: true, detail: 'The provider could not be reached' });
    anth.replies.push(hang);
    const slow = new AnthropicProvider('m', 'r1', { effort: 'low', fallbacks: false,
      client: new Anthropic({ apiKey: ANTHROPIC_KEY, baseURL: anth.url, maxRetries: 0, timeout: 300 }) });
    expect(await ask(slow)).toMatchObject({ ok: false, reason: 'unavailable', outage: true });
  });
});

describe('provider chain', () => {
  const scripted = (name: string, region: string) => new ScriptedProvider(region, { input: 10, output: 5 }, name);

  it('moves to the next provider on an outage and names the one that served', async () => {
    const a = scripted('anthropic', 'r1').answer('OUTAGE');
    const b = scripted('openai', 'r1').answer(ok);
    const r = await new ProviderChain([a, b]).generate({ system: 's', user: 'u', schema, maxTokens: 10 }, ['r1']);
    expect(r).toMatchObject({ ok: true, output: ok, servedBy: { provider: 'openai', model: 'scripted', region: 'r1' } });
    expect(r.attempts.map((x) => `${x.position}:${x.provider}:${x.outcome}`)).toEqual(['1:anthropic:outage', '2:openai:served']);
  });

  it.each([['a refusal', 'REFUSE', 'refused'], ['invalid output', { wrong: 1 }, 'failed']])('never moves on after %s', async (_n, answer, outcome) => {
    const a = scripted('anthropic', 'r1').answer(answer);
    const b = scripted('openai', 'r1').answer(ok);
    const r = await new ProviderChain([a, b]).generate({ system: 's', user: 'u', schema, maxTokens: 10 }, ['r1']);
    expect(r.ok).toBe(false);
    expect(r.servedBy).toBeNull();
    expect(r.attempts.map((x) => x.outcome)).toEqual([outcome]);
    expect(b.calls).toHaveLength(0);
  });

  it('never moves on after refused credentials or a rejected request (real adapters)', async () => {
    chat.replies.push(status(401), completion(ok));
    const b = scripted('hetzner', 'eu-test-1').answer(ok);
    const r = await new ProviderChain([openai(), b]).generate({ system: 's', user: 'u', schema, maxTokens: 10 }, ['eu-test-1']);
    expect(r).toMatchObject({ ok: false, reason: 'unavailable', detail: 'OpenAI refused THYRON\'s credentials' });
    expect(b.calls).toHaveLength(0);
  });

  it('never sends a task to a provider whose region is not permitted', async () => {
    const a = scripted('anthropic', 'r1').answer('OUTAGE');
    const outside = scripted('hetzner', 'outside').answer(ok);
    const c = scripted('openai', 'r2').answer(ok);
    const r = await new ProviderChain([a, outside, c]).generate({ system: 's', user: 'u', schema, maxTokens: 10 }, ['r1', 'r2']);
    expect(r).toMatchObject({ ok: true, servedBy: { provider: 'openai', region: 'r2' } });
    expect(r.attempts.map((x) => `${x.provider}:${x.outcome}`)).toEqual(['anthropic:outage', 'hetzner:not_permitted', 'openai:served']);
    expect(outside.calls).toHaveLength(0);
  });

  it('fails closed when no provider is permitted, calling none', async () => {
    const a = scripted('anthropic', 'r1').answer(ok);
    const r = await new ProviderChain([a]).generate({ system: 's', user: 'u', schema, maxTokens: 10 }, ['elsewhere']);
    expect(r).toMatchObject({ ok: false, reason: 'unavailable', servedBy: null });
    expect(r.ok === false && r.detail).toMatch(/^ai\.no_permitted_provider: /);
    expect(a.calls).toHaveLength(0);
  });

  it('fails with a clear reason when every permitted provider is out; one provider keeps its own reason', async () => {
    const r = await new ProviderChain([scripted('anthropic', 'r1').answer('OUTAGE'), scripted('openai', 'r1').answer('OUTAGE')])
      .generate({ system: 's', user: 'u', schema, maxTokens: 10 }, ['r1']);
    expect(r.ok === false && r.detail).toMatch(/^ai\.providers_unavailable: every permitted AI provider is unavailable \(2 asked\)/);
    const one = await new ProviderChain([scripted('anthropic', 'r1').answer('OUTAGE')]).generate({ system: 's', user: 'u', schema, maxTokens: 10 }, ['r1']);
    expect(one).toMatchObject({ ok: false, detail: 'The provider could not be reached', outage: true });
  });

  it('stops when the call is cancelled', async () => {
    const a = scripted('anthropic', 'r1').answer('OUTAGE');
    const b = scripted('openai', 'r1').answer(ok);
    const ctl = new AbortController();
    const aborting: LlmProvider = { name: a.name, model: a.model, region: a.region,
      generate: (async (q: GenerateRequest<z.ZodType>) => { ctl.abort(); return a.generate(q); }) as LlmProvider['generate'] };
    const chainP = new ProviderChain([aborting, b]);
    const r = await chainP.generate({ system: 's', user: 'u', schema, maxTokens: 10, signal: ctl.signal }, ['r1']);
    expect(r.ok).toBe(false);
    expect(b.calls).toHaveLength(0);
  });

  it('refuses an empty chain and a provider listed twice', () => {
    expect(() => new ProviderChain([])).toThrow(/at least one/);
    expect(() => new ProviderChain([scripted('openai', 'r1'), scripted('openai', 'r2')])).toThrow(/twice/);
  });

  it('counts gateway calls by provider, region, outcome and country, fallbacks served and calls no provider could serve', async () => {
    const m = new MetricsRegistry();
    const chain = new ProviderChain([scripted('anthropic', 'r1').answer('OUTAGE', 'OUTAGE'), scripted('openai', 'r1').answer(ok, 'OUTAGE')]);
    const q = { system: 's', user: 'u', schema, maxTokens: 10 };
    recordGatewayMetrics(m, await chain.generate(q, ['r1']), 'ZZ');
    recordGatewayMetrics(m, await chain.generate(q, ['r1']), 'ZZ');
    recordGatewayMetrics(m, await chain.generate(q, ['none']), 'YY');
    const out = m.render();
    const l = (o: Record<string, string>) => Object.keys(o).sort().map((k) => `${k}="${o[k]}"`).join(',');
    expect(out).toContain(`thyron_ai_gateway_requests_total{${l({ national_environment: 'ZZ', outcome: 'error', provider: 'anthropic', provider_region: 'r1', result: 'outage' })}} 2`);
    expect(out).toContain(`thyron_ai_gateway_requests_total{${l({ national_environment: 'ZZ', outcome: 'allowed', provider: 'openai', provider_region: 'r1', result: 'served' })}} 1`);
    expect(out).toContain(`thyron_ai_gateway_requests_total{${l({ national_environment: 'YY', outcome: 'blocked_residency', provider: 'openai', provider_region: 'r1', result: 'not_permitted' })}} 1`);
    expect(out).toContain(`thyron_ai_provider_fallback_served_total{${l({ national_environment: 'ZZ', provider: 'openai', provider_region: 'r1' })}} 1`);
    expect(out).toContain(`thyron_ai_provider_unavailable_total{${l({ national_environment: 'ZZ', reason: 'providers_unavailable' })}} 1`);
    expect(out).toContain(`thyron_ai_provider_unavailable_total{${l({ national_environment: 'YY', reason: 'no_permitted_provider' })}} 1`);
  });
});

// ---------------------------------------------------------------- configuration
const base = { DATABASE_URL: 'postgres://h/db', OIDC_ISSUER: 'https://idp.test/', OIDC_AUDIENCE: 'thyron-api', OIDC_JWKS_URI: 'https://idp.test/jwks',
  WORKER_DATABASE_URL: 'postgres://w/db' };
const keys = { ANTHROPIC_API_KEY: ANTHROPIC_KEY, OPENAI_API_KEY: OPENAI_KEY, HETZNER_INFERENCE_API_KEY: HETZNER_KEY };
const full = { ...base, ...keys, AI_PROVIDER: 'anthropic', AI_MODEL: 'sim-claude-model', AI_PROVIDER_REGION: 'eu-test-3',
  AI_FALLBACK_PROVIDERS: 'openai,hetzner', AI_OPENAI_MODEL: 'sim-openai-model', AI_OPENAI_REGION: 'eu-test-1', AI_OPENAI_ENDPOINT: 'https://openai.sim.invalid/v1/chat/completions',
  AI_HETZNER_MODEL: 'sim-hetzner-model', AI_HETZNER_REGION: 'eu-test-2', AI_HETZNER_ENDPOINT: 'https://hetzner.sim.invalid/v1/chat/completions' };
const bad = (env: Record<string, string>) => { try { loadConfig(env); return ''; } catch (e) { return (e as Error).message; } };

describe('AI provider chain configuration', () => {
  it('names no provider by default', () => {
    const c = loadConfig(base);
    expect(c.AI_PROVIDER).toBe('none');
    expect(c.AI_FALLBACK_PROVIDERS).toEqual([]);
    expect(aiChain(c)).toEqual([]);
    expect(llmChainFromConfig(c, {})).toBeNull();
  });

  it('reads the primary and its ordered fallbacks, each with its own model and region; keys never enter the configuration', () => {
    const c = loadConfig(full);
    expect(aiChain(c).map((e) => `${e.provider}:${e.model}:${e.region}:${e.primary}`))
      .toEqual(['anthropic:sim-claude-model:eu-test-3:true', 'openai:sim-openai-model:eu-test-1:false', 'hetzner:sim-hetzner-model:eu-test-2:false']);
    for (const k of Object.values(keys)) expect(JSON.stringify(c)).not.toContain(k);
  });

  it('requires each fallback\'s model, region, endpoint and key', () => {
    expect(bad({ ...full, AI_OPENAI_MODEL: '' })).toMatch(/AI_OPENAI_MODEL/);
    const { AI_HETZNER_REGION: _r, ...noRegion } = full;
    expect(bad(noRegion)).toMatch(/AI_HETZNER_REGION: required when hetzner is a fallback provider/);
    const { AI_OPENAI_ENDPOINT: _e, ...noEndpoint } = full;
    expect(bad(noEndpoint)).toMatch(/AI_OPENAI_ENDPOINT: required when openai is configured/);
    const { HETZNER_INFERENCE_API_KEY: _k, ...noKey } = full;
    expect(bad(noKey)).toMatch(/HETZNER_INFERENCE_API_KEY: required when hetzner is a fallback provider/);
    const { ANTHROPIC_API_KEY: _a, ...noPrimaryKey } = full;
    expect(bad(noPrimaryKey)).toMatch(/ANTHROPIC_API_KEY: required when AI_PROVIDER is anthropic/);
  });

  it('refuses fallbacks without a primary, a provider twice, settings for a provider not in the chain, and plain http', () => {
    expect(bad({ ...base, AI_FALLBACK_PROVIDERS: 'openai' })).toMatch(/AI_FALLBACK_PROVIDERS: needs a primary provider/);
    expect(bad({ ...full, AI_FALLBACK_PROVIDERS: 'openai,anthropic' })).toMatch(/lists a provider twice, or the primary provider/);
    expect(bad({ ...full, AI_FALLBACK_PROVIDERS: 'openai,openai' })).toMatch(/lists a provider twice/);
    expect(bad({ ...full, AI_ANTHROPIC_MODEL: 'x' })).toMatch(/AI_ANTHROPIC_MODEL: is only for anthropic as a fallback/);
    expect(bad({ ...full, AI_FALLBACK_PROVIDERS: 'mystery' })).toMatch(/AI_FALLBACK_PROVIDERS/);
    expect(bad({ ...full, AI_OPENAI_ENDPOINT: 'http://openai.sim.invalid/v1/chat/completions' })).toMatch(/AI_OPENAI_ENDPOINT: must use https/);
    expect(bad({ ...full, AI_FALLBACK_PROVIDERS: 'openai,hetzner,self_hosted,anthropic' })).toMatch(/AI_FALLBACK_PROVIDERS/);
  });

  it('refuses a fallback region outside the registration\'s AI processing locations', () => {
    expect(bad({ ...full, AI_REGISTERED_LOCATIONS: 'eu-test-3,eu-test-1' })).toMatch(/AI_HETZNER_REGION: is not one of the AI processing locations/);
    expect(bad({ ...full, AI_REGISTERED_LOCATIONS: 'eu-test-3,eu-test-1,eu-test-2' })).toBe('');
  });

  it('accepts OpenAI or Hetzner as the primary, and a self-hosted fallback with its own settings', () => {
    expect(bad({ ...base, OPENAI_API_KEY: OPENAI_KEY, AI_PROVIDER: 'openai', AI_MODEL: 'm-1', AI_PROVIDER_REGION: 'eu-test-1',
      AI_OPENAI_ENDPOINT: 'https://openai.sim.invalid/v1/chat/completions' })).toBe('');
    expect(bad({ ...full, AI_FALLBACK_PROVIDERS: 'self_hosted', AI_OPENAI_MODEL: undefined as never, AI_OPENAI_REGION: undefined as never,
      AI_HETZNER_MODEL: undefined as never, AI_HETZNER_REGION: undefined as never, AI_SELF_HOSTED_MODEL: 'local/model:1', AI_SELF_HOSTED_REGION: 'in-country-1',
      AI_SELF_HOSTED_ENDPOINT: 'https://inference.test.invalid/v1/chat/completions', AI_REGISTERED_LOCATIONS: 'eu-test-3,in-country-1' })).toBe('');
  });
});

describe('the chain built from configuration, against the simulators', () => {
  it('serves through the fallbacks in order and never logs a key, a prompt or an answer', async () => {
    const lines: string[] = [];
    const logger = createLogger({ service: 'core-api', level: 'info', destination: new Writable({ write(c, _e, cb) { lines.push(c.toString()); cb(); } }) });
    const cfg = loadConfig({ ...full, AI_OPENAI_ENDPOINT: chat.url, AI_HETZNER_ENDPOINT: chat.url, AI_HOSTED_MAX_RETRIES: '0', AI_HOSTED_TIMEOUT_MS: '2000' });
    const saved = { key: process.env.ANTHROPIC_API_KEY, url: process.env.ANTHROPIC_BASE_URL, ca: process.env.NODE_EXTRA_CA_CERTS };
    process.env.ANTHROPIC_API_KEY = ANTHROPIC_KEY;
    process.env.ANTHROPIC_BASE_URL = anth.url;
    let chain: ProviderChain;
    try {
      chain = llmChainFromConfig(cfg, { ...process.env, ...keys }, logger)!;
    } finally {
      if (saved.key === undefined) delete process.env.ANTHROPIC_API_KEY; else process.env.ANTHROPIC_API_KEY = saved.key;
      if (saved.url === undefined) delete process.env.ANTHROPIC_BASE_URL; else process.env.ANTHROPIC_BASE_URL = saved.url;
    }
    closers.push(chain);
    expect(chain.providers.map((p) => `${p.name}@${p.region}`)).toEqual(['anthropic@eu-test-3', 'openai@eu-test-1', 'hetzner@eu-test-2']);
    // The hosted providers trust the simulator's certificate (a deployment would use the public CAs).
    for (const p of chain.providers.slice(1)) (p as unknown as { agent: { options: { ca?: Buffer } } }).agent.options.ca = chat.ca;
    // Anthropic overloaded (the SDK retries twice), OpenAI 503 echoing its key, Hetzner answers.
    anth.replies.push(anthropicError(529, 'overloaded_error'), anthropicError(529, 'overloaded_error'), anthropicError(529, 'overloaded_error'));
    chat.replies.push(status(503, { error: { message: `bad key ${OPENAI_KEY}` } }), completion({ answer: 'the private answer', requested_tools: [] }));
    const r = await chain.generate({ system: 'the private instructions', user: 'the private brief', schema, maxTokens: 100 }, ['eu-test-1', 'eu-test-2', 'eu-test-3']);
    expect(r).toMatchObject({ ok: true, servedBy: { provider: 'hetzner', region: 'eu-test-2' } });
    expect(r.attempts.map((a) => `${a.provider}:${a.outcome}`)).toEqual(['anthropic:outage', 'openai:outage', 'hetzner:served']);
    expect(anth.received[0]!.headers.authorization ?? anth.received[0]!.headers['x-api-key']).toMatch(new RegExp(`^(Bearer )?${ANTHROPIC_KEY}$`));
    expect(chat.received.map((x) => x.headers.authorization)).toEqual([`Bearer ${OPENAI_KEY}`, `Bearer ${HETZNER_KEY}`]);
    const all = `${lines.join('\n')}\n${JSON.stringify(r)}`;
    for (const secret of [...Object.values(keys), 'the private instructions', 'the private brief']) expect(all).not.toContain(secret);
    expect(lines.join('\n')).toContain('AI provider chain configured');
  });
});
