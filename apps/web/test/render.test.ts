import { describe, expect, it } from 'vitest';
import { SettingsError } from '../src/config';
import { LOCALES, PAGE_IDS, renderPage, renderSite, robotsTxt, securityTxt } from '../src/render';
import { ASSETS, settings } from './helpers';

const file = (files: { file: string; body: string }[], name: string) => files.find((f) => f.file === name)?.body;

describe('settings', () => {
  it('has no defaults', () => {
    const s = settings();
    expect(s.siteUrl).toBeUndefined();
    expect(s.enquiryEmail).toBeUndefined();
    expect(s.securityContact).toBeUndefined();
    expect(s.indexing).toBe(false);
    expect(s.deployment).toBe('development');
    expect(s.assuranceSummaries).toEqual([]);
    expect(s.buildDate).toBe('2026-12-23');
  });

  it('refuses unsafe or malformed values', () => {
    expect(() => settings({ THYRON_WEB_SITE_URL: 'http://example.org' })).toThrow(SettingsError);
    expect(() => settings({ THYRON_WEB_SITE_URL: 'https://example.org/path' })).toThrow(SettingsError);
    expect(() => settings({ THYRON_WEB_INDEXING: 'allow' })).toThrow(SettingsError);
    expect(() => settings({ THYRON_WEB_INDEXING: 'yes', THYRON_WEB_SITE_URL: 'https://example.org' })).toThrow(SettingsError);
    expect(() => settings({ THYRON_WEB_ENQUIRY_EMAIL: 'a"b@example.org' })).toThrow(SettingsError);
    expect(() => settings({ THYRON_WEB_SECURITY_CONTACT: 'javascript:alert(1)' })).toThrow(SettingsError);
    expect(settings({ THYRON_WEB_SITE_URL: 'https://example.org/' }).siteUrl).toBe('https://example.org');
  });
});

describe('pages', () => {
  it('marks every page with its language and direction', () => {
    expect(renderPage(settings(), ASSETS, 'ar', 'home')).toMatch(/<html lang="ar" dir="rtl">/);
    expect(renderPage(settings(), ASSETS, 'fr', 'platform')).toMatch(/<html lang="fr" dir="ltr">/);
    expect(renderPage(settings(), ASSETS, 'en', 'trust')).toMatch(/<html lang="en" dir="ltr">/);
  });

  it('is not indexable unless indexing is allowed, and canonical only with a site URL', () => {
    const preview = renderPage(settings(), ASSETS, 'en', 'platform');
    expect(preview).toContain('<meta name="robots" content="noindex, nofollow"/>');
    expect(preview).not.toContain('rel="canonical"');
    expect(preview).toContain('<link rel="alternate" hrefLang="x-default" href="/en/platform/"/>');
    const live = renderPage(settings({ THYRON_WEB_SITE_URL: 'https://site.test', THYRON_WEB_INDEXING: 'allow' }), ASSETS, 'fr', 'platform');
    expect(live).toContain('<meta name="robots" content="index, follow"/>');
    expect(live).toContain('<link rel="canonical" href="https://site.test/fr/platform/"/>');
    expect(live).toContain('<link rel="alternate" hrefLang="ar" href="https://site.test/ar/platform/"/>');
    expect(live).toContain('<meta property="og:image" content="https://site.test/assets/thyron-card.test.png"/>');
  });

  it('gives each page its own title (unique within its language) and a description', () => {
    const titles = new Set<string>();
    for (const { file: f, body } of renderSite(settings(), ASSETS)) {
      if (!f.endsWith('.html')) continue;
      const t = /<title>([^<]+)<\/title>/.exec(body)?.[1];
      expect(t, f).toBeTruthy();
      expect(body, f).toMatch(/<meta name="description" content="[^"]{40,}"/);
      titles.add(`${f.split('/')[0]}|${t}`);
    }
    expect(titles.size).toBe(2 + LOCALES.length * PAGE_IDS.length);
  });

  it('shows the enquiry address only when it is configured', () => {
    const without = renderPage(settings(), ASSETS, 'en', 'contact');
    expect(without).toContain('Enquiries are handled by the THYRON team');
    expect(without).not.toContain('mailto:');
    const withAddr = renderPage(settings({ THYRON_WEB_ENQUIRY_EMAIL: 'enquiries@thyron.example' }), ASSETS, 'ar', 'contact');
    expect(withAddr).toContain('href="mailto:enquiries@thyron.example"');
  });

  it('marks the legal pages as drafts pending legal review, in every language', () => {
    for (const [l, phrase] of [['en', 'Draft pending legal review'], ['fr', 'Projet en attente de relecture juridique'], ['ar', 'مسودة بانتظار المراجعة القانونية']] as const) {
      for (const p of ['privacy', 'terms', 'accessibility', 'cookies'] as const) {
        expect(renderPage(settings(), ASSETS, l, p), `${l}/${p}`).toContain(phrase);
      }
      expect(renderPage(settings(), ASSETS, l, 'platform')).not.toContain(phrase);
    }
  });

  it('formats the draft date in the reader’s language', () => {
    expect(renderPage(settings(), ASSETS, 'en', 'privacy')).toContain('23 December 2026');
    expect(renderPage(settings(), ASSETS, 'fr', 'privacy')).toContain('23 décembre 2026');
  });
});

describe('robots, sitemap and security.txt', () => {
  it('disallows crawling unless indexing is allowed', () => {
    expect(robotsTxt(settings())).toBe('User-agent: *\nDisallow: /\n');
    expect(robotsTxt(settings({ THYRON_WEB_SITE_URL: 'https://site.test', THYRON_WEB_INDEXING: 'allow' }))).toContain('Sitemap: https://site.test/sitemap.xml');
  });

  it('writes a sitemap only with a site URL and security.txt only with a security contact', () => {
    const plain = renderSite(settings(), ASSETS);
    expect(file(plain, 'sitemap.xml')).toBeUndefined();
    expect(file(plain, '.well-known/security.txt')).toBeUndefined();
    const s = settings({ THYRON_WEB_SECURITY_CONTACT: 'mailto:security@thyron.example', THYRON_WEB_SITE_URL: 'https://site.test', THYRON_WEB_DEPLOYMENT: 'production' });
    expect(securityTxt(s)).toBe('Contact: mailto:security@thyron.example\nExpires: 2027-12-23T00:00:00.000Z\nPreferred-Languages: en, fr, ar\n'
      + 'Policy: https://site.test/en/trust-centre/vulnerability-disclosure/\nCanonical: https://site.test/.well-known/security.txt\n');
    expect(file(renderSite(s, ASSETS), '.well-known/security.txt')).toBe(securityTxt(s));
    expect(renderPage(s, ASSETS, 'en', 'trust')).toContain('href="mailto:security@thyron.example"');
    expect(renderPage(s, ASSETS, 'ar', 'vulnerability-disclosure')).toContain('href="mailto:security@thyron.example"');
  });

  it('security.txt comes from the deployment: required in production, absent in development, never invented (M22)', () => {
    expect(() => settings({ THYRON_WEB_DEPLOYMENT: 'production' })).toThrow(/THYRON_WEB_SECURITY_CONTACT/);
    expect(() => settings({ THYRON_WEB_DEPLOYMENT: 'staging' })).toThrow(SettingsError);
    for (const env of [{ THYRON_WEB_DEPLOYMENT: 'development' }, {}] as Record<string, string>[]) {
      const dev = settings({ ...env, THYRON_WEB_SECURITY_CONTACT: 'mailto:security@thyron.example', THYRON_WEB_SITE_URL: 'https://site.test' });
      expect(dev.securityContact).toBeUndefined();
      expect(securityTxt(dev)).toBeUndefined();
      const files = renderSite(dev, ASSETS);
      expect(file(files, '.well-known/security.txt')).toBeUndefined();
      expect(files.some((f) => f.body.includes('security@thyron.example'))).toBe(false);
    }
  });
});
