import { addMonths, checkLicenceShape, checkUpdateEntitlement, issueLicence, signPayload, canonicalHash, verifyLicence, type Licence } from '../src';
import { newKey, trust } from './helpers';

const key = newKey();
const trustedKeys = trust([{ key }]);
const signedAt = new Date('2026-12-01T00:00:00Z');
const day = (d: string) => new Date(`${d}T12:00:00Z`);

const perpetual: Licence = {
  format: 'thyron.licence/1', licence_id: '6f1c1c3e-1d2b-4c55-9a8e-2b3c4d5e6f70', licence_model: 'perpetual', edition: 'sovereign',
  licensed_entity: 'Ministry of Information', licensed_version_scope: '>=2.0.0 <3.0.0', term_start: '2026-12-01',
  deployment_model: 'customer_operated', jurisdictions: ['KE'], environments: 3, institutional_users: 500, modules: ['monitoring', 'cases'],
  issued_at: '2026-12-01T00:00:00Z',
};
const subscription: Licence = {
  ...perpetual, licence_id: '6f1c1c3e-1d2b-4c55-9a8e-2b3c4d5e6f71', licence_model: 'subscription', edition: 'national',
  licensed_version_scope: undefined, term_months: 12, term_start: '2026-12-01', term_end: '2027-12-01', deployment_model: 'hybrid',
};

const issue = (l: Licence) => issueLicence(l, key.priv, signedAt);

describe('PostgreSQL month arithmetic', () => {
  it('clamps to the end of a shorter month, as term_start + make_interval(months => n) does', () => {
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
    expect(addMonths('2027-02-28', 12)).toBe('2028-02-28');
    expect(addMonths('2028-02-29', 12)).toBe('2029-02-28');
    expect(addMonths('2026-11-30', 36)).toBe('2029-11-30');
    expect(addMonths('2026-12-15', 60)).toBe('2031-12-15');
  });
});

describe('licence rules (as commercial.licences)', () => {
  it('accept well-formed perpetual and subscription licences', () => {
    expect(checkLicenceShape(perpetual)).toEqual([]);
    expect(checkLicenceShape(subscription)).toEqual([]);
  });
  it('require a version scope and no end for a perpetual licence', () => {
    expect(checkLicenceShape({ ...perpetual, licensed_version_scope: undefined })).toContain('a perpetual licence must state licensed_version_scope');
    expect(checkLicenceShape({ ...perpetual, term_end: '2030-01-01' })).toContain('a perpetual licence has no term_end or term_months: it never expires');
    expect(checkLicenceShape({ ...perpetual, licensed_version_scope: 'two point oh' })).toContain('licensed_version_scope is not a valid version range');
  });
  it('require a 12, 36 or 60 month term ending on term_start plus the term', () => {
    expect(checkLicenceShape({ ...subscription, term_months: 24 })).toContain('a subscription term_months must be 12, 36 or 60');
    expect(checkLicenceShape({ ...subscription, term_end: '2027-12-02' })).toEqual(['term_end must be term_start plus 12 months (2027-12-01)']);
    expect(checkLicenceShape({ ...subscription, term_end: undefined })).toContain('a subscription must state term_end (YYYY-MM-DD)');
  });
  it('check the other fields', () => {
    const bad = { ...perpetual, edition: 'gold', licence_id: 'x', jurisdictions: [], environments: 0, modules: 'all', term_start: '2026-02-30', issued_at: 'today', deployment_model: 'cloud', licensed_entity: ' ' };
    const p = checkLicenceShape(bad);
    expect(p).toHaveLength(9);
    expect(checkLicenceShape('licence')).toEqual(['the licence is not a JSON object']);
  });
  it('refuse to issue a licence that breaks them', () => {
    expect(() => issue({ ...subscription, term_months: 6 })).toThrow('cannot be issued');
  });
});

describe('perpetual licences', () => {
  const file = issue(perpetual);
  const opts = { trustedKeys, runningVersion: '2.4.1' };
  it('verify offline and never expire', () => {
    for (const d of ['2026-12-01', '2040-01-01', '2099-12-31']) {
      const r = verifyLicence(file, { ...opts, at: day(d) });
      expect(r).toMatchObject({ valid: true, reasons: [], validUntil: null, daysRemaining: null, keyId: key.id });
    }
  });
  it('are limited to the licensed version scope', () => {
    const at = day('2030-01-01');
    expect(verifyLicence(file, { ...opts, at, runningVersion: '2.0.0' }).valid).toBe(true);
    expect(verifyLicence(file, { ...opts, at, runningVersion: '2.99.0' }).valid).toBe(true);
    expect(verifyLicence(file, { ...opts, at, runningVersion: '3.0.0' }).reasons).toEqual(['version 3.0.0 is outside the licensed scope >=2.0.0 <3.0.0']);
    expect(verifyLicence(file, { ...opts, at, runningVersion: '3.0.0-rc.1' }).valid).toBe(false);
    expect(verifyLicence(file, { ...opts, at, runningVersion: '1.9.9' }).valid).toBe(false);
    expect(verifyLicence(file, { trustedKeys, at }).reasons).toEqual(['the running version is needed to check licensed_version_scope']);
    expect(verifyLicence(file, { ...opts, at, runningVersion: 'latest' }).reasons).toEqual(['the running version latest is not a semantic version']);
  });
  it('are not valid before term_start', () => {
    expect(verifyLicence(file, { ...opts, at: new Date('2026-11-30T23:59:59Z') }).reasons).toContain('the licence starts on 2026-12-01');
  });
});

describe('subscription licences', () => {
  const file = issue(subscription);
  it('are valid from term_start up to term_end, then for 30 days of grace with a warning, then not at all', () => {
    expect(verifyLicence(file, { trustedKeys, at: new Date('2026-12-01T00:00:00Z') })).toMatchObject({ valid: true, inGrace: false, warnings: [], validUntil: '2027-12-01', graceUntil: '2027-12-31', daysRemaining: 395 });
    expect(verifyLicence(file, { trustedKeys, at: new Date('2027-11-30T23:59:59Z') })).toMatchObject({ valid: true, inGrace: false, daysRemaining: 31 });
    const first = verifyLicence(file, { trustedKeys, at: new Date('2027-12-01T00:00:00Z') });
    expect(first).toMatchObject({ valid: true, inGrace: true, reasons: [], daysRemaining: 30 });
    expect(first.warnings).toEqual(['the subscription ended on 2027-12-01; it runs in its 30-day grace period until 2027-12-31 (exclusive): renew it']);
    expect(verifyLicence(file, { trustedKeys, at: new Date('2027-12-30T23:59:59Z') })).toMatchObject({ valid: true, inGrace: true, daysRemaining: 1 });
    expect(verifyLicence(file, { trustedKeys, at: new Date('2027-12-31T00:00:00Z') }).reasons).toEqual(['the subscription ended on 2027-12-01 and its 30-day grace period ended on 2027-12-31']);
    expect(verifyLicence(file, { trustedKeys, at: new Date('2026-11-30T12:00:00Z') }).valid).toBe(false);
  });
  it('check a version scope when they have one', () => {
    const scoped = issue({ ...subscription, licensed_version_scope: '^2.0.0' });
    expect(verifyLicence(scoped, { trustedKeys, at: day('2027-01-01'), runningVersion: '3.0.0' }).valid).toBe(false);
    expect(verifyLicence(scoped, { trustedKeys, at: day('2027-01-01'), runningVersion: '2.3.0' }).valid).toBe(true);
  });
  it('check the entity and a module when asked', () => {
    const at = day('2027-01-01');
    expect(verifyLicence(file, { trustedKeys, at, licensedEntity: 'Another Ministry' }).reasons).toEqual(['the licence is for Ministry of Information, not Another Ministry']);
    expect(verifyLicence(file, { trustedKeys, at, module: 'ai_studio' }).reasons).toEqual(['the licence does not include module ai_studio']);
    expect(verifyLicence(file, { trustedKeys, at, module: 'cases' }).valid).toBe(true);
  });
});

describe('tampering and keys', () => {
  const at = day('2027-01-01');
  it('refuse an edited licence', () => {
    const file = issue(subscription);
    for (const edit of [{ term_end: '2031-12-01', term_months: 60 }, { institutional_users: 5000 }, { modules: [...subscription.modules, 'ai_studio'] }, { licensed_entity: 'Someone else' }]) {
      const r = verifyLicence({ ...file, licence: { ...file.licence, ...edit } }, { trustedKeys, at });
      expect(r.valid).toBe(false);
      expect(r.reasons).toContain('the signature does not cover this document (its hash differs)');
    }
  });
  it('refuse a perpetual licence turned from a subscription', () => {
    const file = issue(subscription);
    const forged = { ...file, licence: { ...file.licence, licence_model: 'perpetual', term_end: undefined, term_months: undefined, licensed_version_scope: '*' } };
    expect(verifyLicence(JSON.parse(JSON.stringify(forged)), { trustedKeys, at, runningVersion: '9.0.0' }).valid).toBe(false);
  });
  it('refuse a wrong, rotated-out or revoked key', () => {
    const file = issue(subscription);
    const other = newKey();
    expect(verifyLicence(file, { trustedKeys: trust([{ key: other }]), at }).reasons).toEqual([`key ${key.id} is not in the trusted keys`]);
    expect(verifyLicence(file, { trustedKeys: trust([{ key, until: '2026-11-01T00:00:00Z' }]), at }).reasons).toEqual([expect.stringContaining('had expired')]);
    expect(verifyLicence(file, { trustedKeys: trust([{ key, revoked: true }]), at }).valid).toBe(false);
    expect(verifyLicence(file, { trustedKeys: trust([{ key, purposes: ['release'] }]), at }).reasons).toEqual([`key ${key.id} is not trusted to sign licence documents`]);
  });
  it('refuse a release signature reused as a licence signature', () => {
    const file = issue(subscription);
    const r = verifyLicence({ ...file, signature: signPayload(canonicalHash(file.licence), 'release', key.priv, signedAt) }, { trustedKeys, at });
    expect(r.reasons).toEqual(['the signature is for release, not licence']);
  });
  it('a licence still verifies after a later key rotation, because it was signed in the old key\'s window', () => {
    const file = issue(perpetual);
    const next = newKey();
    const rotated = trust([{ key, until: '2027-06-01T00:00:00Z' }, { key: next, from: '2027-06-01T00:00:00Z' }]);
    expect(verifyLicence(file, { trustedKeys: rotated, at: day('2035-01-01'), runningVersion: '2.0.0' }).valid).toBe(true);
  });
  it('refuse a licence signed in the future', () => {
    const file = issueLicence(perpetual, key.priv, new Date('2027-03-01T00:00:00Z'));
    expect(verifyLicence(file, { trustedKeys, at: day('2027-01-01'), runningVersion: '2.0.0' }).reasons).toEqual(['the licence is signed in the future (2027-03-01T00:00:00.000Z)']);
  });
  it('never throw on bad input', () => {
    const inputs: unknown[] = [undefined, null, '', 'not json', '{"format":"thyron.licence-file/1"}', 42, [], { format: 'x' },
      { format: 'thyron.licence-file/1', licence: { a: 1.5 }, signature: {} },
      { format: 'thyron.licence-file/1', licence: perpetual, signature: 'sig' },
      { format: 'thyron.licence-file/1', licence: null, signature: null }];
    for (const input of inputs) {
      const r = verifyLicence(input, { trustedKeys, at });
      expect(r.valid).toBe(false);
      expect(r.reasons.length).toBeGreaterThan(0);
    }
  });
  it('accept the file as text', () => {
    expect(verifyLicence(JSON.stringify(issue(subscription)), { trustedKeys, at }).valid).toBe(true);
  });
});

describe('a licence in its grace period', () => {
  it('is valid, flagged in grace, with one warning', () => {
    const r = verifyLicence(issue(subscription), { trustedKeys, at: new Date('2027-12-10T00:00:00Z') });
    expect(r).toMatchObject({ valid: true, inGrace: true });
    expect(r.warnings).toHaveLength(1);
  });
});

describe('maintenance and update entitlement (11 §4.2, C-003)', () => {
  const maintained: Licence = { ...perpetual, maintenance_until: '2027-12-01' };
  it('only a perpetual licence states maintenance_until, a date after its start', () => {
    expect(checkLicenceShape(maintained)).toEqual([]);
    expect(checkLicenceShape({ ...subscription, maintenance_until: '2027-06-01' })).toContain('only a perpetual licence has maintenance_until: a subscription includes its updates');
    expect(checkLicenceShape({ ...perpetual, maintenance_until: 'next year' })).toContain('maintenance_until must be a date (YYYY-MM-DD)');
    expect(checkLicenceShape({ ...perpetual, maintenance_until: '2026-12-01' })).toContain('maintenance_until must fall after term_start');
  });
  it('a perpetual licence installs releases published while maintenance was current, and keeps running without it', () => {
    expect(checkUpdateEntitlement(maintained, '2027-11-30')).toEqual({ entitled: true });
    expect(checkUpdateEntitlement(maintained, '2027-12-01')).toMatchObject({ entitled: false, reason: expect.stringMatching(/after maintenance ended on 2027-12-01/) });
    expect(checkUpdateEntitlement(perpetual, '2027-01-01')).toMatchObject({ entitled: false, reason: expect.stringMatching(/no maintenance/) });
    expect(checkUpdateEntitlement(subscription, '2027-06-01')).toEqual({ entitled: true });
    expect(checkUpdateEntitlement(maintained, '1 June')).toMatchObject({ entitled: false });
    // The licence itself stays valid after maintenance ends.
    expect(verifyLicence(issue(maintained), { trustedKeys, runningVersion: '2.3.0', at: day('2029-01-01') }).valid).toBe(true);
  });
});
