import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createServer as createTlsServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Local simulators of the AI providers' HTTP APIs for tests (M19): no test
 * calls a real provider. Each listens on 127.0.0.1, records what it received
 * (headers and JSON body) and answers from a script, in order; an empty script
 * answers 500. Names, keys and models are obviously fake.
 *
 *  - startChatCompletionsSimulator: the OpenAI-compatible chat-completions
 *    interface (OpenAI, the Hetzner Inference API, self-hosted servers), over
 *    https with a certificate made for the test (its CA is `ca`), or http;
 *  - startAnthropicSimulator: the Anthropic Messages API (POST /v1/messages),
 *    over http, for the official SDK pointed at it with `baseURL`.
 */
export interface Received { path: string; headers: IncomingMessage['headers']; body: Record<string, unknown> }
export type Reply = (res: ServerResponse, body: Record<string, unknown>) => void;

export interface Simulator {
  url: string;
  /** PEM certificate that signs the https server (its own, self-signed). */
  ca?: Buffer;
  received: Received[];
  replies: Reply[];
  reset(): void;
  close(): Promise<void>;
}

export const json = (res: ServerResponse, status: number, v: unknown, headers: Record<string, string> = {}) => {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json');
  for (const [k, v2] of Object.entries(headers)) res.setHeader(k, v2);
  res.end(JSON.stringify(v));
};
/** Never answers: for timeouts. */
export const hang: Reply = () => undefined;
/** Drops the connection without a reply: a network failure. */
export const drop: Reply = (res) => { res.socket?.destroy(); };
export const status = (code: number, body: unknown = { error: { message: 'simulated failure' } }): Reply => (res) => json(res, code, body);

// ---------------------------------------------------------------- chat completions
export const completion = (output: unknown, o: { finish?: string; refusal?: string; usage?: { prompt_tokens: number; completion_tokens: number }; model?: string } = {}): Reply =>
  (res) => json(res, 200, {
    id: 'chatcmpl-sim', object: 'chat.completion', model: o.model ?? 'sim-model',
    choices: [{ index: 0, finish_reason: o.finish ?? 'stop',
      message: { role: 'assistant', content: o.refusal ? null : typeof output === 'string' ? output : JSON.stringify(output), refusal: o.refusal ?? null } }],
    usage: o.usage ?? { prompt_tokens: 321, completion_tokens: 123 },
  });

// ---------------------------------------------------------------- Anthropic Messages
export const message = (output: unknown, o: { stop?: string; model?: string; usage?: { input_tokens: number; output_tokens: number } } = {}): Reply =>
  (res, body) => json(res, 200, {
    id: 'msg_sim', type: 'message', role: 'assistant', model: o.model ?? String(body.model ?? 'sim-model'),
    content: o.stop === 'refusal' ? [] : [{ type: 'text', text: typeof output === 'string' ? output : JSON.stringify(output) }],
    stop_reason: o.stop ?? 'end_turn', stop_sequence: null,
    usage: o.usage ?? { input_tokens: 456, output_tokens: 78 },
  });
export const anthropicError = (code: number, type: string): Reply => (res) =>
  json(res, code, { type: 'error', error: { type, message: 'simulated' } }, { 'request-id': 'req_sim' });

async function listen(server: Server, scheme: 'http' | 'https', path: string, state: { received: Received[]; replies: Reply[] }, ca?: Buffer, cleanup?: () => void): Promise<Simulator> {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  return {
    url: `${scheme}://127.0.0.1:${port}${path}`, ca, received: state.received, replies: state.replies,
    reset() { state.received.length = 0; state.replies.length = 0; },
    async close() { server.closeAllConnections(); await new Promise((r) => server.close(r)); cleanup?.(); },
  };
}

function handler(state: { received: Received[]; replies: Reply[] }) {
  return (req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      let body: Record<string, unknown> = {};
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { /* left empty */ }
      state.received.push({ path: req.url ?? '', headers: req.headers, body });
      const next = state.replies.shift();
      if (next) next(res, body);
      else json(res, 500, { error: { message: 'no reply scripted' } });
    });
  };
}

/** A chat-completions server; https (default) with a certificate made for this test. */
export async function startChatCompletionsSimulator(o: { tls?: boolean } = {}): Promise<Simulator> {
  const state = { received: [] as Received[], replies: [] as Reply[] };
  if (o.tls === false) return listen(createServer(handler(state)), 'http', '/v1/chat/completions', state);
  const dir = mkdtempSync(join(tmpdir(), 'thyron-sim-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes', '-days', '1', '-subj', '/CN=127.0.0.1',
    '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', join(dir, 'key.pem'), '-out', join(dir, 'cert.pem')], { stdio: 'ignore' });
  const key = readFileSync(join(dir, 'key.pem'));
  const cert = readFileSync(join(dir, 'cert.pem'));
  rmSync(dir, { recursive: true, force: true });
  return listen(createTlsServer({ key, cert }, handler(state)) as unknown as Server, 'https', '/v1/chat/completions', state, cert);
}

/** An Anthropic Messages API server (http); give its `url` to the SDK as baseURL. */
export async function startAnthropicSimulator(): Promise<Simulator> {
  const state = { received: [] as Received[], replies: [] as Reply[] };
  return listen(createServer(handler(state)), 'http', '', state);
}
