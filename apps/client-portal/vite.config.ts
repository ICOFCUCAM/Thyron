import react from '@vitejs/plugin-react';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';

const uiStyles = fileURLToPath(new URL('../../packages/ui/src/styles.css', import.meta.url));

/**
 * Local development only: serves /config.json from config.local.json (not
 * committed; copy config.example.json). A deployment serves its own
 * /config.json (infra/web); the build contains none.
 */
function localRuntimeConfig(): Plugin {
  const file = fileURLToPath(new URL('./config.local.json', import.meta.url));
  return {
    name: 'thyron-local-runtime-config',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/config.json', (_req, res) => {
        if (!existsSync(file)) { res.statusCode = 404; res.end('config.local.json is missing: copy config.example.json'); return; }
        res.setHeader('Content-Type', 'application/json');
        res.setHeader('Cache-Control', 'no-store');
        res.end(readFileSync(file));
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), localRuntimeConfig()],
  // The workspace packages are bundled from source; the design system's style sheets likewise.
  resolve: { conditions: ['source'], alias: { '@thyron/ui/styles.css': uiStyles } },
  build: { outDir: 'dist', emptyOutDir: true, assetsDir: 'assets', modulePreload: { polyfill: false } },
  server: { host: '127.0.0.1', port: 5173, strictPort: true },
});
