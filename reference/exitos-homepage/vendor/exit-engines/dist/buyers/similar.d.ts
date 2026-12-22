import type { CompanyProfile } from '../types.js';
export interface SimilarExit {
    readonly target: string;
    readonly buyer: string;
    readonly date?: string;
    readonly priceUsd?: number;
    readonly premiumPct?: number;
    readonly closeDays?: number;
    readonly status: string;
    readonly rationale: string;
    readonly sourceRef: string;
}
export interface SimilarTransactionsReport {
    readonly sector: string;
    readonly similarExits: readonly SimilarExit[];
    readonly likelyBuyers: ReadonlyArray<{
        name: string;
        fitAdjustedUsd: number;
        probabilityPct: number;
    }>;
    readonly medians: {
        premiumPct?: number;
        closeDays?: number;
        priceUsd?: number;
    };
    readonly confidence: {
        tier: string;
        sample: number;
        note: string;
    };
    readonly summary: string;
}
export declare function runSimilarTransactions(company: CompanyProfile, limit?: number): SimilarTransactionsReport;
