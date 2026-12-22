import type { AcquisitionEvent } from './history-types.js';
import type { SectorTag } from '../types.js';
export interface WikidataConfig {
    readonly userAgent: string;
    readonly fetcher?: typeof fetch;
}
export interface WikidataBuyer {
    readonly buyerName: string;
    readonly qid: string;
    readonly sectorHint?: SectorTag;
}
export declare function fetchWikidataAcquisitions(buyer: WikidataBuyer, config: WikidataConfig): Promise<readonly AcquisitionEvent[]>;
export declare const WIKIDATA_BUYER_QIDS: readonly WikidataBuyer[];
