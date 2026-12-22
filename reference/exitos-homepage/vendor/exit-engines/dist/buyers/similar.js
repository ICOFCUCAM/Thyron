import { ACQUISITION_HISTORY } from './history.js';
import { closeDurationDays, premiumPct } from './outcomes.js';
import { confidenceFromSample } from './expected-outcome.js';
import { runAcquisitionIntelligence } from './intelligence.js';
const median = (xs) => {
    if (!xs.length)
        return undefined;
    const s = [...xs].sort((a, b) => a - b);
    const m = Math.floor(s.length / 2);
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
export function runSimilarTransactions(company, limit = 8) {
    const sector = company.sector;
    // comparables: same-sector events from the source-referenced history
    const comps = ACQUISITION_HISTORY
        .filter((e) => e.sector === sector && e.status !== 'lost_bid')
        .sort((a, b) => (b.announcedDate || '').localeCompare(a.announcedDate || ''))
        .slice(0, limit);
    const similarExits = comps.map((e) => {
        const prem = premiumPct(e);
        const days = closeDurationDays(e);
        return {
            target: e.targetName,
            buyer: e.buyerName,
            ...(e.announcedDate ? { date: e.announcedDate } : {}),
            ...(e.headlinePriceUsd ? { priceUsd: e.headlinePriceUsd } : {}),
            ...(prem != null ? { premiumPct: prem } : {}),
            ...(days != null ? { closeDays: days } : {}),
            status: e.status,
            rationale: `Same sector (${sector.replace(/_/g, ' ')})${e.targetGeography === company.jurisdiction ? ' and same jurisdiction' : ''}${e.status === 'closed' ? ' · completed transaction' : ''}`,
            sourceRef: e.sourceRefs[0] ? `${e.sourceRefs[0].kind}:${e.sourceRefs[0].ref}` : 'manual',
        };
    });
    // who repeats the pattern: the pipeline's fit-adjusted ranking
    const intel = runAcquisitionIntelligence(company, { limit: 5 });
    const likelyBuyers = intel.ranked.map((r) => ({
        name: r.candidate.buyer.name,
        fitAdjustedUsd: r.fitAdjustedUsd,
        probabilityPct: Math.round(r.candidate.probability * 100),
    }));
    const medians = {
        ...(median(similarExits.map((s) => s.premiumPct).filter((x) => x != null)) != null
            ? { premiumPct: median(similarExits.map((s) => s.premiumPct).filter((x) => x != null)) } : {}),
        ...(median(similarExits.map((s) => s.closeDays).filter((x) => x != null)) != null
            ? { closeDays: median(similarExits.map((s) => s.closeDays).filter((x) => x != null)) } : {}),
        ...(median(similarExits.map((s) => s.priceUsd).filter((x) => x != null)) != null
            ? { priceUsd: median(similarExits.map((s) => s.priceUsd).filter((x) => x != null)) } : {}),
    };
    const conf = confidenceFromSample(similarExits.length, 'comparable transactions');
    const top = likelyBuyers[0];
    const summary = similarExits.length
        ? `${similarExits.length} comparable ${sector.replace(/_/g, ' ')} exits on record` +
            (medians.premiumPct != null ? `, median premium ${(medians.premiumPct * 100).toFixed(0)}%` : '') +
            (medians.closeDays != null ? `, median ${Math.round(medians.closeDays)} days to close` : '') +
            (top ? `. ${top.name} is the most likely repeat buyer.` : '.')
        : `No same-sector comparables indexed yet for ${sector.replace(/_/g, ' ')} — the radar widens this with every ingest run.`;
    return {
        sector,
        similarExits,
        likelyBuyers,
        medians,
        confidence: { tier: conf.tier, sample: conf.sample, note: conf.note },
        summary,
    };
}
