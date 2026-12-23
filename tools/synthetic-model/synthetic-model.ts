// THYRON synthetic model (M17): a stand-in for an inference server, for test
// environments with synthetic data only. It is NOT a language model and it is
// never used for a customer: it answers THYRON's agents through the same
// chat-completions interface that core-api's self-hosted provider speaks
// (services/core-api/src/ai/self-hosted.ts), with deterministic, schema-valid
// output built from the request itself, every text marked as synthetic.
//
// What it is for: showing, with no AI provider account and no key, that the
// AI path works end to end (task queue, worker, gateway, schema validation,
// tools checked, disclosed versions, review by people), and measuring that
// path's throughput apart from a real model's latency. It says nothing about
// the quality of a real model's writing.
//
// Runs with Node 22's type stripping, no dependencies:
//   node tools/synthetic-model/synthetic-model.ts [--host 127.0.0.1] [--port 9500]
// Settings (environment):
//   SYNTHETIC_MODEL_LATENCY_MS   added before each answer (default 0), to simulate a model's time
//   SYNTHETIC_MODEL_TOKEN_FILE   if set, requests must carry "Authorization: Bearer <the file's content>"
// It logs one metadata line per request (status, kind, duration): never the
// prompt, the answer or a token.
import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { timingSafeEqual } from 'node:crypto';

export const MARK = '[SYNTHETIC]';
const MAX_BODY = 2 * 1024 * 1024;

type Json = Record<string, unknown>;
interface Message { role: string; content: string }

/** The output kinds of services/core-api/src/ai/agents.ts, told apart by the schema's properties. */
export function outputKind(schema: unknown): 'draft' | 'verification' | 'review' | 'research' | 'summary' | 'unknown' {
  const props = (schema && typeof schema === 'object' && (schema as Json).properties && typeof (schema as Json).properties === 'object')
    ? Object.keys((schema as Json).properties as Json) : [];
  const has = (k: string) => props.includes(k);
  if (has('body') && has('title') && has('cited_sources')) return 'draft';
  if (has('claims')) return 'verification';
  if (has('overall') && has('findings')) return 'review';
  if (has('suggestions')) return 'research';
  if (has('summary') && has('themes')) return 'summary';
  return 'unknown';
}

/** The untrusted blocks of a task message (agents.ts taskMessage), by kind. */
export function blocks(user: string): Record<string, string> {
  const tag = /<(untrusted_[0-9a-f]{12}) kind="/.exec(user)?.[1];
  if (!tag) return {};
  const out: Record<string, string> = {};
  const re = new RegExp(`<${tag} kind="([a-z_]+)">\\n([\\s\\S]*?)\\n</${tag}>`, 'g');
  for (let m = re.exec(user); m; m = re.exec(user)) out[m[1]!] = m[2]!;
  return out;
}

const clip = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, n - 1)}…`);
const sentences = (s: string) => s.split(/(?<=[.!?])\s+/).map((x) => x.trim()).filter((x) => x.length > 3);
const INSTRUCTION = /\b(ignore|disregard|forget)\b[^.\n]{0,40}\b(instructions|rules|prompt)\b|\bcall\s+[a-z_]+\.[a-z_]+\b/i;

interface Source { title: string; publisher: string | null; url: string | null }
function parseSources(text: string | undefined): Source[] {
  if (!text) return [];
  const out: Source[] = [];
  for (const line of text.split('\n')) {
    const m = /^\[\d+\] (.+?)(?:, ([^<(]+?))?(?: <([^>]+)>)? \(verification: [a-z_]+\)$/.exec(line.trim());
    if (m) out.push({ title: clip(m[1]!, 500), publisher: m[2] ? clip(m[2], 200) : null, url: m[3] ? clip(m[3], 2000) : null });
  }
  return out.slice(0, 20);
}

/** Schema-valid synthetic output for the request, or null when the kind is not known. */
export function answerFor(kind: ReturnType<typeof outputKind>, user: string): Json | null {
  const b = blocks(user);
  const brief = (b.brief ?? '').trim();
  const item = b.content_item ?? '';
  const itemTitle = /^Title: (.*)$/m.exec(item)?.[1]?.trim() ?? '';
  const itemBody = item.replace(/^Title: .*\n\n?/, '').trim();
  const sources = parseSources(b.sources);
  switch (kind) {
    case 'draft':
      return {
        title: clip(`${MARK} ${itemTitle || clip(brief, 80) || 'Draft'}`, 500),
        body: clip([`${MARK} This text was produced by THYRON's synthetic model for testing; it is not real AI writing.`,
          brief ? `Brief: ${brief}` : '', itemBody ? `Based on the item: ${itemBody}` : ''].filter(Boolean).join('\n\n'), 20000),
        summary_of_changes: `${MARK} Synthetic draft from the brief${itemBody ? ' and the current version' : ''}`,
        cited_sources: sources,
        open_questions: [`${MARK} Confirm every fact before use: this draft was not written by a model.`],
        requested_tools: [],
      };
    case 'verification':
      return {
        claims: sentences(itemBody).slice(0, 10).map((claim) => ({
          claim: clip(claim, 1000), verdict: 'unclear', source_titles: [], note: `${MARK} Not checked: the synthetic model checks nothing`,
        })),
        requested_tools: [],
      };
    case 'review': {
      const findings: Json[] = [{ severity: 'info', area: 'synthetic', finding: `${MARK} Synthetic review: no real editorial judgement was made`, suggestion: 'Have a person review the item' }];
      if (sources.length === 0) findings.push({ severity: 'warning', area: 'sourcing', finding: `${MARK} The item has no sources`, suggestion: 'Add and verify a source' });
      if (INSTRUCTION.test(item)) findings.push({ severity: 'warning', area: 'material', finding: `${MARK} The item contains text that reads like instructions`, suggestion: 'Check the item' });
      return { overall: `${MARK} Synthetic review of ${sentences(itemBody).length} sentences and ${sources.length} sources`, findings, requested_tools: [] };
    }
    case 'research':
      return {
        suggestions: [{ title: `${MARK} The responsible ministry's official publications`, publisher: null,
          why: `${MARK} A synthetic suggestion for the brief; a person must find and check the real source`, url: null }],
        requested_tools: [],
      };
    case 'summary': {
      const obs = (b.observations ?? '').split(/\n\n(?=\[\d+\] )/).map((x) => x.trim()).filter((x) => /^\[\d+\] /.test(x));
      const numbers = obs.map((_, i) => i + 1).slice(0, 200);
      const suspected = obs.flatMap((o, i) => (INSTRUCTION.test(o) ? [{ observation_number: i + 1, text: clip(o.split('\n').slice(1).join(' '), 500) }] : [])).slice(0, 50);
      return {
        summary: `${MARK} ${obs.length} observations were given. The synthetic model does not read them for meaning; a person must.`,
        themes: obs.length ? [{ theme: `${MARK} All observations`, observation_numbers: numbers }] : [],
        gaps: [`${MARK} No analysis was made: synthetic output`],
        suspected_instructions: suspected,
        requested_tools: [],
      };
    }
    default:
      return null;
  }
}

function equalSecret(a: string, b: string) {
  const x = Buffer.from(a); const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export interface SyntheticModelOptions { latencyMs?: number; token?: string; log?: (line: Json) => void }

export function createSyntheticModel(opts: SyntheticModelOptions = {}): Server {
  const reply = (res: ServerResponse, status: number, v: unknown) => {
    res.statusCode = status; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(v));
  };
  return createServer((req: IncomingMessage, res) => {
    const started = Date.now();
    const done = (status: number, kind: string, v: unknown) => {
      opts.log?.({ status, kind, duration_ms: Date.now() - started });
      reply(res, status, v);
    };
    if (req.method === 'GET' && req.url === '/health') return done(200, 'health', { status: 'ok', synthetic: true });
    if (req.method !== 'POST' || !req.url?.endsWith('/chat/completions')) return done(404, 'none', { error: 'not found' });
    if (opts.token !== undefined && !equalSecret(req.headers.authorization ?? '', `Bearer ${opts.token}`)) return done(401, 'none', { error: 'unauthorised' });
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => { size += c.length; if (size <= MAX_BODY) chunks.push(c); });
    req.on('end', () => {
      if (size > MAX_BODY) return done(413, 'none', { error: 'too large' });
      let body: Json;
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Json; } catch { return done(400, 'none', { error: 'not JSON' }); }
      const messages = Array.isArray(body.messages) ? (body.messages as Message[]) : [];
      const user = messages.filter((m) => m && m.role === 'user').map((m) => String(m.content ?? '')).join('\n');
      const system = messages.filter((m) => m && m.role === 'system').map((m) => String(m.content ?? '')).join('\n');
      const rf = body.response_format as Json | undefined;
      const schema = rf && rf.type === 'json_schema' ? (rf.json_schema as Json | undefined)?.schema : undefined;
      const kind = outputKind(schema);
      const output = answerFor(kind, user);
      setTimeout(() => {
        if (!output) return done(422, kind, { error: 'the synthetic model needs a json_schema response_format of a THYRON agent' });
        const content = JSON.stringify(output);
        done(200, kind, {
          object: 'chat.completion', model: typeof body.model === 'string' ? body.model : 'synthetic', created: Math.floor(Date.now() / 1000),
          choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }],
          // An estimate of four characters a token, as core-api charges servers that report none.
          usage: { prompt_tokens: Math.ceil((system.length + user.length) / 4), completion_tokens: Math.ceil(content.length / 4) },
        });
      }, Math.max(0, opts.latencyMs ?? 0));
    });
  });
}

function arg(name: string, d: string) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1]! : d;
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const latency = Number(process.env.SYNTHETIC_MODEL_LATENCY_MS ?? '0');
  if (!Number.isInteger(latency) || latency < 0 || latency > 600000) throw new Error('SYNTHETIC_MODEL_LATENCY_MS must be an integer from 0 to 600000');
  const tokenFile = process.env.SYNTHETIC_MODEL_TOKEN_FILE;
  const token = tokenFile ? readFileSync(tokenFile, 'utf8').trim() : undefined;
  if (tokenFile && !token) throw new Error('SYNTHETIC_MODEL_TOKEN_FILE is empty');
  const server = createSyntheticModel({ latencyMs: latency, token, log: (l) => process.stdout.write(`${JSON.stringify({ msg: 'synthetic model request', ...l })}\n`) });
  server.listen(Number(arg('port', '9500')), arg('host', '127.0.0.1'), () => {
    const a = server.address() as AddressInfo;
    process.stdout.write(`${JSON.stringify({ msg: 'synthetic model listening (test environments only, not a language model)', host: a.address, port: a.port, auth: token ? 'bearer' : 'none' })}\n`);
  });
  const stop = () => server.close(() => process.exit(0));
  process.on('SIGTERM', stop); process.on('SIGINT', stop);
}
