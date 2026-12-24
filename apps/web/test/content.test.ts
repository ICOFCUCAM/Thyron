import { describe, expect, it } from 'vitest';
import { CATALOGUES } from '../src/i18n';
import { renderSite } from '../src/render';
import { ASSETS, settings } from './helpers';

/**
 * Truthfulness guards (audit 2026-12-23, part 2): the site publishes no prices
 * or financial figures, no invented customers, statistics, certifications,
 * awards or testimonials, no availability figures, no default country and no
 * personal e-mail address.
 */
const text = JSON.stringify(CATALOGUES);
const OLD_NAME = new RegExp(['civic', 'intel'].join(''), 'i');

describe('content rules', () => {
  it('never uses the old working name', () => {
    expect(OLD_NAME.test(text)).toBe(false);
  });

  it('publishes no prices, currencies or financial figures', () => {
    for (const re of [/[$€£¥]/, /\b(USD|EUR|GBP)\b/, /\d\s?(k|m|bn|million|billion|milliard|مليون|مليار)\b/i, /\d+(\.\d+)?\s?%/]) {
      const hits = text.match(new RegExp(re.source, re.flags + 'g'))?.filter((h) => !/^400\s?%$/.test(h)) ?? [];
      expect(hits, String(re)).toEqual([]);
    }
  });

  it('claims no customers, testimonials, awards, uptime or certifications held', () => {
    for (const re of [/trusted by/i, /our customers include/i, /testimonial/i, /\bawards?\b/i, /uptime/i, /\b99[.,]\d/, /\bcertified (to|against|for) ISO/i, /ISO\/IEC 27001(:2022)? certified/i, /SOC 2 (type|certified|compliant)/i]) {
      expect(re.test(text), String(re)).toBe(false);
    }
  });

  it('names no country (THYRON is global; no country is a default)', () => {
    for (const re of [/uganda|ouganda|أوغندا/i, /united states|états-unis|الولايات المتحدة/i, /ghana|غانا/i, /norway|norvège|النرويج/i]) {
      expect(re.test(text), String(re)).toBe(false);
    }
  });

  it('contains no e-mail address (the enquiry address is a build setting)', () => {
    expect(/[\w.+-]+@[\w-]+\.[\w.]+/.test(text)).toBe(false);
  });

  it('keeps the tagline and the hybrid-residency caveat in every language', () => {
    for (const m of Object.values(CATALOGUES)) {
      expect(m.common.tagline).toBe('Intelligence Before Impact');
      expect(m.pages.deployment.sections.find((s) => s.id === 'hybrid')?.note).toBeTruthy();
    }
  });

  it('renders HTML without scripts, inline styles, event handlers or third-party addresses', () => {
    for (const { file, body } of renderSite(settings(), ASSETS)) {
      if (!file.endsWith('.html')) continue;
      // The only script element is structured data (a JSON-LD data block, never run by the browser).
      const scripts = body.match(/<script[^>]*>/gi) ?? [];
      for (const tag of scripts) expect(tag, file).toBe('<script type="application/ld+json">');
      expect(body.match(/<script type="application\/ld\+json">[^<]*<\/script>/g)?.length ?? 0, file).toBe(scripts.length);
      expect(body, file).not.toMatch(/<form/i);
      expect(body, file).not.toMatch(/\sstyle=/i);
      expect(body, file).not.toMatch(/\son[a-z]+=/i);
      expect(body, file).not.toMatch(/(src|href)="(https?:)?\/\//i);
    }
  });
});
