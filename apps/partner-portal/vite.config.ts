import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { thyronPwa } from '../../packages/web-core/pwa/vite-plugin.mjs';
import { THYRON_PWA } from '../../packages/ui/brand/pwa.mjs';
import { defineConfig, type Plugin } from 'vite';

// The partner portal (M21). One build for every deployment: /config.json, served next to it, names the API
// and the partners' own sign-in service. The content security policy allows no inline script or style.
const uiStyles = fileURLToPath(new URL('../../packages/ui/src/styles.css', import.meta.url));

export default defineConfig({
  plugins: [react(), thyronPwa(THYRON_PWA) as Plugin],
  resolve: { conditions: ['source'], alias: [{ find: /^@thyron\/ui\/styles\.css$/, replacement: uiStyles }] },
  build: { outDir: 'dist', emptyOutDir: true, assetsInlineLimit: 0, cssCodeSplit: false, sourcemap: false, chunkSizeWarningLimit: 800 },
  server: { host: '127.0.0.1', port: 4178, strictPort: true },
  preview: { host: '127.0.0.1', port: 4178, strictPort: true },
});
