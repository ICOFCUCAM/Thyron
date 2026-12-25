import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { catalogueParts } from './catalogue-parts.js';

export default defineConfig({
  plugins: [react(), catalogueParts()],
  resolve: { conditions: ['source'], alias: { '@thyron/ui/styles.css': fileURLToPath(new URL('../../packages/ui/src/styles.css', import.meta.url)) } },
  test: {
    environment: 'jsdom',
    include: ['test/**/*.test.{ts,tsx}'],
    setupFiles: ['test/setup.ts'],
    css: false,
    // On a loaded CI runner (many test files in parallel) a jsdom test that takes
    // a tenth of a second here has passed vitest's 5 s default; 15 s leaves room.
    testTimeout: 15000,
  },
});
