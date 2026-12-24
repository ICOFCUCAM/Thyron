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
  },
});
