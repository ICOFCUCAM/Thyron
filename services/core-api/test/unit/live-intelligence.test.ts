import { parseDateRange } from '../../src/http/date-range';
import {
  checkProposedEntities, clusterLabel, credibilityScore, extractByRules, hamming, NEAR_DUPLICATE_BITS, primaryLanguage, sameNarrative, sharedTerms, simhash,
  similarity, terms,
} from '../../src/intelligence/enrichment';
import { LIVE_READERS, liveKindsFor, sseFrame } from '../../src/intelligence/live';
import { SEARCH_KINDS, SEARCHERS, searchKindsFor } from '../../src/intelligence/search.controller';

// M21 workstream A: the pure parts of live updates, search and enrichment.
const GAZETTEER = [
  { name: 'Testland', country_code: 'ZZ', jurisdiction_code: null },
  { name: 'North Testland', country_code: 'ZZ', jurisdiction_code: 'ZZ-N' },
  { name: 'Côte d’Ivoire', country_code: 'CI', jurisdiction_code: null },
];

describe('live stream helpers', () => {
  it('give each role the kinds whose list it may read', () => {
    expect(liveKindsFor(['analyst'])).toEqual(['alert', 'observation', 'incident', 'case']);
    expect(liveKindsFor(['compliance_officer'])).toEqual(['observation']);
    expect(liveKindsFor(['auditor'])).toEqual(['incident']);
    expect(liveKindsFor(['evidence_custodian'])).toEqual(['case']);
    expect(liveKindsFor(['content_creator', 'tenant_owner'])).toEqual([]);
    expect(LIVE_READERS).not.toContain('content_creator');
  });

  it('frame an event with identifiers and a change type only', () => {
    const f = sseFrame(42, { kind: 'alert', change: 'updated', id: '7d0a3c3e-1b6e-4e8d-9a59-2f9f0c1b2a01' });
    expect(f).toBe('id: 42\nevent: change\ndata: {"seq":42,"kind":"alert","change":"updated","id":"7d0a3c3e-1b6e-4e8d-9a59-2f9f0c1b2a01"}\n\n');
    expect(f.endsWith('\n\n')).toBe(true);
  });
});

describe('search kinds', () => {
  it('follow the list endpoints\' roles', () => {
    expect(searchKindsFor(['content_creator'])).toEqual(['content']);
    expect(searchKindsFor(['analyst'])).toEqual(['alert', 'observation', 'incident', 'case', 'source']);
    expect(searchKindsFor(['auditor'])).toEqual(['incident', 'content']);
    expect(searchKindsFor(['evidence_custodian'])).toEqual(['case']);
    expect(searchKindsFor(['national_admin'])).toEqual([]);
    expect(SEARCHERS.length).toBe(new Set(Object.values(SEARCH_KINDS).flatMap((k) => k.roles)).size);
  });
});

describe('date ranges', () => {
  it('read dates as the start of the day in UTC and date-times with their offset', () => {
    expect(parseDateRange({})).toEqual({ from: null, to: null });
    expect(parseDateRange({ from: '2026-12-01', to: '2026-12-24T12:00:00+03:00' })).toEqual({ from: '2026-12-01T00:00:00.000Z', to: '2026-12-24T09:00:00.000Z' });
  });
  it('refuse a time without an offset, a non-date and an empty period', () => {
    expect(() => parseDateRange({ from: '2026-12-01T10:00:00' })).toThrow();
    expect(() => parseDateRange({ from: 'yesterday' })).toThrow();
    expect(() => parseDateRange({ from: '2026-02-30' })).not.toThrow();   // rolled over by Date, still a date
    expect(() => parseDateRange({ from: '2026-12-02', to: '2026-12-01' })).toThrow();
    expect(() => parseDateRange({ from: '2026-12-01', to: '2026-12-01' })).toThrow();
  });
});

describe('terms and fingerprints', () => {
  it('drop stop words only in languages with a list, and never assume a language', () => {
    expect(primaryLanguage('fr-CA')).toBe('fr');
    expect(primaryLanguage(null)).toBeNull();
    expect(terms('The water in the reservoir is poisoned', 'en')).toEqual(['water', 'reservoir', 'poisoned']);
    expect(terms('L’eau du réservoir est empoisonnée', 'fr')).toEqual(expect.arrayContaining(['réservoir', 'empoisonnée']));
    expect(terms('the water', null)).toEqual(expect.arrayContaining(['the', 'water']));
  });

  it('put near duplicates within a few bits and different texts far apart', () => {
    const a = simhash('Officials confirm the reservoir water poisoned rumour spreading online is false');
    const b = simhash('Officials confirm the reservoir water poisoned rumour spreading online is false!');
    const c = simhash('The national football team won the regional cup on Sunday evening');
    expect(hamming(a, b)).toBeLessThanOrEqual(NEAR_DUPLICATE_BITS);
    expect(hamming(a, c)).toBeGreaterThan(NEAR_DUPLICATE_BITS);
    expect(typeof a).toBe('bigint');
    expect(a >= -(2n ** 63n) && a < 2n ** 63n).toBe(true);   // fits a PostgreSQL bigint
  });

  it('group narratives by shared terms and explain them', () => {
    const x = ['reservoir', 'water', 'poisoned', 'rumour'];
    const y = ['reservoir', 'water', 'poisoned', 'false', 'officials'];
    const z = ['football', 'cup', 'water'];
    expect(similarity(x, y)).toBeCloseTo(3 / 6);
    expect(sameNarrative(x, y)).toBe(true);
    expect(sameNarrative(x, z)).toBe(false);
    expect(sharedTerms([x, y])).toEqual(['reservoir', 'water', 'poisoned']);
    expect(clusterLabel(['reservoir', 'water', 'poisoned', 'rumour'])).toBe('reservoir · water · poisoned');
  });
});

describe('entities by rules', () => {
  it('find places from the gazetteer (longest first), organisations by their form, and people only after a title', () => {
    const e = extractByRules('Dr Jane Example of the Testland Water Authority spoke in North Testland. The Ministry of Health agreed.', GAZETTEER);
    expect(e).toEqual(expect.arrayContaining([
      { entity_type: 'person', value: 'Jane Example', country_code: null, jurisdiction_code: null, personal_data: true },
      expect.objectContaining({ entity_type: 'organisation', value: 'Testland Water Authority', personal_data: false }),
      expect.objectContaining({ entity_type: 'organisation', value: 'Ministry of Health' }),
      { entity_type: 'place', value: 'North Testland', country_code: 'ZZ', jurisdiction_code: 'ZZ-N', personal_data: false },
    ]));
    // "North Testland" is not also counted as "Testland" (which the organisation's name does mention).
    expect(e.filter((x) => x.entity_type === 'place').map((x) => x.value)).toEqual(['North Testland', 'Testland']);
    expect(extractByRules('Rain in North Testland', GAZETTEER).map((x) => x.value)).toEqual(['North Testland']);
    expect(extractByRules('Water shortages reported', GAZETTEER)).toEqual([]);
  });

  it('read French titles and places with apostrophes', () => {
    const e = extractByRules('M. Paul Exemple a parlé en Côte d’Ivoire.', GAZETTEER);
    expect(e).toEqual(expect.arrayContaining([
      expect.objectContaining({ entity_type: 'person', value: 'Paul Exemple', personal_data: true }),
      expect.objectContaining({ entity_type: 'place', country_code: 'CI' }),
    ]));
  });

  it('keep only what a model proposes that is written in the text, people always flagged as personal data', () => {
    const text = 'Dr Jane Example visited Testland.';
    const out = checkProposedEntities([{ type: 'person', value: 'Jane Example' }, { type: 'place', value: 'Testland' }, { type: 'place', value: 'Atlantis' },
      { type: 'weapon', value: 'x' }, { type: 'organisation', value: '  ' }], GAZETTEER, text);
    expect(out).toEqual([
      { entity_type: 'person', value: 'Jane Example', country_code: null, jurisdiction_code: null, personal_data: true },
      { entity_type: 'place', value: 'Testland', country_code: 'ZZ', jurisdiction_code: null, personal_data: false },
    ]);
  });
});

describe('source credibility', () => {
  it('starts from the reliability grade and explains every adjustment', () => {
    const fresh = credibilityScore({ reliability: 'B', observations: 2, duplicatesOfOthers: 0, meanCredibility: null, falsePositives: 0 });
    expect(fresh.score).toBe(75);
    expect(fresh.reasons.map((r) => r.code)).toEqual(expect.arrayContaining(['reliability', 'little_history']));
    const copier = credibilityScore({ reliability: 'B', observations: 20, duplicatesOfOthers: 10, meanCredibility: 3.5, falsePositives: 2 });
    expect(copier.score).toBe(75 - 20 - 6);
    expect(copier.reasons.find((r) => r.code === 'copied_content')?.effect).toBe(-20);
    expect(credibilityScore({ reliability: null, observations: 0, duplicatesOfOthers: 0, meanCredibility: null, falsePositives: 0 }).score).toBe(50);
    const worst = credibilityScore({ reliability: 'E', observations: 50, duplicatesOfOthers: 50, meanCredibility: 6, falsePositives: 20 });
    expect(worst.score).toBe(0);
  });
});
