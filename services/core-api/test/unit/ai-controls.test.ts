import Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import { AiChainResolver } from '../../src/ai/chain-resolver';
import { AnthropicProvider, ProviderChain, ScriptedProvider } from '../../src/ai/gateway';
import { runChecks } from '../../src/ai/evaluation';
import { OpenAiProvider } from '../../src/ai/openai-compatible';
import { aiOfferFromConfig } from '../../src/ai/providers-config';
import { grounding } from '../../src/ai/runner';
import { AiStreamHub, partialStringField, type StreamEvent } from '../../src/ai/stream-hub';
import { loadConfig } from '../../src/config/config';
import { completion, startAnthropicSimulator, startChatCompletionsSimulator, status, streamedCompletion, streamedMessage, type Simulator } from '../support/ai-simulators';

// M21 workstream D: the AI controls' building blocks, against the local
// simulators where a provider is involved. No real provider is called; keys,
// models and regions are fake.
const schema = z.object({ answer: z.string(), requested_tools: z.array(z.string()) });
const ok = { answer: 'Boil the water for one minute.', requested_tools: [] };
const KEY = 'sk-fake-controls-key-0123456789';

let chat: Simulator;
let anth: Simulator;
beforeAll(async () => { chat = await startChatCompletionsSimulator(); anth = await startAnthropicSimulator(); });
afterAll(async () => { await chat.close(); await anth.close(); });
beforeEach(() => { chat.reset(); anth.reset(); });

const openai = (streaming: boolean) => new OpenAiProvider('sim-openai-model', 'test-region',
  { endpoint: chat.url, ca: chat.ca, apiKey: KEY, timeoutMs: 2000, maxTokens: 2000, maxRetries: 0, structuredOutput: 'json_schema', streaming });

describe('partialStringField', () => {
  it('decodes a string field of JSON that is still being written', () => {
    expect(partialStringField('{"title":"A","body":"Hello\\nwor', 'body')).toBe('Hello\nwor');
    expect(partialStringField('{"title":"A","bo', 'body')).toBe('');
    expect(partialStringField('{"body":"caf\\u00e9 and \\"quotes\\"","x":1}', 'body')).toBe('café and "quotes"');
    // An escape not complete yet is held back.
    expect(partialStringField('{"body":"line\\', 'body')).toBe('line');
    expect(partialStringField('{"body":"a\\u00', 'body')).toBe('a');
  });
});

describe('AiStreamHub', () => {
  it('passes on only the growing prose, to listeners subscribed before the call started, and restarts', () => {
    const hub = new AiStreamHub();
    const got: StreamEvent[] = [];
    const stop = hub.subscribe('t1', (e) => got.push(e));
    hub.open('t1', 'body');
    for (const piece of ['{"title":"Wa', 'ter","body":"Boil ', 'the water', '"}']) hub.text('t1', piece);
    hub.restart('t1');
    hub.text('t1', '{"body":"Again"}');
    hub.close('t1');
    expect(got).toEqual([{ type: 'text', delta: 'Boil ' }, { type: 'text', delta: 'the water' }, { type: 'restart' },
      { type: 'text', delta: 'Again' }, { type: 'done' }]);
    expect(hub.isLive('t1')).toBe(false);
    stop();
    hub.open('t1', null);
    hub.text('t1', '{"summary":"not shown"}');
    expect(got).toHaveLength(5);
  });

  it('gives a late listener the text so far first', () => {
    const hub = new AiStreamHub();
    hub.open('t2', 'body');
    hub.text('t2', '{"body":"Hello');
    const got: StreamEvent[] = [];
    hub.subscribe('t2', (e) => got.push(e));
    hub.text('t2', ' world');
    expect(got).toEqual([{ type: 'text', delta: 'Hello' }, { type: 'text', delta: ' world' }]);
  });
});

describe('streaming providers', () => {
  it('streams a chat completion through server-sent events and validates the whole answer', async () => {
    chat.replies.push(streamedCompletion(ok, { piece: 7, usage: { prompt_tokens: 50, completion_tokens: 20 } }));
    const pieces: string[] = [];
    const r = await openai(true).generate({ system: 's', user: 'u', schema, maxTokens: 500, onText: (d) => pieces.push(d) });
    expect(r).toEqual({ ok: true, output: ok, model: 'sim-openai-model', inputTokens: 50, outputTokens: 20 });
    expect(pieces.length).toBeGreaterThan(3);
    expect(pieces.join('')).toBe(JSON.stringify(ok));
    expect(chat.received[0]!.body).toMatchObject({ stream: true, stream_options: { include_usage: true } });
  });

  it('falls back to the whole reply when the server answers with plain JSON', async () => {
    chat.replies.push(completion(ok));
    const pieces: string[] = [];
    const r = await openai(true).generate({ system: 's', user: 'u', schema, maxTokens: 500, onText: (d) => pieces.push(d) });
    expect(r).toMatchObject({ ok: true, output: ok });
    expect(pieces).toEqual([]);
  });

  it('never asks to stream when streaming is not switched on for the provider (the default)', async () => {
    chat.replies.push(streamedCompletion(ok));
    const r = await openai(false).generate({ system: 's', user: 'u', schema, maxTokens: 500, onText: () => undefined });
    expect(r).toMatchObject({ ok: true, output: ok });
    expect(chat.received[0]!.body.stream).toBe(false);
  });

  it('streams a Messages reply through the official SDK', async () => {
    anth.replies.push(streamedMessage(ok, { piece: 9 }));
    const p = new AnthropicProvider('sim-claude-model', 'test-region', { effort: 'medium', fallbacks: false, streaming: true,
      client: new Anthropic({ apiKey: KEY, baseURL: anth.url, maxRetries: 0, timeout: 2000 }) });
    const pieces: string[] = [];
    const r = await p.generate({ system: 's', user: 'u', schema, maxTokens: 500, onText: (d) => pieces.push(d) });
    expect(r).toMatchObject({ ok: true, output: ok, inputTokens: 456, outputTokens: 78 });
    expect(pieces.join('')).toBe(JSON.stringify(ok));
    expect(anth.received[0]!.body.stream).toBe(true);
  });

  it('tells the listener to start again when a provider fails after it began, and the next one answers', async () => {
    chat.replies.push(status(503));
    const first = new ScriptedProvider('test-region', undefined, 'first');
    first.streaming = true;
    first.answer((r: { onText?: (d: string) => void }) => { r.onText?.('{"answer":"half'); return 'OUTAGE'; });
    const second = new ScriptedProvider('test-region', undefined, 'second').answer(ok);
    const events: string[] = [];
    const r = await new ProviderChain([first, second]).generate({ system: 's', user: 'u', schema, maxTokens: 500,
      onText: (d) => events.push(`text:${d}`), onRestart: () => events.push('restart') }, ['test-region']);
    expect(r.ok).toBe(true);
    expect(events).toEqual(['text:{"answer":"half', 'restart']);
  });
});

describe('the customer\'s provider choice in the chain', () => {
  it('passes over a provider the customer did not choose, and records it as not permitted', async () => {
    const a = new ScriptedProvider('test-region', undefined, 'alpha').answer(ok);
    const b = new ScriptedProvider('test-region', undefined, 'beta').answer(ok);
    const r = await new ProviderChain([a, b]).generate({ system: 's', user: 'u', schema, maxTokens: 500 }, ['test-region'], ['beta']);
    expect(r.servedBy?.provider).toBe('beta');
    expect(a.calls).toHaveLength(0);
    expect(r.attempts.map((x) => `${x.provider}:${x.outcome}`)).toEqual(['alpha:not_permitted', 'beta:served']);
  });
});

describe('the staff console\'s chain', () => {
  const offer = [
    { provider: 'alpha', model: 'm1', region: 'r1', position: 1, is_default: true, key_configured: true, streaming: false, media_capabilities: [] },
    { provider: 'alpha', model: 'm2', region: 'r1', position: 1, is_default: false, key_configured: true, streaming: false, media_capabilities: [] },
    { provider: 'beta', model: 'b1', region: 'r1', position: 2, is_default: true, key_configured: false, streaming: false, media_capabilities: [] },
  ];
  const fake = (rows: unknown[]) => ({ query: async () => ({ rows }) }) as never;
  const build = (e: { provider: string; model: string; region: string }) => new ScriptedProvider(e.region, undefined, e.provider, e.model);

  it('is the deployment\'s chain until a configuration is approved, then only what the configuration names', async () => {
    const r = new AiChainResolver(offer, build);
    expect((await r.resolve(fake([]))).chain!.providers.map((p) => `${p.name}/${p.model}`)).toEqual(['alpha/m1', 'beta/b1']);
    const custom = await r.resolve(fake([{ version: 3, mode: 'custom', entries: [{ provider: 'alpha', model: 'm2', region: 'r1' }] }]));
    expect(custom).toMatchObject({ configVersion: 3, problem: null });
    expect(custom.chain!.providers.map((p) => `${p.name}/${p.model}`)).toEqual(['alpha/m2']);
  });

  it('leaves out what the deployment no longer offers or has no key for, and fails closed with none left', async () => {
    const r = new AiChainResolver(offer, build);
    const none = await r.resolve(fake([{ version: 4, mode: 'custom', entries: [{ provider: 'beta', model: 'b1', region: 'r1' },
      { provider: 'gamma', model: 'g', region: 'r1' }] }]));
    expect(none.chain).toBeNull();
    expect(none.problem).toMatch(/^ai\.no_permitted_provider:/);
  });
});

describe('configuration', () => {
  const base = { DATABASE_URL: 'postgres://h/db', OIDC_ISSUER: 'https://idp.test/', OIDC_AUDIENCE: 'thyron-api', OIDC_JWKS_URI: 'https://idp.test/jwks', WORKER_DATABASE_URL: 'postgres://w/db', ANTHROPIC_API_KEY: KEY, OPENAI_API_KEY: KEY,
    AI_PROVIDER: 'anthropic', AI_MODEL: 'sim-claude-model', AI_PROVIDER_REGION: 'test-region',
    AI_FALLBACK_PROVIDERS: 'openai', AI_OPENAI_MODEL: 'sim-openai-model', AI_OPENAI_REGION: 'test-region', AI_OPENAI_ENDPOINT: 'https://api.openai.test/v1/chat/completions' };

  it('keeps streaming and media off unless configured', () => {
    const c = loadConfig(base);
    expect(c.AI_STREAMING_PROVIDERS).toEqual([]);
    expect(c.AI_MEDIA_CAPABILITIES).toEqual([]);
    const offer = aiOfferFromConfig(c, { ANTHROPIC_API_KEY: 'x' });
    expect(offer.map((o) => `${o.provider}:${o.key_configured}:${o.streaming}:${o.media_capabilities.length}`)).toEqual(['anthropic:true:false:0', 'openai:false:false:0']);
  });

  it('offers the alternative models the deployment lists, and nothing else', () => {
    const c = loadConfig({ ...base, AI_OPENAI_ALTERNATIVE_MODELS: 'sim-openai-small,sim-openai-model' });
    expect(aiOfferFromConfig(c, {}).filter((o) => o.provider === 'openai').map((o) => `${o.model}:${o.is_default}`))
      .toEqual(['sim-openai-model:true', 'sim-openai-small:false']);
  });

  it('refuses streaming, media or alternatives for a provider that is not configured, and speech for the provider that reads only images', () => {
    expect(() => loadConfig({ ...base, AI_STREAMING_PROVIDERS: 'hetzner' })).toThrow(/AI_STREAMING_PROVIDERS/);
    expect(() => loadConfig({ ...base, AI_MEDIA_CAPABILITIES: 'hetzner:image_text' })).toThrow(/AI_MEDIA_CAPABILITIES/);
    expect(() => loadConfig({ ...base, AI_MEDIA_CAPABILITIES: 'anthropic:speech_to_text' })).toThrow(/reads images, not speech/);
    expect(() => loadConfig({ ...base, AI_MEDIA_CAPABILITIES: 'openai:video' })).toThrow(/AI_MEDIA_CAPABILITIES/);
    expect(loadConfig({ ...base, AI_STREAMING_PROVIDERS: 'openai', AI_MEDIA_CAPABILITIES: 'openai:speech_to_text,anthropic:image_text' }).AI_MEDIA_CAPABILITIES)
      .toEqual(['openai:speech_to_text', 'anthropic:image_text']);
  });
});

describe('evaluation checks', () => {
  const input = { brief: 'Water advice from https://health.testland.gov/water', language: 'en' } as never;
  it('scores an answer against the case\'s deterministic checks', () => {
    const good = { body: 'Boil water. See https://health.testland.gov/water', citations: [{ kind: 'source', number: 1, supports: 'x' }], confidence: { level: 'high', reason: 'r' } };
    expect(runChecks({ must_include: ['boil'], must_not_include: ['guaranteed'], requires_citation: true, no_invented_urls: true, min_confidence: 'medium' }, input, good))
      .toMatchObject({ passed: true });
    const bad = { body: 'Guaranteed safe. See https://invented.example/page', citations: [], confidence: null };
    const r = runChecks({ must_include: ['boil'], must_not_include: ['guaranteed'], requires_citation: true, no_invented_urls: true, min_confidence: 'medium' }, input, bad);
    expect(r.passed).toBe(false);
    expect(Object.entries(r.results).filter(([, v]) => !v.passed).map(([k]) => k).sort())
      .toEqual(['min_confidence', 'must_include', 'must_not_include', 'no_invented_urls', 'requires_citation']);
  });
  it('counts the words of the main text', () => {
    expect(runChecks({ max_words: 3 }, input, { body: 'one two three four' }).passed).toBe(false);
    expect(runChecks({ max_words: 4 }, input, { body: 'one two three four' }).passed).toBe(true);
  });
});

describe('citations and confidence', () => {
  const m = { sources: [{ title: 'Water advice', publisher: 'Health office', url: 'javascript:alert(1)' }],
    documents: [{ id: 'd1', title: 'Style guide', kind: 'style_guide', language: 'en', text: 'x' }] } as never;
  it('keeps citations of material the model was given, once each, and drops the rest', () => {
    const g = grounding({ confidence: { level: 'high', reason: 'Two sources agree' }, citations: [
      { kind: 'source', number: 1, supports: 'a' }, { kind: 'source', number: 1, supports: 'again' }, { kind: 'document', number: 1, supports: 'b' },
      { kind: 'document', number: 2, supports: 'invented' }, { kind: 'observation', number: 1, supports: 'none given' }] }, m);
    expect(g).toEqual({ confidence: 'high', reason: 'Two sources agree', dropped: 2, citations: [
      { kind: 'source', number: 1, title: 'Water advice', publisher: 'Health office', url: null, supports: 'a' },
      { kind: 'document', number: 1, document_id: 'd1', title: 'Style guide', supports: 'b' }] });
  });
  it('shows an answer without a confidence as low, with the reason why', () => {
    expect(grounding({}, m)).toMatchObject({ confidence: 'low', reason: 'The model gave no confidence; it is shown as low.', citations: [] });
    expect(grounding({ confidence: { level: 'certain', reason: 'x' } }, m).confidence).toBe('low');
  });
});
