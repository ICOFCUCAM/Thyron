// node --test tools/perf/ : the bundle-budget checker (M22 workstream C).
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { analyse, check, staticImports } from './check-bundles.mjs';

test('static imports are followed, dynamic imports are not', () => {
  const code = 'import{a as b}from"./shared-1.js";import"./side-2.js";export{c}from"./re-3.js";const x=()=>import("./lazy-4.js");';
  assert.deepEqual(staticImports(code), ['./shared-1.js', './side-2.js', './re-3.js']);
});

test('the first page is the entry, its static imports and its style sheets; the rest is lazy', () => {
  const dist = mkdtempSync(join(tmpdir(), 'thyron-budget-'));
  try {
    mkdirSync(join(dist, 'assets'));
    writeFileSync(join(dist, 'index.html'), '<script type="module" crossorigin src="/assets/index-1.js"></script><link rel="stylesheet" crossorigin href="/assets/index-1.css">');
    writeFileSync(join(dist, 'assets', 'index-1.js'), `import"./shared-1.js";const l=()=>import("./Screen-1.js");${'x'.repeat(5000)}`);
    writeFileSync(join(dist, 'assets', 'shared-1.js'), 'export const s=1;');
    writeFileSync(join(dist, 'assets', 'Screen-1.js'), `export const S=${JSON.stringify(Array.from({ length: 4000 }, (_, i) => i))};`);
    writeFileSync(join(dist, 'assets', 'index-1.css'), 'a{color:red}');
    const r = analyse(dist);
    assert.equal(r.initialFiles, 2);
    assert.equal(r.lazyChunks, 1);
    assert.equal(r.largestLazyFile, 'assets/Screen-1.js');
    assert.ok(r.largestLazyChunk > r.initialJs, 'the large array is in the lazy chunk');
    const budgets = { apps: { demo: { size: { initialJs: 0.01, initialCss: 10, largestLazyChunk: 100 } } } };
    assert.deepEqual(check(budgets, { demo: r }).length, 1);
    assert.match(check(budgets, { demo: r })[0], /demo: initialJs .* over the budget of 0.01 kB/);
  } finally {
    rmSync(dist, { recursive: true, force: true });
  }
});
