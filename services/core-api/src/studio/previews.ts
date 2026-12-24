import type { PublishingCapabilities } from '../accounts/connector-core';
import { PLATFORM_PROFILES, type PreviewFacts } from '../accounts/platforms/profiles';
import { publicationText } from '../publishing/runner';
import { linksOf, type ContentDocument } from './document';

/**
 * Platform previews (M21; review item 152): how a version would look on each
 * connected account, on a phone and on a desktop, from the limits of the
 * platform's profile and its configured connector: the text as published
 * (with the campaign attribution and the AI disclosure), where it folds, how
 * links appear, whether the media is published there, and what would stop
 * it being published. Nothing is sent to a platform.
 */
export interface PreviewMedia { media_id: string; kind: 'image' | 'video' | 'document'; alt: string }
export interface PreviewInput {
  account: { id: string; platform_code: string; display_name: string | null; connection_status: string };
  version: { title: string | null; body: string | null; ai_generated: boolean; disclosure_label: string | null; document: ContentDocument | null };
  media: PreviewMedia[];
  campaign?: { attribution_statement: string | null; paid_advertising: boolean | null; sponsor_disclosure: string | null } | null;
  /** The configured connector's publishing capabilities; null when none is configured. */
  capabilities: PublishingCapabilities | null;
}
export type PreviewProblem = 'not_connected' | 'no_connector' | 'too_long' | 'media_required' | 'media_not_published' | 'too_many_media' | 'title_required';
export interface Preview {
  account_id: string;
  platform_code: string;
  display_name: string | null;
  text: string;
  title: string | null;
  characters: number;
  /** Characters as the platform counts them (links shortened where it shortens them). */
  counted_characters: number;
  max_characters: number | null;
  links: { href: string; handling: PreviewFacts['links'] | 'unknown' }[];
  media: (PreviewMedia & { published: boolean })[];
  devices: { device: 'phone' | 'desktop'; visible_text: string; folded: boolean }[];
  /** Facts the preview rests on: unverified platform facts are labelled as such. */
  facts_verified: boolean;
  problems: { code: PreviewProblem; detail: string; blocking: boolean }[];
}

const URL_RE = /\b(?:https:\/\/|mailto:)[^\s<>"]+/g;

export function previewFor(i: PreviewInput): Preview {
  const profile = PLATFORM_PROFILES.find((p) => p.platformCode === i.account.platform_code);
  const facts = profile?.preview;
  const text = publicationText({ title: facts?.title ? null : i.version.title, body: i.version.body, ai_generated: i.version.ai_generated,
    disclosure_label: i.version.disclosure_label, attribution_statement: i.campaign?.attribution_statement ?? null,
    paid_advertising: i.campaign?.paid_advertising ?? null, sponsor_disclosure: i.campaign?.sponsor_disclosure ?? null });
  const hrefs = [...new Set([...(i.version.document ? linksOf(i.version.document) : []), ...(text.match(URL_RE) ?? [])])];
  const inText = text.match(URL_RE) ?? [];
  const counted = facts?.links === 'shortened' && facts.linkLength
    ? [...text].length - inText.reduce((n, u) => n + [...u].length, 0) + inText.length * facts.linkLength
    : [...text].length;
  const max = i.capabilities?.maxTextLength ?? null;
  const images = i.media.filter((m) => m.kind === 'image');
  const videos = i.media.filter((m) => m.kind === 'video');
  const takesImages = facts ? facts.media.images : 0;
  const takesVideos = facts ? facts.media.videos : 0;
  const media = i.media.map((m) => ({ ...m, published: (m.kind === 'image' && takesImages > 0 && (videos.length === 0 || takesVideos === 0))
    || (m.kind === 'video' && takesVideos > 0) }));
  const problems: Preview['problems'] = [];
  if (i.account.connection_status !== 'connected') problems.push({ code: 'not_connected', detail: `The account is ${i.account.connection_status}`, blocking: true });
  if (!i.capabilities) problems.push({ code: 'no_connector', detail: 'No publishing connector is configured for this platform', blocking: true });
  if (max !== null && counted > max) problems.push({ code: 'too_long', detail: `${counted} characters; the platform takes ${max}`, blocking: true });
  const required = i.capabilities?.requiresMedia ?? facts?.media.required ?? false;
  if (required && media.every((m) => !m.published)) problems.push({ code: 'media_required', detail: 'The platform publishes only images or videos', blocking: true });
  if (videos.length > takesVideos && takesVideos > 0) problems.push({ code: 'too_many_media', detail: `The platform takes ${takesVideos} video per post`, blocking: true });
  if (images.length > takesImages && takesImages > 0 && videos.length === 0) problems.push({ code: 'too_many_media', detail: `The platform takes ${takesImages} images per post`, blocking: true });
  if (media.some((m) => !m.published) && !required) problems.push({ code: 'media_not_published', detail: 'Only the text is published on this platform', blocking: false });
  if (facts?.title && !(i.version.title && i.version.title.trim())) problems.push({ code: 'title_required', detail: 'The platform needs a title', blocking: true });
  const fold = (n: number | null | undefined) => (n == null || [...text].length <= n ? { visible_text: text, folded: false }
    : { visible_text: [...text].slice(0, n).join('').trimEnd(), folded: true });
  return {
    account_id: i.account.id, platform_code: i.account.platform_code, display_name: i.account.display_name,
    text, title: facts?.title ? i.version.title : null, characters: [...text].length, counted_characters: counted, max_characters: max,
    links: hrefs.map((href) => ({ href, handling: facts?.links ?? 'unknown' })),
    media,
    devices: [{ device: 'phone', ...fold(facts?.fold.phone) }, { device: 'desktop', ...fold(facts?.fold.desktop) }],
    facts_verified: profile?.facts.verified ?? false,
    problems,
  };
}
