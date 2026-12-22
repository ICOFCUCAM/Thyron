// ── ACQUISITION DNA BUILDER ─────────────────────────────────────────
// Distills the ingested registries (data/acquisition_events.json +
// data/buyer_registry.json) into per-buyer Acquisition DNA profiles —
// the compact intelligence layer the founder surfaces render instead of
// raw lists. Pure derivation from ingested records: no mock data, no
// network. Output: data/buyer_dna.json (+ sector token index).
//
// Usage: npm run dna   (requires the ingest to have run first)
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { rollupBuyerOutcomes } from '../../buyers/outcomes.js';
import { BUYER_REGISTRY } from '../../buyers/registry.js';
const DATA = join(process.cwd(), 'data');
// nice-number ladder (1–2–5 × 10^k); low rounds down, high rounds up,
// so the band reads like a desk would quote it ("$100M–$5B")
const ladder = (x, up) => {
    if (x <= 0)
        return 0;
    const exp = Math.floor(Math.log10(x));
    const steps = [1, 2, 5, 10].map((s) => s * 10 ** exp);
    return up ? steps.find((s) => s >= x) : [...steps].reverse().find((s) => s <= x) ?? 10 ** exp;
};
/** Typical check-size band from disclosed deal values: p10–p90, nice-rounded. */
export function checkSizeBand(values) {
    if (values.length < 3)
        return undefined; // a band needs a sample, not a point
    const s = [...values].sort((a, b) => a - b);
    const at = (p) => s[Math.min(s.length - 1, Math.floor(p * s.length))];
    return { low_usd: ladder(at(0.1), false), high_usd: ladder(at(0.9), true) };
}
const medianOf = (xs) => {
    if (!xs.length)
        return undefined;
    const s = [...xs].sort((a, b) => a - b);
    const m = Math.floor(s.length / 2);
    return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
};
const tokenize = (s) => s.toLowerCase().split(/[,;/·&()]| and /).map((x) => x.trim()).filter((x) => x.length > 3 && !/^\d+$/.test(x));
export function buildDna() {
    if (!existsSync(join(DATA, 'acquisition_events.json'))) {
        throw new Error('ingested registries not found — run `npm run ingest` first (no DNA is generated from nothing)');
    }
    const events = JSON.parse(readFileSync(join(DATA, 'acquisition_events.json'), 'utf8'));
    const buyers = JSON.parse(readFileSync(join(DATA, 'buyer_registry.json'), 'utf8'));
    const manifest = JSON.parse(readFileSync(join(DATA, 'ingest_manifest.json'), 'utf8'));
    const asOf = manifest.generated_at;
    const asOfMs = new Date(asOf).getTime();
    const YEAR = 365 * 86_400_000;
    // ── entity resolution: merge alias identities ─────────────────────
    // Master-index crawling yields alias pages ("Cisco" vs "Cisco Systems",
    // "Google" vs "Alphabet" stay separate — only suffix aliases merge).
    // Events are deduped per merged buyer by target+date.
    const normalize = (s) => s.toLowerCase().replace(/[.,]/g, '').replace(/\b(systems|inc|incorporated|corp|corporation|company|co|plc|technologies|platforms)\b/g, '').replace(/\s+/g, ' ').trim();
    const canonicalByNorm = new Map(); // normalized name → canonical buyer_id
    const aliasToCanonical = new Map(); // buyer_id → canonical buyer_id
    const nameOf = new Map();
    for (const e of events)
        if (!nameOf.has(e.buyer_id))
            nameOf.set(e.buyer_id, e.buyer_name);
    for (const b of buyers)
        nameOf.set(b.buyer_id, b.name);
    for (const [id, name] of nameOf) {
        const norm = normalize(name);
        const canonical = canonicalByNorm.get(norm);
        if (canonical)
            aliasToCanonical.set(id, canonical);
        else {
            canonicalByNorm.set(norm, id);
            aliasToCanonical.set(id, id);
        }
    }
    const byBuyer = new Map();
    const seenEvent = new Map(); // canonical → target|date keys
    for (const e of events) {
        const cid = aliasToCanonical.get(e.buyer_id) ?? e.buyer_id;
        const key = `${e.target_name.toLowerCase()}|${e.announced_date ?? ''}`;
        const seen = seenEvent.get(cid) ?? new Set();
        if (seen.has(key))
            continue; // alias-duplicate event
        seen.add(key);
        seenEvent.set(cid, seen);
        const arr = byBuyer.get(cid) ?? [];
        arr.push(e);
        byBuyer.set(cid, arr);
    }
    // events may name buyers absent from the seed registry (master-index pages)
    const knownIds = new Set(buyers.map((b) => b.buyer_id));
    const extra = [...byBuyer.keys()].filter((id) => !knownIds.has(id));
    const profiles = [];
    const generated_at = new Date().toISOString();
    const profile = (b) => {
        const evs = (byBuyer.get(b.buyer_id) ?? []).filter((e) => !e.target_name.startsWith('[8-K'));
        const dated = evs.filter((e) => e.announced_date && /^\d{4}-\d{2}/.test(e.announced_date)).sort((x, y) => x.announced_date.localeCompare(y.announced_date));
        const valued = evs.filter((e) => typeof e.value_usd === 'number' && e.value_usd > 0);
        const last = dated.at(-1);
        const max = valued.length ? valued.reduce((m, e) => (e.value_usd > m.value_usd ? e : m)) : undefined;
        const min = valued.length ? valued.reduce((m, e) => (e.value_usd < m.value_usd ? e : m)) : undefined;
        const medianVal = medianOf(valued.map((e) => e.value_usd));
        const band = checkSizeBand(valued.map((e) => e.value_usd));
        const deals12 = dated.filter((e) => asOfMs - new Date(e.announced_date).getTime() <= YEAR).length;
        const deals36 = dated.filter((e) => asOfMs - new Date(e.announced_date).getTime() <= 3 * YEAR).length;
        const tokens = new Map();
        for (const e of evs)
            if (e.industry)
                for (const t of tokenize(e.industry))
                    tokens.set(t, (tokens.get(t) ?? 0) + 1);
        // Phase 3: frequency + geography preference
        const spanYears = dated.length >= 2
            ? (new Date(dated.at(-1).announced_date).getTime() - new Date(dated[0].announced_date).getTime()) / (365 * 86_400_000)
            : 0;
        const freq = spanYears > 0.5 ? +(dated.length / spanYears).toFixed(1) : undefined;
        const geo = new Map();
        for (const e of evs)
            if (e.country)
                geo.set(e.country, (geo.get(e.country) ?? 0) + 1);
        // Phase 3: premium / close-rate / speed from the curated outcome record,
        // matched by normalized-name containment (curated desks carry suffixes)
        const normName = b.name.toLowerCase();
        const curated = BUYER_REGISTRY.find((r) => {
            const rn = r.name.toLowerCase();
            return rn.includes(normName) || normName.includes(rn.split(' ')[0].toLowerCase()) && rn.startsWith(normName.split(' ')[0]);
        });
        const outcomes = curated ? rollupBuyerOutcomes(curated.name) : undefined;
        // Phase 4: strategic intent — what they are buying NOW (last 3 years)
        const recentTokens = new Map();
        for (const e of dated.filter((x) => asOfMs - new Date(x.announced_date).getTime() <= 3 * 365 * 86_400_000)) {
            if (e.industry)
                for (const t of tokenize(e.industry))
                    recentTokens.set(t, (recentTokens.get(t) ?? 0) + 1);
        }
        return {
            buyer_id: b.buyer_id,
            name: b.name,
            buyer_type: b.buyer_type,
            ...(b.country ? { country: b.country } : {}),
            events_indexed: evs.length,
            disclosed_events: valued.length,
            ...(last ? { last_acquisition: { date: last.announced_date, target: last.target_name } } : {}),
            ...(max ? { max_deal: { usd: max.value_usd, target: max.target_name } } : {}),
            ...(min ? { min_deal: { usd: min.value_usd, target: min.target_name } } : {}),
            ...(valued.length ? { avg_deal_usd: Math.round(valued.reduce((s, e) => s + e.value_usd, 0) / valued.length) } : {}),
            ...(medianVal !== undefined ? { median_deal_usd: medianVal } : {}),
            ...(band ? { check_size_band: band } : {}),
            deals_12m: deals12,
            deals_3y: deals36,
            appetite: evs.length === 0 ? 'no_events' : deals12 >= 2 ? 'high' : deals36 >= 1 ? 'medium' : 'low',
            sector_tokens: [...tokens.entries()].sort((a, z) => z[1] - a[1]).slice(0, 6).map(([token, count]) => ({ token, count })),
            verified_events: evs.filter((e) => e.verification_status !== 'unverified').length,
            ...(freq !== undefined ? { frequency_per_year: freq } : {}),
            preferred_geography: [...geo.entries()].sort((a, z) => z[1] - a[1]).slice(0, 4).map(([country, count]) => ({ country, count })),
            ...(outcomes?.avgPremiumPct != null ? { premium_pct: outcomes.avgPremiumPct } : {}),
            ...(outcomes?.closeRatePct != null ? { close_rate: outcomes.closeRatePct } : {}),
            ...(outcomes?.medianCloseDays != null ? { median_close_days: outcomes.medianCloseDays } : {}),
            currently_seeking: [...recentTokens.entries()].sort((a, z) => z[1] - a[1]).slice(0, 4).map(([t]) => t),
            ...(b.industry_official ? { industry_official: b.industry_official } : {}),
            ...(b.sector_exitos?.length ? { sector_exitos: b.sector_exitos } : {}),
            derived_from: 'acquisition_events.json',
            source_url: b.source_url,
            generated_at,
        };
    };
    const emitted = new Set();
    for (const b of buyers) {
        const cid = aliasToCanonical.get(b.buyer_id) ?? b.buyer_id;
        if (emitted.has(cid))
            continue; // alias of an already-emitted buyer
        emitted.add(cid);
        profiles.push(profile({ ...b, buyer_id: cid }));
    }
    for (const id of extra) {
        const cid = aliasToCanonical.get(id) ?? id;
        if (emitted.has(cid) || !byBuyer.has(cid))
            continue;
        emitted.add(cid);
        const first = byBuyer.get(cid)[0];
        profiles.push(profile({ buyer_id: cid, name: first.buyer_name, buyer_type: 'corporate', source_url: first.source_url }));
    }
    profiles.sort((a, b) => b.events_indexed - a.events_indexed);
    return { dna: profiles, asOf };
}
/** Sector extract — real events whose industry matches the given tokens
 *  (small enough to bundle for the Similar Transactions surface). */
export function buildSectorExtract(tokens) {
    const events = JSON.parse(readFileSync(join(DATA, 'acquisition_events.json'), 'utf8'));
    const seen = new Set();
    return events
        .filter((e) => e.industry && tokens.some((t) => e.industry.toLowerCase().includes(t)))
        .filter((e) => {
        const k = `${e.target_name.toLowerCase()}|${e.announced_date ?? ''}`;
        if (seen.has(k))
            return false;
        seen.add(k);
        return true;
    })
        .sort((a, b) => (b.announced_date ?? '').localeCompare(a.announced_date ?? ''))
        .map((e) => ({
        buyer: e.buyer_name, target: e.target_name, date: e.announced_date ?? null,
        value_usd: e.value_usd ?? null, industry: e.industry, source: e.source,
        source_url: e.source_url, verification_status: e.verification_status,
    }));
}
const SECTOR_TOKENS = ['logistic', 'freight', 'transport', 'supply chain', 'fleet', 'shipping', 'delivery', 'trucking'];
const isMain = process.argv[1]?.endsWith('build.js');
if (isMain) {
    const { dna, asOf } = buildDna();
    writeFileSync(join(DATA, 'buyer_dna.json'), JSON.stringify({ as_of: asOf, profiles: dna }, null, 1));
    // acquisition_dna is the canonical name of this artifact; buyer_dna.json
    // stays as the path the web bundle imports
    writeFileSync(join(DATA, 'acquisition_dna.json'), JSON.stringify({ as_of: asOf, profiles: dna }, null, 1));
    // buyer_outcomes — the pricing ledger per buyer (median/avg/extremes,
    // premium, close rate, time to close), only fields the data supports
    const outcomes = dna.filter((d) => d.disclosed_events > 0 || d.premium_pct != null).map((d) => ({
        buyer_id: d.buyer_id, name: d.name,
        ...(d.median_deal_usd != null ? { median_deal_usd: d.median_deal_usd } : {}),
        ...(d.avg_deal_usd != null ? { avg_deal_usd: d.avg_deal_usd } : {}),
        ...(d.max_deal ? { largest: d.max_deal } : {}),
        ...(d.min_deal ? { smallest: d.min_deal } : {}),
        ...(d.check_size_band ? { check_size_band: d.check_size_band } : {}),
        ...(d.premium_pct != null ? { premium_pct: d.premium_pct } : {}),
        ...(d.close_rate != null ? { close_rate: d.close_rate } : {}),
        ...(d.median_close_days != null ? { median_close_days: d.median_close_days } : {}),
        events_indexed: d.events_indexed, disclosed_events: d.disclosed_events,
        source_url: d.source_url, generated_at: d.generated_at,
    }));
    writeFileSync(join(DATA, 'buyer_outcomes.json'), JSON.stringify({ as_of: asOf, buyers: outcomes }, null, 1));
    // strategic_intent — what each active buyer is buying NOW
    const intent = dna.filter((d) => d.currently_seeking.length > 0).map((d) => ({
        buyer_id: d.buyer_id, name: d.name, appetite: d.appetite, deals_12m: d.deals_12m,
        currently_seeking: d.currently_seeking,
        ...(d.last_acquisition ? { last_acquisition: d.last_acquisition } : {}),
        source_url: d.source_url, generated_at: d.generated_at,
    }));
    writeFileSync(join(DATA, 'strategic_intent.json'), JSON.stringify({ as_of: asOf, buyers: intent }, null, 1));
    const extract = buildSectorExtract(SECTOR_TOKENS);
    writeFileSync(join(DATA, 'sector_transactions.json'), JSON.stringify({ as_of: asOf, tokens: SECTOR_TOKENS, transactions: extract }, null, 1));
    // similar_transactions is the canonical name of the same artifact
    writeFileSync(join(DATA, 'similar_transactions.json'), JSON.stringify({ as_of: asOf, tokens: SECTOR_TOKENS, transactions: extract }, null, 1));
    console.log(`sector_transactions.json: ${extract.length} logistics-relevant events`);
    console.log(`buyer_outcomes.json: ${outcomes.length} · strategic_intent.json: ${intent.length}`);
    const withEvents = dna.filter((d) => d.events_indexed > 0);
    console.log(`buyer_dna.json: ${dna.length} profiles (${withEvents.length} with indexed events)`);
    console.log(`top: ${withEvents.slice(0, 5).map((d) => `${d.name}=${d.events_indexed}`).join(', ')}`);
}
