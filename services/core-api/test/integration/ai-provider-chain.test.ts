import request from 'supertest';
import { AiChainResolver } from '../../src/ai/chain-resolver';
import { ProviderChain } from '../../src/ai/gateway';
import { HetznerInferenceProvider } from '../../src/ai/openai-compatible';
import { llmChainFromConfig } from '../../src/ai/providers-config';
import { AiRunner } from '../../src/ai/runner';
import { loadConfig } from '../../src/config/config';
import { METRICS, type MetricsRegistry } from '../../src/metrics/registry';
import { anthropicError, completion, message, startAnthropicSimulator, startChatCompletionsSimulator, status, type Simulator } from '../support/ai-simulators';
import { startHarness, W_A1, type Harness } from './harness';

// M19: AI tasks end to end through the worker with the deployment's provider
// chain built from configuration (Claude first, then OpenAI, then the Hetzner
// Inference API), each against a local simulator of its API. The fixtures'
// country allows AI processing in "test-region" only; the Hetzner fallback is
// configured in "outside-region", so no task may ever be sent to it. Keys,
// models and regions are fake.
const KEYS = { ANTHROPIC_API_KEY: 'sk-ant-fake-chain-key-0123456789', OPENAI_API_KEY: 'sk-fake-chain-openai-abcdef0123', HETZNER_INFERENCE_API_KEY: 'fake-chain-hetzner-9876543210' };
const research = { suggestions: [{ title: 'Water advice', publisher: 'District health office', url: 'https://health.testland.gov/water', why: 'Official' }], requested_tools: [] };

let h: Harness;
let anth: Simulator;
let chat: Simulator;
let chain: ProviderChain;
const http = () => request(h.app.getHttpServer());
const as = (t: string) => ({ Authorization: `Bearer ${t}`, 'X-Workspace-Id': W_A1 });
const runner = () => h.app.get(AiRunner);
async function ask() {
  return http().post('/api/v1/ai/tasks').set(as(await h.token('idp|author')))
    .send({ workspace_id: W_A1, task_type: 'source_research', input: { brief: 'Find official advice on boiling water', language: 'en' } }).expect(202);
}
async function task(id: string) { return (await http().get(`/api/v1/ai/tasks/${id}`).set(as(await h.token('idp|author'))).expect(200)).body.data; }
async function steps(id: string) { return (await http().get(`/api/v1/ai/tasks/${id}/steps`).set(as(await h.token('idp|author'))).expect(200)).body.data; }
async function calls(id: string) {
  return (await h.admin.query(`SELECT call_no, position, provider, model, region, outcome, reason FROM ai.provider_calls WHERE task_id = $1 ORDER BY id`, [id])).rows;
}
const hetznerCalls = () => chat.received.filter((r) => r.headers.authorization === `Bearer ${KEYS.HETZNER_INFERENCE_API_KEY}`);

beforeAll(async () => {
  anth = await startAnthropicSimulator();
  chat = await startChatCompletionsSimulator();
  // Built from configuration exactly as a deployment builds it.
  const config = loadConfig({ DATABASE_URL: 'postgres://h/db', OIDC_ISSUER: 'https://idp.test/', OIDC_AUDIENCE: 'thyron-api', OIDC_JWKS_URI: 'https://idp.test/jwks',
    WORKER_DATABASE_URL: 'postgres://w/db', ...KEYS,
    AI_PROVIDER: 'anthropic', AI_MODEL: 'sim-claude-model', AI_PROVIDER_REGION: 'test-region',
    AI_FALLBACK_PROVIDERS: 'hetzner,openai',
    AI_HETZNER_MODEL: 'sim-hetzner-model', AI_HETZNER_REGION: 'outside-region', AI_HETZNER_ENDPOINT: chat.url,
    AI_OPENAI_MODEL: 'sim-openai-model', AI_OPENAI_REGION: 'test-region', AI_OPENAI_ENDPOINT: chat.url,
    AI_HOSTED_MAX_RETRIES: '0', AI_HOSTED_TIMEOUT_MS: '3000', AI_FALLBACKS: 'false' });
  const saved = { key: process.env.ANTHROPIC_API_KEY, url: process.env.ANTHROPIC_BASE_URL };
  process.env.ANTHROPIC_API_KEY = KEYS.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_BASE_URL = anth.url;
  try {
    chain = llmChainFromConfig(config, { ...KEYS })!;
  } finally {
    if (saved.key === undefined) delete process.env.ANTHROPIC_API_KEY; else process.env.ANTHROPIC_API_KEY = saved.key;
    if (saved.url === undefined) delete process.env.ANTHROPIC_BASE_URL; else process.env.ANTHROPIC_BASE_URL = saved.url;
  }
  // The hosted providers trust the simulator's own certificate (a deployment uses the public CAs).
  for (const p of chain.providers.slice(1)) (p as unknown as { agent: { options: { ca?: Buffer } } }).agent.options.ca = chat.ca;
  h = await startHarness({ llm: chain, env: { AI_RUN_ON_REQUEST: 'false' } });
});
afterAll(async () => {
  await h.close();
  await anth.close();
  await chat.close();
});
beforeEach(async () => {
  anth.reset();
  chat.reset();
  await h.admin.query(`UPDATE ai.tasks SET status = 'cancelled' WHERE status = 'queued'`);
});

describe('AI provider chain', () => {
  it('moves to the next permitted provider when Claude is overloaded, records who served the task and never asks the provider outside the country', async () => {
    // The SDK retries an overloaded API twice itself before the chain moves on.
    anth.replies.push(anthropicError(529, 'overloaded_error'), anthropicError(529, 'overloaded_error'), anthropicError(529, 'overloaded_error'));
    chat.replies.push(completion(research));
    const r = await ask();
    await runner().drain();
    const t = await task(r.body.data.id);
    expect(t).toMatchObject({ status: 'review_required', model_provider: 'openai', model_name: 'sim-openai-model', model_region: 'test-region' });
    expect(anth.received).toHaveLength(3);
    expect(hetznerCalls()).toHaveLength(0);
    expect(chat.received[0]!.headers.authorization).toBe(`Bearer ${KEYS.OPENAI_API_KEY}`);
    expect(await calls(r.body.data.id)).toEqual([
      { call_no: 1, position: 1, provider: 'anthropic', model: 'sim-claude-model', region: 'test-region', outcome: 'outage', reason: 'unavailable' },
      { call_no: 1, position: 2, provider: 'hetzner', model: 'sim-hetzner-model', region: 'outside-region', outcome: 'not_permitted', reason: null },
      { call_no: 1, position: 3, provider: 'openai', model: 'sim-openai-model', region: 'test-region', outcome: 'served', reason: null },
    ]);
    // The customer sees which provider processed the task and which were asked.
    const gen = (await steps(r.body.data.id)).find((s: { step: string }) => s.step === 'model.generate');
    expect(gen.detail).toMatchObject({ provider: 'openai', region: 'test-region', fallback: true,
      providers: [{ provider: 'anthropic', outcome: 'outage' }, { provider: 'hetzner', outcome: 'not_permitted' }, { provider: 'openai', outcome: 'served' }] });
    const metrics = h.app.get<MetricsRegistry>(METRICS).render();
    expect(metrics).toContain('thyron_ai_provider_fallback_served_total{national_environment="ZZ",provider="openai",provider_region="test-region"} 1');
    expect(metrics).toContain('thyron_ai_gateway_requests_total{national_environment="ZZ",outcome="error",provider="anthropic",provider_region="test-region",result="outage"} 1');
    expect(metrics).toContain('thyron_ai_gateway_requests_total{national_environment="ZZ",outcome="blocked_residency",provider="hetzner",provider_region="outside-region",result="not_permitted"} 1');
  });

  it('is served by Claude when it answers, with nothing sent to the fallbacks', async () => {
    anth.replies.push(message(research));
    const r = await ask();
    await runner().drain();
    expect(await task(r.body.data.id)).toMatchObject({ status: 'review_required', model_provider: 'anthropic', model_name: 'sim-claude-model' });
    expect(chat.received).toHaveLength(0);
    expect((await calls(r.body.data.id)).map((c) => c.outcome)).toEqual(['served']);
  });

  it('does not pass a refused task on to another provider', async () => {
    anth.replies.push(message('', { stop: 'refusal' }));
    const r = await ask();
    await runner().drain();
    expect(await task(r.body.data.id)).toMatchObject({ status: 'failed', error: 'the model declined the request', model_provider: 'anthropic' });
    expect(chat.received).toHaveLength(0);
    expect((await calls(r.body.data.id)).map((c) => `${c.provider}:${c.outcome}`)).toEqual(['anthropic:refused']);
  });

  it('does not pass a rejected request on either', async () => {
    anth.replies.push(anthropicError(400, 'invalid_request_error'));
    const r = await ask();
    await runner().drain();
    expect(await task(r.body.data.id)).toMatchObject({ status: 'failed', error: 'The provider rejected the request' });
    expect(chat.received).toHaveLength(0);
  });

  it('fails closed with a clear reason when every permitted provider is out, still never asking the one outside the country', async () => {
    anth.replies.push(anthropicError(500, 'api_error'), anthropicError(500, 'api_error'), anthropicError(500, 'api_error'));
    chat.replies.push(status(503));
    const r = await ask();
    await runner().drain();
    const t = await task(r.body.data.id);
    expect(t.status).toBe('failed');
    expect(t.error).toMatch(/^ai\.providers_unavailable: every permitted AI provider is unavailable \(2 asked\)/);
    expect(hetznerCalls()).toHaveLength(0);
    const ev = (await h.admin.query(`SELECT payload FROM events.outbox WHERE aggregate_id = $1 AND event_type = 'ai.task.failed'`, [r.body.data.id])).rows[0];
    expect(ev.payload.error_code).toBe('ai.providers_unavailable');
    expect(h.app.get<MetricsRegistry>(METRICS).render()).toMatch(/thyron_ai_provider_unavailable_total\{national_environment="ZZ",reason="providers_unavailable"\} [1-9]/);
  });

  it('refuses to start a task when no configured provider is in a permitted region, calling none', async () => {
    const outside = new HetznerInferenceProvider('sim-hetzner-model', 'outside-region',
      { endpoint: chat.url, ca: chat.ca, apiKey: KEYS.HETZNER_INFERENCE_API_KEY, timeoutMs: 1000, maxTokens: 1000, maxRetries: 0, structuredOutput: 'json_schema' });
    const r = await ask();
    const swapped = runner() as unknown as { llm: unknown };
    const original = swapped.llm;
    swapped.llm = AiChainResolver.fromChain(new ProviderChain([outside]));
    try { await runner().drain(); } finally { swapped.llm = original; outside.close(); }
    const t = await task(r.body.data.id);
    expect(t.status).toBe('failed');
    expect(t.error).toContain('ai.region_not_allowed');
    expect(chat.received).toHaveLength(0);
  });

  it('never writes a provider key to the logs', async () => {
    const all = h.logs.join('\n');
    for (const k of Object.values(KEYS)) expect(all).not.toContain(k);
  });
});
