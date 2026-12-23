import { decodeEntities, htmlToText } from './document';
import { decodeText } from './egress';
import { CollectorFailure, CollectorRefusal } from './errors';
import type { CollectResult, Collector, CollectorContext, DueSource } from './types';

export const PAGE_MEDIA_TYPES = ['text/html', 'application/xhtml+xml'];
const LANG = /^[a-z]{2,3}(-[a-z0-9]{2,8})*$/i;

function metaContent(html: string, key: string): string | null {
  for (const m of html.matchAll(/<meta\b([^>]*)>/gi)) {
    const a = m[1]!;
    const name = /\b(?:name|property)\s*=\s*("([^"]*)"|'([^']*)')/i.exec(a);
    if (!name || (name[2] ?? name[3] ?? '').toLowerCase() !== key) continue;
    const c = /\bcontent\s*=\s*("([^"]*)"|'([^']*)')/i.exec(a);
    if (c) return decodeEntities(c[2] ?? c[3] ?? '').trim();
  }
  return null;
}

export interface ParsedPage { title: string | null; language: string | null; publishedAt: string | null; text: string; robots: string[] }

/** The parts of an HTML page a collector keeps: title, language, publication time and the visible text of its main content. */
export function parsePage(html: string): ParsedPage {
  const lang = /<html\b[^>]*\blang\s*=\s*["']?([A-Za-z0-9-]+)/i.exec(html)?.[1] ?? null;
  const title = metaContent(html, 'og:title') ?? (/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i.exec(html)?.[1] ?? null);
  const published = metaContent(html, 'article:published_time') ?? /<time\b[^>]*\bdatetime\s*=\s*["']([^"']+)["']/i.exec(html)?.[1] ?? null;
  const main = /<main\b[^>]*>([\s\S]*?)<\/main\s*>/i.exec(html)?.[1] ?? /<article\b[^>]*>([\s\S]*?)<\/article\s*>/i.exec(html)?.[1]
    ?? /<body\b[^>]*>([\s\S]*?)<\/body\s*>/i.exec(html)?.[1] ?? html;
  const withoutChrome = main.replace(/<(nav|header|footer|aside|form)\b[\s\S]*?<\/\1\s*>/gi, ' ');
  const robots = [metaContent(html, 'robots'), metaContent(html, 'thyron-collector')].filter((x): x is string => x !== null)
    .flatMap((x) => x.toLowerCase().split(',').map((y) => y.trim()));
  const t = published ? Date.parse(published) : NaN;
  return {
    title: title ? htmlToText(title).slice(0, 500) || null : null,
    language: lang && LANG.test(lang) ? lang : null,
    publishedAt: Number.isNaN(t) ? null : new Date(t).toISOString(),
    text: htmlToText(withoutChrome),
    robots,
  };
}

/**
 * Web pages of official publications: one page per source (its endpoint),
 * fetched only when robots.txt allows it and the registry entry's terms
 * permit automated collection (an entry whose terms forbid it is never
 * approved, migration 0034). A page that asks not to be archived
 * (`<meta name="robots" content="noarchive">`, `none`) is refused: THYRON
 * keeps what it collects. Links are not followed; nothing is crawled.
 */
export class WebPageCollector implements Collector {
  readonly type = 'web_page' as const;

  async collect(s: DueSource, ctx: CollectorContext): Promise<CollectResult> {
    const opts = { sourceHosts: s.allowedHosts, limiter: ctx.limiter, maxRequestsPerHour: s.maxRequestsPerHour };
    const url = ctx.fetcher.check(s.endpointUrl, opts);
    await ctx.robots.check(url, opts, ctx.meter);
    const r = await ctx.fetcher.fetch(url.toString(), { ...opts, accept: PAGE_MEDIA_TYPES, maxBytes: s.maxBytes ?? undefined, etag: s.etag, lastModified: s.lastModified },
      ctx.meter);
    if (r.notModified) return { notModified: true, documents: [], etag: r.etag ?? s.etag, lastModified: r.lastModified ?? s.lastModified };
    const html = decodeText(r.body, r.charset ?? /<meta\s+charset\s*=\s*["']?([A-Za-z0-9_.:-]+)/i.exec(r.body.subarray(0, 2048).toString('latin1'))?.[1] ?? null);
    const page = parsePage(html);
    if (page.robots.some((x) => x === 'noarchive' || x === 'none')) {
      throw new CollectorRefusal('robots_disallowed', `${url.host}${url.pathname} asks not to be archived`, r.status);
    }
    if (!page.text && !page.title) throw new CollectorFailure('parse_error', 'the page has no text', r.status);
    return {
      notModified: false,
      documents: [{ collector: 'web_page', sourceUrl: s.endpointUrl, itemUrl: r.url.toString(), itemId: null, title: page.title,
        publishedAt: page.publishedAt, language: page.language ?? s.language, text: page.text }],
      etag: r.etag, lastModified: r.lastModified,
    };
  }
}
