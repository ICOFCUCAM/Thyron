import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { scanSource, scanTree } from './support/no-defaults.js';

describe('no country, currency, language, time zone or region compiled in', () => {
  it('the scanner finds each kind of default', () => {
    const sample = [
      "const currency = 'USD';", "const country = 'US';", "const tz = 'America/New_York';", "const lang = 'en-US';",
      "new Intl.NumberFormat('fr', {})", "const region = 'us-east-1';", 'd.toLocaleDateString()', 'new Intl.DateTimeFormat()',
    ].join('\n');
    expect(scanSource(sample).map((f) => f.why)).toEqual([
      'currency USD', 'country US', 'time zone America/New_York', 'language tag en-US', 'language fr', 'data region us-east-1',
      'runtime default locale', 'runtime default locale',
    ]);
    expect(scanSource("export const FALLBACK_LANGUAGE = 'en';\nconst m = 'GET';\nconst id = 'id';")).toEqual([]);
  });

  it('src of @thyron/web-core holds none (generated contract types excepted)', () => {
    const root = join(__dirname, '..', 'src');
    expect(scanTree(root, (p) => p.includes(join('api', 'generated')))).toEqual([]);
  });
});
