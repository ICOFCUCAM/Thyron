/**
 * Display preferences of one person in one application (M20 application
 * shell): whether the side navigation is collapsed, the theme, the density,
 * which first-run checklists were dismissed. They hold nothing secret and
 * nothing about the customer's work, so they may stay in this browser.
 *
 * Tokens are never stored here (or anywhere: see auth/oidc.ts). The store
 * accepts only short keys and short values, kept per application and per
 * signed-in subject; without a subject (signed out) choices last for the
 * page only. If the browser refuses storage, the store keeps choices in
 * memory.
 */
export interface PreferenceStore {
  get(key: string): string | null;
  /** Sets a value; `null` removes it. Keys and values that break the rules below are ignored. */
  set(key: string, value: string | null): void;
}

export interface PreferenceStoreOptions {
  /** The application, e.g. `client-portal`. */
  app: string;
  /** The signed-in subject (`AuthUser.subject`); null keeps choices in memory only. */
  subject: string | null;
  /** The browser storage to use; default `localStorage` when it can be used. */
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null;
}

/** A key: lower case words separated by dots or dashes, at most 64 characters. */
export const PREFERENCE_KEY = /^[a-z][a-z0-9.-]{0,63}$/;
/** A value: at most 64 printable characters (a choice, never a document or a token). */
export const PREFERENCE_VALUE_MAX = 64;
/** At most this many keys per person and application. */
export const PREFERENCE_KEYS_MAX = 32;

function browserStorage(): PreferenceStoreOptions['storage'] {
  try { return globalThis.localStorage ?? null; } catch { return null; }
}

function valid(key: string, value: string | null): boolean {
  if (!PREFERENCE_KEY.test(key)) return false;
  if (value === null) return true;
  return value.length <= PREFERENCE_VALUE_MAX && /^[\x20-\x7e]*$/.test(value);
}

export function createPreferenceStore({ app, subject, storage }: PreferenceStoreOptions): PreferenceStore {
  const memory = new Map<string, string>();
  const backing = subject ? (storage === undefined ? browserStorage() : storage) : null;
  const name = `thyron.${app}.display.${subject ?? ''}`;

  function read(): Record<string, string> {
    if (!backing) return Object.fromEntries(memory);
    try {
      const v = JSON.parse(backing.getItem(name) ?? '{}') as unknown;
      if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
      const out: Record<string, string> = {};
      for (const [k, x] of Object.entries(v as Record<string, unknown>)) if (typeof x === 'string' && valid(k, x)) out[k] = x;
      return out;
    } catch { return Object.fromEntries(memory); }
  }

  return {
    get(key) {
      if (!PREFERENCE_KEY.test(key)) return null;
      return read()[key] ?? null;
    },
    set(key, value) {
      if (!valid(key, value)) return;
      const all = read();
      if (value === null) delete all[key]; else all[key] = value;
      if (Object.keys(all).length > PREFERENCE_KEYS_MAX) return;
      if (value === null) memory.delete(key); else memory.set(key, value);
      if (!backing) return;
      try { backing.setItem(name, JSON.stringify(all)); } catch { /* storage full or refused: the choice lasts for this page */ }
    },
  };
}

/** A store that keeps choices for the page only (tests, the gallery, signed-out pages). */
export function memoryPreferenceStore(): PreferenceStore {
  return createPreferenceStore({ app: 'memory', subject: null });
}
