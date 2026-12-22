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
