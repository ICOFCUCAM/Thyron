import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

// The public status page (M22). One build for every deployment: /config.json, served next to it, names where the
// status feed is published and the API that takes e-mail subscriptions. Without it the page says it is not configured.
// The content security policy allows no inline script or style.
const uiStyles = fileURLToPath(new URL('../../packages/ui/src/styles.css', import.meta.url));

export default defineConfig({
  plugins: [react()],
  resolve: { conditions: ['source'], alias: [{ find: /^@thyron\/ui\/styles\.css$/, replacement: uiStyles }] },
  build: { outDir: 'dist', emptyOutDir: true, assetsInlineLimit: 0, cssCodeSplit: false, sourcemap: false, chunkSizeWarningLimit: 800, modulePreload: { polyfill: false } },
  server: { host: '127.0.0.1', port: 4179, strictPort: true },
  preview: { host: '127.0.0.1', port: 4179, strictPort: true },
});
