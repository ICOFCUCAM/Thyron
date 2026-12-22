import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { checkModelPack, describeWeights, fileSigner, signModelPack, verifyModelPack, weightsDigest, type ModelPack } from '../src';
import { main } from '../src/cli';
import { newKey, tempDir, trust } from './helpers';

// Model pack manifests (M14): which model a self-hosted inference server runs.
// Names are obviously fake; THYRON names no model.
const key = newKey();
const other = newKey();
const trusted = trust([{ key, purposes: ['model_pack'] }]);

function pack(over: Partial<ModelPack> = {}): ModelPack {
  const files = [{ path: 'config.json', size: 2, sha256: 'a'.repeat(64) }, { path: 'weights/part-1.bin', size: 10, sha256: 'b'.repeat(64) }];
  return {
    format: 'thyron.model-pack/1',
    model: { name: 'test-model', version: '1.0.0', publisher: 'Test publisher' },
    weights: { digest: weightsDigest(files), files },
    licence: { name: 'Test-Licence-1.0', text_reference: 'LICENCE.txt', restrictions: ['no field-of-use restriction stated'], reviewed_by: 'Test counsel' },
    evaluation: { record: 'EVAL-TEST-0001', performed_by: 'Test evaluation team', performed_at: '2026-12-01T00:00:00Z',
      suites: [{ name: 'test suite', result: '98/100', passed: true }], passed: true },
    approved_by: [{ name: 'Test approver', role: 'AI governance lead', approved_at: '2026-12-02T00:00:00Z' }],
    serving: { runtime: 'test-runtime', accelerator_memory_gib: 24, context_tokens: 8192 },
    created_at: '2026-12-02T00:00:00Z',
    ...over,
  };
}

async function weightsDir(): Promise<string> {
  const d = await tempDir();
  await fs.mkdir(path.join(d, 'weights'));
  await fs.writeFile(path.join(d, 'config.json'), '{}');
  await fs.writeFile(path.join(d, 'weights/part-1.bin'), 'fake weights');
  return d;
}

describe('model pack manifest', () => {
  it('accepts a complete manifest and names the problems of an incomplete one', () => {
    expect(checkModelPack(pack())).toEqual([]);
    const bad = { ...pack(), model: { name: 'has space', version: '' }, approved_by: [], licence: { name: 'x' } } as unknown;
    const p = checkModelPack(bad);
    expect(p).toEqual(expect.arrayContaining([expect.stringContaining('model.name'), expect.stringContaining('model.version'),
      expect.stringContaining('approved_by'), expect.stringContaining('licence.text_reference'), expect.stringContaining('licence.reviewed_by')]));
    expect(checkModelPack({ ...pack(), weights: { ...pack().weights, digest: `sha256:${'0'.repeat(64)}` } })).toEqual(['weights.digest is not the digest of weights.files']);
    expect(checkModelPack({ ...pack(), evaluation: { ...pack().evaluation, suites: [{ name: 's', result: 'r', passed: false }] } }))
      .toEqual(['evaluation.passed is true but a suite failed']);
    expect(checkModelPack({ ...pack(), weights: { digest: 'sha256:x', files: [{ path: '../escape', size: 1, sha256: 'a'.repeat(64) }] } }))
      .toEqual(expect.arrayContaining([expect.stringContaining('../escape')]));
  });

  it('signs and verifies a pack, and refuses an altered pack, an untrusted key and a wrong purpose', async () => {
    const f = await signModelPack(pack(), fileSigner(key.priv), new Date('2026-12-03T00:00:00Z'));
    expect(f.signature.purpose).toBe('model_pack');
    const ok = await verifyModelPack(JSON.stringify(f), { trustedKeys: trusted, at: new Date('2026-12-04T00:00:00Z') });
    expect(ok).toMatchObject({ valid: true, keyId: key.id, weightsChecked: false });
    const altered = { ...f, pack: { ...f.pack, model: { ...f.pack.model, version: '1.0.1' } } };
    expect((await verifyModelPack(altered, { trustedKeys: trusted })).problems).toEqual([expect.stringContaining('does not cover this document')]);
    expect((await verifyModelPack(f, { trustedKeys: trust([{ key: other, purposes: ['model_pack'] }]) })).valid).toBe(false);
    // A key trusted for releases only cannot approve a model.
    const releaseOnly = await verifyModelPack(f, { trustedKeys: trust([{ key, purposes: ['release'] }]) });
    expect(releaseOnly.problems).toEqual([expect.stringContaining('not trusted to sign model_pack')]);
    expect((await verifyModelPack(f, { trustedKeys: trusted, at: new Date('2026-12-01T00:00:00Z') })).problems).toEqual([expect.stringContaining('signed in the future')]);
  });

  it('will not sign a pack whose evaluation did not pass', async () => {
    const failed = pack({ evaluation: { ...pack().evaluation, passed: false, suites: [{ name: 's', result: '40/100', passed: false }] } });
    await expect(signModelPack(failed, fileSigner(key.priv))).rejects.toThrow(/evaluation did not pass/);
  });

  it('checks the configured model name and every weights file on disk', async () => {
    const d = await weightsDir();
    try {
      const w = await describeWeights(d);
      expect(w.files.map((x) => x.path)).toEqual(['config.json', 'weights/part-1.bin']);
      const f = await signModelPack(pack({ weights: w }), fileSigner(key.priv));
      expect(await verifyModelPack(f, { trustedKeys: trusted, weightsDir: d, configuredModel: 'test-model' })).toMatchObject({ valid: true, weightsChecked: true });
      expect((await verifyModelPack(f, { trustedKeys: trusted, configuredModel: 'other-test-model' })).problems)
        .toEqual([expect.stringContaining('configured for model other-test-model')]);
      await fs.appendFile(path.join(d, 'weights/part-1.bin'), '!');
      await fs.writeFile(path.join(d, 'extra.bin'), 'x');
      const r = await verifyModelPack(f, { trustedKeys: trusted, weightsDir: d });
      expect(r.problems).toEqual(['weights file weights/part-1.bin differs from the pack (size or SHA-256)', 'extra.bin is in the weights directory but not in the pack (added file)']);
      await fs.rm(path.join(d, 'config.json'));
      expect((await verifyModelPack(f, { trustedKeys: trusted, weightsDir: d })).problems).toEqual(expect.arrayContaining(['weights file config.json is missing']));
    } finally {
      await fs.rm(d, { recursive: true, force: true });
    }
  });

  it('never throws on rubbish', async () => {
    for (const x of [null, 'not json', '[]', { format: 'thyron.model-pack-file/1' }, { format: 'thyron.model-pack-file/1', pack: pack(), signature: 'x' }]) {
      expect((await verifyModelPack(x, { trustedKeys: trusted })).valid).toBe(false);
    }
  });
});

describe('thyron-release model-pack', () => {
  async function run(...args: string[]) {
    const out: string[] = [], err: string[] = [];
    const code = await main(args, (s) => out.push(s), (s) => err.push(s));
    return { code, out: out.join('\n'), err: err.join('\n') };
  }

  it('signs a pack from a weights directory and verifies it on site', async () => {
    const dir = await tempDir();
    const d = await weightsDir();
    const p = (f: string) => path.join(dir, f);
    try {
      expect((await run('keygen', '--private', p('k.key'), '--public', p('k.pub'))).code).toBe(0);
      expect((await run('trust', '--keys', p('trusted.json'), '--public', p('k.pub'), '--purposes', 'model_pack', '--valid-from', '2020-01-01T00:00:00Z')).code).toBe(0);
      const { weights: _ignored, ...withoutWeights } = pack();
      await fs.writeFile(p('pack.json'), JSON.stringify(withoutWeights));
      const signed = await run('model-pack', 'sign', '--in', p('pack.json'), '--key', p('k.key'), '--out', p('pack.signed.json'), '--weights', d);
      expect(signed.code).toBe(0);
      expect(signed.out).toMatch(/signed model pack for test-model 1.0.0: 2 weights files, sha256:[0-9a-f]{64}/);
      const v = await run('model-pack', 'verify', '--pack', p('pack.signed.json'), '--trusted-keys', p('trusted.json'), '--weights', d, '--model', 'test-model');
      expect(v).toMatchObject({ code: 0 });
      expect(v.out).toMatch(/^VALID model pack for test-model 1.0.0: .*all 2 weights files match; approved by Test approver \(AI governance lead\)/);
      const wrong = await run('model-pack', 'verify', '--pack', p('pack.signed.json'), '--trusted-keys', p('trusted.json'), '--model', 'other-test-model', '--json');
      expect(wrong.code).toBe(1);
      expect(JSON.parse(wrong.out).valid).toBe(false);
      // An unfit pack is refused at signing, as a usage error.
      await fs.writeFile(p('bad.json'), JSON.stringify({ ...pack(), approved_by: [] }));
      const bad = await run('model-pack', 'sign', '--in', p('bad.json'), '--key', p('k.key'), '--out', p('bad.signed.json'));
      expect(bad.code).toBe(2);
      expect(bad.err).toMatch(/approved_by/);
      expect((await run('model-pack', 'nonsense')).code).toBe(2);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
      await fs.rm(d, { recursive: true, force: true });
    }
  });
});
