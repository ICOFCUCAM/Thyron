import { describe, expect, it } from 'vitest';
import { createPreferenceStore, memoryPreferenceStore } from '../src/index.js';

function fakeStorage() {
  const m = new Map<string, string>();
  return { m, getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); }, removeItem: (k: string) => { m.delete(k); } };
}

describe('display preferences of the application shell', () => {
  it('are kept per application and per signed-in subject', () => {
    const storage = fakeStorage();
    const a = createPreferenceStore({ app: 'client-portal', subject: 'user-a', storage });
    const b = createPreferenceStore({ app: 'client-portal', subject: 'user-b', storage });
    const other = createPreferenceStore({ app: 'agency-portal', subject: 'user-a', storage });
    a.set('shell.nav', 'collapsed');
    expect(a.get('shell.nav')).toBe('collapsed');
    expect(b.get('shell.nav')).toBeNull();
    expect(other.get('shell.nav')).toBeNull();
    expect(createPreferenceStore({ app: 'client-portal', subject: 'user-a', storage }).get('shell.nav')).toBe('collapsed');
    a.set('shell.nav', null);
    expect(a.get('shell.nav')).toBeNull();
  });

  it('refuse long values, odd keys and too many keys, so nothing like a token or a document fits', () => {
    const storage = fakeStorage();
    const s = createPreferenceStore({ app: 'x', subject: 'u', storage });
    s.set('shell.theme', 'eyJhbGciOiJSUzI1NiJ9.'.repeat(5));
    s.set('Shell Theme', 'dark');
    s.set('shell.density', 'compact\n');
    expect([...storage.m.values()].join('')).not.toMatch(/eyJ|Shell Theme|compact/);
    for (let i = 0; i < 40; i++) s.set(`k${i}`, 'v');
    expect(Object.keys(JSON.parse(storage.m.get('thyron.x.display.u')!))).toHaveLength(32);
  });

  it('without a subject or with storage refused, choices last for the page only', () => {
    const storage = fakeStorage();
    const s = createPreferenceStore({ app: 'x', subject: null, storage });
    s.set('shell.theme', 'dark');
    expect(s.get('shell.theme')).toBe('dark');
    expect(storage.m.size).toBe(0);
    const refused = createPreferenceStore({ app: 'x', subject: 'u', storage: { getItem: () => { throw new Error('no'); }, setItem: () => { throw new Error('no'); }, removeItem: () => undefined } });
    refused.set('shell.theme', 'light');
    expect(refused.get('shell.theme')).toBe('light');
    const mem = memoryPreferenceStore();
    mem.set('shell.nav', 'expanded');
    expect(mem.get('shell.nav')).toBe('expanded');
  });

  it('ignore what was stored in a wrong shape', () => {
    const storage = fakeStorage();
    storage.m.set('thyron.x.display.u', '{"shell.theme":3,"shell.nav":"collapsed","BAD KEY":"x"}');
    const s = createPreferenceStore({ app: 'x', subject: 'u', storage });
    expect(s.get('shell.theme')).toBeNull();
    expect(s.get('shell.nav')).toBe('collapsed');
    storage.m.set('thyron.x.display.u', '[1,2]');
    expect(s.get('shell.nav')).toBeNull();
  });
});
