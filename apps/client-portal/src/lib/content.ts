import type { ApiClient } from '@thyron/web-core';
import type { ContentAsset } from './types.js';

/**
 * GET /content returns items without `current_version` (the contract makes
 * it optional; GET /content/{contentId} includes it): contract gap C-2. The
 * lists need the title, version and language, so each such item is read
 * once (a page is at most a few dozen items).
 */
export async function withCurrentVersions<P extends { items: ContentAsset[] }>(api: ApiClient, page: P, signal?: AbortSignal): Promise<P> {
  const items = await Promise.all(page.items.map(async (item) => {
    if (item.current_version !== undefined) return item;
    try { return await api.get('/content/{contentId}', { path: { contentId: item.id }, ...(signal ? { signal } : {}) }); } catch { return item; }
  }));
  return { ...page, items };
}
