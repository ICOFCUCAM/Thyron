import { readSettings, type SiteSettings } from '../src/config';
import type { Assets } from '../src/components/Layout';

export const ASSETS: Assets = {
  css: '/assets/site.test.css',
  favicon: '/favicon.svg',
  ogImage: '/assets/thyron-card.test.png',
  fonts: { latin: '/assets/plex-sans-latin-400.test.woff2', arabic: '/assets/plex-sans-arabic-400.test.woff2' },
};

export function settings(env: Record<string, string> = {}): SiteSettings {
  return readSettings({ SOURCE_DATE_EPOCH: '1798027200', ...env });
}
