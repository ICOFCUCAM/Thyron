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
  build: { emptyOutDir: true, minify: false, target: 'node22' },
  ssr: { noExternal: true },
  test: { environment: 'node', include: ['test/**/*.test.{ts,tsx}'] },
});
