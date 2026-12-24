import { cleanup, configure } from '@testing-library/react';
import { afterEach } from 'vitest';

// Screens load their code on first use (route-level code splitting, M22); the first load of a large screen
// under the test transformer can take longer than the default second.
configure({ asyncUtilTimeout: 5000 });
afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute('dir');
  document.documentElement.removeAttribute('lang');
  // The shell's display preferences (M20) are kept per person in the browser; each test starts afresh.
  localStorage.clear();
  document.documentElement.removeAttribute('data-theme');
  document.documentElement.removeAttribute('data-density');
});
