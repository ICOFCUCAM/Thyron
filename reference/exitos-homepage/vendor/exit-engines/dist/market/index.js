// ── MARKET INTELLIGENCE (browser-safe) ──────────────────────────────
// Pure region map + Knowledge Graph query. The node-only extract builder
// (scripts/market/build.ts) is NOT exported here — it uses fs and must
// never enter the web bundle.
export { regionOf, ALL_REGIONS } from './regions.js';
export { queryAcquisitions } from './query.js';
export { sectorIndexes } from './indexes.js';
