#!/usr/bin/env node
/**
 * Serves dist/ with the site's own nginx configuration (nginx/nginx.conf), for
 * local previews and the browser tests. The configuration is used as is, with
 * only its paths rewritten: the web root, the listening port, the headers
 * include and the runtime directory.
 *
 *   node scripts/serve-local.mjs [port]      (default: THYRON_WEB_PORT, else a free port)
 *
 * Needs nginx on the PATH (CI installs nginx-light). Prints the URL, then runs
 * nginx in the foreground until stopped.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist');
if (!existsSync(join(dist, 'index.html'))) {
  console.error('serve-local: dist/ is missing; run npm run build first');
  process.exit(1);
}

async function freePort() {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
  });
}

const port = Number(process.argv[2] ?? process.env.THYRON_WEB_PORT ?? (await freePort()));
const run = mkdtempSync(join(tmpdir(), 'thyron-site-'));
mkdirSync(join(run, 'conf'), { recursive: true });
const headers = join(run, 'conf', 'security-headers.conf');
writeFileSync(headers, readFileSync(join(root, 'nginx', 'security-headers.conf')));

export function localConfig(conf, { runDir, distDir, headersFile, listenPort }) {
  // The runtime directory first: the other replacements may themselves lie under /tmp.
  const out = conf
    .replaceAll('/tmp/', `${runDir}/`)
    .replaceAll('/etc/nginx/thyron-site/security-headers.conf', headersFile)
    .replaceAll('root /usr/share/nginx/html;', `root ${distDir};`)
    .replaceAll('listen 8080;', `listen 127.0.0.1:${listenPort};`)
    .replace('access_log /dev/stdout thyron_site;', `access_log ${runDir}/access.log thyron_site;`);
  if (out.includes('/usr/share/nginx/html') || out.includes('listen 8080')) throw new Error('serve-local: nginx.conf paths were not all rewritten');
  return out;
}

const confFile = join(run, 'conf', 'nginx.conf');
writeFileSync(confFile, localConfig(readFileSync(join(root, 'nginx', 'nginx.conf'), 'utf8'), { runDir: run, distDir: dist, headersFile: headers, listenPort: port }));

const nginx = spawn(process.env.THYRON_NGINX ?? 'nginx', ['-e', 'stderr', '-c', confFile, '-g', 'daemon off;'], { stdio: ['ignore', 'inherit', 'inherit'] });
nginx.on('exit', (code) => process.exit(code ?? 1));
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => nginx.kill('SIGQUIT'));
console.log(`serve-local: http://127.0.0.1:${port}/ (nginx/nginx.conf, run directory ${run})`);
