import type { z } from 'zod';
import type { GenerateRequest, GenerateResult, LlmProvider } from '../../services/core-api/src/ai/gateway';
import { AiRunner } from '../../services/core-api/src/ai/runner';
import { DB, startHarness, W_A1, type Harness } from '../../services/core-api/test/integration/harness';
import { as, http, ORG, quietLogger, waitFor, workerPool } from './support';

// Specification 13 §6 (worker termination) and NFR-RL-01 for the AI worker
// (services/core-api/src/ai/runner.ts). Its queue is ai.tasks, claimed with
// FOR UPDATE SKIP LOCKED by ai.next_queued_task() (migration 0017); a claimed
// task is committed as 'executing' before the model is called.

/** A model that answers a valid draft, or holds its answer until released. */
class HoldingProvider implements LlmProvider {
  readonly name = 'scripted';
  readonly model = 'scripted';
  readonly region = 'test-region';
  hold = false;
  calls = 0;
  private waiting: (() => void)[] = [];
  release() { for (const w of this.waiting.splice(0)) w(); }
  async generate<S extends z.ZodType>(r: GenerateRequest<S>): Promise<GenerateResult<z.infer<S>>> {
    this.calls++;
    if (this.hold) await new Promise<void>((res) => this.waiting.push(res));
    const output = r.schema.parse({ title: 'Boil water notice', body: 'Boil tap water for one minute before drinking until further notice.',
      summary_of_changes: 'First draft', cited_sources: [], open_questions: [], requested_tools: [] });
    return { ok: true, output, inputTokens: 100, outputTokens: 100, model: this.model };
  }
}

let h: Harness;
const llm = new HoldingProvider();
const { logger } = quietLogger();

beforeAll(async () => { h = await startHarness({ llm, env: { AI_RUN_ON_REQUEST: 'false' } }); });
afterAll(async () => { llm.release(); await h?.close(); });

async function draftTask() {
  const author = await h.token('idp|author');
  const item = await http(h).post('/api/v1/content').set(as(author)).send({ workspace_id: W_A1, content_type: 'public_announcement',
    responsible_organisation_id: ORG, language: 'en', title: 'Water', body: 'Boil water notice for the north district.' }).expect(201);
  const t = await http(h).post('/api/v1/ai/tasks').set(as(author)).send({ workspace_id: W_A1, task_type: 'content_draft', asset_id: item.body.data.id,
    input: { brief: 'Explain the boil water notice to residents', language: 'en' } });
  expect(t.status).toBe(202);
  return t.body.data.id as string;
}
const status = async (id: string) => (await h.admin.query('SELECT status FROM ai.tasks WHERE id = $1', [id])).rows[0].status as string;

/** Starts a worker that claims the task, then dies (its pool ends) while the model call is in flight. */
async function workerDiesDuring(id: string) {
  llm.hold = true;
  const doomedPool = workerPool(DB, 1);
  const doomed = new AiRunner(doomedPool, llm, { disclosureLabel: 'Prepared with AI assistance and reviewed by people', runOnRequest: false }, logger);
  const run = doomed.drain(1).then(() => 'finished', () => 'died');
  await waitFor(async () => (await status(id)) === 'executing' && llm.calls > 0);
  await doomedPool.end();
  llm.hold = false;
  llm.release();
  await run;
}

describe('AI worker termination', () => {
  it('a task whose worker died mid-call is not run a second time by another worker', async () => {
    const id = await draftTask();
    await workerDiesDuring(id);
    expect(await status(id)).toBe('executing');
    const before = llm.calls;
    await h.app.get(AiRunner).drain();
    expect(llm.calls).toBe(before);
    expect(await status(id)).toBe('executing');
  });

  // RELIABILITY GAP: ai.next_queued_task() (migration 0017) takes only
  // 'queued' tasks and nothing returns an 'executing' task whose worker
  // stopped: there is no lease, heartbeat or sweeper. Such a task stays
  // 'executing' for ever; its requester sees it running and no result is
  // produced or failure reported (NFR-RL-01: no acknowledged job lost). The
  // publishing queue has this (a 15-minute lease, migration 0019). Expected:
  // after a lease the task is failed with a reason (or requeued, as model
  // calls have no external side effect). Unskip once it exists.
  it.skip('a task left executing by a dead worker is failed or retried after a lease (RELIABILITY GAP)', async () => {
    const id = await draftTask();
    await workerDiesDuring(id);
    await h.admin.query(`ALTER TABLE ai.tasks DISABLE TRIGGER USER; UPDATE ai.tasks SET updated_at = now() - interval '2 hours' WHERE id = '${id}';
      ALTER TABLE ai.tasks ENABLE TRIGGER USER;`);
    await h.app.get(AiRunner).drain();
    expect(['failed', 'review_required', 'queued']).toContain(await status(id));
  });

  it('tasks claimed by several workers at once each run once', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 12; i++) ids.push(await draftTask());
    const pool = workerPool(DB, 4);
    const before = llm.calls;
    try {
      const runners = Array.from({ length: 6 }, () => new AiRunner(pool, llm, { disclosureLabel: 'Prepared with AI assistance and reviewed by people',
        runOnRequest: false }, logger));
      const ran = await Promise.all(runners.map((r) => r.drain(50)));
      expect(ran.reduce((a, b) => a + b, 0)).toBe(12);
    } finally {
      await pool.end();
    }
    expect(llm.calls - before).toBe(12);
    const rows = (await h.admin.query(`SELECT status, count(*)::int AS n FROM ai.tasks WHERE id = ANY($1) GROUP BY status`, [ids])).rows;
    expect(rows).toEqual([{ status: 'review_required', n: 12 }]);
  });
});
