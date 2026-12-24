import type { ApiClient } from '@thyron/web-core';
import { useEffect, useState } from 'react';

/**
 * Pictures of the media library, for showing in the portal. The files need
 * the member's token, so they are fetched with the API client and shown as
 * data: addresses (the content security policy allows images from the
 * portal itself and data: only). The web rendition is used: small, without
 * metadata.
 */
export function useMediaUrls(api: ApiClient, ids: readonly string[], enabled = true): Map<string, string> {
  const [urls, setUrls] = useState<Map<string, string>>(new Map());
  const key = [...new Set(ids)].sort().join(',');
  useEffect(() => {
    if (!enabled || !key) return;
    const ctl = new AbortController();
    void (async () => {
      const out = new Map<string, string>();
      for (const id of key.split(',')) {
        try {
          const blob = (await api.request('get', '/media/{mediaId}/file', { path: { mediaId: id }, query: { rendition: 'web' }, signal: ctl.signal })).data as unknown;
          if (blob instanceof Blob && /^image\//.test(blob.type)) out.set(id, await dataUrl(blob));
        } catch { /* not ready, not an image, or not visible: shown as its alternative text */ }
        if (ctl.signal.aborted) return;
      }
      setUrls(out);
    })();
    return () => ctl.abort();
  }, [api, key, enabled]);
  return urls;
}

function dataUrl(b: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(b);
  });
}
