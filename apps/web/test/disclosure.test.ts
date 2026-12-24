import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { parseSummaries, SettingsError } from '../src/config';
import { CATALOGUES } from '../src/i18n';
import { renderPage } from '../src/render';
import { LOCALES, PARENT, pageHref } from '../src/site';
import { ASSETS, settings } from './helpers';

// M22 B: the vulnerability disclosure policy and the approved engagement summaries.
const dir = mkdtempSync(join(tmpdir(), 'thyron-web-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const SUMMARY = { id: 'x', kind: 'penetration_test', provider_name: 'An independent tester', starts_on: '2026-11-01', ends_on: '2026-11-20', summary_language: 'en',
  public_summary: 'An independent penetration test of the public API and the client portal was completed; every finding was fixed or is tracked.', approved_at: '2026-11-25T10:00:00Z' };
const write = (doc: unknown) => { const f = join(dir, `s-${Math.random()}.json`); writeFileSync(f, JSON.stringify(doc)); return f; };

describe('vulnerability disclosure policy', () => {
  it('exists in every language under the trust centre, as a draft pending review', () => {
    expect(PARENT['vulnerability-disclosure']).toBe('trust-centre');
    for (const l of LOCALES) {
      const html = renderPage(settings(), ASSETS, l.code, 'vulnerability-disclosure');
      expect(html).toContain(`dir="${l.dir}"`);
      expect(html).toContain(CATALOGUES[l.code]!.pages['vulnerability-disclosure'].hero.heading);
      expect(html).toContain('class="draft-banner"');
      expect(html).toContain(CATALOGUES[l.code]!.common.draftBanner);
    }
  });

  it('is linked from the trust page and the trust centre', () => {
    for (const p of ['trust', 'trust-centre'] as const) {
      expect(renderPage(settings(), ASSETS, 'fr', p)).toContain(`href="${pageHref('fr', 'vulnerability-disclosure')}"`);
    }
  });

  it('says plainly that there is no bug bounty, and shows no engagement until one is approved', () => {
    const html = renderPage(settings(), ASSETS, 'en', 'vulnerability-disclosure');
    expect(html).toContain('runs no bug bounty programme today');
    expect(html).not.toContain('independent-assessments');
    expect(renderPage(settings({ THYRON_WEB_ASSURANCE_SUMMARIES: write({ format: 'thyron.assurance-summaries/1', summaries: [] }) }), ASSETS, 'en', 'vulnerability-disclosure'))
      .not.toContain('independent-assessments');
  });

  it('shows approved summaries in their own language, from the API export', () => {
    const f = write({ data: { format: 'thyron.assurance-summaries/1', summaries: [SUMMARY] } });
    const html = renderPage(settings({ THYRON_WEB_ASSURANCE_SUMMARIES: f }), ASSETS, 'ar', 'vulnerability-disclosure');
    expect(html).toContain('id="independent-assessments"');
    expect(html).toContain('lang="en"');
    expect(html).toContain('An independent tester');
    expect(html).toContain(CATALOGUES.ar!.common.engagements.kinds.penetration_test);
  });

  it('refuses a summaries file that is not complete, rather than show anything doubtful', () => {
    expect(() => parseSummaries('not json')).toThrow(SettingsError);
    expect(() => parseSummaries(JSON.stringify({ format: 'other', summaries: [] }))).toThrow(SettingsError);
    expect(() => parseSummaries(JSON.stringify({ format: 'thyron.assurance-summaries/1', summaries: [{ ...SUMMARY, public_summary: 'too short' }] }))).toThrow(SettingsError);
    expect(() => settings({ THYRON_WEB_ASSURANCE_SUMMARIES: join(dir, 'absent.json') })).toThrow(SettingsError);
  });
});
