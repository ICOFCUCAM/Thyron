// THYRON efficiency test environment (M17): one run's results as the
// measured part of an efficiency report (report-template.md).
//   node infra/efficiency/summarise.ts <efficiency-results/<run id>>
// Prices are optional and never assumed: give EFF_PRICE_VCPU_HOUR,
// EFF_PRICE_GB_HOUR (memory, per GiB-hour) and EFF_PRICE_CURRENCY together to
// add a cost per tenant; without them the cost model shows resources only.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

type Json = Record<string, any>;
const read = (p: string): Json | null => (existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : null);
const fmt = (n: number | null | undefined, d = 1) => (n === null || n === undefined || Number.isNaN(n) ? '–' : n.toFixed(d));

export function parseEnv(text: string) {
  const o: Record<string, string> = {};
  for (const l of text.split('\n')) { const i = l.indexOf('='); if (i > 0) o[l.slice(0, i)] = l.slice(i + 1); }
  return o;
}

/** "123.4MiB / 1GiB" → MiB used. */
export function mib(usage: string) {
  const m = /^([\d.]+)\s*([KMG]i?B|B)/.exec(usage.trim());
  if (!m) return null;
  const f: Record<string, number> = { B: 1 / 1048576, KiB: 1 / 1024, KB: 1 / 1024, MiB: 1, MB: 1, GiB: 1024, GB: 1024 };
  return Number(m[1]) * (f[m[2]!] ?? 1);
}

/** docker stats lines grouped by compose service: mean and peak CPU (cores) and peak memory (MiB). */
export function resources(lines: string[], project = 'thyron-efficiency') {
  const per = new Map<string, { cpu: number[]; mem: number[] }>();
  for (const l of lines) {
    if (!l.trim()) continue;
    let r: Json; try { r = JSON.parse(l); } catch { continue; }
    const s = r.s as Json;
    // Container names: <project>-<service>-<n>; replicas of a service are summed per sample.
    const name = String(s.Name ?? '');
    const service = (name.startsWith(`${project}-`) ? name.slice(project.length + 1) : name).replace(/-\d+$/, '');
    const key = `${service}@${r.t}`;
    const e = per.get(key) ?? { cpu: [], mem: [] };
    e.cpu.push(Number(String(s.CPUPerc).replace('%', '')) / 100);
    e.mem.push(mib(String(s.MemUsage ?? '')) ?? 0);
    per.set(key, e);
  }
  const out = new Map<string, { samples: number; cpuMean: number; cpuPeak: number; memPeak: number; replicas: number }>();
  for (const [key, e] of per) {
    const service = key.split('@')[0]!;
    const cpu = e.cpu.reduce((a, b) => a + b, 0); const mem = e.mem.reduce((a, b) => a + b, 0);
    const o = out.get(service) ?? { samples: 0, cpuMean: 0, cpuPeak: 0, memPeak: 0, replicas: 0 };
    o.cpuMean = (o.cpuMean * o.samples + cpu) / (o.samples + 1);
    o.samples++; o.cpuPeak = Math.max(o.cpuPeak, cpu); o.memPeak = Math.max(o.memPeak, mem); o.replicas = Math.max(o.replicas, e.cpu.length);
    out.set(service, o);
  }
  return out;
}

function k6Table(name: string, s: Json | null) {
  if (!s) return `| ${name} | not run | | | | | | |`;
  const m = s.metrics as Json;
  const cls = (c: string) => { const x = m[`http_req_duration{class:${c}}`]; return x ? `${fmt(x.med)} / ${fmt(x['p(95)'])} / ${fmt(x['p(99)'])}` : '–'; };
  const thresholdsFailed = Object.values(m).filter((x: any) => x?.thresholds && Object.values(x.thresholds).some((v) => v === true)).length;
  const failed = m.http_req_failed ? `${m.http_req_failed.passes} (${fmt(100 * m.http_req_failed.value, 3)}%)` : '–';
  const breaches = (m.tenant_isolation_breaches?.count ?? 0) + (m.residency_breaches?.count ?? 0);
  return `| ${name} | ${m.http_reqs?.count ?? '–'} (${fmt(m.http_reqs?.rate)}/s; ${m.dropped_iterations?.count ?? 0} dropped) | ${failed} | ${cls('read')} | ${cls('write')} | ${cls('async')} | ${breaches} | ${thresholdsFailed === 0 ? 'pass' : `**fail** (${thresholdsFailed})`} |`;
}

export function summarise(dir: string, env: NodeJS.ProcessEnv = process.env) {
  const e = parseEnv(existsSync(join(dir, 'environment.txt')) ? readFileSync(join(dir, 'environment.txt'), 'utf8') : '');
  const tenants = Number(e.EFF_COUNTRIES ?? 50) * Number(e.EFF_TENANTS ?? 10);
  const lines: string[] = [];
  lines.push(`## Measured (run ${e.run_id ?? '?'}, commit ${(e.commit ?? '?').slice(0, 12)})`, '');
  lines.push(`Host: ${e.host_cpus ?? '?'} CPUs, ${fmt(Number(e.host_memory_bytes) / 2 ** 30)} GiB. Synthetic data: ${e.EFF_COUNTRIES ?? 50} countries × ${e.EFF_TENANTS ?? 10} tenants = ${tenants} tenants, ${e.EFF_ACCOUNTS ?? 20} accounts each.`, '');

  const rdir = join(dir, 'rehearsal');
  // The harness writes its report into --out itself (rehearse.sh), or into a run folder below it.
  const rfolder = existsSync(join(rdir, 'rehearsal-report.json')) ? rdir
    : (existsSync(rdir) ? readdirSync(rdir).map((x) => join(rdir, x)).find((x) => existsSync(join(x, 'rehearsal-report.json'))) : undefined);
  const rep = rfolder ? read(join(rfolder, 'rehearsal-report.json')) : null;
  lines.push('### Rehearsal (tools/rehearsal)', '');
  if (rep) {
    lines.push(`Outcome: **${rep.outcome}**.`, '', '| Step | Result | Checks |', '|---|---|---|');
    for (const s of rep.steps ?? []) lines.push(`| ${s.id} | ${s.status} | ${(s.checks ?? []).map((c: Json) => `${c.status}: ${String(c.name).replace(/\|/g, '/')}`).join('; ')} |`);
  } else lines.push('Not run, or no report.');
  lines.push('', '### Multi-country load test (tests/load/multi-country.js)', '',
    '| Run | Requests (rate; iterations k6 could not start) | Failed | Reads p50 / p95 / p99 ms | Writes p50 / p95 / p99 ms | Publishing submissions p50 / p95 / p99 ms | Isolation + residency breaches | Thresholds |',
    '|---|---|---|---|---|---|---|---|');
  lines.push(k6Table('rates ×1 (rehearsal load step)', rfolder ? read(join(rfolder, 'load-summary.json')) : null));
  for (const f of readdirSync(dir).filter((x) => /^k6-x[\d.]+\.json$/.test(x)).sort()) lines.push(k6Table(`rates ×${f.slice(4, -5)}`, read(join(dir, f))));

  const ai = read(join(dir, 'ai-throughput.json'));
  lines.push('', '### AI throughput (infra/efficiency/ai-throughput.ts)', '');
  if (ai) {
    lines.push(`${ai.submitted} of ${ai.requested} \`${ai.task_type}\` tasks for ${ai.tenants} tenants in ${ai.countries} countries; final statuses ${JSON.stringify(ai.by_status)}` +
      `${Object.keys(ai.submit_errors ?? {}).length ? `; refused at submission ${JSON.stringify(ai.submit_errors)}` : ''}.`, '',
      '| Throughput | Request to result p50 / p95 / p99 / max | Tokens per task (recorded) |', '|---|---|---|',
      `| ${fmt(ai.tasks_per_minute)} tasks/min over ${fmt(ai.wall_seconds)} s | ${[ai.latency_ms.p50, ai.latency_ms.p95, ai.latency_ms.p99, ai.latency_ms.max].map((x: number) => fmt(x / 1000, 2)).join(' / ')} s | ${ai.tokens.per_task ?? '–'} |`);
  } else lines.push('Not run.');

  const res = resources(existsSync(join(dir, 'docker-stats.jsonl')) ? readFileSync(join(dir, 'docker-stats.jsonl'), 'utf8').split('\n') : [], e.EFF_PROJECT ?? 'thyron-efficiency');
  lines.push('', '### Resources while measuring (docker stats, every 5 s)', '', '| Service | Replicas | CPU mean / peak (cores) | Memory peak (MiB) |', '|---|---|---|---|');
  let cpu = 0; let mem = 0;
  for (const [s, r] of [...res].sort()) {
    lines.push(`| ${s} | ${r.replicas} | ${fmt(r.cpuMean, 2)} / ${fmt(r.cpuPeak, 2)} | ${fmt(r.memPeak, 0)} |`);
    if (['api', 'worker', 'db'].includes(s)) { cpu += r.cpuPeak; mem += r.memPeak; }
  }
  const load = existsSync(join(dir, 'host-load.txt')) ? readFileSync(join(dir, 'host-load.txt'), 'utf8').split('\n').map((l) => Number(l.split(' ')[1])).filter((x) => !Number.isNaN(x)) : [];
  if (load.length) lines.push('', `Host load average (1 min) during the run: mean ${fmt(load.reduce((a, b) => a + b, 0) / load.length)}, peak ${fmt(Math.max(...load))}, on ${e.host_cpus ?? '?'} CPUs.`);
  lines.push('', '### Cost model (platform services only: api, worker, db; peak use)', '');
  lines.push(`Peak ${fmt(cpu, 2)} cores and ${fmt(mem / 1024, 2)} GiB for ${tenants} tenants: ${fmt((1000 * cpu) / tenants, 2)} millicores and ${fmt(mem / tenants, 1)} MiB per tenant at the load measured.`);
  const pc = env.EFF_PRICE_VCPU_HOUR, pg = env.EFF_PRICE_GB_HOUR, cur = env.EFF_PRICE_CURRENCY;
  if (pc && pg && cur) {
    const month = (cpu * Number(pc) + (mem / 1024) * Number(pg)) * 730;
    lines.push(`At ${pc} ${cur} per vCPU-hour and ${pg} ${cur} per GiB-hour (given for this report, not THYRON prices): ${fmt(month, 2)} ${cur} a month for the environment, ${fmt(month / tenants, 4)} ${cur} per tenant.`);
  } else lines.push('No prices given (EFF_PRICE_VCPU_HOUR, EFF_PRICE_GB_HOUR, EFF_PRICE_CURRENCY): resources only.');
  if (existsSync(join(dir, 'database.txt'))) lines.push('', '### Database', '', '```', readFileSync(join(dir, 'database.txt'), 'utf8').split('\n').filter((l) => !/^\s*Container /.test(l)).join('\n').trim(), '```');
  return `${lines.join('\n')}\n`;
}

if (process.argv[1]?.endsWith('summarise.ts')) {
  const dir = process.argv[2];
  if (!dir) { process.stderr.write('usage: summarise.ts <results dir>\n'); process.exit(2); }
  process.stdout.write(summarise(dir));
}
