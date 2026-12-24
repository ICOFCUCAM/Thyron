import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { AiChainResolver } from '../../src/ai/chain-resolver';
import { ProviderChain, ScriptedProvider } from '../../src/ai/gateway';
import { AiRunner } from '../../src/ai/runner';
import { METRICS, type MetricsRegistry } from '../../src/metrics/registry';
import { startHarness, T_A, T_B, W_A1, W_A2, W_B1, type Harness } from './harness';

// M21 workstream D: the AI controls end to end through the API and the AI
// worker, with two scripted providers ("alpha" and "beta", both in the
// fixtures' permitted region "test-region") and one outside it ("gamma").
// Nothing here calls a real provider.
let h: Harness;
const alpha = new ScriptedProvider('test-region', { input: 400, output: 200 }, 'alpha', 'alpha-model');
const beta = new ScriptedProvider('test-region', { input: 400, output: 200 }, 'beta', 'beta-model');
const gamma = new ScriptedProvider('outside-region', { input: 400, output: 200 }, 'gamma', 'gamma-model');
const chain = new ProviderChain([alpha, beta, gamma]);
const ORG = 'a0000000-0000-0000-0000-0000000000a1';
const SECOND_SUPER = '99999999-0000-0000-0000-0000000000d2';

const http = () => request(h.app.getHttpServer());
const as = (t: string, ws = W_A1) => ({ Authorization: `Bearer ${t}`, 'X-Workspace-Id': ws });
const tenant = (t: string) => ({ Authorization: `Bearer ${t}` });
const author = () => h.token('idp|author');
const reviewer = () => h.token('idp|reviewer');
const owner = () => h.token('idp|owner-a');
const staff = async (sub = 'staff|admin') => ({ Authorization: `Bearer ${await h.staffToken(sub)}` });
const runner = () => h.app.get(AiRunner);

const research = (over: Record<string, unknown> = {}) => ({
  suggestions: [{ title: 'Water advice', publisher: 'District health office', url: null, why: 'Official guidance' }], requested_tools: [], ...over,
});
const draft = (over: Record<string, unknown> = {}) => ({
  title: 'Boil water notice', body: 'Boil tap water for one minute before drinking until further notice.', summary_of_changes: 'First draft',
  cited_sources: [], open_questions: [], requested_tools: [], ...over,
});

function ask(task_type = 'source_research', extra: Record<string, unknown> = {}, ws = W_A1) {
  return { expect: async (code: number) => http().post('/api/v1/ai/tasks').set(as(await author(), ws))
    .send({ workspace_id: ws, task_type, input: { brief: 'Find official advice on boiling water at the clinic', language: 'en' }, ...extra }).expect(code) };
}
async function task(id: string) { return (await http().get(`/api/v1/ai/tasks/${id}`).set(as(await author())).expect(200)).body.data; }
async function calls(id: string) {
  return (await h.admin.query(`SELECT provider, outcome, input_tokens, output_tokens FROM ai.provider_calls WHERE task_id = $1 ORDER BY id`, [id])).rows;
}
async function fixtureDocument(tenantId: string, workspaceId: string, id: string, title: string, body: string, by: string) {
  await h.admin.query('BEGIN');
  try {
    await h.admin.query(`SELECT set_config('app.tenant_id', $1, true), set_config('app.workspace_id', $2, true)`, [tenantId, workspaceId]);
    await h.admin.query(`INSERT INTO ai.knowledge_documents (id, tenant_id, workspace_id, title, kind, language, body, submitted_by)
      VALUES ($1, $2, $3, $4, 'reference', 'en', $5, $6)`, [id, tenantId, workspaceId, title, body, by]);
    await h.admin.query(`UPDATE ai.knowledge_documents SET status = 'approved', decided_at = now(), decision_reason = 'Fixture' WHERE id = $1`, [id]);
    await h.admin.query('COMMIT');
  } catch (e) { await h.admin.query('ROLLBACK'); throw e; }
}
async function newItem() {
  const r = await http().post('/api/v1/content').set(as(await author())).send({ workspace_id: W_A1, content_type: 'public_announcement',
    responsible_organisation_id: ORG, language: 'en', title: 'Water', body: 'Boil water notice for the north district.' }).expect(201);
  return r.body.data.id as string;
}

beforeAll(async () => {
  h = await startHarness({ staff: true, llm: AiChainResolver.fromChain(chain), env: { AI_RUN_ON_REQUEST: 'false' } });
  await h.admin.query(`INSERT INTO global.platform_operators (id, external_identity_id, display_name, kind, role_code, status) VALUES
    ('${SECOND_SUPER}', 'staff|admin-two', 'Second Admin', 'human', 'platform_super_admin', 'active')`);
  await runner().registerOffer();
});
afterAll(async () => h.close());
beforeEach(async () => {
  await h.admin.query(`UPDATE ai.tasks SET status = 'cancelled' WHERE status IN ('queued', 'executing')`);
  for (const p of [alpha, beta, gamma]) p.reset();
});

describe('provider configuration in the staff console', () => {
  it('shows the deployment\'s offer with whether each key is configured, never a key', async () => {
    const r = await http().get('/api/v1/global/ai/providers').set(await staff('staff|operator')).expect(200);
    expect(r.body.data.offer.map((o: { provider: string; region: string; key_configured: boolean }) => `${o.provider}@${o.region}:${o.key_configured}`))
      .toEqual(['alpha@test-region:true', 'beta@test-region:true', 'gamma@outside-region:true']);
    expect(JSON.stringify(r.body.data)).not.toMatch(/api[_-]?key|token|secret/i);
  });

  it('narrows the chain only with a second super administrator\'s approval, and the change applies to the next task without a restart', async () => {
    // Widening is refused: a provider, model or region the deployment does not offer.
    const wide = await http().post('/api/v1/global/ai/provider-configs').set(await staff())
      .send({ mode: 'custom', entries: [{ provider: 'beta', model: 'bigger-model', region: 'test-region' }], reason: 'Try a larger model on beta' }).expect(409);
    expect(wide.body.code).toBe('ai.not_offered');
    await http().get('/api/v1/global/ai/providers').set(await staff()).expect(200);
    const p = await http().post('/api/v1/global/ai/provider-configs').set(await staff())
      .send({ mode: 'custom', entries: [{ provider: 'beta', model: 'beta-model', region: 'test-region' }], reason: 'Alpha is degraded: beta only for now' }).expect(201);
    expect(p.body.data).toMatchObject({ version: 1, status: 'proposed' });
    // The proposer cannot approve; an operator cannot either.
    expect((await http().post(`/api/v1/global/ai/provider-configs/${p.body.data.id}/decision`).set(await staff())
      .send({ approve: true, reason: 'Approving my own' }).expect(403)).body.code).toBe('global.two_person_rule');
    await http().post(`/api/v1/global/ai/provider-configs/${p.body.data.id}/decision`).set(await staff('staff|operator'))
      .send({ approve: true, reason: 'Operator approval' }).expect(403);
    // Before the approval, alpha serves.
    alpha.answer(research());
    const before = (await ask().expect(202)).body.data.id;
    await runner().drain();
    expect(await task(before)).toMatchObject({ status: 'review_required', model_provider: 'alpha' });
    const ok = await http().post(`/api/v1/global/ai/provider-configs/${p.body.data.id}/decision`).set(await staff('staff|admin-two'))
      .send({ approve: true, reason: 'Checked against the incident' }).expect(200);
    expect(ok.body.data).toMatchObject({ status: 'active', decided_by: SECOND_SUPER });
    // The next task, same process: beta serves, alpha is not asked.
    beta.answer(research());
    const after = (await ask().expect(202)).body.data.id;
    await runner().drain();
    expect(await task(after)).toMatchObject({ status: 'review_required', model_provider: 'beta' });
    expect(alpha.calls).toHaveLength(1);
    // Every step is in the platform audit chain.
    const audit = (await h.admin.query(`SELECT action FROM compliance.audit_events WHERE object_type = 'ai_provider_config' ORDER BY seq`)).rows.map((r) => r.action);
    expect(audit).toEqual(['global.ai_provider_config.proposed', 'global.ai_provider_config.approved']);
    // Back to the deployment's own chain, again with two people.
    const back = await http().post('/api/v1/global/ai/provider-configs').set(await staff('staff|admin-two'))
      .send({ mode: 'deployment', reason: 'Alpha has recovered: deployment chain' }).expect(201);
    await http().post(`/api/v1/global/ai/provider-configs/${back.body.data.id}/decision`).set(await staff()).send({ approve: true, reason: 'Recovered' }).expect(200);
  });
});

describe('the customer\'s choice of providers', () => {
  afterEach(async () => {
    await http().put('/api/v1/ai/provider-choice').set(tenant(await owner())).send({ providers: null, reason: 'Back to every provider' }).expect(200);
  });

  it('is the tenant owner\'s, and a provider not chosen is passed over and never sent the task', async () => {
    await http().put('/api/v1/ai/provider-choice').set(as(await reviewer())).send({ providers: ['beta'], reason: 'Only beta' }).expect(403);
    await http().put('/api/v1/ai/provider-choice').set(tenant(await owner())).send({ providers: ['beta'], reason: 'Board decision on AI providers' }).expect(200);
    const view = (await http().get('/api/v1/ai/providers').set(as(await author())).expect(200)).body.data;
    expect(view.providers.map((x: { provider: string; chosen: boolean; region_permitted: boolean }) => `${x.provider}:${x.chosen}:${x.region_permitted}`))
      .toEqual(['alpha:false:true', 'beta:true:true', 'gamma:false:false']);
    beta.answer(research());
    const id = (await ask().expect(202)).body.data.id;
    await runner().drain();
    expect(await task(id)).toMatchObject({ status: 'review_required', model_provider: 'beta' });
    expect(alpha.calls).toHaveLength(0);
    expect((await calls(id)).map((c) => `${c.provider}:${c.outcome}`)).toEqual(['alpha:not_permitted', 'beta:served']);
  });

  it('fails closed with a clear reason when no chosen provider is in a permitted region', async () => {
    await http().put('/api/v1/ai/provider-choice').set(tenant(await owner())).send({ providers: ['gamma'], reason: 'Only the outside provider' }).expect(200);
    const id = (await ask().expect(202)).body.data.id;
    await runner().drain();
    const t = await task(id);
    expect(t.status).toBe('failed');
    expect(t.error).toMatch(/^ai\.provider_not_chosen:/);
    expect(gamma.calls).toHaveLength(0);
  });
});

describe('citations and confidence', () => {
  it('keeps only citations of material the model was given, resolves them, and records the confidence', async () => {
    alpha.answer(research({ citations: [{ kind: 'document', number: 1, supports: 'The hotline' }, { kind: 'source', number: 9, supports: 'Invented' }],
      confidence: { level: 'medium', reason: 'One approved document supports it' } }));
    // An approved document of this workspace (submitted by the author, approved by a second person).
    const d = await http().post('/api/v1/ai/knowledge-documents').set(as(await author()))
      .send({ workspace_id: W_A1, title: 'Clinic style guide', kind: 'style_guide', language: 'en',
        body: 'Always name the clinic hotline when giving advice about boiling water.' }).expect(201);
    expect((await http().post(`/api/v1/ai/knowledge-documents/${d.body.data.id}/decision`).set(as(await author()))
      .send({ decision: 'approved', reason: 'Approving my own' }).expect(403)).body.code).toBe('auth.role_required');
    await http().post(`/api/v1/ai/knowledge-documents/${d.body.data.id}/decision`).set(as(await reviewer()))
      .send({ decision: 'approved', reason: 'Matches the style guide' }).expect(200);
    const id = (await ask().expect(202)).body.data.id;
    await runner().drain();
    const t = await task(id);
    expect(t.confidence).toBe('medium');
    expect(t.confidence_reason).toBe('One approved document supports it');
    expect(t.citations).toEqual([{ kind: 'document', number: 1, document_id: d.body.data.id, title: 'Clinic style guide', supports: 'The hotline' }]);
    expect(alpha.calls[0]!.user).toContain('kind="customer_documents"');
  });

  it('records a result without a confidence as low', async () => {
    alpha.answer(research());
    const id = (await ask().expect(202)).body.data.id;
    await runner().drain();
    expect(await task(id)).toMatchObject({ confidence: 'low', citations: [] });
  });
});

describe('retrieval isolation', () => {
  it('gives a task only its own tenant\'s and workspace\'s approved documents', async () => {
    // Tenant B's document, approved, with the same words, and one of tenant A's other workspace (both written as their own tenant would).
    await fixtureDocument(T_B, W_B1, 'b0000000-0000-0000-0000-0000000d0c01', 'B secret guide', 'B COMPANY SECRET: boiling water clinic advice is confidential.',
      '22222222-0000-0000-0000-000000000001');
    await fixtureDocument(T_A, W_A2, 'a0000000-0000-0000-0000-0000000d0c02', 'Investigations note', 'WORKSPACE TWO ONLY: boiling water clinic advice for investigators.',
      '11111111-0000-0000-0000-000000000003');
    alpha.answer(research());
    const id = (await ask().expect(202)).body.data.id;
    await runner().drain();
    expect((await task(id)).status).toBe('review_required');
    const prompt = alpha.calls[0]!.user;
    expect(prompt).toContain('Clinic style guide');
    expect(prompt).not.toContain('B COMPANY SECRET');
    expect(prompt).not.toContain('WORKSPACE TWO ONLY');
    // Nor through the API.
    const list = (await http().get('/api/v1/ai/knowledge-documents').set(as(await author())).expect(200)).body.data.map((x: { title: string }) => x.title);
    expect(list).not.toContain('B secret guide');
    await http().get('/api/v1/ai/knowledge-documents/b0000000-0000-0000-0000-0000000d0c01').set(as(await author())).expect(404);
  });
});

describe('workspace budgets', () => {
  afterAll(async () => { await h.admin.query('DELETE FROM ai.workspace_budgets'); });

  it('announces the soft threshold once, and a hard budget stops new AI work in the workspace', async () => {
    await http().put(`/api/v1/ai/workspaces/${W_A1}/budgets`).set(as(await reviewer()))
      .send({ metric: 'tokens', monthly_limit: 1000, soft_threshold_percent: 50, enforcement: 'hard', reason: 'Monthly token budget' }).expect(403);
    await http().put(`/api/v1/ai/workspaces/${W_A1}/budgets`).set(tenant(await owner()))
      .send({ metric: 'cost', monthly_limit: 10, soft_threshold_percent: 50, enforcement: 'soft', reason: 'No currency given' }).expect(400);
    const used = Number((await h.admin.query(`SELECT COALESCE(sum(input_tokens + output_tokens), 0) AS n FROM ai.provider_calls
      WHERE workspace_id = $1 AND outcome <> 'not_permitted' AND created_at >= date_trunc('month', now())`, [W_A1])).rows[0].n);
    // The limit is just above what is used: one more call (600 tokens) passes the soft threshold (99 %) and the limit at once.
    const set = await http().put(`/api/v1/ai/workspaces/${W_A1}/budgets`).set(tenant(await owner()))
      .send({ metric: 'tokens', monthly_limit: used + 500, soft_threshold_percent: 99, enforcement: 'hard', reason: 'Monthly token budget' }).expect(200);
    expect(set.body.data).toMatchObject({ metric: 'tokens', enforcement: 'hard', state: 'ok' });
    alpha.answer(research());
    const id = (await ask().expect(202)).body.data.id;
    await runner().drain();
    expect((await task(id)).status).toBe('review_required');
    const st = (await http().get(`/api/v1/ai/workspaces/${W_A1}/budgets`).set(as(await author())).expect(200)).body.data;
    expect(st.budgets[0]).toMatchObject({ state: 'exhausted' });
    expect(st.alerts.map((a: { threshold: string }) => a.threshold).sort()).toEqual(['limit', 'soft']);
    const events = (await h.admin.query(`SELECT payload FROM events.outbox WHERE event_type = 'ai.budget.threshold_reached'`)).rows;
    expect(events.map((e) => `${e.payload.threshold}:${e.payload.enforcement}`).sort()).toEqual(['limit:hard', 'soft:hard']);
    const refused = await ask().expect(409);
    expect(refused.body.code).toBe('ai.budget_exhausted');
    // Another workspace is not affected.
    expect((await http().get(`/api/v1/ai/workspaces/${W_A2}/budgets`).set(tenant(await owner())).expect(200)).body.data.budgets).toEqual([]);
    expect(h.app.get<MetricsRegistry>(METRICS).render()).toContain('thyron_ai_budget_exhausted_total{enforcement="hard",metric="tokens",national_environment="ZZ"} 1');
  });
});

describe('kill switches, transparency and disclosure', () => {
  it('shows each switch with its status and reason', async () => {
    await http().patch('/api/v1/global/ai-agents/research').set(await staff()).send({ status: 'disabled', reason: 'Under review after a quality report' }).expect(200);
    try {
      const s = (await http().get('/api/v1/ai/status').set(as(await author())).expect(200)).body.data;
      expect(s.customer).toEqual({ active: true, reason: null });
      expect(s.agents.find((a: { code: string }) => a.code === 'research')).toMatchObject({ active: false, reason: 'Under review after a quality report' });
      expect(s.retrieval).toMatchObject({ method: 'full_text', vector_in_use: false });
      expect(s.media_providers).toEqual([]);
    } finally {
      await http().patch('/api/v1/global/ai-agents/research').set(await staff()).send({ status: 'active', reason: 'Review finished' }).expect(200);
    }
  });

  it('reports who processed the customer\'s work, from the provider-call record', async () => {
    const r = (await http().get('/api/v1/ai/transparency').set(as(await author())).expect(200)).body.data;
    expect(r.permitted_regions).toEqual(['test-region']);
    const providers = new Set(r.by_provider.map((x: { provider: string }) => x.provider));
    expect(providers).toEqual(new Set(['alpha', 'beta']));
    // The provider outside the country's regions never processed anything.
    expect(r.by_provider.find((x: { provider: string }) => x.provider === 'gamma')).toBeUndefined();
    await http().get('/api/v1/ai/transparency?from=2026-02-30').set(as(await author())).expect(400);
    // Another customer sees none of it.
    const b = (await http().get('/api/v1/ai/transparency').set(as(await h.token('idp|b-user'), W_B1)).expect(200)).body.data;
    expect(b.by_provider).toEqual([]);
  });

  it('labels a person\'s version derived from an AI draft when the customer\'s policy asks for it', async () => {
    await http().put('/api/v1/ai/disclosure-policy').set(as(await reviewer())).send({ mode: 'ai_assisted', reason: 'Disclose AI help' }).expect(403);
    const set = await http().put('/api/v1/ai/disclosure-policy').set(tenant(await owner()))
      .send({ mode: 'ai_assisted', labels: { en: 'Prepared with the help of AI' }, reason: 'Disclose AI-assisted versions too' }).expect(200);
    expect(set.body.data).toMatchObject({ policy: { mode: 'ai_assisted', labels: { en: 'Prepared with the help of AI' } }, country_scope: null });
    const item = await newItem();
    alpha.answer(draft());
    const id = (await ask('content_draft', { asset_id: item }).expect(202)).body.data.id;
    await runner().drain();
    expect((await task(id)).status).toBe('review_required');
    const v = (await http().post(`/api/v1/content/${item}/versions`).set(as(await author())).send({ language: 'en', title: 'Water', body: 'Edited by a person.' })
      .expect(201)).body.data;
    // What the publishing worker reads for the version (as the worker, in the tenant's context).
    await h.admin.query('BEGIN');
    let label: string | null;
    try {
      await h.admin.query(`SET LOCAL ROLE thyron_worker`);
      label = (await h.admin.query(`SELECT set_config('app.tenant_id', $1, true), set_config('app.scope', 'tenant', true), content.publication_disclosure($2) AS l`,
        [T_A, v.id])).rows[0].l;
    } finally { await h.admin.query('ROLLBACK'); }
    expect(label).toBe('Prepared with the help of AI');
  });
});

describe('feedback', () => {
  it('takes a thumb and a comment per person, and a manager contributes it as a proposed evaluation case', async () => {
    alpha.answer(research());
    const id = (await ask().expect(202)).body.data.id;
    await runner().drain();
    const f = await http().put(`/api/v1/ai/tasks/${id}/feedback`).set(as(await author())).send({ rating: 'down', comment: 'Name the hotline' }).expect(200);
    expect(f.body.data).toMatchObject({ rating: 'down', given_by: '11111111-0000-0000-0000-000000000001', agent_code: 'research' });
    const again = await http().put(`/api/v1/ai/tasks/${id}/feedback`).set(as(await author())).send({ rating: 'up', comment: 'Better after all' }).expect(200);
    expect(again.body.data.id).toBe(f.body.data.id);
    await http().post(`/api/v1/ai/feedback/${f.body.data.id}/contribute`).set(as(await author())).send({ no_personal_data: true, reason: 'Useful case' }).expect(403);
    await http().post(`/api/v1/ai/feedback/${f.body.data.id}/contribute`).set(as(await reviewer())).send({ no_personal_data: false, reason: 'Useful case' }).expect(400);
    const c = await http().post(`/api/v1/ai/feedback/${f.body.data.id}/contribute`).set(as(await reviewer())).send({ no_personal_data: true, reason: 'Useful case' }).expect(201);
    expect(c.body.data.contributed_case_id).toBeTruthy();
    const cases = (await http().get('/api/v1/global/ai/eval-cases?agent_code=research').set(await staff()).expect(200)).body.data;
    expect(cases.find((k: { id: string }) => k.id === c.body.data.contributed_case_id)).toMatchObject({ status: 'proposed', origin: 'customer_feedback',
      permitted_regions: ['test-region'] });
    const counts = (await http().get('/api/v1/global/ai/feedback-summary').set(await staff()).expect(200)).body.data;
    expect(counts.find((x: { agent_code: string }) => x.agent_code === 'research')).toMatchObject({ up: 1, down: 0, with_comment: 1 });
  });
});

describe('prompt library and evaluation', () => {
  it('releases a version only after its evaluation passed, by a second super administrator, and the worker then uses it', async () => {
    const instructions = 'You are THYRON\'s research agent. You suggest public, authoritative sources for the brief, plainly and briefly, and mark every address unconfirmed.';
    const v = await http().post('/api/v1/global/ai/prompts').set(await staff()).send({ agent_code: 'research', instructions, change_note: 'Shorter wording' }).expect(201);
    expect((await http().post(`/api/v1/global/ai/prompts/${v.body.data.id}/decision`).set(await staff('staff|admin-two'))
      .send({ release: true, reason: 'Looks fine' }).expect(409)).body.code).toBe('ai.evaluation_required');
    const run = await http().post(`/api/v1/global/ai/prompts/${v.body.data.id}/evaluations`).set(await staff('staff|operator')).expect(202);
    // The research cases: answers that pass their checks; the rubric grader (through the same chain) scores 5.
    const cases = (await h.admin.query(`SELECT id, rubric FROM global.ai_eval_cases WHERE agent_code = 'research' AND status = 'active' ORDER BY created_at, id`)).rows;
    for (const k of cases) {
      alpha.answer(research({ confidence: { level: 'medium', reason: 'Material is thin' } }));
      if (k.rubric) alpha.answer({ score: 5, reason: 'Meets the rubric' });
    }
    await runner().drain();
    const done = (await http().get(`/api/v1/global/ai/evaluations/${run.body.data.id}`).set(await staff()).expect(200)).body.data;
    expect(done.status).toBe('passed');
    expect(done.results).toHaveLength(cases.length);
    expect(alpha.calls.some((c) => c.system.startsWith('You are THYRON\'s evaluation grader'))).toBe(cases.some((k) => k.rubric));
    await http().post(`/api/v1/global/ai/prompts/${v.body.data.id}/decision`).set(await staff()).send({ release: true, reason: 'Releasing my own' }).expect(403);
    await http().post(`/api/v1/global/ai/prompts/${v.body.data.id}/decision`).set(await staff('staff|admin-two')).send({ release: true, reason: 'Evaluation passed' }).expect(200);
    alpha.calls.length = 0;
    alpha.answer(research());
    const id = (await ask().expect(202)).body.data.id;
    await runner().drain();
    expect((await task(id)).prompt_version_id).toBe(v.body.data.id);
    expect(alpha.calls[0]!.system.startsWith(instructions)).toBe(true);
    expect(alpha.calls[0]!.system).toContain('Rules that always apply');
  });

  it('blocks the release of a version whose evaluation fails, and raises the metric', async () => {
    const v = await http().post('/api/v1/global/ai/prompts').set(await staff()).send({ agent_code: 'research',
      instructions: 'You are THYRON\'s research agent. Suggest sources for the brief; this version is expected to fail its evaluation.', change_note: 'Broken on purpose' }).expect(201);
    const run = await http().post(`/api/v1/global/ai/prompts/${v.body.data.id}/evaluations`).set(await staff()).expect(202);
    // Every answer refused: every case fails.
    for (let i = 0; i < 10; i++) alpha.answer('REFUSE');
    await runner().drain();
    const done = (await http().get(`/api/v1/global/ai/evaluations/${run.body.data.id}`).set(await staff()).expect(200)).body.data;
    expect(done.status).toBe('failed');
    expect(done.regression).toBe(true);
    expect((await http().post(`/api/v1/global/ai/prompts/${v.body.data.id}/decision`).set(await staff('staff|admin-two'))
      .send({ release: true, reason: 'Release anyway' }).expect(409)).body.code).toMatch(/^ai\.evaluation_(failed|regression)$/);
    expect(h.app.get<MetricsRegistry>(METRICS).render()).toContain('thyron_ai_evaluation_release_blocked{agent="research"} 1');
    // Customers never read THYRON's prompts.
    expect((await http().get('/api/v1/global/ai/prompts').set(as(await owner())).expect(401)).status).toBe(401);
  });
});

describe('streaming in the content studio', () => {
  async function events(taskId: string, token: string, until: () => Promise<void>): Promise<{ event: string; data: Record<string, unknown> }[]> {
    const srv = h.app.getHttpServer();
    if (!srv.listening) await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    const port = (srv.address() as AddressInfo).port;
    const res = await fetch(`http://127.0.0.1:${port}/api/v1/ai/tasks/${taskId}/stream`, { headers: { Authorization: `Bearer ${token}`, 'X-Workspace-Id': W_A1 } });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/^text\/event-stream/);
    const reader = res.body!.getReader();
    const out: { event: string; data: Record<string, unknown> }[] = [];
    let buf = '';
    const read = (async () => {
      const dec = new TextDecoder();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        buf += dec.decode(value, { stream: true });
        let i: number;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i);
          buf = buf.slice(i + 2);
          const ev = /^event: (.+)$/m.exec(block)?.[1];
          const data = /^data: (.+)$/m.exec(block)?.[1];
          if (ev && data) out.push({ event: ev, data: JSON.parse(data) });
        }
      }
    })();
    await new Promise((r) => setTimeout(r, 100));
    await until();
    await read;
    return out;
  }

  it('streams the draft\'s text as the provider writes it, then the final status', async () => {
    alpha.streaming = true;
    alpha.answer(draft());
    const item = await newItem();
    const id = (await ask('content_draft', { asset_id: item }).expect(202)).body.data.id;
    const ev = await events(id, await author(), async () => { await runner().drain(); });
    const text = ev.filter((e) => e.event === 'text').map((e) => e.data.delta).join('');
    expect(text).toBe(draft().body);
    expect(ev[0]).toMatchObject({ event: 'status', data: { status: 'queued' } });
    expect(ev.at(-1)).toMatchObject({ event: 'done', data: { status: 'review_required' } });
    const gen = (await http().get(`/api/v1/ai/tasks/${id}/steps`).set(as(await author())).expect(200)).body.data.find((s: { step: string }) => s.step === 'model.generate');
    expect(gen.detail.streamed).toBe(true);
  });

  it('falls back to status events when the provider does not stream', async () => {
    alpha.answer(draft());
    const item = await newItem();
    const id = (await ask('content_draft', { asset_id: item }).expect(202)).body.data.id;
    const ev = await events(id, await author(), async () => { await runner().drain(); });
    expect(ev.filter((e) => e.event === 'text')).toEqual([]);
    expect(ev.at(-1)).toMatchObject({ event: 'done', data: { status: 'review_required' } });
    expect((await task(id)).output.body).toBe(draft().body);
  });

  it('is not readable by another customer', async () => {
    alpha.answer(research());
    const id = (await ask().expect(202)).body.data.id;
    await http().get(`/api/v1/ai/tasks/${id}/stream`).set(as(await h.token('idp|b-user'), W_B1)).expect(404);
    await runner().drain();
  });
});
