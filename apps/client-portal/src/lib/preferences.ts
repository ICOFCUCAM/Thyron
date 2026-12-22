/**
 * The user's own choices of language and time zone. The API has no route to
 * keep them (see README, gap G-2), so they stay in this browser, per user,
 * and hold nothing secret. They are only ever applied within what the
 * national environment offers.
 */
export interface Preferences { language?: string; timeZone?: string }

const PREFIX = 'thyron.client-portal.preferences.';

function store(): Storage | null {
  try { return globalThis.localStorage ?? null; } catch { return null; }
}

export function loadPreferences(subject: string | null): Preferences {
  const s = store();
  if (!s || !subject) return {};
  try {
    const v = JSON.parse(s.getItem(PREFIX + subject) ?? '{}') as unknown;
    if (!v || typeof v !== 'object') return {};
    const o = v as Record<string, unknown>;
    return {
      ...(typeof o.language === 'string' ? { language: o.language } : {}),
      ...(typeof o.timeZone === 'string' ? { timeZone: o.timeZone } : {}),
    };
  } catch { return {}; }
}

export function savePreferences(subject: string | null, p: Preferences): void {
  const s = store();
  if (!s || !subject) return;
  try { s.setItem(PREFIX + subject, JSON.stringify(p)); } catch { /* storage full or refused: the choice lasts for this page only */ }
}
