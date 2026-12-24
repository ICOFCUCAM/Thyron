#!/usr/bin/env node
// The launch rehearsal's runner: every item of docs/pilot/rehearsal-country.md
// that can be checked through the real API, as the rehearsal personas of the
// country XT, against configurable addresses. Each item passes, fails or is
// skipped with its reason; the results go to docs/pilot/rehearsal-results/
// <date>.md and .json (no password, token or one-time code in them).
// Re-runnable: what an item creates carries this run's tag in its name.
//
//   node tests/rehearsal/run.mjs --api https://api.example --id https://id.example \
//     --client-url https://client.example --admin-url https://admin.example \
//     --credentials /secure/rehearsal-credentials.json
//
// --sign-in keycloak (default; a headless browser on the identity provider's
// pages, Playwright) or dev-idp (tools/dev-idp, this machine only: see
// tests/rehearsal/README.md). --only SIG,KEY-02 runs some items; --list lists
// them; --out DIR writes the results elsewhere (default docs/pilot/rehearsal-results).
// Exit status: 0 nothing failed, 1 an item failed, 2 misconfigured.
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ConfigError, Recorder, readConfig, redact, renderMarkdown, reportDate, runTag, selectItems } from './lib/core.mjs';
import { Api, Credentials, SignIn, must } from './lib/session.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, '../..');
export const PERSONAS = JSON.parse(readFileSync(join(HERE, 'personas.json'), 'utf8'));

/** Records of the fixture (tests/rehearsal/fixtures/xt.sql) the items use; test/core.test.mjs checks they are there. */
export const FIXTURE = {
  country: 'XT', currency: 'XTS', timeZone: 'Pacific/Chatham', languages: ['en', 'fr', 'ar'],
  tenant: PERSONAS.tenant_id, workspace: PERSONAS.workspace_id,
  organisation: 'a7e50000-0000-4000-8000-0000000000a1',
  contract: 'a7e50000-0000-4000-8000-0000000c0001',
  pilotContract: 'a7e50000-0000-4000-8000-0000000c0002',
  licence: 'a7e50000-0000-4000-8000-0000000e0001',
  source: 'b7e50000-0000-4000-8000-0000000000f1',
  collectionTask: 'b7e50000-0000-4000-8000-0000000000f2',
  invoicePrefix: 'XT-RH',
  keyName: 'xt-rehearsal-kek',
  savedSearch: 'Rehearsal: reservoir',
  /** The English customer course of migration 0070 and its quiz key (published there with the course, for tests). */
  course: '7a0c0000-0000-4000-8000-0000000000e1',
  courseKey: { q1: 1, q2: 0, q3: 1, q4: 1, q5: 0 },
};

class Skip extends Error {}
const skip = (reason) => { throw new Skip(reason); };
const expect = (cond, what) => { if (!cond) throw new Error(what); };
const sha256 = (b) => createHash('sha256').update(b).digest('hex');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function persona(key) {
  const p = PERSONAS.customers.find((x) => x.key === key) ?? PERSONAS.staff.find((x) => x.key === key);
  if (!p) throw new Error(`no persona ${key}`);
  return { ...p, staff: PERSONAS.staff.some((x) => x.key === key) };
}

/** An answer expected to be refused with one code (or one of several). */
function refused(res, codes, what) {
  const list = [].concat(codes);
  expect(!res.ok, `${what}: was accepted (${res.status})`);
  expect(list.includes(res.code) || list.includes(res.status), `${what}: refused with ${res.status} ${res.code}, expected ${list.join(' or ')}`);
  return res.code ?? res.status;
}

async function poll(fn, { tries = 30, every = 2000 } = {}) {
  for (let i = 0; i < tries; i++) {
    const v = await fn();
    if (v) return v;
    await sleep(every);
  }
  return null;
}

/** Yjs, from the repository's dependencies (co-editing sends Yjs updates). */
async function yjs() {
  const req = createRequire(join(REPO, 'package.json'));
  return import(req.resolve('yjs'));
}

// ------------------------------------------------------------------ items
// Each: id (as in the checklist), area, title, and run(ctx) returning evidence
// (no secret), or throwing (fail) or skip(reason).
export const ITEMS = [
  // ---- configuration
  { id: 'CFG-01', area: 'Configuration', title: 'The national environment is active with its languages, currency, region and residency', async run(x) {
    const r = must('residency', await x.as('owner').get('/residency'));
    expect(/Rehearsal Republic/.test(r.national_environment ?? ''), `the customer is in ${r.national_environment}, not the Rehearsal Republic`);
    expect(r.region === 'test-region' && r.placed === true, `data placed in ${r.region}`);
    const o = must('onboarding', await x.as('clientadmin').get('/onboarding'));
    return { national_environment: r.national_environment, region: r.region, deployment: r.deployment, mode: r.deployment_mode, onboarding_keys: Object.keys(o).slice(0, 6).join(',') };
  } },
  { id: 'CFG-02', area: 'Configuration', title: 'The switches on and off as recorded (security centre, sandbox, academy, key protection)', async run(x) {
    const o = must('security overview', await x.as('owner').get('/security/overview'));
    expect(o.risk_based_sign_in === true, 'risk-based sign-in is not on');
    expect(o.passkeys_offered === false, 'passkeys are offered (they need an identity broker that registers them, which the test site does not have)');
    const academy = must('academy', await x.as('analyst').get('/academy/courses'));
    expect(academy.enabled === true, 'the academy is not on');
    const keys = must('key protection', await x.as('owner').get('/key-protection'));
    expect(keys.switched_on === true, 'customer-managed keys are not switched on for the country');
    return { risk_based_sign_in: true, passkeys_offered: false, identity_broker: o.identity_provider ?? 'none', country_from_edge: o.country_from_edge, academy: true, key_protection_switch: true, key_service: keys.key_service ?? 'none configured' };
  } },
  { id: 'CFG-03', area: 'Configuration', title: 'The contract, licence and module entitlements of the customer', async run(x) {
    const ents = must('entitlements', await x.as('owner').get('/commercial/entitlements'));
    const codes = new Set((Array.isArray(ents) ? ents : ents.entitlements ?? []).map((e) => e.module_code ?? e.code));
    for (const m of ['comms_ops', 'psi', 'evidence', 'incident', 'governance']) expect(codes.has(m), `module ${m} is not entitled`);
    const contracts = must('contracts', await x.as('billing').get('/commercial/contracts'));
    const k = contracts.find((c) => c.id === FIXTURE.contract);
    expect(k && k.currency === FIXTURE.currency && k.status === 'active', 'the rehearsal contract is not active in XTS');
    return { modules: [...codes].sort().join(','), contract_currency: k.currency };
  } },
  { id: 'CFG-04', area: 'Configuration', title: 'The XT invoicing configuration is approved by a second commercial administrator', async run(x) {
    const list = must('invoice configurations', await x.as('commercial_a').get('/global/invoice-country-configs'));
    const c = list.find((r) => r.country_code === FIXTURE.country);
    expect(c, 'no invoicing configuration for XT');
    expect(c.status === 'approved', `the XT configuration is ${c.status}`);
    expect((c.currencies ?? []).join() === FIXTURE.currency, 'the XT configuration does not allow XTS only');
    expect(c.number_prefix === FIXTURE.invoicePrefix, 'unexpected number prefix');
    return { status: c.status, prefix: c.number_prefix, currencies: c.currencies.join(',') };
  } },

  // ---- sign-in and identity
  { id: 'SIG-01', area: 'Sign-in and identity', title: 'Every persona signs in with password and one-time code; the token proves both', async run(x) {
    const seen = [];
    for (const p of [...PERSONAS.customers, ...PERSONAS.staff]) {
      const a = x.as(p.key);
      await a.token();
      const amr = a.claims().amr ?? [];
      expect(amr.includes('otp') || amr.includes('mfa') || amr.includes('hwk'), `${p.username}: the token does not prove a second factor (amr ${amr.join(',')})`);
      if (!PERSONAS.staff.some((s) => s.key === p.key)) must(`${p.username} identity`, await a.get('/identity/me'));
      seen.push(p.role);
    }
    return { personas_signed_in: seen.length };
  } },
  { id: 'SIG-02', area: 'Sign-in and identity', title: 'Roles are enforced: a customer cannot reach the staff console\'s API, an analyst cannot bill', async run(x) {
    const a = refused(await x.as('analyst').get('/global/invoices'), [401, 403], 'analyst on /global/invoices');
    const b = refused(await x.as('analyst').get('/billing/invoices'), [403, 'auth.forbidden', 'identity.forbidden'], 'analyst on /billing/invoices');
    return { staff_route: a, billing_route: b };
  } },
  { id: 'SIG-03', area: 'Sign-in and identity', title: 'Passkey option: off in XT (the test site has no identity broker that registers passkeys), and said so', async run(x) {
    const o = must('overview', await x.as('analyst').get('/security/overview'));
    expect(o.passkeys_offered === false, 'passkeys are offered');
    const r = await x.as('analyst').get('/security/passkeys');
    const n = Array.isArray(r.data) ? r.data.length : (r.data?.passkeys ?? []).length;
    return { passkeys_offered: false, identity_broker: o.identity_provider ?? 'none', passkeys_list: r.ok ? `${n} registered` : r.code };
  } },
  { id: 'SIG-04', area: 'Sign-in and identity', title: 'Risk step-up: a sign-in from a new device is recorded with its risk and satisfied by a fresh second factor', async run(x) {
    const before = await signInIds(x);
    const a = x.fresh('analyst', 'sig04');
    await a.reSignIn();
    must('a request from the new device', await a.get('/identity/me'));
    const list = must('sign-ins', await a.get('/security/sign-ins'));
    const risky = list.find((e) => e.user_id === persona('analyst').subject && !before.has(e.id));
    expect(risky, 'the new sign-in was not recorded');
    expect((risky.risk ?? []).includes('new_device'), `the new sign-in's risk is [${risky.risk}], new_device expected`);
    expect(risky.step_up_satisfied_at, 'the new-device sign-in was not satisfied by the fresh second factor');
    x.state.sig04 = risky.id;
    return { risk: risky.risk.join(','), step_up_required: risky.step_up_required, satisfied: true };
  } },
  { id: 'SIG-05', area: 'Sign-in and identity', title: 'Session revocation: a revoked sign-in is refused at once; a new sign-in works', async run(x) {
    const before = await signInIds(x);
    const a = x.fresh('analyst', 'sig05');
    await a.reSignIn();
    must('before revocation', await a.get('/identity/me'));
    const list = must('sign-ins', await a.get('/security/sign-ins'));
    const ev = list.find((e) => e.user_id === persona('analyst').subject && !before.has(e.id) && !e.revoked_at);
    expect(ev, 'the new sign-in to revoke was not recorded');
    must('revoke', await a.post(`/security/sign-ins/${ev.id}/revoke`, { reason: `Rehearsal ${x.tag}: revocation check` }));
    const after = await a.get('/identity/me');
    refused(after, ['auth.session_revoked', 401], 'the revoked session');
    must('the person\'s other session is not affected', await x.as('analyst').get('/identity/me'));
    await a.reSignIn();
    must('after a new sign-in', await a.get('/identity/me'));
    return { refused_with: after.code, revocable_at_identity_provider: ev.revocable_at_identity_provider ?? false };
  } },

  // ---- the customer's first day
  { id: 'DAY-01', area: 'Customer\'s first day', title: 'The onboarding wizard lists its steps and their state', async run(x) {
    const o = must('onboarding', await x.as('clientadmin').get('/onboarding'));
    const steps = o.steps ?? o;
    expect(Array.isArray(steps) && steps.length > 0, 'no onboarding steps');
    return { steps: steps.length, done: steps.filter((s) => s.done || s.status === 'done' || s.completed).length };
  } },
  { id: 'DAY-02', area: 'Customer\'s first day', title: 'An invitation is sent, listed and revoked', async run(x) {
    const a = x.as('clientadmin');
    const email = `invitee-${x.tag.toLowerCase()}@rehearsal.test`;
    const inv = must('invite', await a.post('/memberships', { email, role_code: 'analyst', workspace_id: FIXTURE.workspace }));
    const id = inv.invitation_id ?? inv.id;
    const list = must('invitations', await a.get('/invitations'));
    expect(list.some((i) => i.id === id), 'the invitation is not listed');
    must('revoke invitation', await a.post(`/invitations/${id}/revoke`, { reason: `Rehearsal ${x.tag}: clean-up` }));
    return { invited: email, revoked: true };
  } },
  { id: 'DAY-03', area: 'Customer\'s first day', title: 'The first alert rule (a saved search with a severity)', async run(x) {
    const s = must('saved search', await x.as('analyst').post('/saved-searches', { name: `Rehearsal ${x.tag}: harbour`, query: 'harbour', alert_severity: 'medium' }));
    x.state.savedSearch = s.id;
    return { saved_search: s.name ?? 'created', severity: 'medium', note: 'it alerts on observations collected after it; collectors are off on the test site (see INT-04)' };
  } },

  // ---- intelligence
  { id: 'INT-01', area: 'Intelligence', title: 'The customer\'s source is linked to the public source registry', async run(x) {
    const list = must('sources', await x.as('analyst').get('/intelligence/sources'));
    const s = list.find((r) => r.id === FIXTURE.source);
    expect(s, 'the rehearsal source is missing');
    return { source: s.name, public_source: s.public_source_id ? 'linked' : 'not linked' };
  } },
  { id: 'INT-02', area: 'Intelligence', title: 'Observations in English, French and Arabic are listed', async run(x) {
    const list = must('observations', await x.as('analyst').get(`/intelligence/observations?collection_task_id=${FIXTURE.collectionTask}`));
    const langs = new Set(list.map((o) => o.language));
    for (const l of FIXTURE.languages) expect(langs.has(l), `no observation in ${l}`);
    return { observations: list.length, languages: [...langs].sort().join(',') };
  } },
  { id: 'INT-03', area: 'Intelligence', title: 'Search finds the observations (including Arabic text)', async run(x) {
    const a = x.as('analyst');
    const en = must('search en', await a.get('/search?q=reservoir'));
    const hits = (r) => (Array.isArray(r) ? r : r.results ?? r.hits ?? []).length;
    expect(hits(en) > 0, 'no result for "reservoir"');
    const ar = must('search ar', await a.get(`/search?q=${encodeURIComponent('خزان')}&lang=ar`));
    expect(hits(ar) > 0, 'no result for the Arabic query');
    return { results_en: hits(en), results_ar: hits(ar) };
  } },
  { id: 'INT-04', area: 'Intelligence', title: 'Alerts were raised for the seeded observations, each with its "why"', async run(x) {
    const a = x.as('analyst');
    const alerts = await poll(async () => {
      const l = must('alerts', await a.get('/intelligence/alerts'));
      return l.length > 0 ? l : null;
    }, { tries: 10, every: 3000 });
    if (!alerts) throw new Error('no alert: the enrichment worker has not matched the seeded observations to the saved search');
    const al = alerts[0];
    const why = must('explanation', await a.get(`/intelligence/alerts/${al.id}/explanation`));
    expect(why && Object.keys(why).length > 0, 'the alert has no explanation');
    x.state.alert = al.id;
    return { alerts: alerts.length, severity: al.severity, explanation_keys: Object.keys(why).slice(0, 8).join(',') };
  } },
  { id: 'INT-05', area: 'Intelligence', title: 'An alert is triaged (acknowledged with a note)', async run(x) {
    if (!x.state.alert) skip('no alert (INT-04)');
    const r = must('triage', await x.as('analyst').patch(`/intelligence/alerts/${x.state.alert}`, { status: 'acknowledged', note: `Rehearsal ${x.tag}: triage` }));
    return { status: r.status };
  } },
  { id: 'INT-06', area: 'Intelligence', title: 'An incident is declared, an action logged, and the timeline shows both', async run(x) {
    const a = x.as('coordinator');
    const inc = must('declare', await a.post('/intelligence/incidents', { workspace_id: FIXTURE.workspace, incident_number: `XT-${x.tag}`, title: `Rehearsal ${x.tag}: reservoir rumours`,
      severity: 'SEV3', category: 'disinformation', commander_id: persona('coordinator').subject }));
    must('action', await a.post(`/intelligence/incidents/${inc.id}/actions`, { action_type: 'communication', description: `Rehearsal ${x.tag}: holding statement drafted` }));
    const tl = must('timeline', await a.get(`/intelligence/incidents/${inc.id}/actions`));
    expect(tl.length >= 2, `the timeline has ${tl.length} entries (declaration and action expected)`);
    return { incident: inc.incident_number, timeline_entries: tl.length };
  } },
  { id: 'INT-07', area: 'Intelligence', title: 'A case is opened, the custodian given access, and evidence registered with its hash', async run(x) {
    const inv = x.as('investigator');
    const c = must('case', await inv.post('/intelligence/cases', { workspace_id: FIXTURE.workspace, case_number: `XT-C-${x.tag}`, case_type: 'disinformation', title: `Rehearsal ${x.tag}: reservoir rumours` }));
    must('grant', await inv.post(`/intelligence/cases/${c.id}/access-grants`, { user_id: persona('custodian').subject, access_level: 'contribute', reason: `Rehearsal ${x.tag}: custodian` }));
    const ev = await registerEvidence(x, c.id, 'INT');
    x.state.case = c.id;
    x.state.evidence = ev.id;
    x.state.evidenceSha = ev.sha256;
    return { case: c.case_number, evidence: ev.evidence_number, sha256: ev.sha256 };
  } },
  { id: 'INT-08', area: 'Intelligence', title: 'Custody: an access with the observed hash is recorded; the chain lists it in order', async run(x) {
    if (!x.state.evidence) skip('no evidence (INT-07)');
    const cu = x.as('custodian');
    must('custody event', await cu.post(`/intelligence/evidence/${x.state.evidence}/custody-events`, { action: 'analysed', observed_sha256: x.state.evidenceSha, reason: `Rehearsal ${x.tag}: hash checked` }));
    const ch = must('custody chain', await cu.get(`/intelligence/evidence/${x.state.evidence}/custody-events`));
    expect(ch.length >= 2 && ch[0].action === 'registered', `the chain starts with ${ch[0]?.action}, not the registration`);
    expect(ch.every((e, i) => i === 0 || e.prev_hash === ch[i - 1].row_hash), 'the custody chain\'s hashes do not link');
    const bad = await cu.post(`/intelligence/evidence/${x.state.evidence}/custody-events`, { action: 'analysed', observed_sha256: '0'.repeat(64), reason: `Rehearsal ${x.tag}: wrong hash` });
    return { custody_events: ch.length, chain_linked: true, wrong_hash: bad.ok ? 'recorded (as a mismatch)' : bad.code };
  } },
  { id: 'INT-09', area: 'Intelligence', title: 'A court export: the package is produced and its evidence hash matches', async run(x) {
    if (!x.state.case) skip('no case (INT-07)');
    const cu = x.as('custodian');
    const e = must('export', await cu.post(`/intelligence/cases/${x.state.case}/exports`, { purpose: `Rehearsal ${x.tag}: court bundle` }));
    const pkg = await cu.get(`/intelligence/case-exports/${e.id}/package`, { binary: true });
    expect(pkg.ok && pkg.bytes && pkg.bytes.length > 100, `the package was not produced (${pkg.status} ${pkg.code ?? ''})`);
    return { export: e.id, package_bytes: pkg.bytes.length, package_sha256: sha256(pkg.bytes), type: pkg.type };
  } },

  // ---- content
  { id: 'CON-01', area: 'Content', title: 'A draft is written (French)', async run(x) {
    const a = x.as('editor');
    const c = must('content', await a.post('/content', { workspace_id: FIXTURE.workspace, content_type: 'public_statement', responsible_organisation_id: FIXTURE.organisation,
      language: 'fr', title: `Répétition ${x.tag} : réservoir`, body: 'Le réservoir de Port Meridian reste sûr. Texte de répétition, pays fictif.' }));
    x.state.content = c.id;
    return { content: c.id, status: c.status };
  } },
  { id: 'CON-02', area: 'Content', title: 'Co-editing: two people change the draft; both changes are in it; presence lists both', async run(x) {
    if (!x.state.content) skip('no draft (CON-01)');
    const Y = await yjs();
    const edit = async (who, text) => {
      const a = x.as(who);
      const d = must('draft', await a.get(`/content/${x.state.content}/draft`));
      const doc = new Y.Doc();
      Y.applyUpdate(doc, Buffer.from(d.state, 'base64'));
      const before = Y.encodeStateVector(doc);
      const blocks = doc.getArray('blocks');
      expect(blocks.length > 0, 'the draft has no block');
      const t = blocks.get(blocks.length - 1).get('text');
      t.insert(t.length, text);
      const update = Buffer.from(Y.encodeStateAsUpdate(doc, before)).toString('base64');
      const client = `rh${who}${x.tag}`.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 60);
      must('presence', await a.put(`/content/${x.state.content}/draft/presence`, { client_id: client }));
      must('update', await a.post(`/content/${x.state.content}/draft/updates`, { client_id: client, update }));
    };
    await edit('editor', ` [${x.tag} rédactrice]`);
    await edit('approver', ` [${x.tag} relecture]`);
    const d = must('draft', await x.as('editor').get(`/content/${x.state.content}/draft`));
    const text = JSON.stringify(d.document);
    expect(text.includes(`${x.tag} rédactrice`) && text.includes(`${x.tag} relecture`), 'both changes are not in the draft');
    const v = must('save', await x.as('editor').post(`/content/${x.state.content}/draft/versions`, { language: 'fr', title: `Répétition ${x.tag} : réservoir` }));
    x.state.version = v.id ?? v.version?.id;
    return { present: (d.presence ?? []).length, saved_version: v.version_number ?? v.version?.version_number ?? 'saved' };
  } },
  { id: 'CON-03', area: 'Content', title: 'Approval: the author cannot approve their own text; the editorial manager approves the exact version', async run(x) {
    if (!x.state.content) skip('no draft (CON-01)');
    const ed = x.as('editor');
    const versions = must('versions', await ed.get(`/content/${x.state.content}/versions`));
    const v = versions.sort((p, q) => q.version_number - p.version_number)[0];
    must('review request', await ed.post(`/content/${x.state.content}/review-requests`, { version_id: v.id, note: `Rehearsal ${x.tag}` }));
    const self = await ed.post(`/content/${x.state.content}/approvals`, { version_id: v.id, version_sha256: v.content_sha256, decision: 'approved' });
    expect(!self.ok, 'the author approved their own text');
    const stale = await x.as('approver').post(`/content/${x.state.content}/approvals`, { version_id: v.id, version_sha256: '0'.repeat(64), decision: 'approved' });
    expect(!stale.ok, 'an approval of another text (wrong hash) was accepted');
    must('approval', await x.as('approver').post(`/content/${x.state.content}/approvals`, { version_id: v.id, version_sha256: v.content_sha256, decision: 'approved', reviewer_comment: `Rehearsal ${x.tag}` }));
    const c = must('content', await ed.get(`/content/${x.state.content}`));
    expect(c.status === 'approved', `the content is ${c.status} after approval`);
    return { author_approval: self.code, wrong_hash_approval: stale.code, version: v.version_number, status: c.status };
  } },
  { id: 'CON-04', area: 'Content', title: 'Publish to the simulator (training sandbox): simulated, never published', async run(x) {
    const owner = x.as('owner');
    let sb = must('sandbox', await owner.get('/sandbox'));
    if (!sb.sandbox) {
      must('create sandbox', await owner.post('/sandbox', { organisation_id: FIXTURE.organisation, language: 'fr', time_zone: FIXTURE.timeZone }));
      sb = must('sandbox', await owner.get('/sandbox'));
    }
    const ws = sb.sandbox.workspace_id;
    const list = must('sandbox content', await owner.get('/content', { workspaceId: ws })).filter((c) => c.workspace_id === ws);
    expect(list.length > 0, 'the sandbox has no example content');
    const s = must('simulate', await owner.post('/sandbox/simulations', { asset_id: list[0].id }, { workspaceId: ws }));
    expect(s.simulated === true && s.published === false, 'the simulation published for real');
    const real = await x.as('owner').post('/sandbox/simulations', { asset_id: x.state.content ?? list[0].id }, { workspaceId: FIXTURE.workspace });
    return { simulator: s.simulator, simulated: true, published: false, outside_sandbox: real.ok ? 'accepted (unexpected)' : real.code };
  } },
  { id: 'CON-05', area: 'Content', title: 'A correction reopens the approved text with a public notice', async run(x) {
    if (!x.state.content) skip('no content (CON-01)');
    const r = must('correction', await x.as('editor').post(`/content/${x.state.content}/corrections`, { reason: `Rehearsal ${x.tag}: figure corrected`, public_notice: 'Un chiffre a été corrigé (répétition).' }));
    return { from_status: r.from_status };
  } },

  // ---- AI on the synthetic model
  { id: 'AI-01', area: 'AI', title: 'An AI task runs on the configured model and is reviewed', async run(x) {
    const a = x.as('analyst');
    const t = await a.post('/ai/tasks', { workspace_id: FIXTURE.workspace, task_type: 'observation_summary', input: { brief: `Rehearsal ${x.tag}: summarise the reservoir observations`, language: 'en', collection_task_id: FIXTURE.collectionTask } });
    if (!t.ok && /^ai\./.test(t.code ?? '') && /(disabled|not_configured|unavailable|provider)/.test(t.code)) skip(`AI is not configured on this site (${t.code}); start it with THYRON_TEST_AI_PROVIDER=synthetic`);
    const task = must('task', t);
    const done = await poll(async () => {
      const r = must('task', await a.get(`/ai/tasks/${task.id}`));
      return ['completed', 'failed', 'needs_review', 'review_required', 'succeeded', 'cancelled'].includes(r.status) ? r : null;
    }, { tries: 40, every: 1500 });
    expect(done, 'the task did not finish');
    expect(done.status !== 'failed' && done.status !== 'cancelled', `the task ${done.status}: ${done.error_code ?? ''}`);
    x.state.aiTask = done;
    let review = 'not required';
    if (done.requires_review) {
      const r = must('review', await x.as('analyst').post(`/ai/tasks/${task.id}/review`, { decision: 'approved', note: `Rehearsal ${x.tag}: reviewed by a person` }));
      review = r.status ?? 'reviewed';
    }
    return { task_type: 'observation_summary', status: done.status, model: `${done.model_provider}/${done.model_name}`, model_region: done.model_region, usage: `${done.usage?.input_tokens ?? 0} in, ${done.usage?.output_tokens ?? 0} out`, review };
  } },
  { id: 'AI-02', area: 'AI', title: 'The AI output cites the observations it used', async run(x) {
    if (!x.state.aiTask) skip('no AI task (AI-01)');
    const t = x.state.aiTask;
    const cites = t.citations ?? t.output?.citations ?? [];
    const referenced = new Set((t.output?.themes ?? []).flatMap((h) => h.observation_numbers ?? []));
    if (cites.length === 0 && t.model_name === 'synthetic') {
      skip(`the synthetic model cites nothing (it does not read material for meaning); its themes reference ${referenced.size} of the observations given. Citations need a real model: check by hand`);
    }
    expect(cites.length > 0, 'the output has no citation');
    return { citations: cites.length, themes_reference: referenced.size };
  } },
  { id: 'AI-03', area: 'AI', title: 'An AI budget is set, and its use is shown', async run(x) {
    const a = x.as('clientadmin');
    must('budget', await a.put(`/ai/workspaces/${FIXTURE.workspace}/budgets`, { metric: 'tokens', monthly_limit: 500000, soft_threshold_percent: 80, enforcement: 'soft', reason: `Rehearsal ${x.tag}: monthly token budget` }));
    const b = must('budgets', await a.get(`/ai/workspaces/${FIXTURE.workspace}/budgets`));
    const list = Array.isArray(b) ? b : b.budgets ?? [];
    expect(list.some((r) => r.metric === 'tokens'), 'the token budget is not listed');
    return { budgets: list.length };
  } },

  // ---- trust
  { id: 'TRU-01', area: 'Trust', title: 'The security centre: sign-ins and devices of the organisation, for its owner', async run(x) {
    const a = x.as('owner');
    const s = must('sign-ins', await a.get('/security/sign-ins'));
    const d = must('devices', await a.get('/security/devices'));
    expect(s.length > 0 && d.length > 0, 'nothing listed');
    return { sign_ins: s.length, devices: d.length };
  } },
  { id: 'TRU-02', area: 'Trust', title: 'Compliance reports in CSV and as a printable Arabic page', async run(x) {
    const a = x.as('compliance');
    const csv = await a.get('/compliance/reports/retention?format=csv', { binary: true });
    expect(csv.ok, `CSV refused (${csv.status} ${csv.code ?? ''})`);
    const html = await a.get('/compliance/reports/legal_holds?format=html&language=ar', { binary: true });
    expect(html.ok, `HTML refused (${html.status} ${html.code ?? ''})`);
    const page = html.bytes.toString('utf8');
    expect(/dir="rtl"/.test(page), 'the Arabic page is not right-to-left');
    return { csv_bytes: csv.bytes.length, html_rtl: true };
  } },
  { id: 'TRU-03', area: 'Trust', title: 'The audit chain is exported and verified offline with tools/audit-chain-verifier', async run(x) {
    const a = x.as('compliance');
    const ver = must('verification', await a.post('/compliance/audit-chain/verification', {}));
    const exp = await a.get('/compliance/audit-chain/export?from_seq=1', { binary: true });
    expect(exp.ok, `export refused (${exp.status} ${exp.code ?? ''})`);
    const dir = mkdtempSync(join(tmpdir(), 'thyron-rehearsal-'));
    try {
      const f = join(dir, 'export.json');
      writeFileSync(f, exp.bytes, { mode: 0o600 });
      const r = spawnSync('python3', ['-I', join(REPO, 'tools/audit-chain-verifier/verify_audit_chain.py'), f], { encoding: 'utf8' });
      expect(r.status === 0, `the verifier found a problem (exit ${r.status}): ${(r.stdout + r.stderr).split('\n').slice(0, 3).join(' ')}`);
      const head = (r.stdout.match(/last hash[^0-9a-f]*([0-9a-f]{64})/i) ?? [])[1];
      return { server_verification: ver.intact ?? ver.ok ?? ver.status ?? 'answered', offline_verifier: 'intact', last_hash: head ?? 'printed' };
    } finally { rmSync(dir, { recursive: true, force: true }); }
  } },
  { id: 'TRU-04', area: 'Trust', title: 'Ethics review gate: approved reviews of the sensitive switches; a new request needs two other reviewers', async run(x) {
    const owner = x.as('owner');
    const all = must('ethics reviews', await owner.get('/compliance/ethics-reviews'));
    expect(all.settings?.configured && all.settings.min_reviewers === 2, 'the ethics review settings of XT are not in force');
    const list = all.reviews ?? [];
    for (const u of ['guest_access', 'coordinated_activity']) expect(list.some((r) => r.use_case === u && r.status === 'approved'), `no approved review for ${u}`);
    const req = must('request', await owner.post('/compliance/ethics-reviews', { use_case: 'individual_watchlists', purpose: `Rehearsal ${x.tag}: checks the review gate, never used`,
      safeguards: 'Rehearsal only: withdrawn at the end of the item, no watchlist is created.', reviewers: [persona('compliance').subject, persona('auditor').subject] }));
    const self = await owner.post(`/compliance/ethics-reviews/${req.id}/decision`, { decision: 'approve', comment: 'self approval must be refused' });
    expect(!self.ok, 'the requester approved their own review');
    must('withdraw', await owner.post(`/compliance/ethics-reviews/${req.id}/withdraw`, { reason: `Rehearsal ${x.tag}: gate checked` }));
    return { approved_reviews: list.filter((r) => r.status === 'approved').length, self_decision: self.code, withdrawn: true };
  } },
  { id: 'TRU-05', area: 'Trust', title: 'Policies in English, French and Arabic, and the transparency reports page', async run(x) {
    const p = must('policies', await x.as('auditor').get('/policies'));
    const list = Array.isArray(p) ? p : p.documents ?? [];
    for (const l of FIXTURE.languages) expect(list.some((d) => d.language === l), `no policy in ${l}`);
    const t = must('transparency', await x.as('auditor').get('/transparency/reports'));
    return { policies: list.length, transparency_reports: (Array.isArray(t) ? t : t.reports ?? []).length };
  } },

  // ---- keys
  { id: 'KEY-01', area: 'Keys', title: 'Customer-managed key enabled by two people (the requester cannot approve)', async run(x) {
    const owner = x.as('owner');
    const k = must('key protection', await owner.get('/key-protection'));
    if (!k.key_service_configured) skip('no key service on this site: start it with THYRON_TEST_KEY_SERVICE=simulator (never production)');
    if (k.status !== 'off') return { status: k.status, note: 'already on from an earlier run: rotation, revocation and restore follow' };
    const op = await keyOp(x, { operation: 'enable', key_name: FIXTURE.keyName }, null);
    return { status: op.status, self_approval: op.self };
  } },
  { id: 'KEY-02', area: 'Keys', title: 'Rotation by two people; protected evidence stays readable', async run(x) {
    const k = await keysOn(x);
    x.state.keyCase = await keyedEvidence(x);
    const op = await keyOp(x, { operation: 'rotate' }, null);
    await readPackage(x, true);
    return { status: op.status, kek_version_before: k.key?.kek_version };
  } },
  { id: 'KEY-03', area: 'Keys', title: 'Revocation (typed key name) makes protected evidence unreadable, while records stay readable', async run(x) {
    await keysOn(x);
    if (!x.state.keyCase) x.state.keyCase = await keyedEvidence(x);
    const op = await keyOp(x, { operation: 'revoke' }, FIXTURE.keyName);
    const pkg = await readPackage(x, false);
    const meta = must('case still listed', await x.as('custodian').get(`/intelligence/cases/${x.state.keyCase.case}/evidence`));
    return { status: op.status, mismatch_refused: op.mismatch, package: pkg, evidence_records_readable: meta.length };
  } },
  { id: 'KEY-04', area: 'Keys', title: 'Restore on the simulator (customer\'s backup): protected evidence readable again', async run(x) {
    const k = must('key protection', await x.as('owner').get('/key-protection'));
    if (k.status !== 'revoked') skip(`the key is ${k.status}, not revoked (KEY-03)`);
    const op = await keyOp(x, { operation: 'restore' }, FIXTURE.keyName);
    await readPackage(x, true);
    return { status: op.status };
  } },

  // ---- commercial
  { id: 'COM-01', area: 'Commercial', title: 'Pilot success criteria are recorded and measured', async run(x) {
    const a = x.as('commercial_a');
    const pilots = must('pilots', await a.get('/global/pilots'));
    let p = pilots.find((r) => r.contract_id === FIXTURE.pilotContract && !['closed', 'cancelled', 'converted', 'ended'].includes(r.status));
    if (!p) {
      const today = new Date().toISOString().slice(0, 10);
      const end = new Date(Date.now() + 90 * 864e5).toISOString().slice(0, 10);
      p = must('pilot', await a.post('/global/pilots', { contract_id: FIXTURE.pilotContract, use_cases: ['Rehearsal: monitoring and statements'], data_access_limits: 'Rehearsal data only (fictional country).',
        modules: ['comms_ops', 'psi'], period_start: today, period_end: end, independent_evaluation: false, procurement_route: 'Rehearsal (fictional)', no_commitment_statement: 'A rehearsal: no commitment of any kind.' }));
    }
    const c = must('criterion', await a.post(`/global/pilots/${p.id}/criteria`, { criterion: `Rehearsal ${x.tag}: statements approved within a day`, measure: 'Share of statements approved within 24 hours', target: '90%' }));
    const m = must('measure', await a.patch(`/global/pilot-criteria/${c.id}`, { measured_result: `Rehearsal ${x.tag}: 1 of 1 within a day`, met: true }));
    const report = await x.as('billing').get(`/commercial/pilots/${p.id}/report`);
    return { pilot: p.id, criterion_met: m.met, customer_report: report.ok ? 'available' : report.code };
  } },
  { id: 'COM-02', area: 'Commercial', title: 'The business review (and its PDF) for the customer', async run(x) {
    const a = x.as('billing');
    const q = `from=${daysFrom(-90)}&to=${daysFrom(0)}`;
    const r = must('business review', await a.get(`/commercial/business-review?${q}`));
    const pdf = await a.get(`/commercial/business-review/pdf?${q}&language=fr`, { binary: true });
    expect(pdf.ok && pdf.bytes.subarray(0, 4).toString() === '%PDF', `no PDF (${pdf.status} ${pdf.code ?? ''})`);
    return { sections: Object.keys(r).slice(0, 10).join(','), pdf_bytes: pdf.bytes.length };
  } },
  { id: 'COM-03', area: 'Commercial', title: 'An invoice in XTS under the approved configuration: number, levy and wording from it', async run(x) {
    const a = x.as('commercial_a');
    const due = new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10);
    const inv = must('invoice', await a.post('/global/invoices', { contract_id: FIXTURE.contract, invoice_type: 'licence', amount_minor: 1000000, currency: FIXTURE.currency, due_at: due, description: `Rehearsal ${x.tag}` }));
    expect(String(inv.invoice_number ?? inv.number).startsWith(FIXTURE.invoicePrefix), `invoice number ${inv.invoice_number ?? inv.number} lacks the prefix`);
    expect(Number(inv.tax_minor) === 75000, `tax ${inv.tax_minor}, expected 75000 (7.5%)`);
    x.state.invoice = inv.id;
    return { number: inv.invoice_number ?? inv.number, currency: inv.currency, tax_minor: inv.tax_minor };
  } },
  { id: 'COM-04', area: 'Commercial', title: 'The customer\'s billing view lists the invoice; its PDF is produced', async run(x) {
    if (!x.state.invoice) skip('no invoice (COM-03)');
    const a = x.as('billing');
    const list = must('billing invoices', await a.get('/billing/invoices'));
    expect(list.some((i) => i.id === x.state.invoice), 'the invoice is not in the billing view');
    const pdf = await a.get(`/billing/invoices/${x.state.invoice}/pdf`, { binary: true });
    expect(pdf.ok && pdf.bytes.subarray(0, 4).toString() === '%PDF', `no PDF (${pdf.status} ${pdf.code ?? ''})`);
    must('statement', await a.get(`/billing/statement?from=${daysFrom(-365)}&to=${daysFrom(0)}`));
    return { listed: true, pdf_bytes: pdf.bytes.length };
  } },
  { id: 'COM-05', area: 'Commercial', title: 'Refusal: no XT invoice in a currency the configuration does not allow', async run(x) {
    const usd = await x.as('commercial_a').post('/global/invoices', { contract_id: FIXTURE.contract, invoice_type: 'licence', amount_minor: 1000, currency: 'USD', due_at: daysFrom(30) });
    return { refused_with: refused(usd, ['billing.currency_not_configured', 'billing.currency_mismatch', 'commercial.currency_mismatch'], 'an XT invoice in USD') };
  } },
  { id: 'COM-06', area: 'Commercial', title: 'Refusal: no invoice for a customer whose country has no approved invoicing configuration', async run(x) {
    if (!x.cfg.unconfiguredContract) skip('needs a contract of a customer in a country without an approved configuration (--unconfigured-contract); the test site has none, and database/tests/56_sandbox_academy_invoicing.sql checks the refusal');
    const r = await x.as('commercial_a').post('/global/invoices', { contract_id: x.cfg.unconfiguredContract, invoice_type: 'licence', amount_minor: 1000, currency: 'USD', due_at: daysFrom(30) });
    return { refused_with: refused(r, ['billing.country_config_required'], 'an invoice without a country configuration') };
  } },

  // ---- support and status
  { id: 'SUP-01', area: 'Support and status', title: 'A support ticket is opened by the customer and answered by staff (first response recorded)', async run(x) {
    const t = must('ticket', await x.as('clientadmin').post('/support/tickets', { subject: `Rehearsal ${x.tag}: export question`, description: 'Rehearsal ticket: how do we export a case for court?', priority: 'sev3', category: 'question' }));
    x.state.ticket = t;
    must('staff reply', await x.as('super_a').post(`/global/support/tickets/${t.id}/messages`, { body: `Rehearsal ${x.tag}: answered by staff.` }));
    const after = must('ticket', await x.as('clientadmin').get(`/support/tickets/${t.id}`));
    expect(after.first_response_at, 'the staff reply did not record the first response');
    return { ticket: t.reference, first_response: 'recorded' };
  } },
  { id: 'SUP-02', area: 'Support and status', title: 'The ticket\'s service-level timer runs from the edition\'s approved service levels', async run(x) {
    const t = x.state.ticket;
    if (!t) skip('no ticket (SUP-01)');
    if (t.service_level_status === 'placeholder') skip('the service levels of every edition are still placeholders: the timer starts once the owner approves them (owner decision 11, ADR-0047)');
    expect(t.response_due_at, 'the ticket has no response due time');
    return { service_level_status: t.service_level_status, response_due_at: t.response_due_at };
  } },
  { id: 'SUP-03', area: 'Support and status', title: 'A status incident is published and resolved', async run(x) {
    const a = x.as('super_a');
    const comps = must('components', await a.get('/global/status/components'));
    const code = (comps[0] ?? {}).code;
    expect(code, 'no status component');
    const msg = (s) => ({ en: s, fr: s, ar: s });
    const inc = must('incident', await a.post('/global/status/incidents', { impact: 'minor', status: 'investigating', components: [code], title: msg(`Rehearsal ${x.tag}`), message: msg('Rehearsal: no real impact.'), publish: false }));
    const pub = await x.as('super_b').post(`/global/status/incidents/${inc.id}/publication`, {});
    const published = pub.ok ? true : (must('publication', await a.post(`/global/status/incidents/${inc.id}/publication`, {})), true);
    must('resolve', await a.post(`/global/status/incidents/${inc.id}/updates`, { status: 'resolved', message: msg('Rehearsal: resolved.') }));
    const feed = await fetch(`${x.cfg.api}/api/v1/status/feed`).then(async (r) => (r.ok ? ((await r.text()).includes(x.tag) ? 'lists the incident' : 'served, without the incident') : `off (${r.status}): THYRON_TEST_STATUS_PAGE_URL not set`)).catch(() => 'unreachable');
    return { component: code, published, resolved: true, public_feed: feed };
  } },

  // ---- training
  { id: 'TRN-01', area: 'Training', title: 'The training sandbox is reset with fresh example data', async run(x) {
    const owner = x.as('owner');
    let sb = must('sandbox', await owner.get('/sandbox'));
    if (!sb.sandbox) { must('create', await owner.post('/sandbox', { organisation_id: FIXTURE.organisation, language: 'ar', time_zone: FIXTURE.timeZone })); sb = must('sandbox', await owner.get('/sandbox')); }
    const before = sb.sandbox.generation;
    const r = must('reset', await owner.post('/sandbox/reset', { reason: `Rehearsal ${x.tag}: fresh start`, language: 'ar' }));
    expect(r.sandbox.generation > before, 'the generation did not advance');
    return { generation: r.sandbox.generation, language: r.sandbox.language, time_zone: r.sandbox.time_zone };
  } },
  { id: 'TRN-02', area: 'Training', title: 'An academy course is completed, its quiz passed, and the certificate verified by its code', async run(x) {
    const a = x.as('analyst');
    const c = must('course', await a.get(`/academy/courses/${FIXTURE.course}`));
    const lessons = (c.lessons ?? c.course?.lessons ?? []).map((l) => l.id);
    must('progress', await a.put(`/academy/courses/${FIXTURE.course}/progress`, { completed_lessons: lessons }));
    const q = must('quiz', await a.post(`/academy/courses/${FIXTURE.course}/quiz`, { answers: FIXTURE.courseKey }));
    expect(q.passed === true, `the quiz was not passed (${q.score_pct}%)`);
    const certs = must('certificates', await a.get('/academy/certificates'));
    const cert = certs.find((k) => k.course_version_id === FIXTURE.course || k.version_id === FIXTURE.course) ?? certs[0];
    expect(cert, 'no certificate');
    const v = await fetch(`${x.cfg.api}/api/v1/academy/certificate-verification/${encodeURIComponent(cert.verification_code)}`);
    expect(v.ok, `the certificate did not verify (${v.status})`);
    const body = await v.json();
    expect(body.data?.valid !== false && !body.data?.revoked, 'the certificate is not valid');
    return { lessons: lessons.length, score_pct: q.score_pct, certificate_verified: true };
  } },

  // ---- operations
  { id: 'OPS-01', area: 'Operations', title: 'The synthetic journeys pass against the test site (as the analyst)', async run(x) {
    if (x.cfg.signIn !== 'keycloak') skip('the synthetic journeys sign in on the identity provider\'s form; run with --sign-in keycloak');
    const e = x.creds.entry('thyron', 'xt-analyst');
    if (!e.totp_secret) skip('the analyst has no one-time code secret yet (SIG-01 sets it up)');
    await sleep(31000 - (Date.now() % 30000)); // a fresh one-time code window for the child's sign-in
    const r = spawnSync(process.execPath, [join(REPO, 'tests/e2e/synthetic/journeys.mjs')], {
      encoding: 'utf8', timeout: 10 * 60000,
      env: { PATH: process.env.PATH, HOME: process.env.HOME, HTTPS_PROXY: process.env.HTTPS_PROXY ?? '', NODE_PATH: process.env.NODE_PATH ?? '',
        THYRON_SYNTHETIC_APP_URL: x.cfg.clientUrl, THYRON_SYNTHETIC_SIGN_IN: 'oidc', THYRON_SYNTHETIC_ENVIRONMENT: 'staging',
        THYRON_SYNTHETIC_JOURNEYS: 'sign_in,dashboard,alert,incident,case,publish_approval',
        THYRON_SYNTHETIC_USERNAME: 'xt-analyst', THYRON_SYNTHETIC_PASSWORD: e.password, THYRON_SYNTHETIC_TOTP_SECRET: e.totp_secret },
    });
    e.last_otp_window = Math.floor(Date.now() / 30000);
    x.creds.save();
    const lines = (r.stdout ?? '').split('\n').filter((l) => l.startsWith('{')).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    const journeys = lines.filter((l) => l.journey && l.journey !== 'synthetic');
    const results = journeys.map((l) => `${l.journey}:${l.ok ? 'pass' : 'fail'}`);
    const firstError = journeys.find((l) => !l.ok)?.error ?? (r.stderr ?? '').split('\n')[0];
    expect(r.status === 0, `journeys exit ${r.status}: ${results.join(' ')}${firstError ? ` (${String(firstError).slice(0, 160)})` : ''}`);
    return { journeys: results.join(' ') };
  } },
  { id: 'OPS-02', area: 'Operations', title: 'The XT national load profile is complete; a reduced run is checked and cannot pass G2', async run(x) {
    const profile = join(REPO, 'tests/load/national/profiles/xt-rehearsal.json');
    const p = JSON.parse(readFileSync(profile, 'utf8'));
    expect(p.national_environment === 'XT', 'the profile is not XT\'s');
    const result = process.env.THYRON_REHEARSAL_LOAD_RESULT;
    const report = process.env.THYRON_REHEARSAL_LOAD_REPORT;
    if (!result || !report) skip('profile complete; the reduced load run itself needs database access to seed (tests/load/README.md): give its result with THYRON_REHEARSAL_LOAD_RESULT and THYRON_REHEARSAL_LOAD_REPORT');
    const r = spawnSync('python3', ['-I', join(REPO, 'tests/load/national/gate.py'), '--profile', profile, '--result', result, '--report', report, '--rehearsal'], { encoding: 'utf8' });
    const g2 = /G2[^\n]*/.exec(r.stdout ?? '')?.[0] ?? '';
    expect(r.status === 1 && /G2/.test(r.stdout), `the gate answered ${r.status}; a reduced run must not pass (G2)`);
    return { gate_exit: r.status, g2: g2.slice(0, 120) };
  } },
];

// ------------------------------------------------------------------ helpers used by several items
const daysFrom = (d) => new Date(Date.now() + d * 864e5).toISOString().slice(0, 10);

/** The sign-ins the analyst can see now (to tell which one a new sign-in made). */
async function signInIds(x) {
  return new Set(must('sign-ins', await x.as('analyst').get('/security/sign-ins')).map((e) => e.id));
}

async function registerEvidence(x, caseId, label) {
  const cu = x.as('custodian');
  const bytes = Buffer.from(`Rehearsal ${x.tag} ${label}: a public post about the Port Meridian reservoir (fictional country XT).\n`, 'utf8');
  const up = must('upload', await cu.call('POST', `/intelligence/cases/${caseId}/evidence-uploads`, undefined, { raw: bytes }));
  expect(up.sha256 === sha256(bytes), 'the stored object\'s hash differs');
  return must('register', await cu.post(`/intelligence/cases/${caseId}/evidence`, { evidence_number: `XT-E-${label}-${x.tag}`, description: `Rehearsal ${x.tag}: reservoir post`,
    upload_ref: up.upload_ref, sha256: up.sha256, acquired_at: new Date().toISOString(), acquisition_method: 'Saved from the public page (rehearsal)' }));
}

/** A two-person key operation: the requester's own approval is refused, the compliance officer decides. */
async function keyOp(x, body, confirmation) {
  const owner = x.as('owner');
  const op = must(`${body.operation} request`, await owner.post('/key-protection/operations', { ...body, reason: `Rehearsal ${x.tag}: ${body.operation} the customer key` }));
  const self = await owner.post(`/key-protection/operations/${op.id}/decision`, { decision: 'approve', reason: 'self approval must be refused', ...(confirmation ? { confirmation } : {}) });
  refused(self, ['keys.same_person'], 'the requester approving');
  let mismatch;
  if (confirmation) {
    const wrong = await x.as('compliance').post(`/key-protection/operations/${op.id}/decision`, { decision: 'approve', reason: 'wrong confirmation', confirmation: `${confirmation}-x` });
    mismatch = refused(wrong, ['keys.confirmation_mismatch'], 'a wrong typed confirmation');
  }
  const d = must('decision', await x.as('compliance').post(`/key-protection/operations/${op.id}/decision`, { decision: 'approve', reason: `Rehearsal ${x.tag}: second person`, ...(confirmation ? { confirmation } : {}) }));
  expect(d.status === 'completed', `the ${body.operation} is ${d.status} (${d.failure_code ?? d.error_code ?? ''})`);
  return { status: d.status, self: self.code, mismatch };
}

async function keysOn(x) {
  const k = must('key protection', await x.as('owner').get('/key-protection'));
  if (!k.key_service_configured) skip('no key service on this site (KEY-01)');
  if (k.status !== 'on' && k.status !== 'active') skip(`the key is ${k.status} (KEY-01)`);
  return k;
}

/** A case with evidence stored while the customer's key protects it, and its court package. */
async function keyedEvidence(x) {
  const inv = x.as('investigator');
  const c = must('case', await inv.post('/intelligence/cases', { workspace_id: FIXTURE.workspace, case_number: `XT-K-${x.tag}-${++x.seq}`, case_type: 'other', title: `Rehearsal ${x.tag}: key protection` }));
  must('grant', await inv.post(`/intelligence/cases/${c.id}/access-grants`, { user_id: persona('custodian').subject, access_level: 'contribute', reason: `Rehearsal ${x.tag}: custodian` }));
  await registerEvidence(x, c.id, 'KEY');
  return { case: c.id };
}

async function readPackage(x, readable) {
  const cu = x.as('custodian');
  const e = await cu.post(`/intelligence/cases/${x.state.keyCase.case}/exports`, { purpose: `Rehearsal ${x.tag}: key check` });
  const pkg = e.ok ? await cu.get(`/intelligence/case-exports/${e.data.id}/package`, { binary: true }) : e;
  if (readable) {
    expect(pkg.ok, `protected evidence unreadable (${pkg.status} ${pkg.code ?? ''})`);
    return 'readable';
  }
  refused(pkg, ['keys.revoked', 423], 'protected evidence after revocation');
  return pkg.code;
}

// ------------------------------------------------------------------ main
class Context {
  constructor(cfg, creds, signIn, tag) {
    this.cfg = cfg; this.creds = creds; this.signIn = signIn; this.tag = tag;
    this.state = {};
    this.seq = 0;
    this.apis = new Map();
  }
  /** The persona's API, signed in once for the run. */
  as(key) {
    if (!this.apis.has(key)) {
      const p = persona(key);
      this.apis.set(key, new Api(this.cfg, this.signIn, p, { workspaceId: p.workspace ? FIXTURE.workspace : null }));
    }
    return this.apis.get(key);
  }
  /** A separate session of the persona on a new device. */
  fresh(key, label) {
    const p = persona(key);
    const a = new Api(this.cfg, this.signIn, p, { workspaceId: p.workspace ? FIXTURE.workspace : null });
    this.apis.set(`${key}#${label}`, a);
    return a;
  }
}

function gitCommit() {
  const r = spawnSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: REPO, encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : null;
}

export async function main(argv = process.argv.slice(2), env = process.env) {
  let cfg;
  try { cfg = readConfig(argv, env); } catch (e) {
    if (e instanceof ConfigError) { console.error(`rehearsal: ${e.message} (see the header of tests/rehearsal/run.mjs)`); return 2; }
    throw e;
  }
  if (cfg.help) { console.log(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1, 18).map((l) => l.replace(/^\/\/ ?/, '')).join('\n')); return 0; }
  let items;
  try { items = selectItems(ITEMS, cfg.only); } catch (e) { console.error(`rehearsal: ${e.message}`); return 2; }
  if (cfg.list) { for (const i of items) console.log(`${i.id}  ${i.area}: ${i.title}`); return 0; }
  if (cfg.credentials && !relative(REPO, resolve(cfg.credentials)).startsWith('..')) {
    console.error('rehearsal: --credentials must be outside the repository (it holds passwords)');
    return 2;
  }
  const creds = new Credentials(cfg.signIn === 'keycloak' ? cfg.credentials : null);
  const tag = runTag();
  const now = new Date();
  const log = (s) => console.log(redact(s, creds.literals()));
  const signIn = new SignIn(cfg, creds, log);
  const x = new Context(cfg, creds, signIn, tag);
  const rec = new Recorder({ date: reportDate(now), run_tag: tag, started_at: now.toISOString(), commit: gitCommit(),
    target: { api: cfg.api, sign_in: cfg.signIn, client: cfg.clientUrl, admin: cfg.adminUrl } });
  log(`rehearsal ${tag}: ${items.length} items against ${cfg.api}`);
  try {
    for (const item of items) {
      const t0 = Date.now();
      try {
        const evidence = (await item.run(x)) ?? {};
        rec.record(item, 'pass', '', { ...evidence, seconds: Math.round((Date.now() - t0) / 100) / 10 });
      } catch (e) {
        if (e instanceof Skip) rec.record(item, 'skip', e.message);
        else rec.record(item, 'fail', String(e?.message ?? e).slice(0, 400));
      }
      const r = rec.results[rec.results.length - 1];
      log(`${r.outcome.padEnd(4)} ${item.id} ${item.title}${r.reason ? ` — ${r.reason}` : ''}`);
    }
  } finally {
    await signIn.close();
  }
  rec.meta.finished_at = new Date().toISOString();
  const doc = rec.toJSON(creds.literals());
  const outDir = cfg.out ?? join(REPO, 'docs/pilot/rehearsal-results');
  if (!cfg.dryRun) {
    mkdirSync(outDir, { recursive: true });
    // One report per day; a second run on the same day gets its tag in the name.
    let base = join(outDir, doc.date);
    if (existsSync(`${base}.json`)) base = join(outDir, `${doc.date}-${tag}`);
    writeFileSync(`${base}.json`, `${JSON.stringify(doc, null, 2)}\n`);
    writeFileSync(`${base}.md`, renderMarkdown(doc));
    log(`results: ${base}.md and .json`);
  }
  const c = doc.counts;
  log(`${c.pass} passed, ${c.fail} failed, ${c.skip} skipped`);
  return c.fail > 0 ? 1 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().then((code) => process.exit(code), (e) => { console.error(`rehearsal: ${e?.message ?? e}`); process.exit(2); });
}
