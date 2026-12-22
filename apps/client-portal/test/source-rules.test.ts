import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { scanTree } from '../../../packages/web-core/test/support/no-defaults.js';

const ROOT = join(__dirname, '..');
const SRC = join(ROOT, 'src');

function files(dir: string, ext: RegExp): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p, ext) : ext.test(n) ? [p] : [];
  });
}

describe('source rules of the client portal', () => {
  it('no country, currency, language, time zone or region compiled in (the same scan as the packages)', () => {
    expect(scanTree(SRC, () => false)).toEqual([]);
  });

  it('the scan finds a compiled-in default', () => {
    const found = scanTree(join(ROOT, 'test', 'support'), (p) => !/support$|no-defaults-sample\.txt\.ts$/.test(p)).map((f) => f.why);
    expect(found).toEqual(['currency GHS', 'time zone Africa/Accra', 'language tag en-GH']);
  });

  it('no hard-coded user-facing text: every string comes from a catalogue', () => {
    const found: string[] = [];
    for (const f of files(SRC, /\.tsx$/)) {
      const src = readFileSync(f, 'utf8').replace(/\{\/\*[\s\S]*?\*\/\}/g, '');
      for (const m of src.matchAll(/(?<!=)>\s*([^<>{}\n]*\p{L}[^<>{}\n]*)\s*</gu)) {
        if (/[:,;()=|]/.test(m[1]!) || /^\s*(Promise|Record|Omit|Pick|Partial|Readonly|ReadonlySet|HTMLHeadingElement|HTMLDivElement|string|number|boolean|unknown)\s*$/.test(m[1]!)) continue;
        found.push(`${relative(SRC, f)}: ${m[1]!.trim()}`);
      }
      for (const m of src.matchAll(/\b(aria-label|title|placeholder|alt|label|triggerLabel|confirmLabel|caption|header)="([^"]*\p{L}[^"]*)"/gu)) found.push(`${relative(SRC, f)}: ${m[1]}="${m[2]}"`);
    }
    expect(found).toEqual([]);
  });

  it('no inline styles or scripts (the content security policy has no unsafe-inline)', () => {
    expect(files(SRC, /\.tsx$/).filter((f) => /\bstyle=\{|dangerouslySetInnerHTML/.test(readFileSync(f, 'utf8'))).map((f) => relative(SRC, f))).toEqual([]);
    const html = readFileSync(join(ROOT, 'index.html'), 'utf8');
    expect(html).not.toMatch(/<script(?![^>]*\bsrc=)/);
    expect(html).not.toMatch(/<style|style=/);
    expect(html).not.toMatch(/<html[^>]*\blang=/);
  });

  it('never keeps tokens: no token storage, and storage only for preferences and the connection state', () => {
    for (const f of files(SRC, /\.tsx?$/)) {
      const src = readFileSync(f, 'utf8');
      // Only the runtime hands the sign-in's token getter to the API client; nothing else touches a token.
      if (relative(SRC, f) !== 'app/runtime.ts') expect(src, relative(SRC, f)).not.toMatch(/getAccessToken|access_token|refresh_token|id_token/);
      if (/localStorage|sessionStorage/.test(src)) expect(['lib/preferences.ts', 'screens/Accounts.tsx']).toContain(relative(SRC, f));
    }
  });

  it('no owner-only tooling, no model identifiers, and never the old working name', () => {
    const banned = [new RegExp(['civic', 'intel'].join(''), 'i'), /claude|anthropic|gpt-\d|gemini|llama/i];
    for (const f of [...files(SRC, /\.(tsx?|json|css)$/), join(ROOT, 'index.html'), join(ROOT, 'README.md')]) {
      for (const b of banned) expect(readFileSync(f, 'utf8'), relative(ROOT, f)).not.toMatch(b);
    }
  });

  it('the operation rules are generated from the current contract', () => {
    expect(() => execFileSync(process.execPath, [join(ROOT, 'scripts/generate-operation-rules.mjs'), '--check'], { stdio: 'pipe' })).not.toThrow();
  });
});
