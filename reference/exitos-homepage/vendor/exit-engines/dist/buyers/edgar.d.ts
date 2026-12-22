import type { AcquisitionEvent } from './history-types.js';
import type { SectorTag } from '../types.js';
export interface EdgarConfig {
    readonly userAgent: string;
    readonly fetcher?: typeof fetch;
    readonly throttleMs?: number;
}
export interface EdgarBuyer {
    readonly buyerName: string;
    readonly cik: string;
    readonly sectorHint?: SectorTag;
}
export declare function fetchEdgar8KFilings(buyer: EdgarBuyer, config: EdgarConfig, sinceIso?: string): Promise<readonly EdgarFiling[]>;
export interface EdgarFiling {
    readonly accessionNumber: string;
    readonly filingDate: string;
    readonly form: '8-K' | '10-K';
    readonly items: readonly string[];
    readonly primaryDocument: string;
    readonly cik: string;
    readonly buyerName: string;
}
export declare function extractAcquisitionFromFiling(filing: EdgarFiling, config: EdgarConfig): Promise<AcquisitionEvent | null>;
export declare const EDGAR_BUYER_CIKS: readonly EdgarBuyer[];
