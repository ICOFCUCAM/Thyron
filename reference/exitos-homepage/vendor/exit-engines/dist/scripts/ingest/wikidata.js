// ── PIPELINE · WIKIDATA ─────────────────────────────────────────────
// Two jobs:
//   1. resolveQid(name) — entity resolution via wbsearchentities, so we
//      never hardcode (and never mis-assign) a QID.
//   2. acquisitionsOf(qid) — SPARQL over ownership statements
//      (p:P127 "owned by" with start-time qualifiers) → acquisition
//      records with entity-level provenance URLs.
import { politeFetch } from './util.js';
import { meta, acquisitionId, slug } from './types.js';
const WD_API = 'https://www.wikidata.org/w/api.php';
const SPARQL = 'https://query.wikidata.org/sparql';
export async function resolveQid(name) {
    const url = `${WD_API}?action=wbsearchentities&search=${encodeURIComponent(name)}&language=en&type=item&limit=5&format=json`;
    const res = await politeFetch(url);
    const json = (await res.json());
    // prefer an entity whose description looks corporate
    const hit = json.search?.find((s) => /compan|corporat|enterprise|firm|fund|conglomerate|business/i.test(s.description ?? ''))
        ?? json.search?.[0];
    return hit?.id;
}
/** Pure mapper — SPARQL bindings (with ?buyer) → acquisition events.
 *  Unlabeled entities and non-ISO dates are skipped, never guessed. */
export function sparqlBindingsToEvents(bindings, nameByQid) {
    const out = [];
    for (const b of bindings) {
        const buyerQid = b['buyer']?.value?.split('/').pop() ?? '';
        const buyerName = nameByQid.get(buyerQid);
        const targetUri = b['target']?.value;
        const label = b['targetLabel']?.value;
        if (!buyerName || !targetUri || !label || /^Q\d+$/.test(label))
            continue;
        const raw = b['start']?.value?.slice(0, 10);
        const date = raw && /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : undefined;
        out.push({
            ...meta('wikidata', targetUri, 'reported', 'unverified'),
            acquisition_id: acquisitionId(buyerName, label, date),
            buyer_id: slug(buyerName),
            buyer_name: buyerName,
            target_name: label,
            ...(date ? { announced_date: date } : {}),
        });
    }
    return out;
}
/** Batched ownership query — one SPARQL round-trip per chunk of buyers
 *  instead of one per buyer (the universe is hundreds of QIDs wide).
 *  A timed-out chunk is skipped with a warning, never fabricated. */
export async function acquisitionsOfMany(buyers, chunkSize = 25) {
    const nameByQid = new Map(buyers.map((b) => [b.qid, b.name]));
    const out = [];
    for (let i = 0; i < buyers.length; i += chunkSize) {
        const chunk = buyers.slice(i, i + chunkSize);
        const values = chunk.map((b) => `wd:${b.qid}`).join(' ');
        const q = `
SELECT ?buyer ?target ?targetLabel ?start WHERE {
  VALUES ?buyer { ${values} }
  ?target p:P127 ?st .
  ?st ps:P127 ?buyer .
  OPTIONAL { ?st pq:P580 ?start . }
  ?target wdt:P31/wdt:P279* wd:Q4830453 .
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
} LIMIT 5000`;
        try {
            const res = await politeFetch(`${SPARQL}?query=${encodeURIComponent(q)}&format=json`, {
                headers: { Accept: 'application/sparql-results+json' },
            });
            const json = (await res.json());
            out.push(...sparqlBindingsToEvents(json.results?.bindings ?? [], nameByQid));
        }
        catch (err) {
            console.warn(`  ! wikidata chunk ${i / chunkSize + 1}: ${err.message.slice(0, 80)}`);
        }
    }
    return out;
}
export async function acquisitionsOf(buyerName, qid) {
    // companies whose "owned by" (P127) statement points at the buyer,
    // with optional start time (P580) and the statement as provenance
    const q = `
SELECT ?target ?targetLabel ?start WHERE {
  ?target p:P127 ?st .
  ?st ps:P127 wd:${qid} .
  OPTIONAL { ?st pq:P580 ?start . }
  ?target wdt:P31/wdt:P279* wd:Q4830453 .
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
} LIMIT 500`;
    const res = await politeFetch(`${SPARQL}?query=${encodeURIComponent(q)}&format=json`, {
        headers: { Accept: 'application/sparql-results+json' },
    });
    const json = (await res.json());
    const out = [];
    for (const b of json.results?.bindings ?? []) {
        const targetUri = b['target']?.value;
        const label = b['targetLabel']?.value;
        if (!targetUri || !label || /^Q\d+$/.test(label))
            continue; // unlabeled entity — skip, don't guess
        const raw = b['start']?.value?.slice(0, 10);
        const date = raw && /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : undefined;
        out.push({
            ...meta('wikidata', targetUri, 'reported', 'unverified'),
            acquisition_id: acquisitionId(buyerName, label, date),
            buyer_id: slug(buyerName),
            buyer_name: buyerName,
            target_name: label,
            ...(date ? { announced_date: date } : {}),
        });
    }
    return out;
}
