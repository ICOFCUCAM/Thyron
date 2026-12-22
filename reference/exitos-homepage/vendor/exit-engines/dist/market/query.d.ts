import type { AcquisitionIndex, IndexEvent } from './types.js';
import type { Region } from './regions.js';
export interface GraphQuery {
    readonly sector?: string;
    readonly region?: Region;
    readonly country?: string;
    readonly minUsd?: number;
    readonly maxUsd?: number;
    readonly sinceYear?: number;
    readonly buyer?: string;
    readonly limit?: number;
}
export interface BuyerRollup {
    readonly buyer_id: string;
    readonly name: string;
    readonly deals: number;
    readonly disclosedUsd: number;
}
export interface GraphResult {
    readonly query: GraphQuery;
    readonly events: readonly IndexEvent[];
    readonly buyers: readonly BuyerRollup[];
    readonly totalMatched: number;
    readonly disclosedUsd: number;
    readonly note: string;
}
export declare function queryAcquisitions(index: AcquisitionIndex, q: GraphQuery): GraphResult;
