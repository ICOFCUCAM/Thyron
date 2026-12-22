/** Reads an async collection up to `cap` items; says whether more were left. */
export async function collect<I>(items: AsyncIterable<I>, cap: number): Promise<{ items: I[]; truncated: boolean }> {
  const out: I[] = [];
  for await (const item of items) {
    if (out.length >= cap) return { items: out, truncated: true };
    out.push(item);
  }
  return { items: out, truncated: false };
}

export interface PerWorkspace<W, T> {
  workspace: W;
  value?: T;
  error?: unknown;
}

/** Runs `fn` for each workspace, a few at a time, and keeps each result or error with its workspace. */
export async function perWorkspace<W, T>(workspaces: readonly W[], fn: (w: W) => Promise<T>, concurrency = 4): Promise<PerWorkspace<W, T>[]> {
  const out: PerWorkspace<W, T>[] = new Array(workspaces.length);
  let next = 0;
  async function worker() {
    while (next < workspaces.length) {
      const i = next++;
      const w = workspaces[i]!;
      try { out[i] = { workspace: w, value: await fn(w) }; } catch (error) { out[i] = { workspace: w, error }; }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, workspaces.length) }, worker));
  return out;
}
