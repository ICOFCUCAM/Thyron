import type { MarketplaceListing, ListingMatches } from '../listing/engine.js';
import type { NdaInstance } from '../nda/types.js';
export declare const MANDATE_STATES: readonly ["anonymous_mandate", "buyer_pool", "qualified_buyers", "interest_signals", "nda_state", "cim_state", "loi_state", "bid_room", "diligence_room", "close_room"];
export type MandateState = (typeof MANDATE_STATES)[number];
export interface StateEvidence {
    readonly state: MandateState;
    readonly reached: boolean;
    readonly evidence: string;
}
export interface MandateStateReport {
    readonly current: MandateState;
    readonly index: number;
    readonly trail: readonly StateEvidence[];
    readonly blockedBy?: string;
}
export interface MandateInputs {
    readonly listing?: MarketplaceListing;
    readonly matches?: ListingMatches;
    readonly ndas?: readonly NdaInstance[];
    readonly offers?: ReadonlyArray<{
        stage: string;
        headlinePriceUsd: number;
    }>;
    readonly diligenceOpen?: boolean;
    readonly closingStarted?: boolean;
}
/** Derive the mandate's live state from the engine artifacts. */
export declare function deriveMandateState(i: MandateInputs): MandateStateReport;
