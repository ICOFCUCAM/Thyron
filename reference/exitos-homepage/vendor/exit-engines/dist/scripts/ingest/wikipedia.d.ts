import { type IngestedAcquisition } from './types.js';
/** From the master index, enumerate every per-company acquisition list page. */
export declare function discoverListPages(): Promise<string[]>;
interface ColumnMap {
    date?: number;
    target?: number;
    industry?: number;
    country?: number;
    value?: number;
    valueIsUsd?: boolean;
}
declare function mapColumns(headerCells: string[]): ColumnMap | null;
declare const buyerFromTitle: (title: string) => string;
/** Pure parser — rendered page HTML → records (unit-testable offline). */
export declare function parseAcquisitionTables(html: string, title: string): IngestedAcquisition[];
/** Parse one acquisition-list page → records. */
export declare function ingestListPage(title: string): Promise<IngestedAcquisition[]>;
export { buyerFromTitle, mapColumns };
