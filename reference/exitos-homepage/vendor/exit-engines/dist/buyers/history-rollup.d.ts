import type { AcquisitionEvent, BuyerHistoryRollup, ConfidenceTier } from './history-types.js';
export interface RollupOptions {
    readonly minTier?: ConfidenceTier;
    readonly asOfIso?: string;
}
export declare function rollupBuyerHistory(buyerName: string, optsOrAsOf?: RollupOptions | string, history?: readonly AcquisitionEvent[]): BuyerHistoryRollup;
