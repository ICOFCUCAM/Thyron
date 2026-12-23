// THYRON efficiency test environment (M17): AI task throughput.
//
// Queues AI tasks through the API for the seeded tenants (multi-country-seed.ts
// tokens.json), round-robin over every tenant of every country: for each task
// the tenant's author writes a synthetic content item and asks for an AI
// draft of it. Then it follows every task until it reaches a final status and
// reports how long each took from the request to its result (queue wait,
// worker, gateway and model together), the throughput and the tokens
// recorded. With THYRON's synthetic model (tools/synthetic-model) this
// measures THYRON's own AI path; with a real provider it adds the model's
// time and gives the tokens a cost model needs.
//
//   node infra/efficiency/ai-throughput.ts --tokens /work/tokens.json --base http://api:8080 \
//     [--tasks 200] [--concurrency 20] [--task-type content_draft] [--timeout-seconds 900] [--out result.json]
// Synthetic data only.
import { readFileSync, writeFileSync } from 'node:fs';

interface Tenant { country: string; tenant_id: string; workspace_id: string; organisation_id: string; tokens: { author: string } }
const FINAL = new Set(['review_required', 'completed', 'failed', 'cancelled', 'approved', 'rejected']);

function opts(argv: string[]) {
  const o: Record<string, string> = {};
  for (let i = 0; i < argv.length; i += 2) {
    if (!argv[i]!.startsWith('--') || argv[i + 1] === undefined) throw new Error(`bad argument ${argv[i]}`);
    o[argv[i]!.slice(2)] = argv[i + 1]!;
  }
  return o;
}
const num = (v: string | undefined, d: number, max: number) => {
  const n = Number(v ?? d);
  if (!Number.isInteger(n) || n < 1 || n > max) throw new Error(`expected an integer from 1 to ${max}, got ${v}`);
  return n;
};
export function percentile(sorted: number[], p: number) {
  if (sorted.length === 0) return null;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))]!;
}

async function main() {
  const o = opts(process.argv.slice(2));
  const data = JSON.parse(readFileSync(o.tokens ?? '/work/tokens.json', 'utf8')) as { tenants: Tenant[] };
  const base = (o.base ?? 'http://api:8080').replace(/\/$/, '');
  const total = num(o.tasks, 200, 100000);
  const concurrency = num(o.concurrency, 20, 1000);
  const taskType = o['task-type'] ?? 'content_draft';
  const timeoutMs = num(o['timeout-seconds'], 900, 86400) * 1000;
  if (!data.tenants?.length) throw new Error('tokens.json has no tenants');

  const call = async (method: string, path: string, t: Tenant, body?: unknown) => {
    const r = await fetch(`${base}/api/v1${path}`, { method, headers: { authorization: `Bearer ${t.tokens.author}`, 'x-workspace-id': t.workspace_id,
      'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const j = await r.json().catch(() => ({})) as { data?: Record<string, unknown>; code?: string };
    return { status: r.status, data: j.data, code: j.code };
  };

  type Task = { id: string; tenant: Tenant; submitted: number; finished?: number; status?: string; tokens?: number };
  const tasks: Task[] = [];
  const submitErrors: Record<string, number> = {};
  const started = Date.now();
  let next = 0;
  const submit = async () => {
    for (let i = next++; i < total; i = next++) {
      const t = data.tenants[i % data.tenants.length]!;
      const item = await call('POST', '/content', t, { workspace_id: t.workspace_id, content_type: 'public_announcement', responsible_organisation_id: t.organisation_id,
        language: 'en', title: `Synthetic notice ${i}`, body: `Synthetic notice number ${i} for the AI throughput test. The office opens at nine. It closes at five.` });
      if (item.status !== 201) { submitErrors[`content ${item.status} ${item.code ?? ''}`.trim()] = (submitErrors[`content ${item.status} ${item.code ?? ''}`.trim()] ?? 0) + 1; continue; }
      const submitted = Date.now();
      const r = await call('POST', '/ai/tasks', t, { workspace_id: t.workspace_id, task_type: taskType, asset_id: item.data!.id,
        input: { brief: 'Explain the office opening hours to residents', language: 'en' } });
      if (r.status !== 202) { submitErrors[`task ${r.status} ${r.code ?? ''}`.trim()] = (submitErrors[`task ${r.status} ${r.code ?? ''}`.trim()] ?? 0) + 1; continue; }
      tasks.push({ id: String(r.data!.id), tenant: t, submitted });
    }
  };
  await Promise.all(Array.from({ length: concurrency }, submit));
  const submittedAt = Date.now();

  // Follow the tasks until each is final (or the timeout), a bounded number of requests at a time.
  for (;;) {
    const open = tasks.filter((t) => !t.finished);
    if (open.length === 0 || Date.now() - started > timeoutMs) break;
    let k = 0;
    await Promise.all(Array.from({ length: Math.min(concurrency, open.length) }, async () => {
      for (let i = k++; i < open.length; i = k++) {
        const t = open[i]!;
        const r = await call('GET', `/ai/tasks/${t.id}`, t.tenant);
        const s = String(r.data?.status ?? '');
        if (FINAL.has(s)) {
          t.finished = Date.now(); t.status = s;
          const u = r.data?.usage as { input_tokens?: number; output_tokens?: number } | undefined;
          t.tokens = (u?.input_tokens ?? 0) + (u?.output_tokens ?? 0);
        }
      }
    }));
    await new Promise((r) => setTimeout(r, 1000));
  }

  const done = tasks.filter((t) => t.finished);
  const lat = done.map((t) => t.finished! - t.submitted).sort((a, b) => a - b);
  const byStatus: Record<string, number> = {};
  for (const t of tasks) byStatus[t.status ?? 'not_final'] = (byStatus[t.status ?? 'not_final'] ?? 0) + 1;
  const lastFinish = done.length ? Math.max(...done.map((t) => t.finished!)) : Date.now();
  const firstSubmit = tasks.length ? Math.min(...tasks.map((t) => t.submitted)) : started;
  const result = {
    format: 'thyron.efficiency.ai-throughput/1', task_type: taskType, requested: total, submitted: tasks.length, submit_errors: submitErrors,
    tenants: new Set(tasks.map((t) => t.tenant.tenant_id)).size, countries: new Set(tasks.map((t) => t.tenant.country)).size,
    by_status: byStatus,
    submit_seconds: (submittedAt - started) / 1000,
    wall_seconds: (lastFinish - firstSubmit) / 1000,
    tasks_per_minute: done.length && lastFinish > firstSubmit ? Math.round((done.length / ((lastFinish - firstSubmit) / 60000)) * 10) / 10 : null,
    latency_ms: { p50: percentile(lat, 50), p95: percentile(lat, 95), p99: percentile(lat, 99), max: lat.at(-1) ?? null },
    tokens: { total: done.reduce((a, t) => a + (t.tokens ?? 0), 0), per_task: done.length ? Math.round(done.reduce((a, t) => a + (t.tokens ?? 0), 0) / done.length) : null },
  };
  const text = JSON.stringify(result, null, 2);
  if (o.out) writeFileSync(o.out, `${text}\n`);
  process.stdout.write(`${text}\n`);
  if (tasks.length < total || (byStatus.not_final ?? 0) > 0 || (byStatus.failed ?? 0) > 0) process.exitCode = 1;
}

if (process.argv[1]?.endsWith('ai-throughput.ts')) main().catch((e: unknown) => { process.stderr.write(`ai-throughput: ${e instanceof Error ? e.message : String(e)}\n`); process.exit(2); });
