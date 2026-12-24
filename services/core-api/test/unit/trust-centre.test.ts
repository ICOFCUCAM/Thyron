import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildExport, canonicalJson, HASHED_FIELDS, rowHash, verifyExport, ZERO_HASH, type SegmentRow } from '../../src/trust/audit-export';
import { CATALOGUE_LANGUAGES, explainProblem, PROBLEM_CATALOGUE } from '../../src/trust/problem-catalogue';
import { reportHtml } from '../../src/trust/reports';
import { deviceLabel, edgeCountry, sessionKey, SignInRecorder } from '../../src/trust/sign-in';
import { SimulatedIdentityBroker } from '../../src/integrations/identity-broker';

// Milestone M22 workstream A: the parts of the trust centre that need no database.
const sha = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

function segment(n: number, from = 1): SegmentRow[] {
  let prev = from === 1 ? ZERO_HASH : sha('earlier');
  const rows: SegmentRow[] = [];
  for (let i = 0; i < n; i++) {
    const r = { chain_id: 'a0000000-0000-0000-0000-000000000000', seq_text: String(from + i), tenant_id: 'a0000000-0000-0000-0000-000000000000', workspace_id: null,
      actor_type: 'user', actor_id: null, action: `x.${i}`, object_type: 'case', object_id: null, outcome: 'success', reason: null, request_id: null,
      ip_address: null, details: '{}', occurred_at: '2026-12-24T10:00:00.000000', prev_hash: prev, row_hash: '', head_seq: null, head_hash: null };
    r.row_hash = sha([r.chain_id, r.seq_text, r.tenant_id, r.actor_type, r.action, r.object_type, r.outcome, r.details, r.occurred_at, r.prev_hash].join('|'));
    prev = r.row_hash;
    rows.push(r);
  }
  return rows;
}

describe('the audit-chain export (thyron.audit-chain/1)', () => {
  it('hashes the non-null fields in the documented order, as the database does', () => {
    expect(HASHED_FIELDS[0]).toBe('chain_id');
    expect(HASHED_FIELDS[HASHED_FIELDS.length - 1]).toBe('prev_hash');
    const rows = segment(3);
    const doc = buildExport(rows[0]!.chain_id, 1, 3, rows, { last_seq: 3, last_hash: rows[2]!.row_hash }, new Date('2026-12-24T12:00:00Z'));
    expect(doc.events.map((e) => rowHash(e))).toEqual(rows.map((r) => r.row_hash));
    expect(verifyExport(doc)).toEqual([]);
  });

  it('detects a changed field, a gap, a reordering and a changed document', () => {
    const rows = segment(4, 10);
    const ok = buildExport(rows[0]!.chain_id, 10, 13, rows, { last_seq: 20, last_hash: sha('head') }, new Date());
    expect(verifyExport(ok)).toEqual([]);
    const changed = structuredClone(ok); changed.events[1]!.action = 'x.erased';
    expect(verifyExport(changed).join('\n')).toMatch(/export_sha256[\s\S]*seq 11: its fields do not match/);
    const gap = buildExport(rows[0]!.chain_id, 10, 13, [rows[0]!, rows[2]!, rows[3]!], { last_seq: 20, last_hash: sha('head') }, new Date());
    expect(verifyExport(gap).join('\n')).toMatch(/seq 12: expected 11/);
    const swapped = buildExport(rows[0]!.chain_id, 10, 13, [rows[0]!, rows[2]!, rows[1]!, rows[3]!], { last_seq: 20, last_hash: sha('head') }, new Date());
    expect(verifyExport(swapped).join('\n')).toMatch(/does not follow/);
  });

  it('canonical JSON sorts keys and keeps non-ASCII text as itself', () => {
    expect(canonicalJson({ b: 1, a: ['é', null] })).toBe('{"a":["é",null],"b":1}');
  });

  it('the format document and both published verifiers name the same fields', () => {
    const dir = join(__dirname, '../../../../tools/audit-chain-verifier');
    const list = `[${HASHED_FIELDS.map((f) => `'${f}'`).join(', ')}]`;
    expect(readFileSync(join(dir, 'verify_audit_chain.py'), 'utf8').replace(/\s+/g, ' ')).toContain(list.replace(/\s+/g, ' '));
    expect(readFileSync(join(dir, 'src/verify-audit-chain.ts'), 'utf8').replace(/\s+/g, ' ')).toContain(list.replace(/\s+/g, ' ').slice(1, -1));
    expect(readFileSync(join(dir, 'FORMAT.md'), 'utf8')).toContain('thyron.audit-chain/1');
  });
});

describe('the plain-language problem catalogue', () => {
  it('every entry is written in every language the applications support, and names its rule', () => {
    expect(CATALOGUE_LANGUAGES).toEqual(['en', 'fr', 'ar']);
    for (const [code, e] of Object.entries(PROBLEM_CATALOGUE)) {
      for (const part of [e.plain, e.rule, e.next]) for (const l of CATALOGUE_LANGUAGES) expect([code, l, part[l].trim().length > 5]).toEqual([code, l, true]);
      expect(e.reference.length).toBeGreaterThan(3);
    }
  });

  it('every catalogued code is a code the API or the database actually returns', () => {
    const roots = [join(__dirname, '../../src'), join(__dirname, '../../../../database/migrations')];
    const text: string[] = [];
    const walk = (d: string) => readdirSync(d, { withFileTypes: true }).forEach((x) =>
      x.isDirectory() ? walk(join(d, x.name)) : /\.(ts|sql)$/.test(x.name) && !x.name.includes('problem-catalogue') && text.push(readFileSync(join(d, x.name), 'utf8')));
    roots.forEach(walk);
    const all = text.join('\n');
    const missing = Object.keys(PROBLEM_CATALOGUE).filter((c) => !all.includes(`'${c}'`) && !all.includes(`"${c}"`));
    expect(missing).toEqual([]);
  });

  it('answers an unknown code as unknown, and is not fooled by prototype names', () => {
    expect(explainProblem('made.up')).toEqual({ code: 'made.up', known: false });
    expect(explainProblem('constructor')).toEqual({ code: 'constructor', known: false });
    expect(explainProblem('auth.session_revoked')).toMatchObject({ known: true, who: 'you' });
  });
});

describe('sign-in recording helpers', () => {
  it('names a device coarsely, never with versions', () => {
    expect(deviceLabel('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36')).toBe('Chrome on Windows');
    expect(deviceLabel('Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Version/18.1 Mobile/15E148 Safari/604.1')).toBe('Safari on iOS');
    expect(deviceLabel('Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0')).toBe('Firefox on Linux');
    expect(deviceLabel(undefined)).toBe('Unknown device');
    expect(deviceLabel('Chrome/131 Edg/131')).not.toMatch(/\d/);
  });

  it('reads the country only from the configured edge header, and only an ISO code', () => {
    const req = (h: Record<string, string>) => ({ header: (n: string) => h[n.toLowerCase()] }) as never;
    expect(edgeCountry(req({ 'cf-ipcountry': 'ke' }), 'cf-ipcountry')).toBe('KE');
    expect(edgeCountry(req({ 'cf-ipcountry': 'ke' }), undefined)).toBeNull();
    expect(edgeCountry(req({ 'cf-ipcountry': 'Kenya' }), 'cf-ipcountry')).toBeNull();
    expect(edgeCountry(req({}), 'cf-ipcountry')).toBeNull();
  });

  it('keys a session by the identity provider\'s sid, else the subject and sign-in time', () => {
    expect(sessionKey({ subject: 's', sessionId: 'abc', authTime: 1 })).toBe('sid:abc');
    expect(sessionKey({ subject: 's', sessionId: null, authTime: 1 })).toBe('auth:s|1');
    expect(sessionKey({ subject: 's', sessionId: null, authTime: null })).toBeNull();
  });

  it('a step-up is fresh only with a multi-factor sign-in within the period', () => {
    const r = new SignInRecorder({ APPROVAL_STEP_UP_MAX_AGE_SECONDS: 600 } as never, {} as never, {} as never, {} as never);
    const now = Date.UTC(2026, 11, 24, 12);
    expect(r.fresh({ mfa: true, authTime: now / 1000 - 300 }, now)).toBe(true);
    expect(r.fresh({ mfa: true, authTime: now / 1000 - 900 }, now)).toBe(false);
    expect(r.fresh({ mfa: false, authTime: now / 1000 }, now)).toBe(false);
    expect(r.fresh({ mfa: true, authTime: null }, now)).toBe(false);
  });
});

describe('the printable compliance report', () => {
  it('escapes every value, carries no script, and follows the reader\'s direction', () => {
    const html = reportHtml('legal_holds', 'ar', ['id', 'reason'], [{ id: 'x', reason: '<img src=x onerror=alert(1)>' }], { tenant: 'A & B', at: new Date('2026-12-24T00:00:00Z'), preparedFor: 'Owner' });
    expect(html).toContain('<html lang="ar" dir="rtl">');
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img');
    expect(html).toContain('A &amp; B');
    expect(html).not.toMatch(/<script|https?:\/\//);
  });
});

describe('the simulated identity broker (sessions and passkeys)', () => {
  it('ends only the person\'s own session and lists only passkeys', async () => {
    const b = new SimulatedIdentityBroker();
    b.sessions.set('a', [{ id: 's1', startedAt: null, lastAccessAt: null, clients: [] }]);
    b.sessions.set('b', [{ id: 's2', startedAt: null, lastAccessAt: null, clients: [] }]);
    expect(await b.endSession('a', 's2')).toBe(false);
    expect(await b.endSession('a', 's1')).toBe(true);
    expect(await b.listSessions('b')).toHaveLength(1);
    b.credentials.set('a', [{ id: 'p', type: 'password', label: null, createdAt: null }, { id: 'k', type: 'webauthn-passwordless', label: 'Phone', createdAt: null }]);
    expect((await b.listPasskeys('a')).map((c) => c.id)).toEqual(['k']);
    expect(await b.removePasskey('a', 'p')).toBe(false);
  });
});
