// The rehearsal's steps: the M16 acceptance items, each as a set of checks.
import { spawn } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Config, Role } from './config.ts';
import type { Check, Status } from './report.ts';
import { jwtClaims, oidcFormSignIn, SignInError, usedSecondFactor } from './signin.ts';

export interface Ctx {
  cfg: Config;
  runId: string;
  outDir: string;
  repo: string;
  fetch: typeof fetch;
  redact: (s: string) => string;
  /** Tokens obtained by the sign-in step, by role. */
  tokens: Partial<Record<Role, string>>;
  /** The environment the rehearsal was given (hooks read their REHEARSAL_HOOKENV_ settings from it). */
  env: NodeJS.ProcessEnv;
  log: (s: string) => void;
}

export interface StepDef {
  id: string;
  title: string;
  acceptance: string;
  run(ctx: Ctx): Promise<{ checks: Check[]; artefacts?: string[] }>;
}

const pass = (name: string, detail?: string, ms?: number): Check => ({ name, status: 'pass', detail, ms });
const fail = (name: string, detail: string): Check => ({ name, status: 'fail', detail });
const na = (name: string, detail: string): Check => ({ name, status: 'not_available', detail });

interface Answer { status: number; headers: Headers; body: Record<string, unknown> | null; ms: number }

async function call(ctx: Ctx, base: string, path: string, opts: { method?: string; token?: string; workspace?: string | null; body?: unknown; headers?: Record<string, string> } = {}): Promise<Answer> {
  const started = Date.now();
  const headers: Record<string, string> = { accept: 'application/json', ...opts.headers };
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  if (opts.workspace) headers['x-workspace-id'] = opts.workspace;
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  const res = await ctx.fetch(`${base}${path}`, { method: opts.method ?? 'GET', headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    redirect: 'manual', signal: AbortSignal.timeout(30_000) });
  const text = await res.text();
  let body: Record<string, unknown> | null = null;
  try { body = text ? JSON.parse(text) as Record<string, unknown> : null; } catch { body = null; }
  return { status: res.status, headers: res.headers, body, ms: Date.now() - started };
}

const code = (a: Answer) => (a.body && typeof a.body.code === 'string' ? a.body.code : '');
const data = (a: Answer) => (a.body?.data ?? null) as Record<string, unknown> | null;
const said = (a: Answer) => `${a.status}${code(a) ? ` ${code(a)}` : ''}`;

/** Runs a check, turning an unexpected error (the service unreachable, a timeout) into a failure that names it. */
async function guarded(ctx: Ctx, name: string, fn: () => Promise<Check | Check[]>): Promise<Check[]> {
  try {
    const r = await fn();
    return Array.isArray(r) ? r : [r];
  } catch (e) {
    return [fail(name, ctx.redact(e instanceof Error ? `${e.name === 'TimeoutError' ? 'timed out' : e.message}` : String(e)))];
  }
}

// ---------------------------------------------------------------- 1. health

const health: StepDef = {
  id: 'health', title: 'Health of every plane and web application',
  acceptance: 'Production deployment live in its regions; monitoring and on-call live (the probes they watch answer)',
  async run(ctx) {
    const checks: Check[] = [];
    const planes = [{ name: 'data plane', url: ctx.cfg.apiUrl }, ...ctx.cfg.controlApiUrls.map((url, i) => ({ name: `control plane ${i + 1}`, url }))];
    for (const p of planes) {
      for (const probe of ['live', 'ready']) {
        checks.push(...await guarded(ctx, `${p.name} ${probe} (${p.url})`, async () => {
          const a = await call(ctx, p.url, `/health/${probe}`);
          return a.status === 200 ? pass(`${p.name} ${probe} (${p.url})`, `200`, a.ms) : fail(`${p.name} ${probe} (${p.url})`, `answered ${said(a)}`);
        }));
      }
      if (p.url.startsWith('https:')) {
        checks.push(...await guarded(ctx, `${p.name} sends Strict-Transport-Security`, async () => {
          const a = await call(ctx, p.url, '/health/live');
          return a.headers.get('strict-transport-security') ? pass(`${p.name} sends Strict-Transport-Security`) : fail(`${p.name} sends Strict-Transport-Security`, 'header missing');
        }));
      }
    }
    if (ctx.cfg.controlApiUrls.length === 0) checks.push(na('control planes', 'REHEARSAL_CONTROL_API_URLS names no control-plane API'));
    if (ctx.cfg.webUrls.length === 0) checks.push(na('web applications', 'REHEARSAL_WEB_URLS names no web application'));
    for (const w of ctx.cfg.webUrls) {
      checks.push(...await guarded(ctx, `web ${w}`, async () => {
        const started = Date.now();
        const res = await ctx.fetch(`${w}/`, { redirect: 'manual', signal: AbortSignal.timeout(30_000) });
        const html = await res.text();
        const out: Check[] = [];
        out.push(res.status === 200 && /<html/i.test(html) ? pass(`web ${w} serves its page`, '200', Date.now() - started) : fail(`web ${w} serves its page`, `answered ${res.status}`));
        out.push(res.headers.get('content-security-policy') ? pass(`web ${w} sends a Content-Security-Policy`) : fail(`web ${w} sends a Content-Security-Policy`, 'header missing'));
        out.push(!/jsxDEV|react-jsx-dev-runtime/.test(html) ? pass(`web ${w} is a production build`) : fail(`web ${w} is a production build`, 'the page carries development-mode code'));
        return out;
      }));
    }
    return { checks };
  },
};

// ---------------------------------------------------------------- 2. sign-in

const SIGN_IN_ROLES: Role[] = ['author', 'reviewer', 'publisher', 'staff', 'foreign'];

const signIn: StepDef = {
  id: 'sign-in', title: 'Sign-in with multi-factor authentication',
  acceptance: 'Production identity provider with MFA for people (customers and staff)',
  async run(ctx) {
    const checks: Check[] = [];
    checks.push(...await guarded(ctx, 'a request without a token is refused', async () => {
      const a = await call(ctx, ctx.cfg.apiUrl, '/api/v1/identity/me');
      return a.status === 401 ? pass('a request without a token is refused', said(a)) : fail('a request without a token is refused', `answered ${said(a)}`);
    }));
    for (const role of SIGN_IN_ROLES) {
      const u = ctx.cfg.users[role];
      if (!u) {
        checks.push(na(`${role}: signs in`, `no REHEARSAL_${role.toUpperCase()}_TOKEN or _USERNAME`));
        continue;
      }
      let token = u.token;
      if (ctx.cfg.signIn === 'oidc-form' && !token) {
        const client = role === 'staff' ? ctx.cfg.staffOidc : ctx.cfg.customerOidc;
        if (!client) { checks.push(na(`${role}: signs in`, `no ${role === 'staff' ? 'REHEARSAL_STAFF_OIDC_ISSUER' : 'REHEARSAL_OIDC_ISSUER'}`)); continue; }
        if (!u.username || !u.password || !u.totpSecret) { checks.push(fail(`${role}: signs in`, 'user name, password and TOTP secret are all needed')); continue; }
        const started = Date.now();
        try {
          token = (await oidcFormSignIn(client, { username: u.username, password: u.password, totpSecret: u.totpSecret }, { fetch: ctx.fetch })).accessToken;
          checks.push(pass(`${role}: signs in at the identity provider (password and one-time code)`, undefined, Date.now() - started));
        } catch (e) {
          checks.push(fail(`${role}: signs in at the identity provider (password and one-time code)`, ctx.redact(e instanceof SignInError ? e.message : String(e))));
          continue;
        }
      }
      if (!token) { checks.push(fail(`${role}: signs in`, 'no token')); continue; }
      let claims: Record<string, unknown>;
      try { claims = jwtClaims(token); } catch (e) { checks.push(fail(`${role}: the token is a JWT`, (e as Error).message)); continue; }
      const exp = typeof claims.exp === 'number' ? claims.exp : 0;
      if (exp * 1000 < Date.now() + 60_000) { checks.push(fail(`${role}: the token is current`, 'expired or expires within a minute')); continue; }
      checks.push(usedSecondFactor(claims) ? pass(`${role}: the token records a second factor`, `amr ${JSON.stringify(claims.amr)}`)
        : fail(`${role}: the token records a second factor`, `amr ${JSON.stringify(claims.amr ?? null)}`));
      ctx.tokens[role] = token;
      if (role === 'staff') {
        const base = ctx.cfg.controlApiUrls[0];
        if (!base) { checks.push(na('staff: the control plane accepts the token', 'no control-plane API')); continue; }
        checks.push(...await guarded(ctx, 'staff: the control plane accepts the token', async () => {
          const a = await call(ctx, base, ctx.cfg.staffProbe, { token });
          return a.status === 200 ? pass('staff: the control plane accepts the token', said(a), a.ms) : fail('staff: the control plane accepts the token', `answered ${said(a)}`);
        }));
      } else if (role !== 'foreign') {
        checks.push(...await guarded(ctx, `${role}: the data plane accepts the token`, async () => {
          const a = await call(ctx, ctx.cfg.apiUrl, '/api/v1/identity/me', { token, workspace: ctx.cfg.publishing.workspaceId });
          return a.status === 200 ? pass(`${role}: the data plane accepts the token`, `roles ${JSON.stringify((data(a) ?? {}).roles ?? [])}`, a.ms)
            : fail(`${role}: the data plane accepts the token`, `answered ${said(a)}`);
        }));
      }
    }
    return { checks };
  },
};

// ---------------------------------------------------------------- 3. residency

const residency: StepDef = {
  id: 'residency', title: 'Data residency: each plane refuses what it does not serve',
  acceptance: 'Production deployment live in its regions (tenant data served only in its home region)',
  async run(ctx) {
    const checks: Check[] = [];
    const customer = ctx.tokens.author;
    if (!customer) checks.push(na('control plane refuses customer requests', 'no signed-in customer (sign-in step)'));
    else if (ctx.cfg.controlApiUrls.length === 0) checks.push(na('control plane refuses customer requests', 'no control-plane API'));
    else for (const [i, base] of ctx.cfg.controlApiUrls.entries()) {
      checks.push(...await guarded(ctx, `control plane ${i + 1} refuses customer requests`, async () => {
        const a = await call(ctx, base, '/api/v1/identity/me', { token: customer });
        return a.status === 421 && code(a) === 'residency.control_plane' ? pass(`control plane ${i + 1} refuses customer requests`, said(a))
          : fail(`control plane ${i + 1} refuses customer requests`, `answered ${said(a)}`);
      }));
    }
    const foreign = ctx.tokens.foreign;
    if (!foreign) checks.push(na('data plane refuses a tenant homed elsewhere', 'no REHEARSAL_FOREIGN user (a synthetic tenant homed in another region)'));
    else checks.push(...await guarded(ctx, 'data plane refuses a tenant homed elsewhere', async () => {
      const a = await call(ctx, ctx.cfg.apiUrl, '/api/v1/identity/me', { token: foreign });
      const home = a.headers.get('thyron-home-region');
      if (a.status !== 421 || code(a) !== 'residency.wrong_region') return fail('data plane refuses a tenant homed elsewhere', `answered ${said(a)}`);
      if (ctx.cfg.foreignHomeRegion && home !== ctx.cfg.foreignHomeRegion) return fail('data plane refuses a tenant homed elsewhere', `named home region ${home ?? 'none'}, expected ${ctx.cfg.foreignHomeRegion}`);
      return pass('data plane refuses a tenant homed elsewhere', `${said(a)}, home region ${home ?? 'not named'}`);
    }));
    if (customer) checks.push(...await guarded(ctx, 'data plane serves its own tenant', async () => {
      const a = await call(ctx, ctx.cfg.apiUrl, '/api/v1/identity/me', { token: customer, workspace: ctx.cfg.publishing.workspaceId });
      return a.status === 200 ? pass('data plane serves its own tenant', said(a)) : fail('data plane serves its own tenant', `answered ${said(a)}`);
    }));
    return { checks };
  },
};

// ---------------------------------------------------------------- 4. publishing

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const publishing: StepDef = {
  id: 'publishing', title: 'Publishing round trip with synthetic content',
  acceptance: 'Production rehearsal: write, review, approve by a second person, publish once (idempotent), take down',
  async run(ctx) {
    const p = ctx.cfg.publishing;
    const { author, reviewer, publisher } = ctx.tokens;
    const missing = [!author && 'author', !reviewer && 'reviewer', !publisher && 'publisher'].filter(Boolean);
    if (missing.length) return { checks: [na('publishing round trip', `not signed in: ${missing.join(', ')}`)] };
    const ids = [!p.workspaceId && 'REHEARSAL_WORKSPACE_ID', !p.organisationId && 'REHEARSAL_ORGANISATION_ID', !p.accountId && 'REHEARSAL_ACCOUNT_ID',
      !p.language && 'REHEARSAL_CONTENT_LANGUAGE'].filter(Boolean);
    if (ids.length) return { checks: [na('publishing round trip', `not configured: ${ids.join(', ')}`)] };
    const checks: Check[] = [];
    const api = ctx.cfg.apiUrl;
    const ws = p.workspaceId;
    const run = async (name: string, fn: () => Promise<Check | Check[]>) => { const r = await guarded(ctx, name, fn); checks.push(...r); return r.every((c) => c.status === 'pass'); };

    let itemId = '', versionId = '', sha = '', approvalId = '';
    const title = `THYRON rehearsal ${ctx.runId}`;
    const ok = await run('author writes synthetic content', async () => {
      const a = await call(ctx, api, '/api/v1/content', { method: 'POST', token: author, workspace: ws, body: { workspace_id: ws, content_type: p.contentType,
        responsible_organisation_id: p.organisationId, language: p.language, title, body: `Rehearsal notice ${ctx.runId}. Synthetic test content; no action needed.` } });
      if (a.status !== 201) return fail('author writes synthetic content', `answered ${said(a)}`);
      itemId = String(data(a)!.id); versionId = String(data(a)!.version_id);
      return pass('author writes synthetic content', `item ${itemId}`, a.ms);
    })
      && await run('author asks for review', async () => {
        const a = await call(ctx, api, `/api/v1/content/${itemId}/review-requests`, { method: 'POST', token: author, workspace: ws, body: { version_id: versionId, note: 'Production rehearsal' } });
        if (a.status !== 201) return fail('author asks for review', `answered ${said(a)}`);
        const v = await call(ctx, api, `/api/v1/content/${itemId}`, { token: author, workspace: ws });
        sha = String((data(v)?.current_version as Record<string, unknown> | undefined)?.content_sha256 ?? '');
        return sha ? pass('author asks for review', undefined, a.ms) : fail('author asks for review', `could not read the version's hash (${said(v)})`);
      })
      && await run('the author cannot approve their own content', async () => {
        const a = await call(ctx, api, `/api/v1/content/${itemId}/approvals`, { method: 'POST', token: author, workspace: ws, body: { version_id: versionId, version_sha256: sha, decision: 'approved' } });
        return a.status >= 400 && a.status < 500 ? pass('the author cannot approve their own content', said(a)) : fail('the author cannot approve their own content', `answered ${said(a)}`);
      })
      && await run('a second person approves', async () => {
        const a = await call(ctx, api, `/api/v1/content/${itemId}/approvals`, { method: 'POST', token: reviewer, workspace: ws, body: { version_id: versionId, version_sha256: sha, decision: 'approved' } });
        if (a.status !== 201) return fail('a second person approves', `answered ${said(a)}`);
        approvalId = String(data(a)!.id);
        return pass('a second person approves', `approval ${approvalId}`, a.ms);
      });
    if (!ok) { await withdraw(ctx, checks, itemId); return { checks }; }

    const key = `rehearsal-${ctx.runId}`;
    const job = { content_version_id: versionId, account_ids: [p.accountId], approval_reference: approvalId };
    let jobId = '';
    const queued = await run('publisher queues the publication', async () => {
      const a = await call(ctx, api, '/api/v1/publishing/jobs', { method: 'POST', token: publisher, workspace: ws, body: job, headers: { 'idempotency-key': key } });
      if (a.status !== 202) return fail('publisher queues the publication', `answered ${said(a)}`);
      jobId = String((data(a)!.job_ids as string[])[0]);
      return pass('publisher queues the publication', `job ${jobId}`, a.ms);
    }) && await run('the same request again queues nothing new (idempotency key)', async () => {
      const a = await call(ctx, api, '/api/v1/publishing/jobs', { method: 'POST', token: publisher, workspace: ws, body: job, headers: { 'idempotency-key': key } });
      const again = (data(a)?.job_ids as string[] | undefined) ?? [];
      return a.status < 300 && again.length === 1 && again[0] === jobId ? pass('the same request again queues nothing new (idempotency key)', `${a.status}, same job`)
        : fail('the same request again queues nothing new (idempotency key)', `answered ${said(a)} with ${JSON.stringify(again)}`);
    });
    if (queued && p.expect === 'published') {
      await run('the platform accepts it and a receipt is recorded', async () => {
        const until = Date.now() + p.timeoutSeconds * 1000;
        let last: Record<string, unknown> | null = null;
        const started = Date.now();
        while (Date.now() < until) {
          const a = await call(ctx, api, `/api/v1/publishing/jobs/${jobId}`, { token: publisher, workspace: ws });
          last = data(a);
          const status = String(last?.status ?? '');
          if (status === 'completed') {
            const receipt = last?.receipt as Record<string, unknown> | null;
            const tries = (last?.attempts as unknown[] | undefined)?.length ?? 0;
            return receipt?.external_post_id ? pass('the platform accepts it and a receipt is recorded', `completed after ${tries} attempt(s), post ${String(receipt.external_post_id)}`, Date.now() - started)
              : fail('the platform accepts it and a receipt is recorded', 'completed without a receipt');
          }
          if (['failed', 'cancelled'].includes(status)) return fail('the platform accepts it and a receipt is recorded', `job ${status}: ${String(last?.last_error ?? '')}`);
          await sleep(2000);
        }
        return fail('the platform accepts it and a receipt is recorded', `still ${String(last?.status ?? 'unknown')} after ${p.timeoutSeconds} s`);
      });
    } else if (queued) {
      checks.push(na('the platform receives it and a receipt is recorded', 'REHEARSAL_PUBLISH_EXPECT=queued: the environment has no platform test account or simulator yet'));
    }
    await withdraw(ctx, checks, itemId);
    return { checks };
  },
};

/** Withdraws the synthetic item: takes down what was published and cancels what was not. Always attempted, so the rehearsal leaves nothing live. */
async function withdraw(ctx: Ctx, checks: Check[], itemId: string) {
  if (!itemId) return;
  checks.push(...await guarded(ctx, 'the synthetic content is withdrawn (take-down)', async () => {
    const a = await call(ctx, ctx.cfg.apiUrl, `/api/v1/content/${itemId}/withdrawal`, { method: 'POST', token: ctx.tokens.reviewer, workspace: ctx.cfg.publishing.workspaceId,
      body: { reason: `Production rehearsal ${ctx.runId} finished`, public_notice: 'Withdrawn: this was a test of the publishing system.' } });
    if (a.status !== 201) return fail('the synthetic content is withdrawn (take-down)', `answered ${said(a)}`);
    const d = data(a) ?? {};
    return pass('the synthetic content is withdrawn (take-down)', `from ${String(d.from_status)}, ${String(d.jobs_cancelled ?? 0)} job(s) cancelled`);
  }));
}

// ---------------------------------------------------------------- 5–7. hooks

/**
 * A hook is a command run by the shell, given by the environment (it holds
 * the infrastructure-specific part: restoring a backup, failing over a
 * region, deleting an exited tenant). Exit 0 is a pass, 3 is "not
 * available", anything else a failure. Its last output line may be JSON
 * {"status": ..., "detail": ..., "measurements": {...}}; a "pass" there
 * counts only with exit 0. Output goes to a log beside the report.
 */
function hookStep(id: string, title: string, acceptance: string, pick: (c: Config) => string | null, variable: string, missing: string): StepDef {
  return {
    id, title, acceptance,
    async run(ctx) {
      const cmd = pick(ctx.cfg);
      if (!cmd) return { checks: [na(title, `${variable} is not set: ${missing}`)] };
      const logName = `${id}.log`;
      const log = createWriteStream(join(ctx.outDir, logName));
      const started = Date.now();
      const env: NodeJS.ProcessEnv = { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', REHEARSAL_RUN_ID: ctx.runId, REHEARSAL_STEP: id,
        REHEARSAL_OUT_DIR: ctx.outDir, REHEARSAL_REPO: ctx.repo };
      // Settings meant for hooks pass through (REHEARSAL_HOOKENV_X becomes X); nothing else of this process's environment does.
      for (const [k, v] of Object.entries(ctx.env)) if (k.startsWith('REHEARSAL_HOOKENV_') && v !== undefined) env[k.slice('REHEARSAL_HOOKENV_'.length)] = v;
      let lastLine = '';
      const exit = await new Promise<number | null>((res) => {
        const child = spawn('sh', ['-c', cmd], { cwd: ctx.repo, env, stdio: ['ignore', 'pipe', 'pipe'] });
        const t = setTimeout(() => child.kill('SIGTERM'), ctx.cfg.hooks.timeoutSeconds * 1000);
        child.stdout.on('data', (b: Buffer) => {
          const s = b.toString('utf8');
          log.write(ctx.redact(s));
          const lines = s.split('\n').map((l) => l.trim()).filter(Boolean);
          if (lines.length) lastLine = lines[lines.length - 1]!;
        });
        child.stderr.on('data', (b: Buffer) => log.write(ctx.redact(b.toString('utf8'))));
        child.on('error', () => { clearTimeout(t); res(127); });
        child.on('exit', (c) => { clearTimeout(t); res(c); });
      });
      await new Promise((r) => log.end(r));
      const ms = Date.now() - started;
      let said: { status?: string; detail?: string; measurements?: Record<string, unknown> } = {};
      try { if (lastLine.startsWith('{')) said = JSON.parse(lastLine); } catch { said = {}; }
      const detail = ctx.redact([said.detail, said.measurements ? `measurements ${JSON.stringify(said.measurements)}` : ''].filter(Boolean).join('; '));
      let status: Status;
      if (exit === 3 || said.status === 'not_available') status = 'not_available';
      else if (exit === 0 && (said.status === undefined || said.status === 'pass')) status = 'pass';
      else status = 'fail';
      const name = `${title} (hook)`;
      return { checks: [{ name, status, ms, detail: detail || `exit ${exit ?? 'killed'}` }], artefacts: [logName] };
    },
  };
}

const backupRestore = hookStep('backup-restore', 'Backup restored and verified', 'Backup restore verified in production (DR drill: RTO and RPO measured)',
  (c) => c.hooks.backupRestore, 'REHEARSAL_HOOK_BACKUP_RESTORE',
  'no restore procedure for this environment (tools/rehearsal/hooks/restore-check.sh is the reference for a PostgreSQL the operator can reach)');
const failover = hookStep('control-plane-failover', 'Control-plane failover', 'Production deployment live in two control-plane regions; failover rehearsed',
  (c) => c.hooks.controlPlaneFailover, 'REHEARSAL_HOOK_CONTROL_PLANE_FAILOVER', 'the failover procedure belongs to the production infrastructure, not built yet');
const exitDeletion = hookStep('exit-deletion', 'Tenant exit with verified deletion', 'A synthetic tenant exits: export, deletion and its verification in every store',
  (c) => c.hooks.exitDeletion, 'REHEARSAL_HOOK_EXIT_DELETION', 'deleting a whole tenant needs a synthetic tenant made for it and the stores\' verification (backups, object store), not set up yet');

// ---------------------------------------------------------------- 8. load

const load: StepDef = {
  id: 'load', title: 'Load test', acceptance: 'The 1,000-account load test (release gate G-07) against the production deployment',
  async run(ctx) {
    const l = ctx.cfg.load;
    if (!l.tokens) return { checks: [na('load test', 'REHEARSAL_LOAD_TOKENS is not set: the synthetic load tenants\' tokens (tests/load/README.md)')] };
    if (!existsSync(l.tokens)) return { checks: [fail('load test', `REHEARSAL_LOAD_TOKENS names no file`)] };
    const script = resolve(ctx.repo, l.script);
    if (!existsSync(script)) return { checks: [fail('load test', `no script ${l.script}`)] };
    const summary = 'load-summary.json';
    const logName = 'load.log';
    const log = createWriteStream(join(ctx.outDir, logName));
    const started = Date.now();
    const args = ['run', '--quiet', '--summary-export', join(ctx.outDir, summary), '-e', `BASE_URL=${l.baseUrl ?? ctx.cfg.apiUrl}`, '-e', `TOKENS=${resolve(l.tokens)}`, ...l.args, script];
    const exit = await new Promise<number | null>((res) => {
      const child = spawn(l.k6, args, { cwd: ctx.repo, env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '' }, stdio: ['ignore', 'pipe', 'pipe'] });
      child.stdout.on('data', (b: Buffer) => log.write(ctx.redact(b.toString('utf8'))));
      child.stderr.on('data', (b: Buffer) => log.write(ctx.redact(b.toString('utf8'))));
      child.on('error', () => res(127));
      child.on('exit', (c) => res(c));
    });
    await new Promise((r) => log.end(r));
    const ms = Date.now() - started;
    if (exit === 127) return { checks: [na('load test', `k6 is not installed (${l.k6}); REHEARSAL_K6 names it`)], artefacts: [logName] };
    // k6 exits 99 when a threshold fails.
    return { checks: [exit === 0 ? pass('load test: every threshold met', `${l.script}`, ms)
      : fail('load test: every threshold met', exit === 99 ? 'a threshold failed (see load-summary.json)' : `k6 exited ${exit}`)], artefacts: existsSync(join(ctx.outDir, summary)) ? [logName, summary] : [logName] };
  },
};

export const STEPS: StepDef[] = [health, signIn, residency, publishing, backupRestore, failover, exitDeletion, load];

export function newRunId(now = new Date()): string {
  return `${now.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')}-${randomUUID().slice(0, 8)}`;
}

export function ensureDir(d: string) { mkdirSync(d, { recursive: true }); }
