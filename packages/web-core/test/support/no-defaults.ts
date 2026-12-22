// Finds a country, currency, language, time zone or data region compiled into
// source code as a default, or a use of the runtime's own default locale.
// Used by the no-defaults tests of @thyron/web-core and @thyron/ui (the same
// rule as the pilot tool's test in services/core-api).
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

export interface Finding { file: string; line: number; text: string; why: string }

const CURRENCIES = new Set(Intl.supportedValuesOf('currency'));
const TIME_ZONES = new Set(Intl.supportedValuesOf('timeZone'));
const regionNames = new Intl.DisplayNames('en', { type: 'region', fallback: 'none' });
const languageNames = new Intl.DisplayNames('en', { type: 'language', fallback: 'none' });

function isRegion(code: string): boolean {
  try { return regionNames.of(code) !== undefined; } catch { return false; }
}
function isLanguage(code: string): boolean {
  try { return languageNames.of(code) !== undefined; } catch { return false; }
}

/** The one place a language may be named: the fallback catalogue. */
const ALLOWED = [/export const FALLBACK_LANGUAGE = 'en';/];

export function scanSource(text: string, file = '<source>'): Finding[] {
  const out: Finding[] = [];
  text.split('\n').forEach((line, i) => {
    if (ALLOWED.some((a) => a.test(line))) return;
    // Comments may name examples; code may not.
    const code = line.replace(/\/\*.*?\*\//g, '').replace(/(^|\s)\/\/.*$/, '').replace(/^\s*(\/\*\*?|\*).*$/, '');
    const add = (why: string) => out.push({ file, line: i + 1, text: line.trim(), why });
    for (const m of code.matchAll(/['"`]([^'"`\n]{2,40})['"`]/g)) {
      const s = m[1]!;
      if (/^[A-Z]{3}$/.test(s) && CURRENCIES.has(s)) add(`currency ${s}`);
      if (/^[A-Z]{2}$/.test(s) && isRegion(s)) add(`country ${s}`);
      if (TIME_ZONES.has(s) || /^(Africa|America|Asia|Atlantic|Australia|Europe|Indian|Pacific|Antarctica)\//.test(s)) add(`time zone ${s}`);
      if (/^[a-z]{2,3}-[A-Z]{2}$/.test(s) || /^[a-z]{2,3}-[A-Z][a-z]{3}(-[A-Z]{2})?$/.test(s)) add(`language tag ${s}`);
      if (/^[a-z]{2,3}$/.test(s) && isLanguage(s) && /\b(lang|language|locale|locales|Intl)\b/i.test(code)) add(`language ${s}`);
      if (/^[a-z]{2}-[a-z]+-\d$/.test(s)) add(`data region ${s}`);
    }
    if (/\.toLocale(Date|Time)?String\(\s*(\)|undefined)/.test(code)) add('runtime default locale');
    if (/new Intl\.\w+\(\s*(\)|undefined|\[\s*\])/.test(code)) add('runtime default locale');
  });
  return out;
}

export function scanTree(root: string, skip: (path: string) => boolean): Finding[] {
  const out: Finding[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (skip(p)) continue;
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(ts|tsx|css)$/.test(name)) out.push(...scanSource(readFileSync(p, 'utf8'), relative(root, p)));
    }
  };
  walk(root);
  return out;
}
