import { decodeEntities, htmlToText, type CollectedDocument } from './document';
import { decodeText } from './egress';
import { CollectorFailure } from './errors';
import { MAX_ITEMS_PER_RUN, type CollectResult, type Collector, type CollectorContext, type DueSource } from './types';

export const FEED_MEDIA_TYPES = ['application/rss+xml', 'application/atom+xml', 'application/xml', 'text/xml', 'application/rdf+xml'];

export interface FeedItem { id: string | null; link: string | null; title: string | null; published: string | null; text: string; language: string | null }
export interface ParsedFeed { kind: 'rss' | 'atom'; language: string | null; items: FeedItem[] }

const LANG = /^[a-z]{2,3}(-[a-z0-9]{2,8})*$/i;

function inner(xml: string, tag: string): string | null {
  const m = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}\\s*>`, 'i').exec(xml);
  return m ? m[1]! : null;
}

function attr(xml: string, tag: string, name: string, where?: (el: string) => boolean): string | null {
  const re = new RegExp(`<${tag}\\b([^>]*)/?>`, 'gi');
  for (const m of xml.matchAll(re)) {
    if (where && !where(m[1]!)) continue;
    const a = new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, 'i').exec(m[1]!);
    if (a) return decodeEntities(a[2] ?? a[3] ?? '');
  }
  return null;
}

/** Character data of an element: CDATA unwrapped, entities decoded. */
function text(raw: string | null): string | null {
  if (raw === null) return null;
  const s = raw.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (_m, c: string) => c.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'));
  const v = decodeEntities(s.replace(/<[^>]*>/g, '')).trim();
  return v === '' ? null : v;
}

/** Text of an element that may hold escaped or CDATA HTML (descriptions, Atom content). */
function richText(raw: string | null): string {
  if (raw === null) return '';
  const unwrapped = raw.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (_m, c: string) => c);
  // Escaped HTML (&lt;p&gt;) is decoded once, then read as HTML.
  const html = /<[a-z!/]/i.test(unwrapped) ? unwrapped : decodeEntities(unwrapped);
  return htmlToText(html);
}

function isoDate(s: string | null): string | null {
  if (!s) return null;
  const t = Date.parse(s);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}

/**
 * Reads an RSS 2.0, RSS 1.0 (RDF) or Atom 1.0 feed. A document type
 * declaration or entity declaration is refused (no external entities, no
 * entity expansion); so is anything that is not a feed. At most 500 items.
 */
export function parseFeed(xml: string): ParsedFeed {
  const head = xml.slice(0, 4096);
  if (/<!DOCTYPE/i.test(xml) || /<!ENTITY/i.test(xml)) throw new CollectorFailure('parse_error', 'the feed declares a document type or entities, which are refused');
  const atom = /<feed\b[^>]*xmlns\s*=\s*["']http:\/\/www\.w3\.org\/2005\/Atom["']/i.test(head) || /^\s*(<\?xml[^>]*\?>\s*)?<feed\b/i.test(head);
  const rss = /<rss\b/i.test(head) || /<rdf:RDF\b/i.test(head);
  if (!atom && !rss) throw new CollectorFailure('parse_error', 'the document is not an RSS or Atom feed');
  const items: FeedItem[] = [];
  if (atom) {
    const feedLang = attr(head, 'feed', 'xml:lang');
    for (const m of xml.matchAll(/<entry\b[^>]*>([\s\S]*?)<\/entry\s*>/gi)) {
      if (items.length >= MAX_ITEMS_PER_RUN) break;
      const e = m[1]!;
      const entryLang = attr(m[0].slice(0, m[0].indexOf('>') + 1), 'entry', 'xml:lang');
      items.push({
        id: text(inner(e, 'id')),
        link: attr(e, 'link', 'href', (a) => !/\brel\s*=/.test(a) || /\brel\s*=\s*["']alternate["']/i.test(a)),
        title: richText(inner(e, 'title')) || null,
        published: isoDate(text(inner(e, 'published')) ?? text(inner(e, 'updated'))),
        text: richText(inner(e, 'content') ?? inner(e, 'summary')),
        language: entryLang && LANG.test(entryLang) ? entryLang : null,
      });
    }
    return { kind: 'atom', language: feedLang && LANG.test(feedLang) ? feedLang : null, items };
  }
  const channelLang = text(inner(xml, 'language')) ?? text(inner(xml, 'dc:language'));
  for (const m of xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item\s*>/gi)) {
    if (items.length >= MAX_ITEMS_PER_RUN) break;
    const e = m[1]!;
    items.push({
      id: text(inner(e, 'guid')),
      link: text(inner(e, 'link')),
      title: richText(inner(e, 'title')) || null,
      published: isoDate(text(inner(e, 'pubDate')) ?? text(inner(e, 'dc:date'))),
      text: richText(inner(e, 'content:encoded') ?? inner(e, 'description')),
      language: null,
    });
  }
  return { kind: 'rss', language: channelLang && LANG.test(channelLang) ? channelLang : null, items };
}

/** RSS and Atom feeds: one fetch of the endpoint (conditional on the last validators), robots.txt honoured. */
export class FeedCollector implements Collector {
  readonly type = 'feed' as const;

  async collect(s: DueSource, ctx: CollectorContext): Promise<CollectResult> {
    const opts = { sourceHosts: s.allowedHosts, limiter: ctx.limiter, maxRequestsPerHour: s.maxRequestsPerHour };
    const url = ctx.fetcher.check(s.endpointUrl, opts);
    await ctx.robots.check(url, opts, ctx.meter);
    const r = await ctx.fetcher.fetch(url.toString(), { ...opts, accept: FEED_MEDIA_TYPES, maxBytes: s.maxBytes ?? undefined, etag: s.etag, lastModified: s.lastModified },
      ctx.meter);
    if (r.notModified) return { notModified: true, documents: [], etag: r.etag ?? s.etag, lastModified: r.lastModified ?? s.lastModified };
    const xml = decodeText(r.body, r.charset ?? /^<\?xml[^>]*encoding\s*=\s*["']([A-Za-z0-9_.:-]+)["']/.exec(r.body.subarray(0, 200).toString('latin1'))?.[1] ?? null);
    const feed = parseFeed(xml);
    const documents: CollectedDocument[] = feed.items.map((i) => ({
      collector: 'feed', sourceUrl: s.endpointUrl, itemUrl: i.link, itemId: i.id, title: i.title, publishedAt: i.published,
      language: i.language ?? feed.language ?? s.language, text: i.text,
    }));
    return { notModified: false, documents, etag: r.etag, lastModified: r.lastModified };
  }
}
