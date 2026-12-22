import { type IngestedAcquisition } from './types.js';
export declare function resolveCik(name: string): Promise<string | undefined>;
export interface SecFiling {
    readonly accession: string;
    readonly filed: string;
    readonly form: string;
    readonly items: string;
    readonly url: string;
}
export declare function itemTwoOhOneFilings(cik: string): Promise<SecFiling[]>;
/** Filing-level acquisition events — primary-source records in their own right. */
export declare function filingsToEvents(buyerName: string, filings: SecFiling[]): IngestedAcquisition[];
/** Mark wiki-sourced records 'corroborated' when an 8-K item 2.01 by the
 *  same buyer exists within ±90 days of the record's date. */
export declare function corroborate(records: IngestedAcquisition[], filingsByBuyer: Map<string, SecFiling[]>): IngestedAcquisition[];
