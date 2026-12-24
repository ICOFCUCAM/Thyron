import { Injectable } from '@nestjs/common';

/** What a listener of a task's stream receives. */
export type StreamEvent =
  | { type: 'text'; delta: string }
  /** The provider failed after it had begun: the text so far is void, and the next provider of the chain starts again. */
  | { type: 'restart' }
  | { type: 'done' };

interface Live { raw: string; shown: string; field: string | null }

/**
 * Streaming in the content studio (M21, spec 03 §6.6): the AI worker publishes the text of a
 * running model call here as the provider produces it, and the task's stream endpoint
 * (GET /ai/tasks/{taskId}/stream, server-sent events) passes it on to the people who may read the
 * task. In-process only: a reader whose request reaches another instance than the one running the
 * task gets status events instead, and the result when it is ready (the non-streaming fallback).
 *
 * What is passed on is the readable text of the answer's prose field (a draft's body), decoded from
 * the provider's JSON as it grows; nothing is stored, and the validated answer, written to the task
 * when done, is the only result. A preview is never used for anything else.
 */
@Injectable()
export class AiStreamHub {
  private readonly live = new Map<string, Live>();
  /** Listeners by task, also before the task's model call starts (a reader who opened the stream while it was queued). */
  private readonly listeners = new Map<string, Set<(e: StreamEvent) => void>>();

  /** A task's model call starts; `field` is the answer's prose field to show (null: none is shown, only progress). */
  open(taskId: string, field: string | null) {
    const prev = this.live.get(taskId);
    this.live.set(taskId, { raw: '', shown: '', field });
    if (prev && prev.shown) this.emit(taskId, { type: 'restart' });
  }

  text(taskId: string, delta: string) {
    const l = this.live.get(taskId);
    if (!l) return;
    l.raw += delta;
    if (l.raw.length > 400_000) return;
    if (l.field === null) return;
    const now = partialStringField(l.raw, l.field);
    if (now.length > l.shown.length && now.startsWith(l.shown)) {
      const d = now.slice(l.shown.length);
      l.shown = now;
      this.emit(taskId, { type: 'text', delta: d });
    }
  }

  restart(taskId: string) {
    const l = this.live.get(taskId);
    if (!l) return;
    l.raw = '';
    l.shown = '';
    this.emit(taskId, { type: 'restart' });
  }

  close(taskId: string) {
    const l = this.live.get(taskId);
    if (!l) return;
    this.emit(taskId, { type: 'done' });
    this.live.delete(taskId);
  }

  isLive(taskId: string): boolean { return this.live.has(taskId); }

  /** Listens to a task: the text so far first, if its model call is running here. Returns the function that stops listening. */
  subscribe(taskId: string, fn: (e: StreamEvent) => void): () => void {
    const l = this.live.get(taskId);
    if (l?.shown) fn({ type: 'text', delta: l.shown });
    let set = this.listeners.get(taskId);
    if (!set) { set = new Set(); this.listeners.set(taskId, set); }
    set.add(fn);
    return () => {
      set.delete(fn);
      if (set.size === 0 && this.listeners.get(taskId) === set) this.listeners.delete(taskId);
    };
  }

  private emit(taskId: string, e: StreamEvent) {
    for (const fn of this.listeners.get(taskId) ?? []) {
      try { fn(e); } catch { /* one listener never stops the others */ }
    }
  }
}

/**
 * The decoded value so far of a top-level string field in JSON that is still being written, e.g.
 * `{"title":"A","body":"Hello\nwor` → `Hello\nwor` for `body`. Stops before an escape that is not
 * complete yet. Empty when the field has not started.
 */
export function partialStringField(raw: string, field: string): string {
  const m = new RegExp(`"${field}"\\s*:\\s*"`).exec(raw);
  if (!m) return '';
  let out = '';
  for (let i = m.index + m[0].length; i < raw.length; i++) {
    const ch = raw[i]!;
    if (ch === '"') break;
    if (ch !== '\\') { out += ch; continue; }
    const n = raw[i + 1];
    if (n === undefined) break;
    if (n === 'u') {
      const hex = raw.slice(i + 2, i + 6);
      if (!/^[0-9a-fA-F]{4}$/.test(hex)) break;
      out += String.fromCharCode(parseInt(hex, 16));
      i += 5;
      continue;
    }
    out += ({ n: '\n', t: '\t', r: '\r', b: '\b', f: '\f' } as Record<string, string>)[n] ?? n;
    i += 1;
  }
  return out;
}
