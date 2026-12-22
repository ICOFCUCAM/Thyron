import type { BuyerEntry } from './registry.js';
import type { BuyerHistoryRollup } from './history-types.js';
export type IntentSignalKind = 'cadence' | 'recency' | 'appetite' | 'activity' | 'capital_raised' | 'statements' | 'hiring';
export interface IntentSignal {
    readonly kind: IntentSignalKind;
    readonly detail: string;
    readonly contribution: number;
    readonly observed: boolean;
}
export interface BuyerIntent {
    readonly score: number;
    readonly tier: 'high' | 'medium' | 'low';
    readonly signals: readonly IntentSignal[];
    readonly observedSignals: number;
    readonly headline: string;
}
export declare function assessIntent(buyer: BuyerEntry, history: BuyerHistoryRollup): BuyerIntent;
