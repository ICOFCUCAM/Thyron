import { createServer, type Server } from 'node:http';
import type { MetricsRegistry } from './registry';

/**
 * Serves GET /metrics on its own port (METRICS_PORT), never on the API's:
 * the network policy lets only the observability namespace reach it. Every
 * other path or method answers 404 or 405, and nothing is read from requests.
 */
export function startMetricsServer(registry: MetricsRegistry, port: number, host = '0.0.0.0'): Promise<Server> {
  const server = createServer((req, res) => {
    const path = (req.url ?? '').split('?')[0];
    if (path !== '/metrics') { res.statusCode = 404; res.end(); return; }
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.statusCode = 405; res.setHeader('Allow', 'GET, HEAD'); res.end(); return; }
    const body = registry.render();
    res.setHeader('Content-Type', 'text/plain; version=0.0.4; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.end(req.method === 'HEAD' ? undefined : body);
  });
  server.requestTimeout = 10000;
  server.headersTimeout = 5000;
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => { server.off('error', reject); resolve(server); });
  });
}
