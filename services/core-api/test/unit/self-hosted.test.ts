import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createServer as createTlsServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import { createLogger } from '@thyron/observability';
import { z } from 'zod';
import { OUTPUT_SCHEMAS } from '../../src/ai/agents';
import { SelfHostedProvider, type SelfHostedOptions } from '../../src/ai/self-hosted';
import { selfHostedFromConfig } from '../../src/ai/self-hosted-config';
import { loadConfig } from '../../src/config/config';

// The in-country AI provider (M14) against a local fake inference server that
// speaks the chat-completions interface. Names are obviously fake.
const TOKEN = 'fake-inference-token-0123456789abcdef';
const schema = z.object({ answer: z.string(), requested_tools: z.array(z.string()) });

interface Seen { headers: IncomingMessage['headers']; body: Record<string, unknown> }
type Handler = (req: IncomingMessage, res: ServerResponse, body: Record<string, unknown>, n: number) => void;

let server: Server;
let url: string;
let handler: Handler;
let seen: Seen[];

const completion = (content: string | null, extra: Record<string, unknown> = {}, finish = 'stop') => ({
  id: 'cmpl-1', object: 'chat.completion', model: 'test-model',
  choices: [{ index: 0, finish_reason: finish, message: { role: 'assistant', content, ...extra } }],
  usage: { prompt_tokens: 111, completion_tokens: 22, total_tokens: 133 },
});
const json = (res: ServerResponse, status: number, v: unknown) => { res.statusCode = status; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(v)); };

beforeAll(async () => {
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      let body: Record<string, unknown> = {};
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* left empty */ }
      seen.push({ headers: req.headers, body });
      handler(req, res, body, seen.length);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/chat/completions`;
});
afterAll(async () => { server.closeAllConnections(); await new Promise((r) => server.close(r)); });
beforeEach(() => { seen = []; handler = (_q, res) => json(res, 200, completion(JSON.stringify({ answer: 'yes', requested_tools: [] }))); });

const opts = (o: Partial<SelfHostedOptions> = {}): SelfHostedOptions => ({ endpoint: url, timeoutMs: 2000, maxTokens: 4000, structuredOutput: 'json_schema', maxRetries: 2, retryDelayMs: 5, ...o });
const providers: SelfHostedProvider[] = [];
const make = (o: Partial<SelfHostedOptions> = {}, model = 'test-model', region = 'test-region') => {
  const p = new SelfHostedProvider(model, region, opts(o));
  providers.push(p);
  return p;
};
afterEach(() => { while (providers.length) providers.pop()!.close(); });
const ask = (p: SelfHostedProvider, extra: { signal?: AbortSignal; maxTokens?: number } = {}) =>
  p.generate({ system: 'THYRON instructions', user: 'the task', schema, maxTokens: extra.maxTokens ?? 9000, signal: extra.signal });

describe('self-hosted provider: requests', () => {
  it('sends the configured model, both messages, a JSON schema and the capped token limit, and validates the answer', async () => {
    const p = make({ token: TOKEN });
    const r = await ask(p);
    expect(r).toEqual({ ok: true, output: { answer: 'yes', requested_tools: [] }, model: 'test-model', inputTokens: 111, outputTokens: 22 });
    expect(p.name).toBe('self_hosted');
    expect(p.region).toBe('test-region');
    const b = seen[0]!.body;
    expect(b).toMatchObject({ model: 'test-model', max_tokens: 4000, temperature: 0, stream: false,
      messages: [{ role: 'system', content: 'THYRON instructions' }, { role: 'user', content: 'the task' }] });
    const rf = b.response_format as { type: string; json_schema: { name: string; strict: boolean; schema: { type: string; required: string[] } } };
    expect(rf.type).toBe('json_schema');
    expect(rf.json_schema).toMatchObject({ name: 'thyron_output', strict: true, schema: { type: 'object' } });
    expect(rf.json_schema.schema.required).toEqual(['answer', 'requested_tools']);
    expect(seen[0]!.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(seen[0]!.headers['content-type']).toBe('application/json');
  });

  it('builds a JSON schema for every agent output', async () => {
    const p = make();
    for (const s of Object.values(OUTPUT_SCHEMAS)) {
      handler = (_q, res) => json(res, 200, completion('{}'));
      const r = await p.generate({ system: 's', user: 'u', schema: s, maxTokens: 100 });
      expect(r.ok).toBe(false); // {} does not match any agent's schema
      const rf = seen.at(-1)!.body.response_format as { json_schema: { schema: { type: string } } };
      expect(rf.json_schema.schema.type).toBe('object');
    }
  });

  it('sends no authorization header without a token, and json_object or nothing as configured', async () => {
    await ask(make({ structuredOutput: 'json_object' }));
    expect(seen[0]!.headers.authorization).toBeUndefined();
    expect(seen[0]!.body.response_format).toEqual({ type: 'json_object' });
    await ask(make({ structuredOutput: 'none' }));
    expect(seen[1]!.body.response_format).toBeUndefined();
  });

  it('accepts an answer in a Markdown code fence, and estimates usage the server does not report', async () => {
    handler = (_q, res) => json(res, 200, { choices: [{ finish_reason: 'stop', message: { content: '```json\n{"answer":"fenced","requested_tools":[]}\n```' } }] });
    const r = await ask(make());
    expect(r).toMatchObject({ ok: true, output: { answer: 'fenced' } });
    expect(r.inputTokens).toBeGreaterThan(0);
    expect(r.outputTokens).toBeGreaterThan(0);
  });

  it('refuses an endpoint with credentials in it and an empty model name', () => {
    expect(() => new SelfHostedProvider('test-model', 'test-region', opts({ endpoint: 'https://user:pw@inference.invalid/v1/chat/completions' }))).toThrow(/credentials/);
    expect(() => new SelfHostedProvider(' ', 'test-region', opts())).toThrow(/model name/);
  });
});

describe('self-hosted provider: failures', () => {
  it('times out, and does not retry a timeout', async () => {
    handler = () => { /* never answers */ };
    const p = make({ timeoutMs: 150 });
    const r = await ask(p);
    expect(r).toMatchObject({ ok: false, reason: 'unavailable', detail: expect.stringContaining('did not answer within 150 ms'), inputTokens: 0 });
    expect(seen).toHaveLength(1);
  });

  it.each([
    ['not JSON', (res: ServerResponse) => { res.statusCode = 200; res.end('<html>gateway</html>'); }],
    ['no choices', (res: ServerResponse) => json(res, 200, { choices: [] })],
    ['an answer that is not JSON', (res: ServerResponse) => json(res, 200, completion('Sure! Here is my answer: yes'))],
    ['an answer outside the schema', (res: ServerResponse) => json(res, 200, completion(JSON.stringify({ answer: 7 })))],
    ['an empty answer', (res: ServerResponse) => json(res, 200, completion(null))],
  ])('treats %s as invalid output', async (_name, reply) => {
    handler = (_q, res) => reply(res);
    const r = await ask(make());
    expect(r).toMatchObject({ ok: false, reason: 'invalid_output' });
    expect(seen).toHaveLength(1);
  });

  it('refuses a reply larger than allowed', async () => {
    handler = (_q, res) => { res.statusCode = 200; res.end('x'.repeat(5000)); };
    expect(await ask(make({ maxResponseBytes: 1000 }))).toMatchObject({ ok: false, reason: 'invalid_output', detail: expect.stringContaining('larger') });
  });

  it('reports a refusal, a content filter and a truncated answer', async () => {
    handler = (_q, res) => json(res, 200, completion(null, { refusal: 'I cannot help with that' }));
    expect(await ask(make())).toMatchObject({ ok: false, reason: 'refused', inputTokens: 111, outputTokens: 22 });
    handler = (_q, res) => json(res, 200, completion('', {}, 'content_filter'));
    expect(await ask(make())).toMatchObject({ ok: false, reason: 'refused' });
    handler = (_q, res) => json(res, 200, completion('{"answer": "cut', {}, 'length'));
    expect(await ask(make())).toMatchObject({ ok: false, reason: 'truncated' });
  });

  it('does not retry an error status, and never echoes the response body', async () => {
    handler = (_q, res) => json(res, 500, { error: { message: 'internal detail: secret-ish stack' } });
    const r = await ask(make());
    expect(r).toMatchObject({ ok: false, reason: 'unavailable', detail: 'The self-hosted model failed (HTTP 500)' });
    expect(seen).toHaveLength(1);
    handler = (_q, res) => json(res, 401, {});
    expect(await ask(make())).toMatchObject({ ok: false, reason: 'unavailable', detail: expect.stringContaining('credentials') });
    handler = (_q, res) => json(res, 400, {});
    expect(await ask(make())).toMatchObject({ ok: false, reason: 'unavailable', detail: 'The self-hosted model failed (HTTP 400)' });
  });

  it('retries an overloaded server, within the limit', async () => {
    handler = (_q, res, _b, n) => (n < 3 ? json(res, 503, {}) : json(res, 200, completion(JSON.stringify({ answer: 'third', requested_tools: [] }))));
    expect(await ask(make({ maxRetries: 2 }))).toMatchObject({ ok: true, output: { answer: 'third' } });
    expect(seen).toHaveLength(3);
    seen = [];
    handler = (_q, res) => json(res, 429, {});
    expect(await ask(make({ maxRetries: 1 }))).toMatchObject({ ok: false, reason: 'unavailable', detail: expect.stringContaining('overloaded') });
    expect(seen).toHaveLength(2);
  });

  it('retries a refused connection, then reports the server unreachable', async () => {
    const closed = createServer();
    await new Promise<void>((r) => closed.listen(0, '127.0.0.1', r));
    const port = (closed.address() as AddressInfo).port;
    await new Promise((r) => closed.close(r));
    const log: Record<string, unknown>[] = [];
    const r = await ask(make({ endpoint: `http://127.0.0.1:${port}/v1/chat/completions`, maxRetries: 2, log: (f) => log.push(f) }));
    expect(r).toMatchObject({ ok: false, reason: 'unavailable', detail: 'The self-hosted model could not be reached' });
    expect(log.map((l) => l.attempt)).toEqual([1, 2, 3]);
  });

  it('is cancelled through its signal', async () => {
    handler = () => { /* never answers */ };
    const ac = new AbortController();
    const pending = ask(make({ timeoutMs: 10000 }), { signal: ac.signal });
    setTimeout(() => ac.abort(), 50);
    expect(await pending).toMatchObject({ ok: false, reason: 'unavailable', detail: expect.stringContaining('cancelled') });
    expect(await ask(make(), { signal: ac.signal })).toMatchObject({ ok: false, detail: expect.stringContaining('cancelled') });
  });
});

describe('self-hosted provider: secrets and logs', () => {
  it('never logs the token, the prompt or the answer: only metadata', async () => {
    const lines: string[] = [];
    const logger = createLogger({ service: 'core-api', level: 'info', destination: new Writable({ write(c, _e, cb) { lines.push(c.toString()); cb(); } }) });
    const cfg = loadConfig({ ...base, ...selfHosted, AI_SELF_HOSTED_ENDPOINT: url, AI_SELF_HOSTED_AUTH: 'bearer', AI_SELF_HOSTED_TOKEN: TOKEN, AI_SELF_HOSTED_MAX_RETRIES: '1' });
    expect(JSON.stringify(cfg)).not.toContain(TOKEN);
    const p = selfHostedFromConfig(cfg, { AI_SELF_HOSTED_TOKEN: TOKEN }, logger);
    providers.push(p);
    handler = (_q, res, _b, n) => (n === 1 ? json(res, 503, { error: TOKEN }) : json(res, 200, completion(JSON.stringify({ answer: 'the private answer', requested_tools: [] }))));
    const r = await p.generate({ system: 'the private instructions', user: 'the private brief', schema, maxTokens: 100 });
    expect(r.ok).toBe(true);
    expect(seen[0]!.headers.authorization).toBe(`Bearer ${TOKEN}`);
    const all = lines.join('\n');
    expect(lines.length).toBeGreaterThanOrEqual(3); // configured, attempt 1 (503), attempt 2 (200)
    for (const secret of [TOKEN, 'the private instructions', 'the private brief', 'the private answer']) expect(all).not.toContain(secret);
    expect(all).toContain('"outcome":503');
    // A failure's detail carries no token or body either.
    handler = (_q, res) => json(res, 500, { echoed: TOKEN });
    const f = await p.generate({ system: 's', user: 'u', schema, maxTokens: 100 });
    expect(JSON.stringify(f)).not.toContain(TOKEN);
  });
});

describe('self-hosted provider: TLS with a private CA', () => {
  it('trusts the configured CA bundle and refuses the server without it', async () => {
    let ok = true;
    try { execFileSync('openssl', ['version'], { stdio: 'ignore' }); } catch { ok = false; }
    if (!ok) return; // openssl is installed in CI; nothing to check without it
    const dir = mkdtempSync(join(tmpdir(), 'thyron-ca-'));
    try {
      execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes', '-days', '1', '-subj', '/CN=127.0.0.1',
        '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', join(dir, 'key.pem'), '-out', join(dir, 'cert.pem')], { stdio: 'ignore' });
      const tls = createTlsServer({ key: readFileSync(join(dir, 'key.pem')), cert: readFileSync(join(dir, 'cert.pem')) }, (_q, res) =>
        json(res, 200, completion(JSON.stringify({ answer: 'tls', requested_tools: [] }))));
      await new Promise<void>((r) => tls.listen(0, '127.0.0.1', r));
      const endpoint = `https://127.0.0.1:${(tls.address() as AddressInfo).port}/v1/chat/completions`;
      try {
        const cfg = loadConfig({ ...base, ...selfHosted, AI_SELF_HOSTED_ENDPOINT: endpoint, AI_SELF_HOSTED_CA_FILE: join(dir, 'cert.pem') });
        const withCa = selfHostedFromConfig(cfg, {});
        providers.push(withCa);
        expect(await withCa.generate({ system: 's', user: 'u', schema, maxTokens: 10 })).toMatchObject({ ok: true, output: { answer: 'tls' } });
        const without = make({ endpoint, maxRetries: 0 });
        expect(await without.generate({ system: 's', user: 'u', schema, maxTokens: 10 })).toMatchObject({ ok: false, reason: 'unavailable' });
        expect(() => selfHostedFromConfig({ ...cfg, AI_SELF_HOSTED_CA_FILE: join(dir, 'missing.pem') }, {})).toThrow(/AI_SELF_HOSTED_CA_FILE/);
      } finally {
        tls.closeAllConnections();
        await new Promise((r) => tls.close(r));
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

const base = { DATABASE_URL: 'postgres://h/db', OIDC_ISSUER: 'https://idp.test/', OIDC_AUDIENCE: 'thyron-api', OIDC_JWKS_URI: 'https://idp.test/jwks' };
const selfHosted = { AI_PROVIDER: 'self_hosted', AI_MODEL: 'test-model', AI_PROVIDER_REGION: 'test-region', AI_REGISTERED_LOCATIONS: 'test-region,test-region-2',
  WORKER_DATABASE_URL: 'postgres://w/db', AI_SELF_HOSTED_ENDPOINT: 'https://inference.test.invalid/v1/chat/completions' };

describe('self-hosted provider: configuration', () => {
  it('requires the model, the location, the endpoint and the registered locations; compiles in no model', () => {
    expect(() => loadConfig({ ...base, AI_PROVIDER: 'self_hosted' })).toThrow(/AI_MODEL.*AI_PROVIDER_REGION.*WORKER_DATABASE_URL.*AI_SELF_HOSTED_ENDPOINT.*AI_REGISTERED_LOCATIONS/);
    const c = loadConfig({ ...base, ...selfHosted });
    expect(c).toMatchObject({ AI_PROVIDER: 'self_hosted', AI_MODEL: 'test-model', AI_SELF_HOSTED_TIMEOUT_MS: 120000, AI_SELF_HOSTED_STRUCTURED_OUTPUT: 'json_schema',
      AI_SELF_HOSTED_AUTH: 'none', AI_REGISTERED_LOCATIONS: ['test-region', 'test-region-2'] });
    // An opaque name with the characters inference servers use is passed through as configured.
    expect(loadConfig({ ...base, ...selfHosted, AI_MODEL: 'test-org/Test-Model-1:q4' }).AI_MODEL).toBe('test-org/Test-Model-1:q4');
    expect(() => loadConfig({ ...base, ...selfHosted, AI_MODEL: 'test model' })).toThrow(/AI_MODEL/);
  });

  it('refuses a location that is not one of the registration\'s AI processing locations', () => {
    expect(() => loadConfig({ ...base, ...selfHosted, AI_PROVIDER_REGION: 'elsewhere-1' })).toThrow(/AI_PROVIDER_REGION: is not one of the AI processing locations/);
  });

  it('requires https in production, a token when bearer auth is chosen, and no credentials in the endpoint', () => {
    expect(() => loadConfig({ ...base, ...selfHosted, AI_SELF_HOSTED_ENDPOINT: 'http://inference.test.invalid/v1/chat/completions', NODE_ENV: 'production' }))
      .toThrow(/AI_SELF_HOSTED_ENDPOINT: must use https in production/);
    expect(() => loadConfig({ ...base, ...selfHosted, AI_SELF_HOSTED_AUTH: 'bearer' })).toThrow(/AI_SELF_HOSTED_TOKEN: required/);
    expect(() => loadConfig({ ...base, ...selfHosted, AI_SELF_HOSTED_ENDPOINT: 'https://u:p@inference.test.invalid/' })).toThrow(/must not carry credentials/);
    // The error names fields, never values.
    try { loadConfig({ ...base, ...selfHosted, AI_SELF_HOSTED_AUTH: 'bearer', AI_PROVIDER_REGION: 'elsewhere-1' }); } catch (e) { expect((e as Error).message).not.toContain('elsewhere-1'); }
  });

  it('leaves the Anthropic provider\'s rules as they were', () => {
    const a = { ...base, AI_PROVIDER: 'anthropic', AI_PROVIDER_REGION: 'eu-1', WORKER_DATABASE_URL: 'postgres://w/db', ANTHROPIC_API_KEY: 'x' };
    expect(loadConfig({ ...a, AI_MODEL: 'model-a' }).AI_MODEL).toBe('model-a');
    expect(() => loadConfig({ ...a, AI_MODEL: 'Test-Org/Model' })).toThrow(/AI_MODEL/);
    // Registered locations bind every provider when given.
    expect(() => loadConfig({ ...a, AI_MODEL: 'model-a', AI_REGISTERED_LOCATIONS: 'eu-2' })).toThrow(/AI_PROVIDER_REGION/);
  });
});
