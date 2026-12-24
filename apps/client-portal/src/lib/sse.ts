/** One server-sent event: its name and its JSON data. */
export interface SseEvent { event: string; data: unknown }

/**
 * Reads a `text/event-stream` body and calls `onEvent` for each event with JSON data (M21: the
 * content studio's streamed AI drafts). Comments (keep-alives) and events without data are skipped.
 * Resolves when the stream ends or `signal` aborts.
 */
export async function readSse(body: ReadableStream<Uint8Array>, onEvent: (e: SseEvent) => void, signal?: AbortSignal): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const flush = (block: string) => {
    let event = 'message';
    const data: string[] = [];
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith(':')) continue;
      const i = line.indexOf(':');
      const field = i < 0 ? line : line.slice(0, i);
      const value = i < 0 ? '' : line.slice(i + 1).replace(/^ /, '');
      if (field === 'event') event = value;
      else if (field === 'data') data.push(value);
    }
    if (data.length === 0) return;
    try { onEvent({ event, data: JSON.parse(data.join('\n')) }); } catch { /* not JSON: ignored */ }
  };
  try {
    for (;;) {
      if (signal?.aborted) return;
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let at: number;
      while ((at = buffer.search(/\r?\n\r?\n/)) >= 0) {
        const sep = buffer.slice(at).match(/^\r?\n\r?\n/)![0].length;
        flush(buffer.slice(0, at));
        buffer = buffer.slice(at + sep);
      }
    }
    if (buffer.trim()) flush(buffer);
  } finally {
    reader.releaseLock();
  }
}
