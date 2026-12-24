import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import request from 'supertest';
import * as Y from 'yjs';
import { connectorsFromEnv } from '../../src/accounts/connectors';
import { MemoryVault } from '../../src/accounts/vault';
import { PublishingRunner } from '../../src/publishing/runner';
import { blockToY, docFrom } from '../../src/studio/collab';
import { StudioRunner } from '../../src/studio/studio.runner';
import { startEvidenceBackend, type EvidenceBackend } from '../support/evidence-backend';
import { startSimulator, type SimPlatform, type Simulator } from '../support/platform-simulator';
import { startHarness, T_A, W_A1, W_B1, type Harness } from './harness';

// Milestone M21 workstream C: the content studio and media through the API
// (review items 151-170): co-editing, comments and claims before review, an
// approval bound to the exact version after co-editing with step-up, the
// media library with sniffing, limits and processing, media published to an
// image platform, previews, templates, variants reviewed together, the
// scheduled token refresh, the social inbox, a correction published
// everywhere in one action, the campaign planner, and isolation.
let h: Harness;
let sim: Simulator;
let backend: EvidenceBackend;
const vault = new MemoryVault();
const CALLBACK = 'https://app.thyron.test/accounts/callback';
const TESTLAND = 'e0000000-0000-0000-0000-000000000001';
const ORG = 'a0000000-0000-0000-0000-0000000000a1';
const PUBLISHER = '11111111-0000-0000-0000-0000000021c1';
const WRITER2 = '11111111-0000-0000-0000-0000000021c2';
const DELIVERY = 'https://api.thyron.test';
const MAX_BYTES = 400_000;
const FFMPEG = existsSync('/usr/bin/ffmpeg') && existsSync('/usr/bin/ffprobe');
const http = () => request(h.app.getHttpServer());
const as = (t: string, ws = W_A1) => ({ Authorization: `Bearer ${t}`, 'X-Workspace-Id': ws });
const owner = () => h.token('idp|owner-a');
const author = () => h.token('idp|author');
const writer2 = () => h.token('idp|writer-21c');
const reviewer = () => h.token('idp|reviewer');
const publisher = () => h.token('idp|publisher-21c');
const other = () => h.token('idp|multi', { tenant_id: 'b0000000-0000-0000-0000-000000000000' });
const studio = () => h.app.get(StudioRunner);
const publishing = () => h.app.get(PublishingRunner);
const accountIds: Partial<Record<SimPlatform, string>> = {};
const b64 = (u: Uint8Array) => Buffer.from(u).toString('base64');

const PROFILES: Partial<Record<SimPlatform, { profile: string; family: 'meta' | 'x'; version?: string }>> = {
  instagram: { profile: 'meta-instagram', family: 'meta', version: 'v99.0' },
  x: { profile: 'x-api-v2', family: 'x' },
};

beforeAll(async () => {
  sim = await startSimulator({ expiresIn: { x: 1800 } });
  backend = await startEvidenceBackend('fs');
  const env: Record<string, string> = {};
  for (const [p, c] of Object.entries(PROFILES)) {
    const k = `CONNECTOR_${p.toUpperCase()}_`;
    env[`${k}PROFILE`] = c!.profile;
    env[`${k}CLIENT_ID`] = sim.clients[c!.family].id;
    env[`${k}CLIENT_SECRET`] = sim.clients[c!.family].secret;
    env[`${k}SANDBOX_BASE_URL`] = sim.url;
    if (c!.version) env[`${k}API_VERSION`] = c!.version;
  }
  const connectors = connectorsFromEnv(env, false, fetch, { pollIntervalMs: 5, maxPolls: 10 });
  h = await startHarness({ worker: true, vault, connectors, env: {
    OAUTH_REDIRECT_URIS: CALLBACK, PUBLISHING_RUN_ON_REQUEST: 'false', ...backend.env, MEDIA_MAX_BYTES: String(MAX_BYTES),
    ...(FFMPEG ? { MEDIA_FFMPEG_PATH: '/usr/bin/ffmpeg', MEDIA_FFPROBE_PATH: '/usr/bin/ffprobe' } : {}),
    // A key made for this run only.
    MEDIA_DELIVERY_BASE_URL: DELIVERY, MEDIA_DELIVERY_SIGNING_KEY: randomBytes(32).toString('hex'),
    TOKEN_REFRESH_WINDOW_SECONDS: '3600', INBOX_RETENTION_DAYS: '30' } });
  await h.admin.query(`
    INSERT INTO identity.users (id, external_identity_id, email, display_name) VALUES
      ('${PUBLISHER}', 'idp|publisher-21c', 'publisher21@a.test', 'Publisher M21'),
      ('${WRITER2}', 'idp|writer-21c', 'writer21@a.test', 'Second writer M21');
    INSERT INTO identity.memberships (tenant_id, user_id, workspace_id, role_code) VALUES
      ('${T_A}', '${PUBLISHER}', '${W_A1}', 'publishing_operator'), ('${T_A}', '${WRITER2}', '${W_A1}', 'content_creator');
    UPDATE national.environments SET additional_languages = '{fr}' WHERE id = '${TESTLAND}';
    UPDATE global.platforms SET status = 'available';
    INSERT INTO national.platform_availability (environment_id, platform_id, status)
      SELECT '${TESTLAND}', id, 'restricted' FROM global.platforms
      ON CONFLICT (environment_id, platform_id) DO UPDATE SET status = 'restricted';`);
});
afterAll(async () => { await h?.close(); await sim?.close(); await backend?.close(); });

async function connect(p: SimPlatform) {
  const r = await http().post('/api/v1/accounts').set(as(await owner())).send({ workspace_id: W_A1, platform: p, account_name: `Ministry on ${p}`,
    account_type: 'official_page', public_identity: `Ministry of Information (${p}, test)`, external_account_id: sim.accounts[p] }).expect(201);
  const id = r.body.data.id as string;
  await http().post(`/api/v1/accounts/${id}/ownership-verifications`).set(as(await owner()))
    .send({ method: 'platform_admin_role', evidence_ref: `Sandbox administrator role, ${p}`, decision: 'verified' }).expect(201);
  const start = await http().post(`/api/v1/accounts/${id}/connect`).set(as(await owner())).send({ redirect_uri: CALLBACK }).expect(200);
  await http().post(`/api/v1/accounts/${id}/connect/complete`).set(as(await owner())).send(sim.consent(p, start.body.data.authorisation_url)).expect(200);
  accountIds[p] = id;
  return id;
}
async function newItem(body = 'Supply returns on Monday.') {
  const r = await http().post('/api/v1/content').set(as(await author())).send({ workspace_id: W_A1, content_type: 'public_announcement',
    responsible_organisation_id: ORG, language: 'en', title: 'Water notice', body }).expect(201);
  return r.body.data.id as string;
}
/** Opens the draft as a client: the Yjs document and the sequence number. */
async function openDraft(id: string, token: string) {
  const r = await http().get(`/api/v1/content/${id}/draft`).set(as(token)).expect(200);
  return { doc: docFrom(new Uint8Array(Buffer.from(r.body.data.state, 'base64'))), seq: r.body.data.seq as number, body: r.body.data };
}
/** Makes a change on a client's copy and sends it. */
async function edit(id: string, token: string, d: Y.Doc, clientId: string, change: (blocks: Y.Array<Y.Map<unknown>>) => void) {
  const before = Y.encodeStateVector(d);
  change(d.getArray('blocks') as Y.Array<Y.Map<unknown>>);
  const update = Y.encodeStateAsUpdate(d, before);
  const r = await http().post(`/api/v1/content/${id}/draft/updates`).set(as(token)).send({ client_id: clientId, update: b64(update) });
  return r;
}
const textOf = (blocks: Y.Array<Y.Map<unknown>>, i: number) => blocks.get(i).get('text') as Y.Text;
async function current(id: string) {
  return (await http().get(`/api/v1/content/${id}`).set(as(await author())).expect(200)).body.data;
}
async function approve(id: string, versionId: string, token?: string) {
  const v = (await current(id)).current_version;
  return http().post(`/api/v1/content/${id}/approvals`).set(as(token ?? await reviewer()))
    .send({ version_id: versionId, version_sha256: v.content_sha256, decision: 'approved' });
}
function png(w: number, hgt: number, colour = 'blue'): Buffer {
  return execFileSync('/usr/bin/ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `color=c=${colour}:s=${w}x${hgt}`, '-frames:v', '1', '-metadata', 'comment=private-location',
    '-f', 'image2', '-c:v', 'png', 'pipe:1']);
}
function upload(bytes: Buffer, q: Record<string, string>, token: Promise<string>) {
  return token.then((t) => http().post('/api/v1/media').set(as(t)).set('Content-Type', 'application/octet-stream')
    .query({ workspace_id: W_A1, title: 'Tap', rights_holder: 'Ministry of Water', licence: 'Own work', ...q }).send(bytes));
}

describe('co-editing, comments, claims and an approval bound to the exact version', () => {
  let id: string;
  let versionId: string;

  it('two editors change the same draft at once; both changes are kept and presence shows both', async () => {
    id = await newItem('Supply returns on Monday.');
    const a = await openDraft(id, await author());
    const b = await openDraft(id, await writer2());
    expect(b.seq).toBe(a.seq);   // seeded once from version 1
    expect((await edit(id, await author(), a.doc, 'client-author-1', (bl) => textOf(bl, 0).insert(0, 'Good news: '))).status).toBe(201);
    expect((await edit(id, await writer2(), b.doc, 'client-writer-2', (bl) => {
      textOf(bl, 0).insert(textOf(bl, 0).length, ' Boil water until then.');
      bl.push([blockToY({ id: 'c1p', type: 'paragraph', text: [{ type: 'text', text: '40,000 homes are affected.', marks: [{ type: 'claim', claim_id: 'claim-homes' }] }] })]);
    })).status).toBe(201);
    // The other editor polls for what changed since it opened the draft.
    const poll = await http().get(`/api/v1/content/${id}/draft`).query({ after: a.seq }).set(as(await author())).expect(200);
    expect(poll.body.data.updates).toHaveLength(2);
    const merged = await openDraft(id, await reviewer());
    expect(merged.body.document.blocks[0].text.map((x: { text: string }) => x.text).join('')).toBe('Good news: Supply returns on Monday. Boil water until then.');
    await http().put(`/api/v1/content/${id}/draft/presence`).set(as(await author())).send({ client_id: 'client-author-1', cursor: { block_id: 'p1', offset: 3 } }).expect(200);
    const pr = await http().put(`/api/v1/content/${id}/draft/presence`).set(as(await writer2())).send({ client_id: 'client-writer-2' }).expect(200);
    expect(pr.body.data.map((x: { display_name: string }) => x.display_name).sort()).toEqual(['Author A', 'Second writer M21'].sort());
  });

  it('refuses an update that is not a valid change, and a reader cannot write', async () => {
    const bad = await http().post(`/api/v1/content/${id}/draft/updates`).set(as(await author())).send({ client_id: 'client-author-1', update: b64(Buffer.from('garbage')) });
    expect([bad.status, bad.body.code]).toEqual([400, 'request.invalid']);
    expect((await http().post(`/api/v1/content/${id}/draft/updates`).set(as(await h.token('idp|auditor-a'))).send({ client_id: 'client-aud-1', update: 'AAA=' })).status).toBe(403);
  });

  it('saves the draft as an immutable version; open comments and unsourced claims block the review', async () => {
    const s = await http().post(`/api/v1/content/${id}/draft/versions`).set(as(await author())).send({ language: 'en', title: 'Water notice' }).expect(201);
    versionId = s.body.data.id;
    expect(s.body.data.version_number).toBe(2);
    expect(s.body.data.document.blocks).toHaveLength(2);
    expect(s.body.data.body).toContain('40,000 homes are affected.');
    const c = await http().post(`/api/v1/content/${id}/comments`).set(as(await writer2()))
      .send({ kind: 'suggestion', version_id: versionId, anchor: { block_id: 'p1', start: 0, end: 10, quote: 'Good news:' }, body: 'Too casual', suggested_text: 'Update:' }).expect(201);
    const rr = await http().post(`/api/v1/content/${id}/review-requests`).set(as(await author())).send({ version_id: versionId });
    expect([rr.status, rr.body.code]).toEqual([409, 'editorial.comments_open']);
    await http().patch(`/api/v1/content/${id}/comments/${c.body.data.id}`).set(as(await author())).send({ status: 'rejected', resolution_note: 'House style allows it' }).expect(200);
    const again = await http().post(`/api/v1/content/${id}/review-requests`).set(as(await author())).send({ version_id: versionId });
    expect([again.status, again.body.code]).toEqual([409, 'editorial.claims_unsourced']);
    const claims = await http().get(`/api/v1/content/${id}/claims`).set(as(await author())).expect(200);
    expect(claims.body.data.claims).toEqual([{ claim_id: 'claim-homes', text: '40,000 homes are affected.', sources: [] }]);
    const src = await http().post(`/api/v1/content/${id}/sources`).set(as(await author()))
      .send({ version_id: versionId, source_url: 'https://water.example.org/outage', source_title: 'Utility outage notice' }).expect(201);
    await http().post(`/api/v1/content/${id}/claims/claim-homes/sources`).set(as(await author())).send({ version_id: versionId, source_id: src.body.data.id }).expect(201);
    await http().patch(`/api/v1/content/${id}/sources/${src.body.data.id}`).set(as(await reviewer())).send({ verification_status: 'verified' }).expect(200);
    await http().post(`/api/v1/content/${id}/review-requests`).set(as(await author())).send({ version_id: versionId }).expect(201);
  });

  it('the approval binds to the saved version; later co-editing never changes what was approved; deciding asks for a recent sign-in', async () => {
    const pending = await http().get('/api/v1/approvals/pending').set(as(await reviewer())).expect(200);
    const mine = pending.body.data.find((x: { asset_id: string }) => x.asset_id === id);
    expect(mine).toMatchObject({ version_id: versionId });
    // A sign-in older than the step-up window is refused with the RFC 9470 challenge.
    const stale = await h.token('idp|reviewer', { auth_time: Math.floor(Date.now() / 1000) - 3600 });
    const r = await approve(id, versionId, stale);
    expect([r.status, r.body.code]).toEqual([401, 'auth.mfa_required']);
    expect(r.headers['www-authenticate']).toContain('max_age=900');
    const ok = await approve(id, versionId);
    expect(ok.status).toBe(201);
    expect(ok.body.data.version_sha256).toBe(mine.content_sha256);
    // Co-editing may go on in the working draft (for a later correction), but it is no version: nothing new can be saved or approved meanwhile.
    const d = await openDraft(id, await author());
    expect((await edit(id, await author(), d.doc, 'client-author-1', (bl) => textOf(bl, 0).insert(0, 'Later: '))).status).toBe(201);
    const save = await http().post(`/api/v1/content/${id}/draft/versions`).set(as(await author())).send({ language: 'en' });
    expect([save.status, save.body.code]).toEqual([409, 'content.not_draft']);
    const v = (await h.admin.query('SELECT content_sha256 FROM content.versions WHERE id = $1', [versionId])).rows[0];
    expect(v.content_sha256).toBe(mine.content_sha256);
  });
});

describe('the media library', () => {
  it('reads the type from the bytes, refuses disguised files, active PDFs, oversize files and images without alternative text', async () => {
    const svg = await upload(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'), { alt_text: 'x' }, author());
    expect([svg.status, svg.body.code]).toEqual([415, 'media.type_not_accepted']);
    const pdf = await upload(Buffer.from('%PDF-1.7\n1 0 obj << /OpenAction << /JS (app.alert(1)) >> >> endobj'), {}, author());
    expect([pdf.status, pdf.body.code]).toEqual([422, 'media.active_content']);
    const big = await upload(Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(MAX_BYTES + 10)]), { alt_text: 'x' }, author());
    expect([big.status, big.body.code]).toEqual([413, 'media.too_large']);
    const noAlt = await upload(Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'), {}, author());
    expect([noAlt.status, noAlt.body.code]).toEqual([400, 'request.invalid']);
    expect((await upload(Buffer.from('%PDF-1.7\n%%EOF'), {}, h.token('idp|auditor-a'))).status).toBe(403);
  });

  (FFMPEG ? it : it.skip)('processes an image on the worker: measured, metadata removed, renditions for the web and image platforms', async () => {
    const r = await upload(png(2400, 1600), { alt_text: 'A water tap', tags: 'Water,Outage' }, author());
    expect(r.status).toBe(201);
    expect(r.body.data).toMatchObject({ status: 'processing', media_type: 'image', mime_type: 'image/png', tags: ['water', 'outage'] });
    const dup = await upload(png(2400, 1600), { alt_text: 'Again' }, author());
    expect([dup.status, dup.body.code]).toEqual([409, 'media.duplicate']);
    await studio().tick();
    const m = await http().get(`/api/v1/media/${r.body.data.id}`).set(as(await author())).expect(200);
    expect(m.body.data).toMatchObject({ status: 'ready', width: 2400, height: 1600 });
    expect(m.body.data.renditions.map((x: { target: string }) => x.target)).toEqual(expect.arrayContaining(['web', 'instagram']));
    const f = await http().get(`/api/v1/media/${r.body.data.id}/file`).query({ rendition: 'web' }).set(as(await author())).buffer(true)
      .parse((res, cb) => { const ch: Buffer[] = []; res.on('data', (c: Buffer) => ch.push(c)); res.on('end', () => cb(null, Buffer.concat(ch))); }).expect(200);
    expect(f.headers['content-type']).toBe('image/jpeg');
    expect(f.headers['x-content-type-options']).toBe('nosniff');
    expect((f.body as Buffer).includes(Buffer.from('private-location'))).toBe(false);
    const list = await http().get('/api/v1/media').query({ tag: 'water' }).set(as(await author())).expect(200);
    expect(list.body.data.map((x: { id: string }) => x.id)).toContain(r.body.data.id);
  });

  it('a file the decoder refuses is rejected for good', async () => {
    if (!FFMPEG) return;
    const r = await upload(Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from('not really an image at all')]), { alt_text: 'Broken' }, author());
    expect(r.status).toBe(201);
    await studio().tick();
    const m = await http().get(`/api/v1/media/${r.body.data.id}`).set(as(await author())).expect(200);
    expect(m.body.data.status).toBe('rejected');
  });
});

describe('media published to an image platform, previews, refresh, inbox and corrections', () => {
  beforeAll(async () => {
    await connect('x');
    await connect('instagram');
  });

  (FFMPEG ? it : it.skip)('a version with an image previews per platform and publishes the image to Instagram at a signed address', async () => {
    const id = await newItem('The new taps are in place.');
    const up = await upload(png(1200, 900, 'green'), { alt_text: 'New taps at the square' }, author());
    await studio().tick();
    const d = await openDraft(id, await author());
    await edit(id, await author(), d.doc, 'client-author-m', (bl) => bl.push([blockToY({ id: 'img1', type: 'media', media_id: up.body.data.id, alt: 'New taps at the square' })]));
    const s = await http().post(`/api/v1/content/${id}/draft/versions`).set(as(await author())).send({ language: 'en', title: 'Taps' }).expect(201);
    const pv = await http().get(`/api/v1/content/${id}/previews`).set(as(await author())).expect(200);
    const ig = pv.body.data.previews.find((x: { platform_code: string }) => x.platform_code === 'instagram');
    expect(ig.problems.filter((x: { blocking: boolean }) => x.blocking)).toEqual([]);
    expect(ig.devices.map((x: { device: string }) => x.device)).toEqual(['phone', 'desktop']);
    await http().post(`/api/v1/content/${id}/review-requests`).set(as(await author())).send({ version_id: s.body.data.id }).expect(201);
    const a = await approve(id, s.body.data.id);
    expect(a.status).toBe(201);
    const q = await http().post('/api/v1/publishing/jobs').set(as(await publisher())).set('Idempotency-Key', 'm21-media-ig-0001')
      .send({ content_version_id: s.body.data.id, account_ids: [accountIds.instagram], approval_reference: a.body.data.id }).expect(202);
    await publishing().drain();
    const j = (await http().get(`/api/v1/publishing/jobs/${q.body.data.job_ids[0]}`).set(as(await publisher())).expect(200)).body.data;
    expect(j.status).toBe('completed');
    const post = sim.posts('instagram').at(-1)!;
    expect(post.media!.startsWith(`${DELIVERY}/media-delivery/`)).toBe(true);
    const path = post.media!.slice(DELIVERY.length);
    const got = await http().get(path).expect(200);
    expect(got.headers['content-type']).toBe('image/jpeg');
    expect((await http().get(path.slice(0, -3) + 'AAA')).status).toBe(404);
  });

  it('the scheduled refresh renews a token before it expires, without logging it; a refused refresh marks the account', async () => {
    // Due: the last refresh (if any, by an earlier round) was long ago.
    await h.admin.query(`BEGIN; SELECT set_config('thyron.token_refresh', 'on', true);
      UPDATE accounts.social_accounts SET last_refresh_at = NULL WHERE id = '${accountIds.x}'; COMMIT;`);
    const before = (await h.admin.query(`SELECT id, token_reference, expires_at FROM accounts.authorisations WHERE account_id = $1 AND status = 'active'`, [accountIds.x])).rows[0];
    await studio().tick();
    const after = (await h.admin.query(`SELECT id, token_reference, expires_at FROM accounts.authorisations WHERE account_id = $1 AND status = 'active'`, [accountIds.x])).rows[0];
    expect(after.token_reference).not.toBe(before.token_reference);
    expect(await vault.get(before.token_reference).catch(() => null)).toBeNull();
    expect(h.logs.join('')).not.toMatch(/-at-[A-Za-z0-9_-]{6}|-rt-[A-Za-z0-9_-]{6}/);
    // The platform no longer accepts the refresh token: the account needs a person.
    const cur = await vault.get(after.token_reference);
    await vault.put(after.token_reference.replace(/^vault:\/\//, ''), { ...cur, refresh_token: 'revoked-refresh-token' });
    await h.admin.query(`BEGIN; SELECT set_config('thyron.token_refresh', 'on', true);
      UPDATE accounts.social_accounts SET last_refresh_at = now() - interval '1 hour' WHERE id = '${accountIds.x}'; COMMIT;`);
    await studio().tick();
    const acc = (await h.admin.query('SELECT attention_reason FROM accounts.social_accounts WHERE id = $1', [accountIds.x])).rows[0];
    expect(acc.attention_reason).toBe('accounts.refresh_refused');
    expect((await h.admin.query(`SELECT count(*)::int AS n FROM events.outbox WHERE event_type = 'account.needs_attention' AND aggregate_id = $1`, [accountIds.x])).rows[0].n).toBe(1);
  });

  it('the inbox collects mentions of the official account (simulated), to assign and close', async () => {
    // The account still holds a valid access token after the refused refresh (it needs a person before that one expires).
    sim.mention('@ministry_test when does the water come back?', 'sim-user-1');
    // The inbox was last read at an earlier round: due again.
    await h.admin.query(`BEGIN; SELECT set_config('thyron.token_refresh', 'on', true);
      UPDATE accounts.social_accounts SET inbox_synced_at = now() - interval '10 minutes' WHERE id = '${accountIds.x}'; COMMIT;`);
    await studio().tick();
    const list = await http().get('/api/v1/inbox').set(as(await publisher())).expect(200);
    const item = list.body.data.find((x: { text: string }) => x.text?.includes('water come back'));
    expect(item).toMatchObject({ kind: 'mention', status: 'new', account_id: accountIds.x });
    await http().patch(`/api/v1/inbox/${item.id}`).set(as(await publisher())).send({ status: 'assigned', assigned_to: PUBLISHER }).expect(200);
    const dismiss = await http().patch(`/api/v1/inbox/${item.id}`).set(as(await publisher())).send({ status: 'dismissed' });
    expect(dismiss.status).toBe(409);   // the database refuses a dismissal without a reason
    const sum = await http().get('/api/v1/inbox/summary').set(as(await publisher())).expect(200);
    expect(sum.body.data.assigned_to_me).toBe(1);
  });

  it('a correction is published to every platform where the item was, in one action, with a result per platform', async () => {
    const id = await newItem('Supply returns on Monday.');
    const v1 = (await current(id)).current_version.id;
    await http().post(`/api/v1/content/${id}/review-requests`).set(as(await author())).send({ version_id: v1 }).expect(201);
    const a1 = await approve(id, v1);
    await http().post('/api/v1/publishing/jobs').set(as(await publisher())).set('Idempotency-Key', 'm21-corr-x-0001')
      .send({ content_version_id: v1, account_ids: [accountIds.x], approval_reference: a1.body.data.id }).expect(202);
    await publishing().drain();
    const k = await http().post(`/api/v1/content/${id}/corrections`).set(as(await author()))
      .send({ reason: 'The day was wrong', public_notice: 'Correction: supply returns on Tuesday.' }).expect(201);
    const v2 = await http().post(`/api/v1/content/${id}/versions`).set(as(await author())).send({ language: 'en', title: 'Water notice', body: 'Supply returns on Tuesday.' }).expect(201);
    await http().post(`/api/v1/content/${id}/review-requests`).set(as(await author())).send({ version_id: v2.body.data.id }).expect(201);
    expect((await approve(id, v2.body.data.id)).status).toBe(201);
    const r = await http().post(`/api/v1/content/${id}/corrections/${k.body.data.id}/republish`).set(as(await publisher())).set('Idempotency-Key', 'm21-corr-all-0001').send({}).expect(202);
    expect(r.body.data.results).toHaveLength(1);
    expect(r.body.data.results[0]).toMatchObject({ account_id: accountIds.x, job: 'queued' });
    const again = await http().post(`/api/v1/content/${id}/corrections/${k.body.data.id}/republish`).set(as(await publisher())).set('Idempotency-Key', 'm21-corr-all-0001').send({}).expect(202);
    expect(again.body.data.results[0].job).toBe('existing');
    await publishing().drain();
    expect(sim.posts('x').some((p) => p.text.startsWith('Correction: supply returns on Tuesday.') && p.text.includes('Supply returns on Tuesday.'))).toBe(true);
    const res = await http().get(`/api/v1/content/${id}/platform-results`).set(as(await author())).expect(200);
    expect(res.body.data).toHaveLength(2);
    expect(res.body.data.every((x: { job_status: string }) => x.job_status === 'completed')).toBe(true);
  });
});

describe('templates, style guide, variants and the campaign planner', () => {
  const tdoc = { type: 'doc', schema: 1, blocks: [{ id: 'p1', type: 'paragraph', text: [{ type: 'text', text: 'We are aware of the outage and will update by 18:00.' }] }] };

  it('a holding statement is approved by a second person, used for new content, and still goes through approval', async () => {
    const t = await http().post('/api/v1/content-templates').set(as(await author()))
      .send({ workspace_id: W_A1, kind: 'holding_statement', name: 'Water outage', scenario: 'water_outage', language: 'en', document: tdoc }).expect(201);
    expect((await http().post(`/api/v1/content-templates/${t.body.data.id}/approve`).set(as(await author()))).status).toBe(403);
    await http().post(`/api/v1/content-templates/${t.body.data.id}/approve`).set(as(await reviewer())).expect(200);
    const c = await http().post('/api/v1/content').set(as(await author())).send({ workspace_id: W_A1, content_type: 'public_statement',
      responsible_organisation_id: ORG, language: 'en', title: 'Outage', document: tdoc, template_id: t.body.data.id }).expect(201);
    expect(c.body.data.status).toBe('draft');
  });

  it('the style guide is checked deterministically', async () => {
    await http().post('/api/v1/style-guides').set(as(await reviewer())).send({ workspace_id: W_A1, name: 'House style',
      rules: { max_sentence_words: 6, avoid: [{ term: 'outage', instead: 'interruption', severity: 'warning' }] } }).expect(201);
    const id = await newItem('We are aware of the outage and will update everyone by six this evening.');
    const r = await http().post(`/api/v1/content/${id}/style-checks`).set(as(await author())).send({}).expect(201);
    expect(r.body.data.issues.map((i: { rule: string }) => i.rule)).toEqual(expect.arrayContaining(['sentence_length', 'avoid']));
  });

  it('language variants are linked and reviewed together, in configured languages only', async () => {
    const langs = await http().get('/api/v1/content-variants/languages').set(as(await author())).expect(200);
    expect(langs.body.data.languages.length).toBeGreaterThan(0);
    const g = await http().post('/api/v1/content-variants').set(as(await author())).send({ workspace_id: W_A1, name: 'Outage notice' }).expect(201);
    expect(langs.body.data.languages).toEqual(['en', 'fr']);
    const first = await newItem('Supply returns on Monday.');
    await http().post(`/api/v1/content-variants/${g.body.data.id}/variants`).set(as(await author())).send({ asset_id: first, language: 'en' }).expect(201);
    const fr = (await http().post('/api/v1/content').set(as(await author())).send({ workspace_id: W_A1, content_type: 'public_announcement',
      responsible_organisation_id: ORG, language: 'fr', title: 'Avis', body: "L'eau revient lundi." }).expect(201)).body.data.id;
    await http().post(`/api/v1/content-variants/${g.body.data.id}/variants`).set(as(await author())).send({ asset_id: fr, language: 'fr' }).expect(201);
    const bad = await http().post(`/api/v1/content-variants/${g.body.data.id}/variants`).set(as(await author())).send({ asset_id: await newItem(), language: 'zz' });
    expect(bad.status).toBeGreaterThanOrEqual(400);
    const alone = await http().post(`/api/v1/content/${first}/review-requests`).set(as(await author())).send({ version_id: (await current(first)).current_version.id });
    expect([alone.status, alone.body.code]).toEqual([409, 'editorial.variants_not_together']);
    const rr = await http().post(`/api/v1/content-variants/${g.body.data.id}/review-requests`).set(as(await author())).expect(201);
    expect(rr.body.data.review_requests).toHaveLength(2);
  });

  it('a campaign has objectives and audiences (groups, never people); best times say when the data is too thin', async () => {
    const c = await http().post('/api/v1/publishing/campaigns').set(as(await publisher())).send({ workspace_id: W_A1, name: 'Water safety',
      attribution_statement: 'Published by the Ministry of Water' }).expect(201);
    const p = await http().put(`/api/v1/publishing/campaigns/${c.body.data.id}/plan`).set(as(await publisher()))
      .send({ objectives: [{ text: 'Reach households', metric: 'reach', target: 10000 }], audiences: [{ name: 'Households in the north district' }] }).expect(200);
    expect(p.body.data.plan.objectives).toHaveLength(1);
    const noTz = await http().get(`/api/v1/publishing/campaigns/${c.body.data.id}/report`).set(as(await publisher()));
    expect(noTz.status).toBe(400);
    const bt = await http().get('/api/v1/analytics/best-times').query({ account_id: accountIds.x, time_zone: 'UTC' }).set(as(await publisher()));
    if (bt.status === 200) expect(bt.body.data.enough_data).toBe(false);
    else expect(bt.status).toBe(403);
  });
});

describe('isolation', () => {
  it('another tenant sees none of it', async () => {
    const id = await newItem();
    for (const path of [`/api/v1/content/${id}/draft`, `/api/v1/content/${id}/comments`, `/api/v1/content/${id}/claims`, `/api/v1/content/${id}/previews`,
      `/api/v1/content/${id}/platform-results`]) {
      const r = await http().get(path).set(as(await other(), W_B1));
      expect([path, r.status, r.body.code]).toEqual([path, 404, 'request.not_found']);
    }
    const media = await http().get('/api/v1/media').set(as(await other(), W_B1)).expect(200);
    expect(media.body.data).toEqual([]);
  });
});
