// ── INGESTION DATA CONTRACTS ────────────────────────────────────────
// Every record that enters the acquisition registries MUST carry full
// provenance. No mock data, no generated buyers, no generated
// acquisitions: a record without a real source_url cannot be constructed
// through these types' factory (see meta()).
/** Factory enforcing provenance — throws rather than emit an unsourced record. */
export function meta(source, source_url, confidence, verification_status) {
    if (!/^https?:\/\//.test(source_url)) {
        throw new Error(`refusing to create record without a real source_url (got: ${source_url})`);
    }
    const now = new Date().toISOString();
    return { source, source_url, confidence, verification_status, last_updated: now, date_collected: now, last_refreshed: now };
}
export const slug = (s) => s.toLowerCase().normalize('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/[\s_]+/g, '-').slice(0, 64);
export function acquisitionId(buyer, target, date) {
    return `${slug(buyer)}__${slug(target)}__${date ?? 'undated'}`;
}
