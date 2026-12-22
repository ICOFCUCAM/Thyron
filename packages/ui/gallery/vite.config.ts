import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

// The component gallery: a small static site to review every component in
// English, French and Arabic, light and dark. `npm run gallery -w packages/ui`
// serves it; the build writes packages/ui/dist/gallery.
export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  base: './',
  plugins: [react()],
  resolve: { conditions: ['source'] },
  build: { outDir: fileURLToPath(new URL('../dist/gallery', import.meta.url)), emptyOutDir: true },
});
