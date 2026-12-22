import { ACQUISITION_HISTORY } from './history.js';
import { BUYER_REGISTRY } from './registry.js';
function sectorsByBuyer() {
    const m = new Map();
    for (const e of ACQUISITION_HISTORY) {
        if (!e.sector || e.status === 'terminated' || e.status === 'lost_bid')
            continue;
        const inner = m.get(e.buyerName) ?? new Map();
        inner.set(e.sector, (inner.get(e.sector) ?? 0) + 1);
        m.set(e.buyerName, inner);
    }
    return m;
}
/** The co-acquisition graph over every buyer with history on record. */
export function buildAcquisitionGraph() {
    const by = sectorsByBuyer();
    const names = [...by.keys()];
    const edges = [];
    for (let i = 0; i < names.length; i++) {
        for (let j = i + 1; j < names.length; j++) {
            const nameA = names[i];
            const nameB = names[j];
            const a = by.get(nameA);
            const b = by.get(nameB);
            const shared = [];
            let weight = 0;
            for (const [sector, n] of a) {
                const m = b.get(sector);
                if (m) {
                    shared.push(sector);
                    weight += Math.min(n, m);
                }
            }
            if (shared.length > 0)
                edges.push({ a: nameA, b: nameB, sharedSectors: shared, weight });
        }
    }
    return edges.sort((x, y) => y.weight - x.weight);
}
/** Hidden buyers for a sector: registry mandates with no direct sector
 *  coverage, reached through the co-acquisition graph. */
export function discoverAdjacentBuyers(sector, limit = 5) {
    const by = sectorsByBuyer();
    const edges = buildAcquisitionGraph();
    // buyers with closed deals in the target sector
    const inSector = new Set([...by.entries()].filter(([, s]) => (s.get(sector) ?? 0) > 0).map(([n]) => n));
    // registry mandates that do NOT list the sector (the directory would skip them)
    const candidates = BUYER_REGISTRY.filter((b) => !b.sectorsActive.includes(sector));
    const out = [];
    for (const cand of candidates) {
        let best;
        let via = '';
        for (const e of edges) {
            const other = e.a === cand.name ? e.b : e.b === cand.name ? e.a : undefined;
            if (!other || !inSector.has(other))
                continue;
            if (!best || e.weight > best.weight) {
                best = e;
                via = other;
            }
        }
        if (best) {
            out.push({
                buyer: cand,
                via,
                sharedSectors: best.sharedSectors,
                weight: best.weight,
                reason: `Acquires in ${best.sharedSectors.map((s) => s.replace(/_/g, ' ')).join(', ')} alongside ${via}, a proven ${sector.replace(/_/g, ' ')} acquirer — adjacent territory, not on a direct ${sector.replace(/_/g, ' ')} mandate`,
            });
        }
    }
    return out.sort((x, y) => y.weight - x.weight).slice(0, limit);
}
