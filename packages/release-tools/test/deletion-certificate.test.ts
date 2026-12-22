import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { canonicalHash, fileSigner, signDeletionCertificate, verifyDeletionCertificate } from '../src';
import { main } from '../src/cli';
import { newKey, tempDir, trust } from './helpers';

/** A certificate as the API issues it (GET /global/tenant-deletions/{id}/certificate). */
const certificate = () => ({
  format: 'thyron.deletion-certificate/1', deletion_id: 'a0000000-0000-0000-0000-0000000000d1', tenant_id: 'a0000000-0000-0000-0000-000000000000',
  issued_by: '99999999-0000-0000-0000-000000000001', issued_at: '2026-12-22T10:00:00.000Z',
  execution: { started_at: '2026-12-21T10:00:00.000Z', executed_at: '2026-12-21T10:05:00.000Z', executed_by: 'data-deletion-worker' },
  legal_holds: [{ id: 'a0000000-0000-0000-0000-0000000000b1', placed_at: '2026-10-01T00:00:00.000Z', released_at: '2026-11-01T00:00:00.000Z', scope: ['case_id'] }],
  tables: [
    { table: 'content.assets', disposition: 'delete', reason: 'Live data', rows_before: 12, rows_after: 0, deleted_rows: 12, anonymised_rows: 0 },
    { table: 'compliance.audit_events', disposition: 'retain', reason: '7 years', rows_before: 40, rows_after: 41, deleted_rows: 0, anonymised_rows: 0 },
  ],
  objects: [{ ref: `worm://evidence/a0000000-0000-0000-0000-000000000000/${'1'.repeat(64)}`, sha256: '1'.repeat(64), state: 'retained_under_object_lock',
    retain_until: '2033-12-21T10:00:00.000Z', version_id: 'v1' }],
  key_destruction: { outcome: 'scheduled_for_destruction', key_id: 'key-a', destroy_at: '2027-01-21T00:00:00.000Z', evidence: 'Request kd-1' },
});

describe('deletion certificates (NFR-PO-04)', () => {
  const key = newKey();
  const trusted = trust([{ key, purposes: ['deletion'] }]);

  it('signs the certificate the platform recorded and verifies it offline', async () => {
    const c = certificate();
    const f = await signDeletionCertificate({ data: { certificate: c, certificate_sha256: canonicalHash(c) } }, fileSigner(key.priv));
    expect(f).toMatchObject({ format: 'thyron.deletion-certificate-file/1', certificate_sha256: canonicalHash(c), signature: { purpose: 'deletion', key_id: key.id } });
    expect(verifyDeletionCertificate(JSON.stringify(f), trusted)).toMatchObject({ valid: true, certificateSha256: canonicalHash(c), keyId: key.id });
  });

  it('refuses to sign a certificate whose hash differs from the platform\'s, or that lacks the key step', async () => {
    const c = certificate();
    await expect(signDeletionCertificate({ certificate: c, certificate_sha256: 'f'.repeat(64) }, fileSigner(key.priv))).rejects.toThrow(/does not match the hash/);
    await expect(signDeletionCertificate({ ...c, key_destruction: { outcome: 'pending' } }, fileSigner(key.priv))).rejects.toThrow(/key step/);
    await expect(signDeletionCertificate({ ...c, tables: [{ ...c.tables[0], rows_after: 3 }] }, fileSigner(key.priv))).rejects.toThrow(/no rows after deletion/);
    await expect(signDeletionCertificate({ ...c, objects: [{ ...c.objects[0], retain_until: null }] }, fileSigner(key.priv))).rejects.toThrow(/retain_until/);
  });

  it('detects an altered certificate, an untrusted key and a key not trusted for deletion', async () => {
    const f = await signDeletionCertificate(certificate(), fileSigner(key.priv));
    const altered = JSON.parse(JSON.stringify(f));
    altered.certificate.tables[0].rows_after = 0;
    altered.certificate.tables[0].rows_before = 11;
    expect(verifyDeletionCertificate(altered, trusted)).toMatchObject({ valid: false, problems: expect.arrayContaining([expect.stringMatching(/altered/)]) });
    expect(verifyDeletionCertificate(f, trust([{ key: newKey(), purposes: ['deletion'] }])).valid).toBe(false);
    expect(verifyDeletionCertificate(f, trust([{ key, purposes: ['release', 'licence'] }])).valid).toBe(false);
  });

  it('the CLI signs and verifies, and will not overwrite a signed certificate', async () => {
    const dir = await tempDir();
    const p = (n: string) => path.join(dir, n);
    const run = async (...args: string[]) => {
      const out: string[] = [], err: string[] = [];
      return { code: await main(args, (s) => out.push(s), (s) => err.push(s)), out: out.join('\n'), err: err.join('\n') };
    };
    try {
      expect((await run('keygen', '--private', p('k.key'), '--public', p('k.pub'))).code).toBe(0);
      expect((await run('trust', '--keys', p('trusted.json'), '--public', p('k.pub'), '--purposes', 'deletion', '--valid-from', '2020-01-01T00:00:00Z')).code).toBe(0);
      const c = certificate();
      await fs.writeFile(p('cert.json'), JSON.stringify({ data: { certificate: c, certificate_sha256: canonicalHash(c) } }));
      const signed = await run('certificate', 'sign', '--in', p('cert.json'), '--key', p('k.key'), '--out', p('signed.json'));
      expect(signed.code).toBe(0);
      expect(signed.out).toMatch(/signed deletion certificate a0000000-0000-0000-0000-0000000000d1/);
      expect((await run('certificate', 'sign', '--in', p('cert.json'), '--key', p('k.key'), '--out', p('signed.json'))).err).toMatch(/refusing to overwrite/);
      expect((await run('certificate', 'sign', '--in', p('cert.json'), '--key', p('k.key'), '--require-hardware', '--out', p('x.json'))).code).toBe(2);
      const ok = await run('certificate', 'verify', '--certificate', p('signed.json'), '--trusted-keys', p('trusted.json'));
      expect(ok).toMatchObject({ code: 0 });
      expect(ok.out).toMatch(/^VALID deletion certificate/);
      const f = JSON.parse(await fs.readFile(p('signed.json'), 'utf8'));
      f.certificate.objects[0].state = 'absent';
      await fs.writeFile(p('altered.json'), JSON.stringify(f));
      expect((await run('certificate', 'verify', '--certificate', p('altered.json'), '--trusted-keys', p('trusted.json'))).code).toBe(1);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});
