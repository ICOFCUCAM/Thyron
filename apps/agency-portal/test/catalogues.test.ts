import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { compareCatalogues } from '@thyron/web-core';
import { uiCatalogues } from '@thyron/ui';
import { IntlMessageFormat } from 'intl-messageformat';
import { describe, expect, it } from 'vitest';
import { appCatalogues, appCatalogueStatus } from '../src/messages/index.js';

const SRC = join(__dirname, '..', 'src');
const en = appCatalogues.en!;

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? sources(p) : /\.tsx?$/.test(n) ? [readFileSync(p, 'utf8')] : [];
  });
}

function tenantTypes(): string[] {
  const sql = readFileSync(join(__dirname, '../../../database/migrations/0003_identity_organisation.sql'), 'utf8');
  const list = /tenant_type\s+text NOT NULL CHECK \(tenant_type IN \(([^)]*)\)/.exec(sql)?.[1] ?? '';
  return [...list.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]!);
}

describe('the agency portal catalogues', () => {
  for (const [language, catalogue] of Object.entries(appCatalogues)) {
    if (language === 'en') continue;
    it(`${language}: every English key exists with the same ICU arguments, or is reported for a beta language`, () => {
      const r = compareCatalogues(en, catalogue, language);
      expect(r.argumentMismatch).toEqual([]);
      expect(r.extra).toEqual([]);
      if (appCatalogueStatus[language] === 'beta') {
        if (r.missing.length) console.warn(`[catalogue] ${language} (beta) lacks ${r.missing.length} keys, shown in English: ${r.missing.join(', ')}`);
      } else {
        expect(r.missing).toEqual([]);
      }
    });
  }

  it('every message is valid ICU in its language', () => {
    const bad: string[] = [];
    for (const [language, catalogue] of Object.entries(appCatalogues)) {
      for (const [k, v] of Object.entries(catalogue)) {
        try { new IntlMessageFormat(v, language); } catch (e) { bad.push(`${language} ${k}: ${(e as Error).message}`); }
      }
    }
    expect(bad).toEqual([]);
  });

  it('every literal key the source uses exists in English (in this application or the design system)', () => {
    const used = new Set<string>();
    for (const src of sources(SRC)) for (const m of src.matchAll(/\bt\(\s*'((?:app|ui)\.[a-zA-Z0-9_.]+)'/g)) used.add(m[1]!);
    const known = new Set([...Object.keys(en), ...Object.keys(uiCatalogues.en!)]);
    expect([...used].filter((k) => !known.has(k))).toEqual([]);
    expect(used.size).toBeGreaterThan(200);
  });

  it('every key built from a contract value exists in English', async () => {
    const { parse } = await import('yaml');
    const doc = parse(readFileSync(join(__dirname, '../../../packages/contracts/openapi/thyron-api-v1.yaml'), 'utf8')) as { components: { schemas: Record<string, { properties?: Record<string, { enum?: string[] }> }> } };
    const s = doc.components.schemas;
    const families: [string, string[] | undefined][] = [
      ['app.role', s.Membership?.properties?.role_code?.enum],
      ['app.orgType', s.Organisation?.properties?.organisation_type?.enum],
      ['app.accountType', s.SocialAccount?.properties?.account_type?.enum],
      ['app.responsibility', s.ClientEngagement?.properties?.content_responsibility?.enum],
      ['app.limitScope', s.PlatformRateLimit?.properties?.scope?.enum],
      // The contract types tenant_type as a string; the database lists the values.
      ['app.tenantType', tenantTypes()],
    ];
    const missing: string[] = [];
    for (const [prefix, values] of families) {
      expect(values?.length, `${prefix}: the values were not found`).toBeGreaterThan(1);
      for (const v of values ?? []) if (!(`${prefix}.${v}` in en)) missing.push(`${prefix}.${v}`);
    }
    expect(missing).toEqual([]);
  });
});
