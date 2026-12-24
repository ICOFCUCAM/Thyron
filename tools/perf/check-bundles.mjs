#!/usr/bin/env node
// Bundle-size budgets of the web applications (M22 workstream C; specification 20 §15.1).
//
//   node tools/perf/check-bundles.mjs [--json] [app ...]
//
// Reads apps/<app>/dist (build first), works out what the first page needs
// (index.html's scripts and style sheets and the entry's static imports),
// gzips each file and compares with tools/perf/budgets.json. Exits 1 when a
// budget is exceeded, 2 when a build is missing. Node standard library only.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..', '..');

export const gzipKb = (buf) => gzipSync(buf, { level: 9 }).length / 1000;

/** The static imports of an ES module chunk (not dynamic `import()`), relative to it. */
export function staticImports(code) {
  const out = new Set();
  for (const m of code.matchAll(/(?:^|[;}\s])(?:import|export)\s*(?:[\w$*{}\s,]*?\bfrom\s*)?["'](\.{1,2}\/[^"']+\.js)["']/g)) out.add(m[1]);
  return [...out];
}

/** What the first page of a built application loads, and the largest chunk it loads later. */
export function analyse(dist) {
  const html = readFileSync(join(dist, 'index.html'), 'utf8');
  const local = (u) => u.replace(/^\//, '');
  const scripts = [...html.matchAll(/<script[^>]*\bsrc="([^"]+)"/g)].map((m) => local(m[1]));
  const preloads = [...html.matchAll(/<link[^>]*rel="modulepreload"[^>]*href="([^"]+)"/g)].map((m) => local(m[1]));
  const styles = [...html.matchAll(/<link[^>]*rel="stylesheet"[^>]*href="([^"]+)"/g)].map((m) => local(m[1]));
  const initial = new Set();
  const visit = (file) => {
    if (initial.has(file) || !existsSync(join(dist, file))) return;
    initial.add(file);
    for (const imp of staticImports(readFileSync(join(dist, file), 'utf8'))) visit(join(dirname(file), imp).replace(/\\/g, '/'));
  };
  [...scripts, ...preloads].forEach(visit);
  const sizes = Object.fromEntries(readdirSync(join(dist, 'assets')).filter((f) => /\.(js|css)$/.test(f))
    .map((f) => [`assets/${f}`, gzipKb(readFileSync(join(dist, 'assets', f)))]));
  const sum = (files) => Math.round(files.reduce((a, f) => a + (sizes[f] ?? 0), 0) * 10) / 10;
  const lazy = Object.keys(sizes).filter((f) => f.endsWith('.js') && !initial.has(f));
  const largest = lazy.reduce((best, f) => (sizes[f] > (sizes[best] ?? -1) ? f : best), null);
  return {
    initialJs: sum([...initial]), initialCss: sum(styles), initialFiles: [...initial].length,
    largestLazyChunk: largest ? Math.round(sizes[largest] * 10) / 10 : 0, largestLazyFile: largest,
    lazyChunks: lazy.length, totalJs: sum(Object.keys(sizes).filter((f) => f.endsWith('.js'))),
  };
}

export function check(budgets, results) {
  const failures = [];
  for (const [app, r] of Object.entries(results)) {
    for (const [k, limit] of Object.entries(budgets.apps[app]?.size ?? {})) {
      if (r[k] > limit) failures.push(`${app}: ${k} ${r[k]} kB gzip is over the budget of ${limit} kB`);
    }
  }
  return failures;
}

function main(argv) {
  const json = argv.includes('--json');
  const budgets = JSON.parse(readFileSync(join(HERE, 'budgets.json'), 'utf8'));
  const apps = argv.filter((a) => !a.startsWith('--'));
  const results = {};
  for (const app of apps.length ? apps : Object.keys(budgets.apps)) {
    if (!budgets.apps[app]) { console.error(`no budget for ${app} in tools/perf/budgets.json`); return 2; }
    const dist = join(ROOT, 'apps', app, 'dist');
    if (!existsSync(join(dist, 'index.html'))) { console.error(`${app}: no build at ${dist} (npm run build -w apps/${app})`); return 2; }
    results[app] = analyse(dist);
  }
  const failures = check(budgets, results);
  if (json) console.log(JSON.stringify({ results, failures }, null, 2));
  else {
    for (const [app, r] of Object.entries(results)) {
      const b = budgets.apps[app].size;
      console.log(`${app}: initial JS ${r.initialJs} kB (budget ${b.initialJs}, ${r.initialFiles} files), CSS ${r.initialCss} kB (budget ${b.initialCss}), `
        + `largest lazy chunk ${r.largestLazyChunk} kB (budget ${b.largestLazyChunk}; ${r.largestLazyFile ?? 'none'}), ${r.lazyChunks} lazy chunks, all JS ${r.totalJs} kB`);
    }
    failures.forEach((f) => console.error(`over budget: ${f}`));
  }
  return failures.length ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)));
