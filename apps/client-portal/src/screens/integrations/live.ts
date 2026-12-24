import type { Runtime } from '../../app/runtime.js';

/**
 * Follows a team channel's event stream (M21: server-sent events behind the
 * API's LiveChannel). The stream carries only "a message was posted" and its
 * id; the screen then reads the channel again with the person's own session.
 * EventSource cannot send the access token, so this reads the stream through
 * the runtime's authorised GET. When the stream cannot be opened or ends, `onChange` is still called
 * every `fallbackMs` (polling), so the channel stays current either way.
 */
export function followChannel(runtime: Pick<Runtime, 'authorisedGet'>, path: string, onChange: () => void,
  fallbackMs = 20000): () => void {
  const ctl = new AbortController();
  let timer: ReturnType<typeof setTimeout> | null = null;
  const poll = () => { if (!ctl.signal.aborted) timer = setTimeout(() => { onChange(); void open(); }, fallbackMs); };

  async function open() {
    try {
      const r = await runtime.authorisedGet(path, { accept: 'text/event-stream', signal: ctl.signal });
      if (!r.ok || !r.body || !(r.headers.get('content-type') ?? '').includes('text/event-stream')) { poll(); return; }
      const reader = r.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let end: number;
        while ((end = buffer.indexOf('\n\n')) >= 0) {
          const block = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          if (/^event: message$/m.test(block)) onChange();
        }
      }
      poll();
    } catch {
      poll();
    }
  }
  void open();
  return () => { ctl.abort(); if (timer) clearTimeout(timer); };
}
