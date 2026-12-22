import { runAcquisitionIntelligence } from './intelligence.js';
import { VALUATION_FRAMEWORK } from '../valuation/framework.js';
import { BUYER_REGISTRY } from './registry.js';
/** Engine 1 — one call, the seven buyer-intelligence outputs per buyer. */
export function runBuyerIntelligenceEngine(company, opts = {}) {
    const bar = VALUATION_FRAMEWORK.buyerUniverse.qualifiedProbabilityBar;
    const intel = runAcquisitionIntelligence(company, {
        ...(opts.impliedPriceUsd != null ? { impliedPriceUsd: opts.impliedPriceUsd } : {}),
        limit: opts.limit ?? 12,
    });
    const profiles = intel.ranked.map((r) => {
        const c = r.candidate;
        const o = c.outcomes;
        return {
            name: c.buyer.name,
            buyerType: c.buyer.buyerType,
            qualified: c.probability >= bar,
            closeProbabilityPct: Math.round(c.probability * 100),
            dna: {
                appetite: r.intent.tier,
                sectorsActive: c.buyer.sectorsActive,
                dealsOnRecord: c.history.totalDeals,
                ...(c.history.lastTargetName ? { lastTarget: c.history.lastTargetName } : {}),
            },
            acquisitionHistory: {
                totalDeals: c.history.totalDeals,
                ...(c.history.lastTargetName ? { lastTarget: c.history.lastTargetName } : {}),
                ...(o.closeRatePct != null ? { closeRatePct: Math.round(o.closeRatePct * 100) } : {}),
            },
            acquisitionAppetite: c.buyer.appetite,
            expectedInterest: { score: r.intent.score, tier: r.intent.tier },
            ...(o.avgPremiumPct != null ? { historicalPremiumPct: Math.round(o.avgPremiumPct * 100) } : {}),
            expectedDaysToClose: Math.round(c.expectedOutcome.expectedDaysToCash),
            whyRanked: r.whyRanked,
            source: 'ExitOS Buyer Graph · Acquisition Registry (EDGAR · Wikidata · public disclosures)',
        };
    });
    const qualifiedCount = profiles.filter((p) => p.qualified).length;
    return {
        company: company.name,
        qualifiedCount,
        scoredCount: profiles.length,
        registrySize: BUYER_REGISTRY.length,
        profiles,
        summary: intel.summary,
        source: 'ExitOS Buyer Intelligence Engine',
        generatedAt: new Date().toISOString(),
    };
}
