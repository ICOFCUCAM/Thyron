import { useCallback, useState } from 'react';

/**
 * One Idempotency-Key per user intent (a form submission): the same key is
 * sent again if the user submits again after a failure, so the server returns
 * the first result instead of doing the work twice; `renew` starts a new intent.
 */
export function useIdempotencyKey(): { key: string; renew: () => void } {
  const [key, setKey] = useState(() => globalThis.crypto.randomUUID());
  const renew = useCallback(() => setKey(globalThis.crypto.randomUUID()), []);
  return { key, renew };
}
