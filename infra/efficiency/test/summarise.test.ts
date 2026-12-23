import assert from 'node:assert/strict';
import { it } from 'node:test';
import { mib, parseEnv, resources } from '../summarise.ts';

it('reads docker stats: memory units, replicas summed per sample, services by name', () => {
  assert.equal(mib('512MiB / 1GiB'), 512);
  assert.equal(mib('1.5GiB / 4GiB'), 1536);
  const line = (t: number, Name: string, cpu: string, mem: string) => JSON.stringify({ t, s: { Name, CPUPerc: cpu, MemUsage: mem } });
  const r = resources([
    line(1, 'thyron-efficiency-worker-1', '50%', '100MiB / 1GiB'), line(1, 'thyron-efficiency-worker-2', '30%', '120MiB / 1GiB'),
    line(2, 'thyron-efficiency-worker-1', '10%', '100MiB / 1GiB'), line(2, 'thyron-efficiency-worker-2', '10%', '100MiB / 1GiB'),
    line(1, 'thyron-efficiency-synthetic-model-1', '5%', '40MiB / 1GiB'), 'not json',
  ]);
  const w = r.get('worker')!;
  assert.equal(w.replicas, 2);
  assert.ok(Math.abs(w.cpuPeak - 0.8) < 1e-9);
  assert.ok(Math.abs(w.cpuMean - 0.5) < 1e-9);
  assert.equal(w.memPeak, 220);
  assert.ok(r.has('synthetic-model'));
});

it('reads the environment file', () => {
  assert.deepEqual(parseEnv('run_id=x\nEFF_TENANTS=10\n'), { run_id: 'x', EFF_TENANTS: '10' });
});
