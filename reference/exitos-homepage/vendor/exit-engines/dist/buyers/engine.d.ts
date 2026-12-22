import type { CompanyProfile, EngineMeta } from '../types.js';
import type { BuyerEntry, BuyerType } from './registry.js';
import type { BuyerHistoryRollup } from './history-types.js';
import type { BuyerDealOutcomeRollup } from './outcomes.js';
import type { ExpectedOutcome } from './expected-outcome.js';
export interface BuyerSignal {
    readonly text: string;
    readonly kind: 'derived' | 'verified' | 'unverified' | 'estimated' | 'caution';
}
export interface BuyerCandidate {
    readonly buyer: BuyerEntry;
    readonly probability: number;
    readonly rationale: string;
    readonly signals: readonly BuyerSignal[];
    readonly estimatedCheck: {
        readonly low: number;
        readonly high: number;
        readonly currency: 'USD';
    };
    readonly fitDimensions: {
        readonly sectorFit: number;
        readonly modelFit: number;
        readonly checkFit: number;
        readonly geographyFit: number;
        readonly activityFit: number;
        readonly historyFit: number;
    };
    readonly history: BuyerHistoryRollup;
    readonly outcomes: BuyerDealOutcomeRollup;
    readonly expectedOutcome: ExpectedOutcome;
}
export interface BuyerDiscoveryReport {
    readonly meta: EngineMeta;
    readonly companyHeadlineUsd: number;
    readonly candidates: readonly BuyerCandidate[];
    readonly byType: Readonly<Record<BuyerType, number>>;
    readonly rankBy: 'probability' | 'expected_outcome';
    readonly summary: string;
}
export interface RunOptions {
    readonly impliedPriceUsd?: number;
    readonly minProbability?: number;
    readonly limit?: number;
    readonly sortBy?: 'probability' | 'expected_outcome';
}
export declare function runBuyerDiscovery(company: CompanyProfile, opts?: RunOptions): BuyerDiscoveryReport;
