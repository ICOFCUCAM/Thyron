import { memoryPreferenceStore, type PreferenceStore } from '@thyron/web-core';
import { useCallback, useEffect, useMemo, useState } from 'react';

export type ThemeChoice = 'system' | 'light' | 'dark';
export type DensityChoice = 'comfortable' | 'compact';
export const THEME_CHOICES: readonly ThemeChoice[] = ['system', 'light', 'dark'];
export const DENSITY_CHOICES: readonly DensityChoice[] = ['comfortable', 'compact'];

const KEY = { nav: 'shell.nav', theme: 'shell.theme', density: 'shell.density' } as const;

export interface ShellPreferences {
  navCollapsed: boolean;
  setNavCollapsed: (collapsed: boolean) => void;
  theme: ThemeChoice;
  setTheme: (theme: ThemeChoice) => void;
  density: DensityChoice;
  setDensity: (density: DensityChoice) => void;
  store: PreferenceStore;
}

function read(store: PreferenceStore) {
  const theme = store.get(KEY.theme);
  const density = store.get(KEY.density);
  return {
    navCollapsed: store.get(KEY.nav) === 'collapsed',
    theme: (THEME_CHOICES as readonly string[]).includes(theme ?? '') ? theme as ThemeChoice : 'system',
    density: (DENSITY_CHOICES as readonly string[]).includes(density ?? '') ? density as DensityChoice : 'comfortable',
  };
}

/**
 * The person's display choices (collapsed navigation, theme, density), kept
 * in the application's preference store (`createPreferenceStore` of
 * @thyron/web-core, per person) and applied to the document: `data-theme`
 * (absent for "system": the operating system decides) and `data-density`.
 */
export function useShellPreferences(store?: PreferenceStore): ShellPreferences {
  const fallback = useMemo(() => memoryPreferenceStore(), []);
  const s = store ?? fallback;
  const [state, setState] = useState(() => read(s));
  useEffect(() => { setState(read(s)); }, [s]);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const html = document.documentElement;
    if (state.theme === 'system') html.removeAttribute('data-theme'); else html.setAttribute('data-theme', state.theme);
    html.setAttribute('data-density', state.density);
  }, [state.theme, state.density]);

  const setNavCollapsed = useCallback((c: boolean) => { s.set(KEY.nav, c ? 'collapsed' : 'expanded'); setState((p) => ({ ...p, navCollapsed: c })); }, [s]);
  const setTheme = useCallback((theme: ThemeChoice) => { s.set(KEY.theme, theme); setState((p) => ({ ...p, theme })); }, [s]);
  const setDensity = useCallback((density: DensityChoice) => { s.set(KEY.density, density); setState((p) => ({ ...p, density })); }, [s]);
  return { ...state, setNavCollapsed, setTheme, setDensity, store: s };
}
