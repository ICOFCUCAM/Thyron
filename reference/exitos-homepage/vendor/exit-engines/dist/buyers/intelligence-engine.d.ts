import type { CompanyProfile } from '../types.js';
export interface BuyerIntelligenceProfile {
    readonly name: string;
    readonly buyerType: string;
    readonly qualified: boolean;
    readonly closeProbabilityPct: number;
    readonly dna: {
        readonly appetite: string;
        readonly sectorsActive: readonly string[];
        readonly dealsOnRecord: number;
        readonly lastTarget?: string;
    };
    readonly acquisitionHistory: {
        readonly totalDeals: number;
        readonly lastTarget?: string;
        readonly closeRatePct?: number;
    };
    readonly acquisitionAppetite: string;
    readonly expectedInterest: {
        readonly score: number;
        readonly tier: string;
    };
    readonly historicalPremiumPct?: number;
    readonly expectedDaysToClose: number;
    readonly whyRanked: readonly string[];
    readonly source: string;
}
export interface BuyerIntelligenceReport {
    readonly company: string;
    readonly qualifiedCount: number;
    readonly scoredCount: number;
    readonly registrySize: number;
    readonly profiles: readonly BuyerIntelligenceProfile[];
    readonly summary: string;
    readonly source: string;
    readonly generatedAt: string;
}
export interface BuyerIntelligenceOptions {
    readonly impliedPriceUsd?: number;
    readonly limit?: number;
}
/** Engine 1 — one call, the seven buyer-intelligence outputs per buyer. */
export declare function runBuyerIntelligenceEngine(company: CompanyProfile, opts?: BuyerIntelligenceOptions): BuyerIntelligenceReport;
