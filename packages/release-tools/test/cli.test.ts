import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { main } from '../src/cli';
import { tempDir } from './helpers';

async function run(...args: string[]) {
  const out: string[] = [], err: string[] = [];
  const code = await main(args, (s) => out.push(s), (s) => err.push(s));
  return { code, out: out.join('\n'), err: err.join('\n') };
}

describe('thyron-release CLI', () => {
  let dir: string;
  const p = (f: string) => path.join(dir, f);
  beforeAll(async () => {
    dir = await tempDir();
    expect((await run('keygen', '--private', p('old.key'), '--public', p('old.pub'))).code).toBe(0);
    expect((await run('keygen', '--private', p('new.key'), '--public', p('new.pub'))).code).toBe(0);
  });
  afterAll(async () => { await fs.rm(dir, { recursive: true, force: true }); });

  it('keygen writes a private key readable by the owner only and will not overwrite it', async () => {
    expect((await fs.stat(p('old.key'))).mode & 0o777).toBe(0o600);
    const r = await run('keygen', '--private', p('old.key'), '--public', p('x.pub'));
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/refusing to overwrite/);
  });

  it('builds and verifies a bundle, detects tampering, and survives key rotation', async () => {
    expect((await run('trust', '--keys', p('trusted.json'), '--public', p('old.pub'), '--purposes', 'release,licence', '--valid-from', '2020-01-01T00:00:00Z')).code).toBe(0);
    const b = p('bundle');
    await fs.mkdir(path.join(b, 'images'), { recursive: true });
    await fs.writeFile(path.join(b, 'images/core-api.tar'), 'image bytes');
    await fs.writeFile(p('components.json'), JSON.stringify([{ name: 'core-api', version: '2.1.0', kind: 'image', image: 'registry.local/thyron/core-api', files: ['images/core-api.tar'] }]));
    const built = await run('bundle', 'build', '--dir', b, '--version', '2.1.0', '--key', p('old.key'), '--components', p('components.json'));
    expect(built).toMatchObject({ code: 0 });
    expect(built.out).toMatch(/bundle 2.1.0: 1 files, 1 components/);
    expect((await run('bundle', 'verify', '--dir', b, '--trusted-keys', p('trusted.json'))).out).toMatch(/^VALID bundle 2.1.0/);

    // Rotation: trust the new key from now, retire the old one; the old bundle still verifies.
    const oldId = JSON.parse(await fs.readFile(p('trusted.json'), 'utf8')).keys[0].key_id;
    expect((await run('trust', '--keys', p('trusted.json'), '--public', p('new.pub'), '--purposes', 'release')).code).toBe(0);
    expect((await run('retire', '--keys', p('trusted.json'), '--key-id', oldId)).code).toBe(0);
    expect((await run('bundle', 'verify', '--dir', b, '--trusted-keys', p('trusted.json'))).code).toBe(0);
    // A bundle signed by the old key after its retirement is refused.
    const late = await run('bundle', 'build', '--dir', b, '--version', '2.1.1', '--key', p('old.key'));
    expect(late.code).toBe(0);
    const v = await run('bundle', 'verify', '--dir', b, '--trusted-keys', p('trusted.json'), '--json');
    expect(v.code).toBe(1);
    expect(JSON.parse(v.out).problems).toEqual([expect.stringContaining('had expired')]);
    // Re-signed by the new key, it verifies; then tampering is caught.
    expect((await run('bundle', 'build', '--dir', b, '--version', '2.1.1', '--key', p('new.key'))).code).toBe(0);
    expect((await run('bundle', 'verify', '--dir', b, '--trusted-keys', p('trusted.json'))).code).toBe(0);
    await fs.appendFile(path.join(b, 'images/core-api.tar'), '!');
    const t = await run('bundle', 'verify', '--dir', b, '--trusted-keys', p('trusted.json'));
    expect(t.code).toBe(1);
    expect(t.out).toMatch(/images\/core-api.tar has been altered/);
  });

  it('issues and verifies a licence', async () => {
    await run('trust', '--keys', p('trusted-l.json'), '--public', p('new.pub'), '--purposes', 'licence', '--valid-from', '2020-01-01T00:00:00Z');
    await fs.writeFile(p('licence.json'), JSON.stringify({
      format: 'thyron.licence/1', licence_id: '6f1c1c3e-1d2b-4c55-9a8e-2b3c4d5e6f70', licence_model: 'perpetual', edition: 'sovereign',
      licensed_entity: 'Ministry of Information', licensed_version_scope: '^2.0.0', term_start: '2026-01-01', deployment_model: 'customer_operated',
      jurisdictions: ['KE'], environments: 2, institutional_users: 100, modules: ['monitoring'], issued_at: '2026-01-01T00:00:00Z',
    }));
    expect((await run('licence', 'issue', '--in', p('licence.json'), '--key', p('new.key'), '--out', p('licence.signed.json'))).code).toBe(0);
    const ok = await run('licence', 'verify', '--licence', p('licence.signed.json'), '--trusted-keys', p('trusted-l.json'), '--running-version', '2.3.0');
    expect(ok.out).toMatch(/^VALID licence .* perpetual, never expires/);
    const bad = await run('licence', 'verify', '--licence', p('licence.signed.json'), '--trusted-keys', p('trusted-l.json'), '--running-version', '3.0.0');
    expect(bad).toMatchObject({ code: 1 });
    expect(bad.out).toMatch(/outside the licensed scope/);
    const wrong = await run('licence', 'verify', '--licence', p('licence.signed.json'), '--trusted-keys', p('trusted.json'), '--running-version', '2.3.0');
    expect(wrong.out).toMatch(/not trusted to sign licence/);
    const refused = await run('licence', 'issue', '--in', p('components.json'), '--key', p('new.key'), '--out', p('x.json'));
    expect(refused.code).toBe(2);
  });

  it('runs verify-site with the bundle and licence checks', async () => {
    const site = JSON.parse(await fs.readFile(path.join(__dirname, '../examples/site-description.json'), 'utf8'));
    await fs.writeFile(p('site.json'), JSON.stringify(site));
    const review = await run('verify-site', '--site', p('site.json'));
    expect(review.code).toBe(3);
    expect(review.out).toMatch(/OVERALL: REVIEW/);
    await fs.writeFile(p('both.json'), await fs.readFile(p('trusted.json')));
    const doc = JSON.parse(await fs.readFile(p('both.json'), 'utf8'));
    doc.keys[1].purposes = ['release', 'licence'];
    await fs.writeFile(p('both.json'), JSON.stringify(doc));
    const b = p('bundle2');
    await fs.mkdir(b);
    await fs.writeFile(path.join(b, 'a.txt'), 'a');
    await run('bundle', 'build', '--dir', b, '--version', '2.3.0', '--key', p('new.key'));
    const pass = await run('verify-site', '--site', p('site.json'), '--bundle', b, '--licence', p('licence.signed.json'), '--trusted-keys', p('both.json'));
    expect(pass.out).toMatch(/OVERALL: PASS/);
    expect(pass.code).toBe(0);
    site.registration.backup_locations = ['US'];
    await fs.writeFile(p('site.json'), JSON.stringify(site));
    expect((await run('verify-site', '--site', p('site.json'), '--json')).code).toBe(1);
    await fs.writeFile(p('site.json'), '{"format":"thyron.site-description/1"}');
    expect((await run('verify-site', '--site', p('site.json'))).code).toBe(2);
  });

  it('reports usage errors with exit code 2', async () => {
    for (const args of [[], ['nonsense'], ['bundle'], ['bundle', 'verify'], ['bundle', 'verify', '--dir', dir, '--trusted-keys', p('missing.json')], ['licence', 'verify', '--licence', p('x')]]) {
      const r = await run(...args);
      expect(r.code).toBe(2);
      expect(r.err).toMatch(/thyron-release <command>/);
    }
  });
});
