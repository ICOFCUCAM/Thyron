import { EgressFetcher, type EgressPolicy } from '../intelligence/collectors/egress';
import type { MediaCapability, MediaInput } from './gateway';

export const AI_MEDIA_FETCHER = Symbol('AI_MEDIA_FETCHER');

/** Fetches public media for speech and image text extraction (M21, spec 03 §6.10). */
export interface MediaFetcher {
  fetch(url: string, capability: MediaCapability, signal?: AbortSignal): Promise<MediaInput>;
}

const ACCEPT: Record<MediaCapability, readonly string[]> = {
  image_text: ['image/png', 'image/jpeg', 'image/webp', 'image/gif'],
  speech_to_text: ['audio/mpeg', 'audio/wav', 'audio/x-wav'],
};

/** Media larger than this is refused, whatever the collectors' limit. */
export const MEDIA_MAX_BYTES = 20 * 1024 * 1024;

/**
 * Public media is fetched under the same egress rules as the collectors (COLLECTOR_EGRESS_*): only
 * https, only the hosts the deployment allows, never a private or loopback address, a size limit
 * and accepted media types only, no cookies and no credentials. Nothing is fetched on a customer's
 * word beyond that: a host outside the deployment's allow-list is refused.
 */
export class EgressMediaFetcher implements MediaFetcher {
  private readonly egress: EgressFetcher;
  constructor(private readonly policy: EgressPolicy) {
    this.egress = new EgressFetcher(policy);
  }

  async fetch(url: string, capability: MediaCapability): Promise<MediaInput> {
    const r = await this.egress.fetch(url, { sourceHosts: this.policy.allowedHosts, accept: ACCEPT[capability],
      maxBytes: Math.min(this.policy.maxBytes, MEDIA_MAX_BYTES) });
    const mediaType = (r.mediaType ?? '').toLowerCase();
    return { capability, mediaType: mediaType === 'audio/x-wav' ? 'audio/wav' : mediaType, data: r.body };
  }
}
