import type { CompanyProfile } from '../types.js';
import { type BuyerCandidate } from './engine.js';
import { type BuyerIntent } from './intent.js';
import { type AdjacentBuyer } from './graph.js';
export interface PipelineLayer {
    readonly id: string;
    readonly name: string;
    readonly pool: number;
    readonly note: string;
}
export interface RankedOutcome {
    readonly rank: number;
    readonly candidate: BuyerCandidate;
    readonly intent: BuyerIntent;
    /** probability × expected realized value — the number the list is ranked by.
     *  A rich-history buyer with weak fit must not outrank a strong-fit buyer:
     *  the expected result only exists if THIS buyer transacts with THIS company. */
    readonly fitAdjustedUsd: number;
    readonly whyRanked: readonly string[];
}
export interface AcquisitionIntelligenceReport {
    readonly layers: readonly PipelineLayer[];
    readonly ranked: readonly RankedOutcome[];
    readonly hidden: readonly AdjacentBuyer[];
    readonly summary: string;
}
export interface IntelligenceOptions {
    readonly impliedPriceUsd?: number;
    readonly limit?: number;
    readonly minIntentScore?: number;
}
export declare function runAcquisitionIntelligence(company: CompanyProfile, opts?: IntelligenceOptions): AcquisitionIntelligenceReport;
