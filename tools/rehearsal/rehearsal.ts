#!/usr/bin/env node
// THYRON production rehearsal (M16): runs the acceptance steps against one
// environment and writes an evidence report. Everything about the
// environment (addresses, synthetic users' credentials, hooks) comes from
// the environment variables; see README.md.
//
//   node tools/rehearsal/rehearsal.ts [--out DIR] [--only a,b] [--skip a,b] [--list]
//
// Exit 0: every step passed. 1: a step failed. 2: usage or settings error.
// 3: nothing failed but some steps were not available or skipped (the
// rehearsal is incomplete: never read that as a pass).
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ConfigError, loadConfig, secretsOf } from './lib/config.ts';
import { EXIT, outcomeOf, redactor, type Report, type Status, stepStatus, type StepResult, toMarkdown } from './lib/report.ts';
import { type Ctx, ensureDir, newRunId, STEPS } from './lib/steps.ts';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

function args(argv: string[]) {
  const out: { out?: string; only?: string[]; skip: string[]; list: boolean } = { skip: [], list: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    const next = () => { const v = argv[++i]; if (v === undefined) throw new ConfigError(`${a} needs a value`); return v; };
    if (a === '--out') out.out = next();
    else if (a === '--only') out.only = next().split(',').filter(Boolean);
    else if (a === '--skip') out.skip = next().split(',').filter(Boolean);
    else if (a === '--list') out.list = true;
    else throw new ConfigError(`unknown option ${a}`);
  }
  const known = new Set(STEPS.map((s) => s.id));
  for (const id of [...(out.only ?? []), ...out.skip]) if (!known.has(id)) throw new ConfigError(`unknown step ${id} (--list shows them)`);
  return out;
}

function commit(): string | null {
  try { return execFileSync('git', ['rev-parse', '--short=12', 'HEAD'], { cwd: REPO, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim() || null; } catch { return null; }
}

export async function main(argv: string[], env: NodeJS.ProcessEnv, io: { fetch?: typeof fetch; stdout?: (s: string) => void } = {}): Promise<number> {
  const print = io.stdout ?? ((s: string) => process.stdout.write(s));
  let opts: ReturnType<typeof args>;
  let cfg: ReturnType<typeof loadConfig>;
  try {
    opts = args(argv);
    if (opts.list) {
      for (const s of STEPS) print(`${s.id.padEnd(24)} ${s.title}\n`);
      return EXIT.passed;
    }
    cfg = loadConfig(env);
  } catch (e) {
    if (e instanceof ConfigError) { print(`rehearsal: ${e.message}\n`); return EXIT.usage; }
    throw e;
  }
  const runId = newRunId();
  const outDir = resolve(opts.out ?? join(REPO, 'rehearsal-results', runId));
  ensureDir(outDir);
  // Credentials given to hooks (names saying password, secret, token or key) are redacted as well.
  const hookSecrets = Object.entries(env).filter(([k, v]) => k.startsWith('REHEARSAL_HOOKENV_') && /PASSWORD|SECRET|TOKEN|KEY/i.test(k) && v).map(([, v]) => v!);
  const redact = redactor([...secretsOf(cfg), ...hookSecrets]);
  const ctx: Ctx = { cfg, runId, outDir, repo: REPO, fetch: io.fetch ?? fetch, redact, tokens: {}, env, log: (s) => print(redact(s)) };

  const startedAt = new Date().toISOString();
  const steps: StepResult[] = [];
  print(`THYRON rehearsal ${runId}: ${cfg.environment}\n`);
  for (const s of STEPS) {
    const started = new Date().toISOString();
    const chosen = (opts.only ? opts.only.includes(s.id) : true) && !opts.skip.includes(s.id);
    let checks;
    let artefacts: string[] = [];
    if (!chosen) checks = [{ name: s.title, status: 'skipped' as Status, detail: 'left out on request (--only or --skip)' }];
    else {
      try {
        const r = await s.run(ctx);
        checks = r.checks; artefacts = r.artefacts ?? [];
      } catch (e) {
        checks = [{ name: s.title, status: 'fail' as Status, detail: redact(e instanceof Error ? e.message : String(e)) }];
      }
    }
    const status = stepStatus(checks);
    steps.push({ id: s.id, title: s.title, acceptance: s.acceptance, status, checks, started_at: started, finished_at: new Date().toISOString(), artefacts });
    print(`  ${status.toUpperCase().padEnd(13)} ${s.title}\n`);
    for (const c of checks) if (c.status !== 'pass') print(`      ${c.status}: ${c.name}${c.detail ? `: ${c.detail}` : ''}\n`);
  }
  const totals: Record<Status, number> = { pass: 0, fail: 0, not_available: 0, skipped: 0 };
  for (const s of steps) totals[s.status]++;
  const report: Report = {
    format: 'thyron.rehearsal-report/1', run_id: runId, environment: cfg.environment, started_at: startedAt, finished_at: new Date().toISOString(),
    commit: commit(), targets: { data_plane_api: cfg.apiUrl, control_plane_apis: cfg.controlApiUrls, web_applications: cfg.webUrls },
    sign_in: cfg.signIn === 'oidc-form' ? 'OIDC authorisation code with PKCE, password and one-time code (form sign-in)' : 'tokens obtained out of band',
    outcome: outcomeOf(steps), steps, totals,
  };
  // Last line of defence: nothing in the report may carry a credential.
  const json = redact(JSON.stringify(report, null, 2));
  writeFileSync(join(outDir, 'rehearsal-report.json'), `${json}\n`);
  writeFileSync(join(outDir, 'rehearsal-report.md'), redact(toMarkdown(JSON.parse(json) as Report)));
  print(`Outcome: ${report.outcome} (${totals.pass} passed, ${totals.fail} failed, ${totals.not_available} not available, ${totals.skipped} skipped)\nReport: ${outDir}\n`);
  return EXIT[report.outcome];
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2), process.env).then((c) => { process.exitCode = c; }, (e) => { process.stderr.write(`rehearsal: ${e instanceof Error ? e.stack : String(e)}\n`); process.exitCode = 1; });
}
