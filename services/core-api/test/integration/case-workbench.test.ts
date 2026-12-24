import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Pool } from 'pg';
import request from 'supertest';
import { CREDENTIAL_VAULT, type CredentialVault } from '../../src/accounts/vault';
import { ScriptedProvider } from '../../src/ai/gateway';
import { AiRunner, WORKER_POOL } from '../../src/ai/runner';
import { OutboxRelay } from '../../src/events/relay';
import { CaseWebhookSubscriber, dispatchCaseWebhooks, verifyWebhook, type WebhookMessage, type WebhookSender } from '../../src/intelligence/case-webhooks';
import { EgressFetcher } from '../../src/intelligence/collectors/egress';
import { EVIDENCE_STORE, sha256, type EvidenceStore } from '../../src/intelligence/evidence-store';
import { listWarcRecords, verifyWarcDigests } from '../../src/intelligence/warc';
import { WebCaptureWorker } from '../../src/intelligence/web-capture';
import { LOGGER } from '../../src/logger.provider';
import { startEvidenceBackend, type EvidenceBackend } from '../support/evidence-backend';
import { startHarness, type Harness } from './harness';

// Milestone M21, workstream B: case templates and checklists, notes with
// mentions, tasks, structured analyses, the evidence viewer, redaction as
// derived evidence, forensic web capture, the case assistant's need-to-know,
// briefing notes through editorial approval, signed exports to customers'
// systems and the authorisation expiry calendar.
let h: Harness;
let backend: EvidenceBackend;
let site: Server;
let sitePort = 0;
const TENANT = 'a0000000-0000-0000-0000-000000000000';
const W_A2 = 'a0000000-0000-0000-0000-00000000a002';
const ORG = 'a0000000-0000-0000-0000-0000000000a1';
const LEAD = '11111111-0000-0000-0000-000000000003';
const CUSTODIAN = '11111111-0000-0000-0000-000000000004';
const ANALYST = '11111111-0000-0000-0000-0000000021b1';
const ADMIN = '11111111-0000-0000-0000-0000000021b2';
const OFFICER = '11111111-0000-0000-0000-0000000021b3';
const OFFICER2 = '11111111-0000-0000-0000-0000000021b4';
const EDITOR = '11111111-0000-0000-0000-0000000021b5';
const llm = new ScriptedProvider('test-region');
const http = () => request(h.app.getHttpServer());
const as = (t: string) => ({ Authorization: `Bearer ${t}`, 'X-Workspace-Id': W_A2 });
const lead = () => h.token('idp|investigator');
const custodian = () => h.token('idp|custodian');
const analyst = () => h.token('idp|analyst-b');
const admin = () => h.token('idp|admin-b');
const officer = () => h.token('idp|officer-b');
const officer2 = () => h.token('idp|officer-b2');
const editor = () => h.token('idp|editor-b');
const count = async (sql: string, ...p: unknown[]) => Number((await h.admin.query(`SELECT count(*) AS n FROM ${sql}`, p)).rows[0].n);

beforeAll(async () => {
  backend = await startEvidenceBackend();
  site = createServer((req, res) => {
    if (req.url === '/robots.txt') { res.setHeader('content-type', 'text/plain'); res.end('User-agent: *\nDisallow: /private\n'); return; }
    if (req.url === '/page') { res.setHeader('content-type', 'text/html; charset=utf-8'); res.end('<html><body><p>Official notice</p><script>alert(1)</script></body></html>'); return; }
    if (req.url === '/hop') { res.statusCode = 302; res.setHeader('location', 'http://169.254.169.254/latest/meta-data/'); res.end(); return; }
    res.statusCode = 404; res.end();
  });
  await new Promise<void>((r) => site.listen(0, '127.0.0.1', r));
  sitePort = (site.address() as AddressInfo).port;
  h = await startHarness({ llm, relay: true, env: { AI_RUN_ON_REQUEST: 'false', MONITORING_RUN_ON_REQUEST: 'false', COLLECTOR_ALLOW_HTTP: 'true', ...backend.env } });
  await h.admin.query(`
    INSERT INTO identity.users (id, external_identity_id, email) VALUES
      ('${ANALYST}', 'idp|analyst-b', 'anb@a.test'), ('${ADMIN}', 'idp|admin-b', 'adb@a.test'), ('${OFFICER}', 'idp|officer-b', 'ofb@a.test'),
      ('${OFFICER2}', 'idp|officer-b2', 'ofb2@a.test'), ('${EDITOR}', 'idp|editor-b', 'edb@a.test');
    INSERT INTO identity.memberships (tenant_id, user_id, workspace_id, role_code) VALUES
      ('${TENANT}', '${ANALYST}', '${W_A2}', 'analyst'), ('${TENANT}', '${ADMIN}', '${W_A2}', 'client_admin'),
      ('${TENANT}', '${OFFICER}', NULL, 'authorisation_officer'), ('${TENANT}', '${OFFICER2}', NULL, 'authorisation_officer'),
      ('${TENANT}', '${EDITOR}', '${W_A2}', 'content_creator');`);
});
afterAll(async () => {
  await h.close();
  await backend.close();
  await new Promise((r) => site.close(r));
});

let caseId = '';
let otherCase = '';
let templateId = '';

describe('case templates and checklists (review item 137)', () => {
  it('drafts, activates and applies a template; a case closes only once its required items are done', async () => {
    const t = await http().post('/api/v1/intelligence/case-templates').set(as(await lead())).send({ workspace_id: W_A2, case_type: 'disinformation',
      name: 'Disinformation review', items: [{ item_key: 'preserve_posts', label: 'Preserve the posts' }, { item_key: 'notify_platform', label: 'Notify the platform', required: false }] })
      .expect(201);
    templateId = t.body.data.id;
    expect(t.body.data).toMatchObject({ status: 'draft', version: 1 });
    expect((await http().post('/api/v1/intelligence/cases').set(as(await lead()))
      .send({ workspace_id: W_A2, case_number: '2026-B-0', case_type: 'disinformation', title: 'Draft template', template_id: templateId })).status).toBeGreaterThanOrEqual(400);
    await http().post(`/api/v1/intelligence/case-templates/${templateId}/status`).set(as(await lead())).send({ status: 'active' }).expect(200);
    const c = await http().post('/api/v1/intelligence/cases').set(as(await lead()))
      .send({ workspace_id: W_A2, case_number: '2026-B-1', case_type: 'disinformation', title: 'Ballot rumours', template_id: templateId }).expect(201);
    caseId = c.body.data.id;
    otherCase = (await http().post('/api/v1/intelligence/cases').set(as(await lead()))
      .send({ workspace_id: W_A2, case_number: '2026-B-2', case_type: 'threat_assessment', title: 'Unrelated matter XYZZY' }).expect(201)).body.data.id;
    for (const [user_id, access_level] of [[CUSTODIAN, 'contribute'], [ANALYST, 'contribute']]) {
      await http().post(`/api/v1/intelligence/cases/${caseId}/access-grants`).set(as(await lead())).send({ user_id, access_level, reason: 'Needed for the investigation' }).expect(201);
    }
    const list = (await http().get(`/api/v1/intelligence/cases/${caseId}/checklist`).set(as(await analyst())).expect(200)).body.data;
    expect(list.map((i: { item_key: string }) => i.item_key)).toEqual(['preserve_posts', 'notify_platform']);
    const close = await http().patch(`/api/v1/intelligence/cases/${caseId}`).set(as(await lead())).send({ status: 'closed', reason: 'Work finished early' });
    expect(close.status).toBe(409);
    expect(close.body.code).toBe('intelligence.checklist_incomplete');
    const done = await http().patch(`/api/v1/intelligence/checklist-items/${list[0].id}`).set(as(await analyst())).send({ status: 'done' }).expect(200);
    expect(done.body.data).toMatchObject({ status: 'done', completed_by: ANALYST });
    const hist = (await http().get(`/api/v1/intelligence/checklist-items/${list[0].id}/history`).set(as(await lead())).expect(200)).body.data;
    expect(hist.at(-1)).toMatchObject({ from_status: 'open', to_status: 'done', actor_id: ANALYST });
    expect((await http().get(`/api/v1/intelligence/cases/${caseId}`).set(as(await lead())).expect(200)).body.data.checklist_open_required).toBe(0);
  });
});

describe('notes, mentions and tasks (review item 141)', () => {
  it('notifies a mentioned colleague and an assignee; refuses mentioning someone without access', async () => {
    const outsider = await http().post(`/api/v1/intelligence/cases/${caseId}/notes`).set(as(await analyst())).send({ body: 'See this', mentions: [ADMIN] });
    expect(outsider.status).toBeGreaterThanOrEqual(400);
    const up = await http().post(`/api/v1/intelligence/cases/${caseId}/note-uploads`).set(as(await analyst()))
      .set('Content-Type', 'application/octet-stream').send(Buffer.from('timeline of posts')).expect(201);
    const n = await http().post(`/api/v1/intelligence/cases/${caseId}/notes`).set(as(await analyst()))
      .send({ body: 'The first post appeared at 06:10.', mentions: [LEAD], attachments: [{ upload_ref: up.body.data.upload_ref, file_name: 'timeline.txt' }] }).expect(201);
    expect(n.body.data).toMatchObject({ author_id: ANALYST, mentions: [LEAD] });
    const reply = await http().post(`/api/v1/intelligence/cases/${caseId}/notes`).set(as(await lead())).send({ body: 'Agreed.', parent_id: n.body.data.id }).expect(201);
    expect(reply.body.data.parent_id).toBe(n.body.data.id);
    const att = n.body.data.attachments[0];
    const got = await http().get(`/api/v1/intelligence/note-attachments/${att.id}/content`).set(as(await lead())).expect(200);
    expect(got.headers['x-content-type-options']).toBe('nosniff');
    expect(got.headers['content-security-policy']).toContain('sandbox');
    const task = await http().post(`/api/v1/intelligence/cases/${caseId}/tasks`).set(as(await lead()))
      .send({ title: 'Ask the platform for logs', assignee_id: CUSTODIAN, due_on: '2027-01-15', priority: 'high' }).expect(201);
    expect((await http().get('/api/v1/intelligence/case-tasks').set(as(await custodian())).expect(200)).body.data.map((t: { id: string }) => t.id)).toContain(task.body.data.id);
    await http().patch(`/api/v1/intelligence/case-tasks/${task.body.data.id}`).set(as(await custodian())).send({ status: 'done' }).expect(200);
    const th = (await http().get(`/api/v1/intelligence/case-tasks/${task.body.data.id}/history`).set(as(await lead())).expect(200)).body.data;
    expect(th.map((x: { change: string }) => x.change)).toEqual(expect.arrayContaining(['created', 'status_changed']));
    await h.app.get(OutboxRelay).drain();
    expect(await count(`notifications.notifications WHERE kind = 'case.mentioned' AND user_id = $1`, LEAD)).toBe(1);
    expect(await count(`notifications.notifications WHERE kind = 'case.task_assigned' AND user_id = $1`, CUSTODIAN)).toBe(1);
    const mine = (await http().get('/api/v1/notifications').set(as(await lead())).expect(200)).body.data;
    expect(JSON.stringify(mine)).not.toContain('06:10');
  });

  it('scores a competing-hypotheses analysis and keeps every version', async () => {
    const a = await http().post(`/api/v1/intelligence/cases/${caseId}/analyses`).set(as(await analyst())).send({ technique: 'competing_hypotheses', title: 'Who started it',
      content: { question: 'Who started the rumour?', hypotheses: [{ id: 'h1', text: 'A coordinated network' }, { id: 'h2', text: 'A misunderstanding' }],
        evidence: [{ id: 'e1', text: 'Identical wording within a minute', credibility: 'high', relevance: 'high' }],
        matrix: { e1: { h1: 'consistent', h2: 'very_inconsistent' } } } }).expect(201);
    expect(a.body.data.versions[0].computed.ranking).toEqual(['h1', 'h2']);
    const v2 = await http().post(`/api/v1/intelligence/case-analyses/${a.body.data.id}/versions`).set(as(await analyst()))
      .send({ content: { judgement: 'x' } });
    expect([400, 422]).toContain(v2.status);
  });
});

describe('the evidence viewer and redaction (review items 138, 139)', () => {
  let original = '';
  const text = Buffer.from('Call Jane on 0700 000 000 about the rally.');
  it('serves evidence with a restrictive type and records the access in custody', async () => {
    const up = await http().post(`/api/v1/intelligence/cases/${caseId}/evidence-uploads`).set(as(await custodian()))
      .set('Content-Type', 'application/octet-stream').send(text).expect(201);
    const ev = await http().post(`/api/v1/intelligence/cases/${caseId}/evidence`).set(as(await custodian())).send({ evidence_number: 'EV-B-1',
      description: 'Text of a message', upload_ref: up.body.data.upload_ref, sha256: sha256(text), acquired_at: new Date(Date.now() - 60000).toISOString(),
      acquisition_method: 'Platform export' }).expect(201);
    original = ev.body.data.id;
    expect(ev.body.data.media_type).toBe('text/plain');
    const view = (await http().get(`/api/v1/intelligence/evidence/${original}/view`).set(as(await analyst())).expect(200)).body.data;
    expect(view).toMatchObject({ view_kind: 'text', sha256: sha256(text) });
    const body = await http().get(`/api/v1/intelligence/evidence/${original}/content`).set(as(await analyst())).expect(200);
    expect(body.headers['x-evidence-sha256']).toBe(sha256(text));
    expect(body.headers['content-type']).toMatch(/^text\/plain/);
    expect(body.headers['content-security-policy']).toMatch(/default-src 'none'.*sandbox/);
    const html = Buffer.from('<html><script>alert(1)</script></html>');
    const up2 = await http().post(`/api/v1/intelligence/cases/${caseId}/evidence-uploads`).set(as(await custodian()))
      .set('Content-Type', 'application/octet-stream').send(html).expect(201);
    const ev2 = await http().post(`/api/v1/intelligence/cases/${caseId}/evidence`).set(as(await custodian())).send({ evidence_number: 'EV-B-2',
      description: 'A saved page', upload_ref: up2.body.data.upload_ref, sha256: sha256(html), acquired_at: new Date(Date.now() - 60000).toISOString(),
      acquisition_method: 'Saved by the complainant' }).expect(201);
    const h2 = await http().get(`/api/v1/intelligence/evidence/${ev2.body.data.id}/content`).set(as(await analyst())).expect(200);
    expect(h2.headers['content-type']).toMatch(/^application\/octet-stream/);
    expect(h2.headers['content-disposition']).toMatch(/^attachment/);
    expect(await count(`intelligence.custody_events WHERE evidence_id = $1 AND action = 'accessed' AND actor_id = $2`, original, ANALYST)).toBe(1);
  });

  it('makes a redacted copy as new evidence and never alters the original', async () => {
    const before = (await h.admin.query('SELECT sha256, storage_ref FROM intelligence.evidence_items WHERE id = $1', [original])).rows[0];
    expect((await http().post(`/api/v1/intelligence/evidence/${original}/redactions`).set(as(await analyst())).send({})).status).toBe(403);
    const r = await http().post(`/api/v1/intelligence/evidence/${original}/redactions`).set(as(await custodian())).send({ evidence_number: 'EV-B-1-R1',
      description: 'For disclosure', reason: 'Disclosure to the prosecutor', redaction: { kind: 'text', spans: [{ start: 13, end: 25, reason: 'Personal telephone number' }] } })
      .expect(201);
    expect(r.body.data).toMatchObject({ derived_from: original, derivation: 'redaction' });
    const red = await http().get(`/api/v1/intelligence/evidence/${r.body.data.id}/content`).set(as(await custodian())).expect(200);
    expect(red.text).not.toContain('0700 000 000');
    expect(red.text).toContain('\u2588');
    const after = (await h.admin.query('SELECT sha256, storage_ref FROM intelligence.evidence_items WHERE id = $1', [original])).rows[0];
    expect(after).toEqual(before);
    const orig = await http().get(`/api/v1/intelligence/evidence/${original}/content`).set(as(await custodian())).expect(200);
    expect(orig.text).toBe(text.toString());
    expect(await count(`intelligence.custody_events WHERE evidence_id = $1 AND action = 'redacted'`, original)).toBe(1);
    const unsupported = await http().post(`/api/v1/intelligence/evidence/${original}/redactions`).set(as(await custodian())).send({ evidence_number: 'EV-B-1-R2',
      description: 'For disclosure', reason: 'Disclosure to the prosecutor', redaction: { kind: 'image', regions: [{ x: 0, y: 0, width: 2, height: 2, reason: 'Face' }] } });
    expect(unsupported.status).toBe(422);
    expect(unsupported.body.code).toBe('evidence.redaction_unsupported');
  });

  it('adds the printable custody report, VERIFY.txt and SHA256SUMS to the court bundle', async () => {
    const ex = await http().post(`/api/v1/intelligence/cases/${caseId}/exports`).set(as(await custodian())).send({ purpose: 'Disclosure to the prosecutor' }).expect(201);
    const pkg = (await http().get(`/api/v1/intelligence/case-exports/${ex.body.data.id}/package?report_language=fr`).set(as(await custodian())).expect(200)).body.data;
    const pdf = Buffer.from(pkg.files['custody-report.pdf'], 'base64');
    expect(pdf.subarray(0, 8).toString()).toBe('%PDF-1.7');
    expect(pdf.toString('latin1')).not.toMatch(/\/JavaScript|\/OpenAction|\/AA\b/);
    expect(pkg.report).toMatchObject({ file: 'custody-report.pdf', sha256: sha256(pdf), language: 'fr' });
    const sums = Buffer.from(pkg.files.SHA256SUMS, 'base64').toString();
    expect(sums).toContain(`${sha256(text)}  items/${original}`);
    expect(Buffer.from(pkg.files['VERIFY.txt'], 'base64').toString()).toContain('sha256sum -c SHA256SUMS');
    // The instructions work as written: the stand-alone tool verifies and extracts, then sha256sum checks every file.
    const dir = mkdtempSync(join(tmpdir(), 'thyron-bundle-'));
    try {
      writeFileSync(join(dir, 'PACKAGE.json'), JSON.stringify(pkg));
      const tool = join(__dirname, '../../../../packages/contracts/tools/verify_case_export.py');
      expect(execFileSync('python3', ['-I', tool, join(dir, 'PACKAGE.json'), '--extract', join(dir, 'out')], { encoding: 'utf8' })).toMatch(/VERIFIED/);
      expect(execFileSync('sha256sum', ['-c', 'SHA256SUMS'], { cwd: join(dir, 'out'), encoding: 'utf8' })).not.toMatch(/FAILED/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('forensic web capture (review item 140)', () => {
  it('is refused by default and refuses private, link-local and non-web addresses', async () => {
    expect((await http().get('/api/v1/intelligence/web-capture-policy').set(as(await custodian())).expect(200)).body.data).toMatchObject({ permitted: false, worker_enabled: false });
    for (const url of ['file:///etc/passwd', 'http://127.0.0.1/', 'http://169.254.169.254/latest/meta-data/', 'http://[::1]/', 'http://10.0.0.5/x',
      'http://intranet/', 'http://printer.local/', 'https://user:pw@news.example.org/']) {
      const r = await http().post(`/api/v1/intelligence/cases/${caseId}/web-captures`).set(as(await custodian())).send({ url, reason: 'Preserve the page' });
      expect([url, r.status, r.body.code]).toEqual([url, 422, 'intelligence.capture_url_refused']);
    }
    const off = await http().post(`/api/v1/intelligence/cases/${caseId}/web-captures`).set(as(await custodian()))
      .send({ url: `http://news.capture.test:${sitePort}/page`, reason: 'Preserve the page' });
    expect(off.status).toBe(403);
    expect(off.body.code).toBe('intelligence.web_capture_not_permitted');
  });

  it('captures a public page to WARC in the worker, hashed into custody; refuses a redirect into a link-local address', async () => {
    await h.admin.query(`
      SET session_replication_role = replica;
      INSERT INTO national.jurisdiction_profiles (jurisdiction_id, profile_type, version, rules, review_status, reviewed_by, reviewed_at, effective_from)
      VALUES ('d0000000-0000-0000-0000-000000000001', 'evidence', 21, '{"forensic_web_capture": {"permitted": true, "basis": "Evidence Act s.9"}}',
              'approved', 'Counsel of record', now(), current_date);
      INSERT INTO national.public_sources (environment_id, code, name, publisher, source_type, collector_type, endpoint_url, allowed_hosts,
          legal_basis, terms_reference, terms_permit_automated, terms_reviewed_on, reliability, credibility_baseline, min_interval_seconds, max_requests_per_hour, status, approved_at)
      VALUES ('e0000000-0000-0000-0000-000000000001', 'capture-news', 'News site', 'Testland News', 'news_media', 'web_page',
              'https://news.capture.test/', '{news.capture.test}', 'Public information act s.3', 'https://news.capture.test/terms', true, current_date, 'B', 3, 3600, 100, 'approved', now());
      -- M22: forensic web capture also needs the tenant's approved ethics review (migration 0058), on top of the country's evidence rules.
      INSERT INTO compliance.ethics_reviews (tenant_id, use_case, purpose, safeguards, reviewers, requested_by, status, decided_at)
      VALUES ('a0000000-0000-0000-0000-000000000000', 'forensic_web_capture', 'Approved before this test (fixture of the M22 ethics gate)', 'Recorded by the fixture of this test file',
              '{11111111-0000-0000-0000-0000000000a9}', '11111111-0000-0000-0000-0000000000a0', 'approved', now());
      SET session_replication_role = origin;`);
    const q = await http().post(`/api/v1/intelligence/cases/${caseId}/web-captures`).set(as(await custodian()))
      .send({ url: `http://news.capture.test:${sitePort}/page`, reason: 'Preserve the official notice' }).expect(201);
    const hop = await http().post(`/api/v1/intelligence/cases/${caseId}/web-captures`).set(as(await custodian()))
      .send({ url: `http://news.capture.test:${sitePort}/hop`, reason: 'Preserve the redirecting page' }).expect(201);
    expect(q.body.data.status).toBe('queued');
    const store = h.app.get<EvidenceStore>(EVIDENCE_STORE);
    const policy = { allowedHosts: ['news.capture.test', '169.254.169.254'], userAgent: 'thyron-capture-test', timeoutMs: 5000, maxBytes: 1 << 20, maxRedirects: 3,
      allowHttp: true, allowPrivateAddresses: false };
    // The test site's name resolves to loopback (allowed for the test only); the fetcher pins the address it checked.
    const permissive = new EgressFetcher({ ...policy, allowPrivateAddresses: true }, async (host) =>
      (host === 'news.capture.test' ? [{ address: '127.0.0.1', family: 4 }] : [{ address: host, family: 4 }]));
    // A redirect into link-local is refused before any connection even when loopback is allowed for the test site.
    const guard = new EgressFetcher({ ...policy, allowPrivateAddresses: false }, async () => [{ address: '169.254.169.254', family: 4 }]);
    await expect(guard.fetch('http://169.254.169.254/latest/meta-data/', { sourceHosts: ['169.254.169.254'], accept: [] })).rejects.toMatchObject({ code: 'private_address' });
    const worker = new WebCaptureWorker(h.app.get<Pool>(WORKER_POOL), { enabled: true, batch: 5, policy: { ...policy, allowPrivateAddresses: true }, software: 'THYRON test' },
      store, null, h.app.get(LOGGER), null, permissive);
    const out = await worker.runOnce();
    expect(out).toEqual(expect.arrayContaining([expect.objectContaining({ captureId: q.body.data.id, outcome: 'captured' }),
      expect.objectContaining({ captureId: hop.body.data.id, outcome: 'refused', reasonCode: 'redirect_not_allowed' })]));
    const done = (await http().get(`/api/v1/intelligence/web-captures/${q.body.data.id}`).set(as(await custodian())).expect(200)).body.data;
    expect(done).toMatchObject({ status: 'captured', http_status: 200 });
    const view = (await http().get(`/api/v1/intelligence/evidence/${done.warc_evidence_id}/view`).set(as(await analyst())).expect(200)).body.data;
    expect(view.view_kind).toBe('web_capture');
    expect(view.warc_records.map((r: { type: string }) => r.type)).toEqual(['warcinfo', 'request', 'response', 'metadata']);
    expect(view.warc_digest_failures).toEqual([]);
    const warc = await http().get(`/api/v1/intelligence/evidence/${done.warc_evidence_id}/content`).set(as(await analyst())).buffer(true)
      .parse((res, cb) => { const parts: Buffer[] = []; res.on('data', (d: Buffer) => parts.push(d)); res.on('end', () => cb(null, Buffer.concat(parts))); }).expect(200);
    expect(warc.headers['content-type']).toMatch(/^application\/octet-stream/);
    expect(verifyWarcDigests(warc.body as Buffer)).toEqual([]);
    expect(listWarcRecords(warc.body as Buffer).find((r) => r.type === 'response')!.httpStatus).toBe(200);
    expect(await count(`intelligence.custody_events WHERE evidence_id = $1 AND action = 'registered'`, done.warc_evidence_id)).toBe(1);
    expect(await count(`events.outbox WHERE event_type = 'intelligence.web_capture.finished'`)).toBe(2);
  });
});

describe('the case assistant (review items 142, 144)', () => {
  it('reads only the asked case, cites records and needs an analyst to accept the answer', async () => {
    const other = await http().post('/api/v1/ai/tasks').set(as(await analyst()))
      .send({ workspace_id: W_A2, task_type: 'case_question', input: { brief: 'What happened in this case?', case_id: otherCase } });
    expect(other.status).toBeGreaterThanOrEqual(400);
    expect(other.status).toBeLessThan(500);
    llm.answer({ answer: 'The first post appeared at 06:10 [R2].', points: [{ statement: 'The first post appeared at 06:10.', record_numbers: [2] },
      { statement: 'Nothing supports this.', record_numbers: [99] }], gaps: [], suspected_instructions: [], requested_tools: [] });
    const t = await http().post('/api/v1/ai/tasks').set(as(await analyst()))
      .send({ workspace_id: W_A2, task_type: 'case_question', input: { brief: 'When did the first post appear?', case_id: caseId } }).expect(202);
    await h.app.get(AiRunner).drain();
    const call = llm.calls.at(-1)!;
    expect(call.user).toContain('Ballot rumours');
    expect(call.user).not.toContain('XYZZY');
    const done = (await http().get(`/api/v1/ai/tasks/${t.body.data.id}`).set(as(await analyst())).expect(200)).body.data;
    expect(done).toMatchObject({ status: 'review_required', case_id: caseId });
    expect(done.output.points).toHaveLength(1);
    expect(done.output.unsupported_points).toHaveLength(1);
    const early = await http().post(`/api/v1/intelligence/cases/${caseId}/notes`).set(as(await analyst())).send({ body: done.output.answer, ai_task_id: t.body.data.id });
    expect(early.status).toBeGreaterThanOrEqual(400);
    await http().post(`/api/v1/ai/tasks/${t.body.data.id}/review`).set(as(await analyst())).send({ decision: 'approved' }).expect(200);
    await http().post(`/api/v1/intelligence/cases/${caseId}/notes`).set(as(await analyst())).send({ body: done.output.answer, ai_task_id: t.body.data.id }).expect(201);
    expect((await http().get(`/api/v1/ai/tasks?case_id=${otherCase}`).set(as(await analyst())).expect(200)).body.data).toEqual([]);
  });
});

describe('briefing notes (review item 145)', () => {
  it('drafts from released findings and submits for editorial approval', async () => {
    const f = await http().post(`/api/v1/intelligence/cases/${caseId}/findings`).set(as(await lead()))
      .send({ statement: 'The rumour spread from three accounts.', confidence: 'moderate', consequential: false, status: 'draft' }).expect(201);
    const draftOnly = await http().post(`/api/v1/intelligence/cases/${caseId}/briefing-notes`).set(as(await analyst()))
      .send({ title: 'Ballot rumours: summary', finding_ids: [f.body.data.id], body: 'Three accounts spread the rumour.', language: 'en' });
    expect(draftOnly.status).toBeGreaterThanOrEqual(400);
    await http().post(`/api/v1/intelligence/findings/${f.body.data.id}/review`).set(as(await lead())).send({ decision: 'submit' }).expect(200);
    await http().post(`/api/v1/intelligence/findings/${f.body.data.id}/review`).set(as(await lead())).send({ decision: 'release' }).expect(200);
    const b = await http().post(`/api/v1/intelligence/cases/${caseId}/briefing-notes`).set(as(await analyst()))
      .send({ title: 'Ballot rumours: summary', finding_ids: [f.body.data.id], body: 'Three accounts spread the rumour.', language: 'en' }).expect(201);
    expect(b.body.data.status).toBe('draft');
    const s = await http().post(`/api/v1/intelligence/briefing-notes/${b.body.data.id}/submission`).set(as(await analyst()))
      .send({ responsible_organisation_id: ORG });
    expect([s.status, s.body.code]).toEqual([403, 'content.not_permitted']);
    await http().post(`/api/v1/intelligence/cases/${caseId}/access-grants`).set(as(await lead()))
      .send({ user_id: EDITOR, access_level: 'contribute', reason: 'Prepares the briefing for release' }).expect(201);
    const sub = await http().post(`/api/v1/intelligence/briefing-notes/${b.body.data.id}/submission`).set(as(await editor()))
      .send({ responsible_organisation_id: ORG }).expect(200);
    expect(sub.body.data).toMatchObject({ status: 'submitted', submitted_by: EDITOR, editorial_status: expect.any(String) });
    expect(await count(`editorial.review_requests WHERE id = $1`, sub.body.data.review_request_id)).toBe(1);
    expect(await count(`content.assets WHERE id = $1 AND content_type = 'report'`, sub.body.data.asset_id)).toBe(1);
  });
});

describe('signed exports to customers\' systems (review item 147)', () => {
  it('signs each delivery with the endpoint\'s secret and never follows the customer into case content', async () => {
    expect((await http().post('/api/v1/intelligence/case-webhook-endpoints').set(as(await admin()))
      .send({ workspace_id: W_A2, name: 'SIEM', system_kind: 'siem', url: 'http://siem.example.org/hook', event_types: ['intelligence.finding.released'] })).status).toBeGreaterThanOrEqual(400);
    const ep = await http().post('/api/v1/intelligence/case-webhook-endpoints').set(as(await admin()))
      .send({ workspace_id: W_A2, name: 'SIEM', system_kind: 'siem', url: 'https://siem.example.org/hook', event_types: ['intelligence.finding.released'] }).expect(201);
    const secret = ep.body.data.signing_secret as string;
    expect(secret).toMatch(/^whsec_/);
    expect(JSON.stringify((await http().get('/api/v1/intelligence/case-webhook-endpoints').set(as(await admin())).expect(200)).body.data)).not.toContain(secret);
    const pool = h.app.get<Pool>(WORKER_POOL);
    const ev = (await h.admin.query(`SELECT id, seq, tenant_id, workspace_id, event_type FROM events.outbox WHERE event_type = 'intelligence.finding.released' ORDER BY seq DESC LIMIT 1`)).rows[0];
    await new CaseWebhookSubscriber(pool).deliver({ id: ev.id, seq: Number(ev.seq), tenantId: ev.tenant_id, workspaceId: ev.workspace_id, eventType: ev.event_type } as never);
    const sent: WebhookMessage[] = [];
    const sender: WebhookSender = { send: async (m) => { sent.push(m); return { status: 204, error: null, retryAfterSeconds: null }; } };
    const counts = await dispatchCaseWebhooks(pool, h.app.get<CredentialVault>(CREDENTIAL_VAULT), sender, h.app.get(LOGGER), null);
    expect(counts).toEqual({ delivered: 1 });
    const m = sent[0]!;
    expect(verifyWebhook(secret, { id: m.headers['webhook-id']!, timestamp: m.headers['webhook-timestamp']!, signature: m.headers['webhook-signature']! }, m.body)).toBe(true);
    expect(verifyWebhook('whsec_' + Buffer.alloc(32, 1).toString('base64'), { id: m.headers['webhook-id']!, timestamp: m.headers['webhook-timestamp']!,
      signature: m.headers['webhook-signature']! }, m.body)).toBe(false);
    expect(m.body).not.toContain('three accounts');
    const del = (await http().get(`/api/v1/intelligence/case-webhook-endpoints/${ep.body.data.id}/deliveries`).set(as(await admin())).expect(200)).body.data;
    expect(del).toEqual([expect.objectContaining({ status: 'delivered', attempts: 1 })]);
    await http().patch(`/api/v1/intelligence/case-webhook-endpoints/${ep.body.data.id}`).set(as(await admin())).send({ status: 'retired', reason: 'System replaced' }).expect(200);
  });
});

describe('the authorisation expiry calendar and renewals (review item 148)', () => {
  it('shows authorisations ending in a month and links a renewal', async () => {
    const until = new Date(Date.now() + 20 * 86400000).toISOString().slice(0, 10);
    const a = await http().post('/api/v1/intelligence/legal-authorisations').set(as(await officer())).send({ workspace_id: W_A2, reference: 'WARRANT-B-1',
      legal_basis: 'Statute 12 s.4', issuing_authority: 'High Court', purpose: 'Investigate threats', permitted_modules: ['crime_intel'], subject_scope: 'Public posts',
      valid_from: new Date(Date.now() - 86400000).toISOString().slice(0, 10), valid_until: until, document_ref: 'vault://docs/b-1' }).expect(201);
    await http().post(`/api/v1/intelligence/legal-authorisations/${a.body.data.id}/verification`).set(as(await officer2())).send({ decision: 'activate' }).expect(200);
    const cal = (await http().get(`/api/v1/intelligence/legal-authorisations/calendar?month=${until.slice(0, 7)}`).set(as(await lead())).expect(200)).body.data;
    expect(cal).toEqual(expect.arrayContaining([expect.objectContaining({ id: a.body.data.id, days_remaining: expect.any(Number), renewal_id: null })]));
    expect((await http().get('/api/v1/intelligence/legal-authorisations/calendar?month=2027-13').set(as(await lead()))).status).toBe(400);
    const later = new Date(Date.now() + 200 * 86400000).toISOString().slice(0, 10);
    const r = await http().post('/api/v1/intelligence/legal-authorisations').set(as(await officer())).send({ workspace_id: W_A2, reference: 'WARRANT-B-1-R',
      legal_basis: 'Statute 12 s.4', issuing_authority: 'High Court', purpose: 'Investigate threats', permitted_modules: ['crime_intel'], subject_scope: 'Public posts',
      valid_from: until, valid_until: later, document_ref: 'vault://docs/b-1-r', renews_id: a.body.data.id }).expect(201);
    expect(r.body.data.renews_id).toBe(a.body.data.id);
    const again = (await http().get(`/api/v1/intelligence/legal-authorisations/calendar?month=${until.slice(0, 7)}`).set(as(await lead())).expect(200)).body.data;
    expect(again.find((x: { id: string }) => x.id === a.body.data.id)).toMatchObject({ renewal_id: r.body.data.id, renewal_status: 'pending' });
  });
});
