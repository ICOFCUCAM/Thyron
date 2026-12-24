import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { ProviderChain } from '../../src/ai/gateway';
import { AiChainResolver } from '../../src/ai/chain-resolver';
import { AiRunner } from '../../src/ai/runner';
import { SelfHostedProvider } from '../../src/ai/self-hosted';
import { selfHostedFromConfig } from '../../src/ai/self-hosted-config';
import { loadConfig } from '../../src/config/config';
import { startHarness, W_A1, type Harness } from './harness';

// M14: an AI task end to end through the worker with the in-country
// (self-hosted) provider and a local fake inference server that speaks the
// chat-completions interface. The fixtures' country allows AI processing in
// "test-region" only. Names are obviously fake.
const TOKEN = 'fake-inference-token-fedcba9876543210';
type Reply = (res: ServerResponse, body: Record<string, unknown>) => void;
let server: Server;
let endpoint: string;
const replies: Reply[] = [];
const received: { auth?: string; body: Record<string, unknown> }[] = [];
const json = (res: ServerResponse, status: number, v: unknown) => { res.statusCode = status; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(v)); };
const answer = (output: unknown, usage = { prompt_tokens: 640, completion_tokens: 210 }): Reply => (res) =>
  json(res, 200, { object: 'chat.completion', model: 'test-model', choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(output) } }], usage });

let h: Harness;
let llm: SelfHostedProvider;
const ORG = 'a0000000-0000-0000-0000-0000000000a1';
const http = () => request(h.app.getHttpServer());
const as = (t: string) => ({ Authorization: `Bearer ${t}`, 'X-Workspace-Id': W_A1 });
const runner = () => h.app.get(AiRunner);
const draft = { title: 'Clinic hours', body: 'The district clinic opens at eight every weekday.', summary_of_changes: 'First draft',
  cited_sources: [{ title: 'Clinic notice', publisher: 'District health office', url: 'https://health.testland.gov/clinic' }], open_questions: [], requested_tools: [] };

async function newItem() {
  const r = await http().post('/api/v1/content').set(as(await h.token('idp|author'))).send({ workspace_id: W_A1, content_type: 'public_announcement',
    responsible_organisation_id: ORG, language: 'en', title: 'Clinic', body: 'Clinic opening hours for the district.' }).expect(201);
  return r.body.data.id as string;
}
async function ask(task_type: string, asset_id?: string) {
  return http().post('/api/v1/ai/tasks').set(as(await h.token('idp|author')))
    .send({ workspace_id: W_A1, task_type, asset_id, input: { brief: 'Tell residents when the clinic opens', language: 'en' } }).expect(202);
}
async function task(id: string) {
  return (await http().get(`/api/v1/ai/tasks/${id}`).set(as(await h.token('idp|author'))).expect(200)).body.data;
}

beforeAll(async () => {
  server = createServer((req: IncomingMessage, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as Record<string, unknown>;
      received.push({ auth: req.headers.authorization, body });
      const next = replies.shift();
      if (next) next(res, body);
      else json(res, 500, { error: 'no reply scripted' });
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/chat/completions`;
  // Built from configuration exactly as a deployment builds it.
  const config = loadConfig({ DATABASE_URL: 'postgres://h/db', OIDC_ISSUER: 'https://idp.test/', OIDC_AUDIENCE: 'thyron-api', OIDC_JWKS_URI: 'https://idp.test/jwks',
    AI_PROVIDER: 'self_hosted', AI_MODEL: 'test-model', AI_PROVIDER_REGION: 'test-region', AI_REGISTERED_LOCATIONS: 'test-region', WORKER_DATABASE_URL: 'postgres://w/db',
    AI_SELF_HOSTED_ENDPOINT: endpoint, AI_SELF_HOSTED_AUTH: 'bearer', AI_SELF_HOSTED_TOKEN: TOKEN, AI_SELF_HOSTED_TIMEOUT_MS: '3000', AI_SELF_HOSTED_MAX_RETRIES: '1' });
  llm = selfHostedFromConfig(config, { AI_SELF_HOSTED_TOKEN: TOKEN });
  h = await startHarness({ llm, env: { AI_RUN_ON_REQUEST: 'false', WORKER_SHUTDOWN_GRACE_MS: '300' } });
});
afterAll(async () => {
  await h.close();
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
});
beforeEach(() => { replies.length = 0; received.length = 0; });

describe('AI tasks on a self-hosted model', () => {
  it('runs a content draft end to end: a disclosed version waiting for a person, with the model and location recorded', async () => {
    const id = await newItem();
    replies.push(answer(draft));
    const r = await ask('content_draft', id);
    await runner().drain();
    const t = await task(r.body.data.id);
    expect(t).toMatchObject({ status: 'review_required', model_provider: 'self_hosted', model_name: 'test-model', model_region: 'test-region' });
    expect(t.usage).toMatchObject({ input_tokens: 640, output_tokens: 210 });
    const versions = (await http().get(`/api/v1/content/${id}/versions`).set(as(await h.token('idp|author'))).expect(200)).body.data;
    expect(versions.at(-1)).toMatchObject({ ai_generated: true, ai_task_id: t.id, title: 'Clinic hours' });
    // The server received THYRON's instructions as the system message, the material marked as untrusted, and the token.
    expect(received).toHaveLength(1);
    const msgs = received[0]!.body.messages as { role: string; content: string }[];
    expect(msgs[0]!.role).toBe('system');
    expect(msgs[1]!.content).toMatch(/<untrusted_[0-9a-f]{12} kind="brief">/);
    expect(received[0]!.body.model).toBe('test-model');
    expect(received[0]!.auth).toBe(`Bearer ${TOKEN}`);
    // Logs hold metadata only.
    const logs = h.logs.join('\n');
    for (const s of [TOKEN, 'Tell residents when the clinic opens', 'The district clinic opens at eight']) expect(logs).not.toContain(s);
  });

  it('asks once more after an answer outside the schema, and records both steps', async () => {
    const id = await newItem();
    replies.push(answer({ title: 'missing the rest' }), answer(draft));
    const r = await ask('content_draft', id);
    await runner().drain();
    expect((await task(r.body.data.id)).status).toBe('review_required');
    const steps = (await http().get(`/api/v1/ai/tasks/${r.body.data.id}/steps`).set(as(await h.token('idp|author'))).expect(200)).body.data as { step: string; outcome: string }[];
    expect(steps.filter((s) => s.step === 'model.generate').map((s) => s.outcome)).toEqual(['error', 'ok']);
  });

  it('fails the task with a short reason when the server errors, without retrying a server error', async () => {
    replies.push((res) => json(res, 500, { error: `internal ${TOKEN}` }));
    const r = await ask('source_research');
    await runner().drain();
    const t = await task(r.body.data.id);
    expect(t.status).toBe('failed');
    expect(t.error).toBe('The self-hosted model failed (HTTP 500)');
    expect(received).toHaveLength(1);
  });

  it('refuses to run when the model\'s location is not one the country allows, without calling the server', async () => {
    await h.admin.query(`UPDATE ai.tasks SET status = 'cancelled' WHERE status = 'queued'`);
    const elsewhere = new SelfHostedProvider('test-model', 'elsewhere-1', { endpoint, timeoutMs: 1000, maxTokens: 1000, maxRetries: 0, structuredOutput: 'json_schema' });
    const r = await ask('source_research');
    const swapped = runner() as unknown as { llm: unknown };
    const original = swapped.llm;
    swapped.llm = AiChainResolver.fromChain(new ProviderChain([elsewhere]));
    try { await runner().drain(); } finally { swapped.llm = original; elsewhere.close(); }
    const t = await task(r.body.data.id);
    expect(t.status).toBe('failed');
    expect(t.error).toContain('ai.region_not_allowed');
    expect(received).toHaveLength(0);
  });

  // Last: shutting the worker down cancels a call in progress, so this runner takes no more work.
  it('gives a model call in progress the shutdown grace period, then cancels it and fails its task with the reason', async () => {
    replies.push(() => { /* the server never answers */ });
    const r = await ask('source_research');
    const queued = await ask('source_research');
    const running = runner().drain();
    for (let i = 0; i < 100 && received.length === 0; i++) await new Promise((x) => setTimeout(x, 20));
    expect(received).toHaveLength(1);
    const started = Date.now();
    await runner().onModuleDestroy();
    // WORKER_SHUTDOWN_GRACE_MS (M15 scale-down protection): the call had its grace period first.
    expect(Date.now() - started).toBeGreaterThanOrEqual(290);
    await running;
    // A draining worker takes no new task: the next one stays queued for another worker.
    expect((await h.admin.query(`SELECT status FROM ai.tasks WHERE id = $1`, [queued.body.data.id])).rows[0].status).toBe('queued');
    expect(received).toHaveLength(1);
    const t = (await h.admin.query(`SELECT status, error FROM ai.tasks WHERE id = $1`, [r.body.data.id])).rows[0];
    expect(t).toMatchObject({ status: 'failed', error: 'The request to the self-hosted model was cancelled' });
  });
});
