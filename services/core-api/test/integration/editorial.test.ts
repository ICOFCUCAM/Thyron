import request from 'supertest';
import { ScriptedProvider } from '../../src/ai/gateway';
import { AiRunner } from '../../src/ai/runner';
import { startHarness, W_A1, W_B1, type Harness } from './harness';

// Milestone M7: editorial governance through the API (F-009, S-004;
// specification 09 §1 B, 07 §3.5; ADR-0018, ADR-0030).
let h: Harness;
const llm = new ScriptedProvider('test-region');
const ORG = 'a0000000-0000-0000-0000-0000000000a1';
const AUTHOR = '11111111-0000-0000-0000-000000000001';
const REVIEWER = '11111111-0000-0000-0000-000000000002';
const http = () => request(h.app.getHttpServer());
const as = (t: string, ws = W_A1) => ({ Authorization: `Bearer ${t}`, 'X-Workspace-Id': ws });
const author = () => h.token('idp|author');
const reviewer = () => h.token('idp|reviewer');
const owner = () => h.token('idp|owner-a');
const auditor = () => h.token('idp|auditor-a');

async function newItem(body = 'Boil water in the north district until Friday.') {
  const r = await http().post('/api/v1/content').set(as(await author())).send({ workspace_id: W_A1, content_type: 'public_announcement',
    responsible_organisation_id: ORG, language: 'en', title: 'Water notice', body }).expect(201);
  return { id: r.body.data.id as string, versionId: r.body.data.version_id as string };
}
async function current(id: string) {
  return (await http().get(`/api/v1/content/${id}`).set(as(await author())).expect(200)).body.data;
}
async function askReview(id: string, versionId: string, token?: string) {
  return http().post(`/api/v1/content/${id}/review-requests`).set(as(token ?? await author())).send({ version_id: versionId, note: 'Ready for review' });
}
async function decide(id: string, versionId: string, decision: string, extra: Record<string, unknown> = {}, token?: string) {
  const v = (await current(id)).current_version;
  return http().post(`/api/v1/content/${id}/approvals`).set(as(token ?? await reviewer()))
    .send({ version_id: versionId, version_sha256: v.content_sha256, decision, ...extra });
}
async function events(type: string, aggregate: string) {
  return (await h.admin.query('SELECT payload, actor_id FROM events.outbox WHERE event_type = $1 AND aggregate_id = $2 ORDER BY occurred_at', [type, aggregate])).rows;
}

beforeAll(async () => {
  h = await startHarness({ llm, env: { AI_RUN_ON_REQUEST: 'false' } });
  await h.admin.query(`INSERT INTO identity.users (id, external_identity_id, email, display_name)
    VALUES ('11111111-0000-0000-0000-0000000007c0', 'idp|writer-2', 'writer2@a.test', 'Second writer A')`);
  await h.admin.query(`INSERT INTO identity.memberships (tenant_id, user_id, workspace_id, role_code)
    VALUES ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-0000000007c0', '${W_A1}', 'content_creator')`);
});
afterAll(async () => h.close());

describe('review and decision', () => {
  it('F-009: a review is asked for, a second person approves the exact text, and the item is approved', async () => {
    const { id, versionId } = await newItem();
    const rr = await askReview(id, versionId);
    expect(rr.status).toBe(201);
    expect(rr.body.data).toMatchObject({ asset_id: id, version_id: versionId, requested_by: AUTHOR, status: 'open' });
    expect((await current(id)).status).toBe('in_review');
    expect((await askReview(id, versionId)).body.code).toBe('editorial.not_draft');
    const edit = await http().post(`/api/v1/content/${id}/versions`).set(as(await author())).send({ language: 'en', body: 'Changed in review' });
    expect([edit.status, edit.body.code]).toEqual([409, 'content.not_draft']);

    // Only approval.decide may decide; the hash binds the text read.
    expect((await decide(id, versionId, 'approved', {}, await author())).status).toBe(403);
    expect((await decide(id, versionId, 'approved', {}, await owner())).status).toBe(403);
    const wrong = await http().post(`/api/v1/content/${id}/approvals`).set(as(await reviewer()))
      .send({ version_id: versionId, version_sha256: 'b'.repeat(64), decision: 'approved' });
    expect([wrong.status, wrong.body.code]).toEqual([409, 'editorial.version_mismatch']);
    expect((await decide(id, versionId, 'rejected')).body.code).toBe('request.invalid');

    const ok = await decide(id, versionId, 'approved', { reviewer_comment: 'Sources and disclosures checked' });
    expect(ok.status).toBe(201);
    expect(ok.body.data).toMatchObject({ version_id: versionId, reviewer_id: REVIEWER, decision: 'approved', review_request_id: rr.body.data.id });
    const item = await current(id);
    expect(item).toMatchObject({ status: 'approved', status_changed_by: REVIEWER });
    const requests = (await http().get(`/api/v1/content/${id}/review-requests`).set(as(await auditor())).expect(200)).body.data;
    expect(requests[0]).toMatchObject({ status: 'decided' });
    expect((await decide(id, versionId, 'approved')).body.code).toBe('editorial.no_open_request');
    const [approved] = await events('content.approved', id);
    expect(approved.payload).toMatchObject({ version_id: versionId, version_sha256: item.current_version.content_sha256, reviewer_id: REVIEWER });
    expect((await events('content.review.requested', id))[0].payload).toMatchObject({ version_id: versionId, requested_by: AUTHOR });
    const history = (await http().get(`/api/v1/content/${id}/history`).set(as(await author())).expect(200)).body.data;
    expect(history.map((x: { to_status: string }) => x.to_status)).toEqual(['in_review', 'approved']);
  });

  it('asks for changes with a reason, and reviews only the latest version', async () => {
    const { id, versionId } = await newItem();
    await askReview(id, versionId).then((r) => expect(r.status).toBe(201));
    const changes = await decide(id, versionId, 'changes_requested', { reviewer_comment: 'Give the end time' });
    expect(changes.status).toBe(201);
    expect((await current(id)).status).toBe('draft');
    expect((await events('content.rejected', id))[0].payload).toMatchObject({ decision: 'changes_requested', reviewer_id: REVIEWER });
    const v2 = (await http().post(`/api/v1/content/${id}/versions`).set(as(await author())).send({ language: 'en', body: 'Until Friday 18:00.' }).expect(201)).body.data;
    expect((await askReview(id, versionId)).body.code).toBe('editorial.not_latest_version');
    expect((await askReview(id, v2.id)).status).toBe(201);
  });

  it('waits until every source is verified', async () => {
    const { id, versionId } = await newItem();
    const s = (await http().post(`/api/v1/content/${id}/sources`).set(as(await author()))
      .send({ version_id: versionId, source_url: 'https://water.testland.gov/notice', source_title: 'Water authority' }).expect(201)).body.data;
    await askReview(id, versionId);
    expect((await decide(id, versionId, 'approved')).body.code).toBe('editorial.sources_not_verified');
    await http().patch(`/api/v1/content/${id}/sources/${s.id}`).set(as(await reviewer())).send({ verification_status: 'verified', note: 'Matches' }).expect(200);
    expect((await decide(id, versionId, 'approved')).status).toBe(201);
    const late = await http().patch(`/api/v1/content/${id}/sources/${s.id}`).set(as(await reviewer())).send({ verification_status: 'disputed' });
    expect([late.status, late.body.code]).toEqual([409, 'editorial.sources_frozen']);
  });

  it('two-person rule: whoever asked for an AI draft cannot approve it', async () => {
    const { id } = await newItem();
    llm.answer({ title: 'Water notice', body: 'Boil tap water for one minute until further notice.', summary_of_changes: 'Draft', cited_sources: [],
      open_questions: [], requested_tools: [] });
    const t = await http().post('/api/v1/ai/tasks').set(as(await reviewer()))
      .send({ workspace_id: W_A1, task_type: 'content_draft', asset_id: id, input: { brief: 'Explain the boil water notice to residents', language: 'en' } });
    expect(t.status).toBe(202);
    await h.app.get(AiRunner).drain();
    const v = (await current(id)).current_version;
    expect(v).toMatchObject({ version_number: 2, ai_generated: true, created_by: null });
    await askReview(id, v.id).then((r) => expect(r.status).toBe(201));
    const self = await decide(id, v.id, 'approved');
    expect([self.status, self.body.code]).toEqual([403, 'editorial.two_person_rule']);
  });

  it('the requester cancels a review; others cannot', async () => {
    const { id, versionId } = await newItem();
    const rr = (await askReview(id, versionId)).body.data;
    const other = await http().post(`/api/v1/content/${id}/review-requests/${rr.id}/cancel`).set(as(await h.token('idp|writer-2')));
    expect([other.status, other.body.code]).toEqual([403, 'editorial.not_permitted']);
    const ok = await http().post(`/api/v1/content/${id}/review-requests/${rr.id}/cancel`).set(as(await author())).expect(200);
    expect(ok.body.data).toMatchObject({ status: 'cancelled', cancelled_by: AUTHOR });
    expect((await current(id)).status).toBe('draft');
    const again = await http().post(`/api/v1/content/${id}/review-requests/${rr.id}/cancel`).set(as(await author()));
    expect([again.status, again.body.code]).toEqual([409, 'editorial.request_closed']);
  });
});

describe('corrections, withdrawal and archive', () => {
  async function approvedItem() {
    const { id, versionId } = await newItem();
    await askReview(id, versionId);
    await decide(id, versionId, 'approved').then((r) => expect(r.status).toBe(201));
    return { id, versionId };
  }
  const notice = { reason: 'The end time was wrong', public_notice: 'Corrected: the notice ends on Friday at 12:00.' };

  it('a correction reopens approved content, and the next approval closes it', async () => {
    const { id } = await approvedItem();
    expect((await http().post(`/api/v1/content/${id}/corrections`).set(as(await author())).send({ reason: 'x', public_notice: 'y' })).status).toBe(400);
    const c = await http().post(`/api/v1/content/${id}/corrections`).set(as(await author())).send(notice);
    expect(c.status).toBe(201);
    expect(c.body.data).toMatchObject({ from_status: 'approved', status: 'open', opened_by: AUTHOR });
    expect((await current(id)).status).toBe('draft');
    const again = await http().post(`/api/v1/content/${id}/corrections`).set(as(await author())).send(notice);
    expect([again.status, again.body.code]).toEqual([409, 'editorial.not_correctable']);
    const v = (await http().post(`/api/v1/content/${id}/versions`).set(as(await author())).send({ language: 'en', body: 'Until Friday 12:00.' }).expect(201)).body.data;
    await askReview(id, v.id);
    const a = (await decide(id, v.id, 'approved')).body.data;
    const list = (await http().get(`/api/v1/content/${id}/corrections`).set(as(await auditor())).expect(200)).body.data;
    expect(list[0]).toMatchObject({ status: 'closed', closed_approval_id: a.id });
    expect((await events('content.correction.opened', id))[0].payload).toMatchObject({ public_notice: notice.public_notice });
  });

  it('a withdrawal is final and needs approval.decide', async () => {
    const { id } = await approvedItem();
    const w = { reason: 'The notice was lifted', public_notice: 'Withdrawn: the boil-water notice has ended.' };
    expect((await http().post(`/api/v1/content/${id}/withdrawal`).set(as(await author())).send(w)).status).toBe(403);
    const ok = await http().post(`/api/v1/content/${id}/withdrawal`).set(as(await reviewer())).send(w);
    expect(ok.status).toBe(201);
    expect(ok.body.data).toMatchObject({ from_status: 'approved', withdrawn_by: REVIEWER, jobs_cancelled: 0 });
    expect((await current(id)).status).toBe('withdrawn');
    expect((await http().get(`/api/v1/content/${id}/withdrawal`).set(as(await auditor())).expect(200)).body.data.id).toBe(ok.body.data.id);
    const again = await http().post(`/api/v1/content/${id}/withdrawal`).set(as(await reviewer())).send(w);
    expect([again.status, again.body.code]).toEqual([409, 'editorial.not_withdrawable']);
    expect((await events('content.withdrawn', id))[0].payload).toMatchObject({ from_status: 'approved', public_notice: w.public_notice });
    const archived = await http().post(`/api/v1/content/${id}/archive`).set(as(await author())).send({ reason: 'Notice period over' }).expect(200);
    expect(archived.body.data).toMatchObject({ status: 'archived', status_reason: 'Notice period over' });
  });

  it('a draft is archived, not withdrawn; an item in review is neither', async () => {
    const { id, versionId } = await newItem();
    const wd = await http().post(`/api/v1/content/${id}/withdrawal`).set(as(await reviewer())).send({ reason: 'Never published', public_notice: 'Nothing to notice' });
    expect([wd.status, wd.body.code]).toEqual([409, 'editorial.not_withdrawable']);
    await askReview(id, versionId);
    const ar = await http().post(`/api/v1/content/${id}/archive`).set(as(await author())).send({ reason: 'Not needed any more' });
    expect([ar.status, ar.body.code]).toEqual([409, 'content.status_transition']);
    expect((await http().get(`/api/v1/content/${id}/withdrawal`).set(as(await author()))).status).toBe(404);
  });

  it('another tenant sees none of it', async () => {
    const { id } = await approvedItem();
    const b = await h.token('idp|b-user');
    expect((await http().get(`/api/v1/content/${id}/history`).set(as(b, W_B1))).status).toBe(404);
    expect((await http().get(`/api/v1/content/${id}/approvals`).set(as(b, W_B1))).status).toBe(404);
  });
});
