import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

/**
 * The site is rendered at build time only: `vite build --ssr src/render.tsx`
 * bundles the page components and message catalogues for Node, then
 * scripts/build.mjs writes one HTML file per page and language. No
 * JavaScript is shipped to the browser.
 */
export default defineConfig({
  plugins: [react()],
  // The THYRON logo comes from the design system's source (@thyron/ui/logo): no build of the package needed.
  resolve: { conditions: ['source'] },
  build: { emptyOutDir: true, minify: false, target: 'node22' },
  ssr: { noExternal: true, resolve: { conditions: ['source'], externalConditions: ['source'] } },
  test: { environment: 'node', include: ['test/**/*.test.{ts,tsx}'] },
});
