import { OAuthConnector, type OAuthConnectorConfig, type SocialConnector } from '../connector-core';
import { LinkedInConnector } from './linkedin';
import { MetaInstagramConnector, MetaPagesConnector } from './meta';
import type { PlatformProfile } from './profiles';
import { TikTokConnector } from './tiktok';
import { YouTubeConnector } from './youtube';

export { findProfile, PLATFORM_PROFILES, type PlatformProfile } from './profiles';

export interface AdapterSettings {
  /** The API version of THYRON's registration, where the profile is versioned. */
  version?: string;
  visibility?: string;
  /** Media at plain http addresses (the simulator); never in production. */
  allowHttpMedia: boolean;
  /** Overrides of the profile's polling, for tests. */
  pollIntervalMs?: number;
  maxPolls?: number;
}

const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : d);

/** The connector for a profile: the generic one, or the platform's adapter where the flow needs one. */
export function connectorForProfile(platform: string, profile: PlatformProfile, cfg: OAuthConnectorConfig, s: AdapterSettings,
                                    fetchImpl: typeof fetch = fetch): SocialConnector {
  const o = profile.options ?? {};
  const poll = { pollIntervalMs: s.pollIntervalMs ?? num(o.pollIntervalMs, 3000), maxPolls: s.maxPolls ?? num(o.maxPolls, 20) };
  switch (profile.adapter) {
    case 'generic': return new OAuthConnector(platform, cfg, fetchImpl);
    case 'meta_pages': return new MetaPagesConnector(platform, cfg, fetchImpl);
    case 'meta_instagram': return new MetaInstagramConnector(platform, cfg, poll, fetchImpl);
    case 'linkedin': return new LinkedInConnector(platform, cfg, s.version!, fetchImpl);
    case 'youtube': return new YouTubeConnector(platform, cfg, { visibility: s.visibility ?? String(o.visibility), allowHttpMedia: s.allowHttpMedia,
      maxMediaBytes: num(o.maxMediaBytes, 256 * 1024 ** 2) }, fetchImpl);
    case 'tiktok': return new TikTokConnector(platform, cfg, { visibility: s.visibility ?? String(o.visibility), allowHttpMedia: s.allowHttpMedia, ...poll }, fetchImpl);
  }
}
