import type { BuyerEntry } from './registry.js';
import type { BuyerDealOutcomeRollup } from './outcomes.js';
export type StatConfidence = 'experimental' | 'low' | 'medium' | 'high';
export interface ConfidenceLabel {
    readonly tier: StatConfidence;
    readonly sample: number;
    readonly note: string;
}
export declare function confidenceFromSample(n: number, label?: string): ConfidenceLabel;
export interface ExpectedOutcome {
    readonly impliedPriceUsd: number;
    readonly expectedHeadlineUsd: number;
    readonly expectedClosingUsd: number;
    readonly expectedDaysToCash: number;
    readonly premiumPct: number;
    readonly closeRatePct: number;
    readonly retradePct: number;
    readonly premiumConfidence: ConfidenceLabel;
    readonly closeRateConfidence: ConfidenceLabel;
    readonly retradeConfidence: ConfidenceLabel;
    readonly daysToCashConfidence: ConfidenceLabel;
    readonly overallConfidence: ConfidenceLabel;
    readonly usedFallback: boolean;
}
export declare function computeExpectedOutcome(_buyer: BuyerEntry, outcomes: BuyerDealOutcomeRollup, impliedPriceUsd: number): ExpectedOutcome;
