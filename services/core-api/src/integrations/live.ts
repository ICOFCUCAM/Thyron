/**
 * Live updates of team channels (M21; review item 187), behind a small
 * interface so the coordinator can unify it with workstream A's event
 * stream later: a publisher of "something changed in this channel" and a
 * subscriber per open connection. The built-in hub is in-process (one API
 * replica sees its own posts at once; other replicas' posts arrive at the
 * client's next fetch, which the stream's heartbeat triggers). A
 * deployment with several replicas can supply a shared implementation.
 * Messages carry identifiers only; clients fetch the message through the
 * normal, need-to-know-checked route.
 */
export interface LiveEvent { channel: string; kind: 'message'; id: string; at: string }

export interface LiveChannel {
  publish(e: LiveEvent): void;
  /** Returns the unsubscribe function. */
  subscribe(channel: string, onEvent: (e: LiveEvent) => void): () => void;
}

export const LIVE_CHANNEL = Symbol('LIVE_CHANNEL');

/** `incident:<uuid>` or `case:<uuid>`; the tenant is part of the key, so channels never cross tenants. */
export function channelKey(tenantId: string, subject: 'incident' | 'case', id: string): string {
  return `${tenantId}:${subject}:${id}`;
}

export class InProcessLiveChannel implements LiveChannel {
  private readonly subs = new Map<string, Set<(e: LiveEvent) => void>>();

  publish(e: LiveEvent): void {
    for (const fn of this.subs.get(e.channel) ?? []) {
      try { fn(e); } catch { /* a broken connection must not stop the others */ }
    }
  }

  subscribe(channel: string, onEvent: (e: LiveEvent) => void): () => void {
    const set = this.subs.get(channel) ?? new Set();
    set.add(onEvent);
    this.subs.set(channel, set);
    return () => {
      set.delete(onEvent);
      if (set.size === 0) this.subs.delete(channel);
    };
  }

  /** Open connections, for the metrics. */
  get connections(): number {
    let n = 0;
    for (const s of this.subs.values()) n += s.size;
    return n;
  }
}
