/**
 * The items of a collection answer. Some list operations of the contract
 * (versions, review requests, approvals, corrections, history, sources)
 * describe their `data` as one object while the API returns an array
 * (README, contract gap C-1); this accepts both, so the screens stay right
 * when the contract is corrected.
 */
export function listOf<T>(data: T | readonly T[] | null | undefined): T[] {
  if (data === null || data === undefined) return [];
  return Array.isArray(data) ? [...(data as readonly T[])] : [data as T];
}

/**
 * The starting value of a list filter from the address (`?status=open`), so
 * that a dashboard chart can open the list behind it with the same filter.
 * Only an allowed value is taken; anything else falls back.
 */
export function filterFrom<V extends string>(params: URLSearchParams, name: string, allowed: readonly V[], fallback: V | ''): V | '' {
  const v = params.get(name);
  if (v === '') return '';
  return v !== null && (allowed as readonly string[]).includes(v) ? (v as V) : fallback;
}
