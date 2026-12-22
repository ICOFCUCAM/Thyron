export interface IndexEventInput {
    readonly buyer_id: string;
    readonly announced_date?: string;
    readonly value_usd?: number;
    readonly industry?: string;
}
export interface SectorIndex {
    readonly sector: string;
    readonly volume: number;
    readonly volume12m: number;
    readonly volumePrior12m: number;
    readonly trendPct: number | null;
    readonly activeBuyers: number;
    readonly disclosedDeals: number;
    readonly medianDealUsd: number | null;
    readonly totalDisclosedUsd: number;
}
export declare function sectorIndexes(events: readonly IndexEventInput[]): SectorIndex[];
