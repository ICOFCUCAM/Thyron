import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

// The agency portal. One build serves every country and customer: the
// deployment serves /config.json next to it (see README.md). The content
// security policy allows no inline script or style, so the build emits files only.
const uiStyles = fileURLToPath(new URL('../../packages/ui/src/styles.css', import.meta.url));

export default defineConfig({
  plugins: [react()],
  // The workspace packages are used from source (their `source` export condition), so they need no build first.
  resolve: { conditions: ['source'], alias: [{ find: /^@thyron\/ui\/styles\.css$/, replacement: uiStyles }] },
  build: { outDir: 'dist', emptyOutDir: true, assetsInlineLimit: 0, cssCodeSplit: false, sourcemap: false, chunkSizeWarningLimit: 800 },
  server: { host: '127.0.0.1', port: 4175, strictPort: true },
  preview: { host: '127.0.0.1', port: 4175, strictPort: true },
});
