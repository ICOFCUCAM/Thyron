import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// The THYRON staff console. One build serves every THYRON internal instance:
// the API, the staff identity provider and the client id come from
// /config.json at run time (infra/web writes it), never from the build.
const uiStyles = fileURLToPath(new URL('../../packages/ui/src/styles.css', import.meta.url));

export default defineConfig({
  plugins: [react()],
  // Workspace packages are used from source (package.json "source" condition), as in the design system's gallery.
  resolve: { conditions: ['source'], alias: { '@thyron/ui/styles.css': uiStyles } },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    // No inline scripts or styles: the strict Content-Security-Policy of infra/web allows 'self' only.
    assetsInlineLimit: 0,
    modulePreload: { polyfill: false },
  },
  server: { host: '127.0.0.1', port: 5174, strictPort: true },
  preview: { host: '127.0.0.1', port: 4174, strictPort: true },
  test: {
    environment: 'jsdom',
    include: ['test/**/*.test.{ts,tsx}'],
    setupFiles: ['test/setup.ts'],
    testTimeout: 20_000,
  },
});
