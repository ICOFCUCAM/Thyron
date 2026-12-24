import { Badge, Button, useI18n } from '@thyron/ui';
import { useEffect, useRef, useState } from 'react';
import type { LiveChange, LiveKind, LiveState } from '../lib/live.js';
import { useRuntime } from './context.js';

/** Bursts of changes are read again once, after this pause. */
export const LIVE_SETTLE_MS = 600;

export interface Live {
  state: LiveState;
  paused: boolean;
  setPaused: (p: boolean) => void;
  /** Changes received while paused, applied on resume. */
  pending: number;
  /** The last announcement for the polite live region. */
  announcement: string;
}

/**
 * Follows live changes of some kinds and calls `refresh` (the screen reads
 * again through the ordinary endpoints) once a burst settles. `match`
 * narrows the changes (one incident's timeline). While paused, nothing
 * moves on the screen; the changes are counted and applied on resume.
 */
export function useLive(kinds: readonly LiveKind[], refresh: () => void, match: (c: LiveChange) => boolean = () => true, enabled = true): Live {
  const { t } = useI18n();
  const { live } = useRuntime();
  const [state, setState] = useState<LiveState>(live.state());
  const [paused, setPausedState] = useState(false);
  const [pending, setPending] = useState(0);
  const [announcement, setAnnouncement] = useState('');
  const refs = useRef({ refresh, match, paused, burst: 0, timer: null as ReturnType<typeof setTimeout> | null });
  refs.current.refresh = refresh;
  refs.current.match = match;
  refs.current.paused = paused;
  const key = kinds.join(',');

  useEffect(() => live.onState(setState), [live]);
  useEffect(() => {
    if (!enabled) return undefined;
    const r = refs.current;
    const off = live.subscribe(key.split(',') as LiveKind[], (c) => {
      if (!r.match(c)) return;
      if (r.paused) { setPending((n) => n + 1); return; }
      r.burst++;
      if (r.timer) clearTimeout(r.timer);
      r.timer = setTimeout(() => {
        const n = r.burst;
        r.burst = 0; r.timer = null;
        r.refresh();
        setAnnouncement(t('app.live.updated', { count: n }));
      }, LIVE_SETTLE_MS);
    });
    setState(live.state());
    return () => { off(); if (r.timer) clearTimeout(r.timer); r.timer = null; };
  }, [live, key, enabled, t]);

  function setPaused(p: boolean) {
    setPausedState(p);
    refs.current.paused = p;
    if (p) { setAnnouncement(t('app.live.pausedNow')); return; }
    if (pending > 0) { refs.current.refresh(); setAnnouncement(t('app.live.updated', { count: pending })); setPending(0); }
    else setAnnouncement(t('app.live.resumedNow'));
  }
  return { state, paused, setPaused, pending, announcement };
}

/**
 * The live control of a screen: whether it is live, a pause button
 * (aria-pressed), and a polite live region that says what changed without
 * taking focus (WCAG 4.1.3). Hidden when there is nothing to follow.
 */
export function LiveControl({ live }: { live: Live }) {
  const { t } = useI18n();
  if (live.state === 'unavailable' || live.state === 'idle') return null;
  const tone = live.paused ? 'warning' : live.state === 'live' ? 'success' : 'neutral';
  const status = live.paused ? t('app.live.paused', { count: live.pending }) : t(`app.live.state.${live.state}`);
  return (
    <div className="cp-live" data-live-state={live.paused ? 'paused' : live.state}>
      <Badge tone={tone}>{status}</Badge>
      <Button size="small" variant="secondary" aria-pressed={live.paused} onClick={() => live.setPaused(!live.paused)}>
        {live.paused ? t('app.live.resume') : t('app.live.pause')}
      </Button>
      <p className="thy-visually-hidden" role="status" aria-live="polite" aria-atomic="true">{live.announcement}</p>
    </div>
  );
}
