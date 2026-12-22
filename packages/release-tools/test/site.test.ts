import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { formatSiteReport, verifySite, type KitChecks, type SiteReport } from '../src';

const example = JSON.parse(readFileSync(path.join(__dirname, '../examples/site-description.json'), 'utf8'));
const clone = () => JSON.parse(JSON.stringify(example));
const at = new Date('2026-12-20T00:00:00Z');
const kit: KitChecks = { bundle: { valid: true, problems: [], version: '2.1.0' }, licence: { valid: true, reasons: [], deploymentModel: 'customer_operated', jurisdictions: ['KE'] } };
const failures = (r: SiteReport) => r.findings.filter((f) => f.status === 'fail').map((f) => `${f.dimension}: ${f.check}: ${f.detail}`);
const reviews = (r: SiteReport) => r.findings.filter((f) => f.status === 'review').map((f) => `${f.dimension}: ${f.check}`);

describe('verify-site', () => {
  it('passes a fully evidenced sovereign site, with the legal dimension recorded rather than proven', () => {
    const r = verifySite(example, kit, at);
    expect(failures(r)).toEqual([]);
    expect(r.dimensions).toEqual({ data: 'pass', operational: 'pass', legal: 'recorded', technical: 'pass' });
    expect(r.overall).toBe('pass');
    expect(r.notice).toMatch(/cannot be verified by software/);
    expect(formatSiteReport(r)).toMatch(/LEGAL SOVEREIGNTY: RECORDED/);
  });

  it('needs review, never passes, when the bundle and licence were not checked by the kit', () => {
    const r = verifySite(example, {}, at);
    expect(r.overall).toBe('review');
    expect(reviews(r)).toEqual(['technical: release bundle', 'technical: licence file']);
  });

  it('needs review when the legal declaration is not reviewed by counsel', () => {
    const s = clone();
    delete s.legal.review;
    const r = verifySite(s, kit, at);
    expect(r.dimensions.legal).toBe('review');
    expect(r.overall).toBe('review');
    delete s.legal;
    expect(reviews(verifySite(s, kit, at))).toEqual(['legal: legal declaration']);
  });

  it('flags a foreign-incorporated operator or parent for counsel, and does not pass it on its own', () => {
    const s = clone();
    s.legal.operator_incorporated_in = 'US';
    s.legal.foreign_parent_jurisdictions = ['US'];
    delete s.legal.review;
    const r = verifySite(s, kit, at);
    expect(r.findings.filter((f) => f.dimension === 'legal').map((f) => f.detail).join('\n')).toMatch(/incorporated in US, outside KE; counsel must assess/);
    expect(r.dimensions.legal).toBe('review');
  });

  it('fails data sovereignty when backups are registered abroad', () => {
    const s = clone();
    s.registration.backup_locations = ['eu-west-1'];
    s.location_jurisdictions['eu-west-1'] = 'IE';
    const r = verifySite(s, kit, at);
    expect(r.dimensions.data).toBe('fail');
    expect(failures(r)).toEqual([
      'data: backup locations (registration): outside KE: eu-west-1 (IE)',
      'data: backup endpoint backup vault (backup.thyron.internal): is in msa-dc2, which the registration does not list for backup',
    ]);
  });

  it('fails when an observed endpoint is abroad even though the registration is clean', () => {
    const s = clone();
    s.observed.endpoints[0].location = 'fra-1';
    s.location_jurisdictions['fra-1'] = 'DE';
    const r = verifySite(s, kit, at);
    expect(failures(r)).toEqual(['data: data storage endpoint database (db.thyron.internal): is in fra-1 (DE), outside KE; resolves to 10.10.0.5']);
    expect(r.overall).toBe('fail');
  });

  it('fails logs stored abroad and AI processed by a foreign provider', () => {
    const s = clone();
    s.observed.endpoints[5].location = 'US';
    s.observed.ai_providers = [{ name: 'hosted model API', location: 'US', self_hosted: false }];
    expect(failures(verifySite(s, kit, at))).toEqual([
      'data: logs endpoint log store (logs.thyron.internal): is in US (US), outside KE; resolves to 10.10.3.3',
      'data: AI provider hosted model API: processes in US (US), outside KE',
    ]);
  });

  it('asks for review when a location has no known jurisdiction or a role was not observed', () => {
    const s = clone();
    s.registration.data_storage_locations = ['nbo-dc1', 'mystery-dc'];
    s.observed.endpoints = s.observed.endpoints.filter((e: { role: string }) => e.role !== 'backup');
    const r = verifySite(s, kit, at);
    expect(r.overall).toBe('review');
    expect(reviews(r)).toEqual(['data: data storage locations (registration)', 'data: observed backup endpoints']);
  });

  it('treats outbound control-plane traffic of a hybrid site as needing review, and of a private site as failing', () => {
    const s = clone();
    s.observed.outbound_connections = [{ destination: 'control.thyron.example', location: 'IE', purpose: 'metadata' }];
    expect(failures(verifySite(s, kit, at))).toEqual(['data: outbound connection to control.thyron.example: leaves KE for IE (metadata)']);
    s.technical_mode = 'hybrid';
    s.deployment_model = 'hybrid';
    const r = verifySite(s, { ...kit, licence: { ...kit.licence!, deploymentModel: 'hybrid' } }, at);
    expect(failures(r)).toEqual([]);
    expect(reviews(r)).toEqual(['data: outbound connection to control.thyron.example']);
  });

  it('fails the shared cloud and asks for review of vendor operation', () => {
    const s = clone();
    s.technical_mode = 'shared_cloud';
    s.deployment_model = 'vendor_operated';
    const r = verifySite(s, { ...kit, licence: { ...kit.licence!, deploymentModel: 'vendor_operated' } }, at);
    expect(failures(r)).toEqual(['data: technical mode: the shared cloud is multi-tenant vendor infrastructure; it is not a sovereign deployment (spec 10 §1)']);
    expect(reviews(r)).toContain('operational: operating model');
  });

  it('fails standing, unapproved, unlogged or over-long vendor access', () => {
    const s = clone();
    s.observed.vendor_access_grants = [
      { grantee: 'vendor admin', standing: true, approved_by: 'x', logged_in_audit: true },
      { grantee: 'support A', standing: false, granted_at: '2026-12-01T00:00:00Z', expires_at: '2026-12-01T06:00:00Z', approved_by: 'x', logged_in_audit: true },
      { grantee: 'support B', standing: false, granted_at: '2026-12-01T00:00:00Z', expires_at: '2026-12-01T01:00:00Z' },
    ];
    const f = failures(verifySite(s, kit, at));
    expect(f).toEqual([
      'operational: vendor access for vendor admin: standing access (no expiry); spec 10 §6.3 allows no vendor standing access',
      'operational: vendor access for support A: lasts longer than 4 hours (NFR-SE-09)',
      'operational: vendor access for support B: not approved by the customer; not logged in the audit chain',
    ]);
  });

  it('asks for review of just-in-time access from abroad', () => {
    const s = clone();
    s.observed.vendor_access_grants[0].location = 'GB';
    expect(reviews(verifySite(s, kit, at))).toEqual(['operational: vendor access for THYRON support']);
  });

  it('fails operators abroad or not cleared, and asks for confirmation of a clearance', () => {
    const s = clone();
    s.observed.operators = [
      { organisation: 'Offshore NOC', location: 'IN', cleared: true },
      { organisation: 'Local partner', location: 'KE', cleared: false },
      { organisation: 'Ministry', location: 'KE', cleared: true },
    ];
    const r = verifySite(s, kit, at);
    expect(failures(r)).toEqual(['operational: operator Offshore NOC: located in IN (IN), outside KE', 'operational: operator Local partner: not cleared under the jurisdiction\'s rules']);
    expect(reviews(r)).toEqual(['operational: operator Ministry']);
  });

  it('fails technical sovereignty without customer-held keys', () => {
    const s = clone();
    s.registration.customer_managed_keys = false;
    s.observed.key_custody[1].custodian = 'cloud_provider';
    s.observed.key_custody[2].location = 'US';
    s.observed.key_custody.pop();
    const r = verifySite(s, kit, at);
    expect(failures(r)).toEqual([
      'technical: customer-managed keys (registration): the registration does not declare customer-managed keys',
      'technical: object_storage key custody (customer HSM): held by the cloud provider, not the customer',
      'technical: vault key custody (customer HSM): held in US (US), outside KE',
    ]);
    expect(reviews(r)).toEqual(['technical: backups key custody']);
  });

  it('fails when the kit found the bundle or licence invalid, or the licence does not cover the site', () => {
    const r = verifySite(example, { bundle: { valid: false, problems: ['README.txt is missing'] }, licence: { valid: true, reasons: [], deploymentModel: 'hybrid', jurisdictions: ['UG'] } }, at);
    expect(failures(r)).toEqual([
      'technical: release bundle: README.txt is missing',
      'legal: licensed jurisdictions: the licence does not permit operation in KE (it lists UG)',
      'technical: licensed deployment model: the licence is for hybrid, the site is customer_operated',
    ]);
    expect(r.dimensions.legal).toBe('fail');
  });

  it('fails a failed disconnected-operation test', () => {
    const s = clone();
    s.observed.disconnected_operation_test.passed = false;
    expect(failures(verifySite(s, kit, at))).toEqual(['technical: disconnected operation: failed at 2026-12-10T09:00:00Z (as reported to this kit)']);
  });

  it('handles a site that is one subdivision of a country', () => {
    const s = clone();
    s.jurisdiction = 'US-VA';
    s.location_jurisdictions = { 'nbo-dc1': 'US-VA', 'msa-dc2': 'US-TX' };
    s.registration.access_locations = ['US'];
    s.observed.endpoints[3].location = 'US-VA';
    s.observed.vendor_access_grants[0].location = 'US-VA';
    s.observed.operators[0].location = 'US-VA';
    s.legal.operator_incorporated_in = 'US-VA';
    const r = verifySite(s, kit, at);
    expect(failures(r)).toEqual(expect.arrayContaining(['data: backup locations (registration): outside US-VA: msa-dc2 (US-TX)']));
    expect(reviews(r)).toContain('operational: access locations (registration)');
  });

  it('reports malformed input as invalid without throwing', () => {
    const inputs: unknown[] = [null, 'site', 3, [], {}, { ...clone(), format: 'x' }, { ...clone(), jurisdiction: 'Kenya' }, { ...clone(), registration: null },
      { ...clone(), registration: { ...clone().registration, data_storage_locations: [] } }, { ...clone(), observed: { endpoints: [{ name: 'x', role: 'cdn', location: 'KE' }] } },
      { ...clone(), observed: { vendor_access_grants: 'none' } }, { ...clone(), observed: { disconnected_operation_test: { passed: 'yes' } } }, { ...clone(), legal: { review: {} } }];
    for (const input of inputs) {
      const r = verifySite(input, kit, at);
      expect(r.overall).toBe('invalid');
      expect(r.errors.length).toBeGreaterThan(0);
      expect(formatSiteReport(r)).toMatch(/invalid/);
    }
  });
});
