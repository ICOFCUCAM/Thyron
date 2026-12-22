import type { AcquisitionEvent, ConfidenceTier } from './history-types.js';
export declare function closeDurationDays(event: AcquisitionEvent): number | undefined;
export declare function premiumPct(event: AcquisitionEvent): number | undefined;
export interface BuyerDealOutcomeRollup {
    readonly buyerName: string;
    readonly aggregateTier: ConfidenceTier;
    readonly loiCount: number;
    readonly closedCount: number;
    readonly lostCount: number;
    readonly withdrawnCount: number;
    readonly pendingCount: number;
    readonly closeRatePct?: number;
    readonly avgCloseDays?: number;
    readonly medianCloseDays?: number;
    readonly fastestCloseDays?: number;
    readonly slowestCloseDays?: number;
    readonly avgPremiumPct?: number;
    readonly medianPremiumPct?: number;
    readonly premiumSampleSize: number;
    readonly avgRetradePct?: number;
    readonly retradeSampleSize: number;
    readonly mostRecentLoss?: {
        readonly targetName: string;
        readonly winningBuyerName: string;
        readonly announcedDate: string;
    };
}
export interface OutcomeOptions {
    readonly minTier?: ConfidenceTier;
}
export declare function rollupBuyerOutcomes(buyerName: string, opts?: OutcomeOptions, history?: readonly AcquisitionEvent[]): BuyerDealOutcomeRollup;
export interface OutcomeStandouts {
    readonly fastestCloser?: {
        buyerName: string;
        medianCloseDays: number;
    };
    readonly highestPremium?: {
        buyerName: string;
        avgPremiumPct: number;
    };
    readonly bestCloseRate?: {
        buyerName: string;
        closeRatePct: number;
        resolved: number;
    };
}
export declare function compareOutcomes(rollups: readonly BuyerDealOutcomeRollup[]): OutcomeStandouts;
