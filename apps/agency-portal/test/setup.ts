import { cleanup } from '@testing-library/react';
import { afterEach, vi } from 'vitest';
import { workspaceStore } from '../src/app/workspace-store.js';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  workspaceStore.set(null);
  window.history.replaceState(null, '', '/');
  document.documentElement.removeAttribute('dir');
  document.documentElement.removeAttribute('lang');
});
