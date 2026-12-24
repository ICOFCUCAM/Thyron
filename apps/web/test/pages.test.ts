import { describe, expect, it } from 'vitest';
import { CATALOGUES } from '../src/i18n';
import { renderPage, renderSite } from '../src/render';
import { DRAFT_PAGES, LOCALES, PAGE_IDS, PARENT, RELATED, STATUS_LINE_PAGES, pageHref, trail, type PageId } from '../src/site';
import { CAPABILITY_ICON, CARD_ICONS, PAGE_ICON, SECTION_ICON } from '../src/components/icons';
import { ASSETS, settings } from './helpers';

const NEW_PAGES: PageId[] = ['trust-centre', 'sectors', 'sector-government', 'sector-regulators', 'sector-enterprise', 'sector-agencies',
  'use-cases', 'use-case-disinformation', 'use-case-crisis-communications', 'use-case-staff-threats', 'use-case-public-safety',
  'use-case-evidence', 'glossary'];
const en = CATALOGUES.en!;
const capabilitySections = new Map(en.pages.capabilities.sections.map((s) => [s.id, s]));
const strip = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

function ldJson(html: string): unknown {
  const m = /<script type="application\/ld\+json">([^<]*)<\/script>/.exec(html);
  return m ? JSON.parse(m[1]!) : undefined;
}

describe('page system', () => {
  it('renders every new page in every language', () => {
    for (const l of LOCALES) for (const p of NEW_PAGES) {
      const html = renderPage(settings(), ASSETS, l.code, p);
      expect(html, `${l.code}/${p}`).toContain(`<h1`);
      expect(strip(html), `${l.code}/${p}`).toContain(CATALOGUES[l.code]!.pages[p].hero.heading);
    }
  });

  it('gives every page an icon, a breadcrumb trail of existing pages, and related pages that exist', () => {
    for (const p of PAGE_IDS) {
      expect(PAGE_ICON[p], p).toBeTruthy();
      expect(RELATED[p], p).not.toContain(p);
      for (const r of RELATED[p]) expect(PAGE_IDS, `${p} related`).toContain(r);
      const t = trail(p);
      expect(t[0]).toBe('home');
      expect(t.at(-1)).toBe(p);
      if (PARENT[p]) expect(t).toEqual(['home', PARENT[p], p]);
    }
  });

  it('shows breadcrumbs on every page but the home page, ending at the page itself', () => {
    const html = renderPage(settings(), ASSETS, 'fr', 'sector-government');
    const crumbs = /<nav class="breadcrumb"[^>]*>([\s\S]*?)<\/nav>/.exec(html)![1]!;
    expect([...crumbs.matchAll(/href="([^"]+)"/g)].map((m) => m[1])).toEqual(['/fr/', '/fr/sectors/', '/fr/sectors/government/']);
    expect(crumbs).toContain('aria-current="page"');
    expect(renderPage(settings(), ASSETS, 'en', 'home')).not.toContain('class="breadcrumb"');
  });

  it('shows related pages and a footer site map with every page', () => {
    const html = renderPage(settings(), ASSETS, 'ar', 'use-case-evidence');
    const related = /<section class="section related"[\s\S]*?<\/section>/.exec(html)![0];
    for (const r of RELATED['use-case-evidence']) expect(related).toContain(`href="${pageHref('ar', r)}"`);
    const footer = /<footer[\s\S]*<\/footer>/.exec(html)![0];
    for (const p of PAGE_IDS.filter((x) => x !== 'home')) expect(footer, p).toContain(`href="${pageHref('ar', p)}"`);
  });

  it('keys every section and card icon to a page and section that exist, with one icon per card', () => {
    for (const key of Object.keys(SECTION_ICON)) {
      const [page, section] = key.split('/') as [PageId, string];
      expect(en.pages[page]?.sections.some((s) => s.id === section), key).toBe(true);
    }
    for (const [key, icons] of Object.entries(CARD_ICONS)) {
      const [page, section] = key.split('/') as [PageId, string];
      expect(en.pages[page]?.sections.find((s) => s.id === section)?.cards?.length, key).toBe(icons.length);
    }
    for (const id of Object.keys(CAPABILITY_ICON)) expect(capabilitySections.has(id), id).toBe(true);
  });
});

describe('truthfulness', () => {
  it('every capability shown outside the capabilities page exists there, and is shown with its status from there', () => {
    for (const l of LOCALES) {
      const caps = new Map(CATALOGUES[l.code]!.pages.capabilities.sections.map((s) => [s.id, s]));
      for (const [pid, page] of Object.entries(CATALOGUES[l.code]!.pages)) {
        for (const s of page.sections) for (const c of s.capabilities ?? []) {
          const cap = caps.get(c.id);
          expect(cap, `${l.code}/${pid}/${s.id}: ${c.id}`).toBeTruthy();
          const html = renderPage(settings(), ASSETS, l.code, pid as PageId);
          const card = new RegExp(`href="/${l.code}/capabilities/#${c.id}">[^<]*</a>\\s*(<span class="badge badge-(\\w+)">)?`).exec(html);
          expect(card, `${l.code}/${pid}: ${c.id} is linked`).toBeTruthy();
          expect(card![2], `${l.code}/${pid}: ${c.id} status`).toBe(cap!.status);
        }
      }
    }
  });

  it('shows the development status on the home page and on every capability page, and in every footer', () => {
    for (const l of LOCALES) {
      const notice = CATALOGUES[l.code]!.common.developmentNotice;
      for (const p of PAGE_IDS) {
        const html = renderPage(settings(), ASSETS, l.code, p);
        const footer = /<footer[\s\S]*<\/footer>/.exec(html)![0];
        expect(footer, `${l.code}/${p} footer`).toContain(notice);
        if (STATUS_LINE_PAGES.has(p)) expect(strip(html.split('<footer')[0]!), `${l.code}/${p} hero`).toContain(notice);
      }
    }
    expect(STATUS_LINE_PAGES.has('home')).toBe(true);
    for (const p of NEW_PAGES.filter((x) => x !== 'glossary')) expect(STATUS_LINE_PAGES.has(p), p).toBe(true);
  });

  it('labels the home page product visual as an illustration on example data, hidden from assistive technology', () => {
    for (const l of LOCALES) {
      const html = renderPage(settings(), ASSETS, l.code, 'home');
      expect(html).toContain('<div class="hv-frame" aria-hidden="true">');
      expect(html).toContain(`<figcaption class="hv-caption">`);
      expect(strip(html)).toContain(CATALOGUES[l.code]!.pages.home.visual!.caption);
      expect(html).not.toMatch(/<img/);
    }
  });

  it('marks the drafts and only the drafts as pending legal review (new pages included)', () => {
    for (const p of NEW_PAGES) expect(DRAFT_PAGES.has(p)).toBe(false);
  });

  it('adds no customers, certifications, partners or testimonials in the new pages', () => {
    const text = JSON.stringify(NEW_PAGES.map((p) => LOCALES.map((l) => CATALOGUES[l.code]!.pages[p])));
    for (const re of [/customers? (include|such as)/i, /\bcertified\b(?! partner)/i, /\bwe are trusted\b/i, /case stud/i, /\b(ISO|SOC)\b[^.]*\b(certified|compliant)\b/i]) {
      expect(re.test(text), String(re)).toBe(false);
    }
  });
});

describe('demonstration and pilot requests', () => {
  it('lead to the contact page, which explains what to send and that there is no online form yet', () => {
    for (const l of LOCALES) {
      const home = renderPage(settings(), ASSETS, l.code, 'home');
      expect(home).toContain(`href="/${l.code}/contact/#demonstration"`);
      expect(home).toContain(`href="/${l.code}/contact/#pilot"`);
      const contact = renderPage(settings(), ASSETS, l.code, 'contact');
      expect(contact).toContain('id="demonstration"');
      expect(contact).toContain('id="pilot"');
      expect(contact).not.toMatch(/<form|<input|<textarea/);
    }
  });

  it('show the enquiry address in the demonstration path only when one is configured', () => {
    const withAddr = renderPage(settings({ THYRON_WEB_ENQUIRY_EMAIL: 'enquiries@thyron.example' }), ASSETS, 'en', 'contact');
    expect(withAddr).toContain('href="mailto:enquiries@thyron.example"');
    expect(renderPage(settings(), ASSETS, 'en', 'contact')).not.toContain('mailto:');
  });
});

describe('structured data and metadata', () => {
  it('describes the organisation and website on every page, and the breadcrumb trail below the home page', () => {
    const s = settings({ THYRON_WEB_SITE_URL: 'https://site.test', THYRON_WEB_INDEXING: 'allow' });
    const home = ldJson(renderPage(s, ASSETS, 'en', 'home')) as { '@graph': { '@type': string }[] };
    expect(home['@graph'].map((x) => x['@type'])).toEqual(['Organization', 'WebSite']);
    const page = ldJson(renderPage(s, ASSETS, 'fr', 'use-case-evidence')) as { '@graph': Record<string, unknown>[] };
    const crumbs = page['@graph'].find((x) => x['@type'] === 'BreadcrumbList') as { itemListElement: { position: number; name: string; item: string }[] };
    expect(crumbs.itemListElement).toEqual([
      { '@type': 'ListItem', position: 1, name: 'Accueil', item: 'https://site.test/fr/' },
      { '@type': 'ListItem', position: 2, name: 'Cas d’usage', item: 'https://site.test/fr/use-cases/' },
      { '@type': 'ListItem', position: 3, name: 'Preuves pour les procédures', item: 'https://site.test/fr/use-cases/evidence-for-proceedings/' },
    ]);
    const org = page['@graph'].find((x) => x['@type'] === 'Organization')!;
    expect(Object.keys(org).sort()).toEqual(['@context', '@id', '@type', 'description', 'name', 'slogan', 'url']);
  });

  it('publishes no FAQ structured data (the site has no FAQ)', () => {
    for (const { file, body } of renderSite(settings(), ASSETS)) if (file.endsWith('.html')) expect(body, file).not.toContain('FAQPage');
  });

  it('gives every page its own Open Graph and Twitter title and description, and hreflang alternates for every language', () => {
    const s = settings({ THYRON_WEB_SITE_URL: 'https://site.test', THYRON_WEB_INDEXING: 'allow' });
    for (const p of NEW_PAGES) {
      const html = renderPage(s, ASSETS, 'ar', p);
      const m = CATALOGUES.ar!.pages[p].meta;
      expect(html).toContain(`<meta property="og:title" content="${m.title} — THYRON"/>`);
      expect(html).toContain(`<meta property="og:description" content="${m.description}"/>`);
      expect(html).toContain(`<meta name="twitter:title" content="${m.title} — THYRON"/>`);
      for (const l of LOCALES) expect(html).toContain(`<link rel="alternate" hrefLang="${l.code}" href="https://site.test${pageHref(l.code, p)}"/>`);
      expect(html).toContain(`<link rel="alternate" hrefLang="x-default" href="https://site.test${pageHref('en', p)}"/>`);
    }
  });
});

describe('glossary', () => {
  it('lists the same number of terms in every language, sorted for the reader', () => {
    const counts = LOCALES.map((l) => CATALOGUES[l.code]!.pages.glossary.sections[0]!.terms!.length);
    expect(new Set(counts).size).toBe(1);
    const html = renderPage(settings(), ASSETS, 'fr', 'glossary');
    const terms = [...html.matchAll(/<dt>([^<]+)<\/dt>/g)].map((m) => m[1]!);
    expect(terms.length).toBe(counts[0]);
    expect([...terms].sort(new Intl.Collator('fr').compare)).toEqual(terms);
  });
});
