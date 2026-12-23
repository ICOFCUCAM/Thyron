// The requirements document and the checker's list of requirements say the same thing.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { REQUIREMENTS } from '../src/requirements.mjs';

const DOC = join(dirname(fileURLToPath(import.meta.url)), '../../../docs/identity/requirements.md');
const CHECK_WORD = { automated: 'Automated', partly: 'Partly', evidence: 'Evidence' };

it('lists the same requirements as docs/identity/requirements.md, in the same order, with the same level and kind of check', () => {
  const text = readFileSync(DOC, 'utf8');
  const sections = [...text.matchAll(/^### (IDP-\d\d) — (.+)\n\n\*\*(Must|Should)\. (Automated|Partly|Evidence)\b/gm)]
    .map((m) => ({ id: m[1], title: m[2], level: m[3].toLowerCase(), check: m[4] }));
  assert.equal(sections.length, (text.match(/^### IDP-/gm) ?? []).length, 'every requirement heading is followed by its level and kind of check');
  assert.deepEqual(sections, REQUIREMENTS.map((r) => ({ id: r.id, title: r.title, level: r.level, check: CHECK_WORD[r.check] })));
});

it('names the evidence for every requirement the checker cannot decide alone', () => {
  for (const r of REQUIREMENTS) assert.equal(r.check === 'automated', r.evidence === undefined, r.id);
});

it('ships an example profile that is valid', async () => {
  const { validateProfile } = await import('../src/check.mjs');
  const example = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../examples/profile.example.json'), 'utf8'));
  assert.deepEqual(validateProfile(example), []);
});
