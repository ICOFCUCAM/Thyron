import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { verify } from '../src/verify-audit-chain.ts';
import { reseal, sampleExport } from './fixture.ts';

const here = dirname(fileURLToPath(import.meta.url));
const ts = join(here, '../src/verify-audit-chain.ts');
const py = join(here, '../verify_audit_chain.py');
const dir = mkdtempSync(join(tmpdir(), 'thyron-verify-'));
const write = (name: string, v: unknown) => { const f = join(dir, name); writeFileSync(f, JSON.stringify(v)); return f; };
const run = (cmd: string, args: string[]) => spawnSync(cmd, args, { encoding: 'utf8' });

test('an intact export passes, from the start of the chain and from the middle', () => {
  assert.deepEqual(verify(sampleExport()), []);
  assert.deepEqual(verify(sampleExport(41, 5)), []);
});

test('a changed field is detected, even when the export hash is recomputed', () => {
  const x = sampleExport();
  x.events[2]!.action = 'audit.erased';
  assert.match(verify(x).join('\n'), /export_sha256/);
  assert.match(verify(reseal(x)).join('\n'), /seq 3: its fields do not match its row_hash/);
});

test('a removed, reordered or foreign row is detected', () => {
  const gone = sampleExport(); gone.events.splice(1, 1); gone.segment.events = 3;
  assert.match(verify(reseal(gone)).join('\n'), /expected 2/);
  const swapped = sampleExport(); [swapped.events[1], swapped.events[2]] = [swapped.events[2]!, swapped.events[1]!];
  assert.match(verify(reseal(swapped)).join('\n'), /does not follow/);
  const foreign = sampleExport(); foreign.events[0]!.chain_id = 'b0000000-0000-0000-0000-000000000000';
  assert.match(verify(reseal(foreign)).join('\n'), /another chain/);
});

test('a rehashed forgery still breaks the link to the head the customer recorded', () => {
  const real = sampleExport();
  const forged = sampleExport();
  forged.events[3]!.action = 'forged';
  assert.match(verify(reseal(forged), real.events[3]!.row_hash!).join('\n'), /row_hash|head/);
});

test('the TypeScript CLI and the Python verifier agree on intact and tampered exports', () => {
  const good = write('good.json', { data: sampleExport(), meta: {} });
  const bad = sampleExport(); bad.events[0]!.details = '{"n":99}';
  const badFile = write('bad.json', reseal(bad));
  for (const [cmd, args] of [[process.execPath, [ts]], ['python3', ['-I', py]]] as const) {
    const ok = run(cmd, [...args, good]);
    assert.equal(ok.status, 0, ok.stdout + ok.stderr);
    assert.match(ok.stdout, /^intact: chain a0000000/);
    const no = run(cmd, [...args, badFile]);
    assert.equal(no.status, 1);
    assert.match(no.stdout, /seq 1: its fields do not match its row_hash/);
    assert.equal(run(cmd, [...args, join(dir, 'missing.json')]).status, 2);
  }
  assert.equal(execFileSync(process.execPath, [ts, good, '--expect-head', sampleExport().head.last_hash!], { encoding: 'utf8' }).startsWith('intact'), true);
});
