export interface BuyerDna {
    buyer_id: string;
    name: string;
    buyer_type: string;
    country?: string;
    events_indexed: number;
    disclosed_events: number;
    last_acquisition?: {
        date: string;
        target: string;
    };
    max_deal?: {
        usd: number;
        target: string;
    };
    min_deal?: {
        usd: number;
        target: string;
    };
    avg_deal_usd?: number;
    median_deal_usd?: number;
    check_size_band?: {
        low_usd: number;
        high_usd: number;
    };
    deals_12m: number;
    deals_3y: number;
    appetite: 'high' | 'medium' | 'low' | 'no_events';
    sector_tokens: Array<{
        token: string;
        count: number;
    }>;
    verified_events: number;
    frequency_per_year?: number;
    preferred_geography: Array<{
        country: string;
        count: number;
    }>;
    premium_pct?: number;
    close_rate?: number;
    median_close_days?: number;
    currently_seeking: string[];
    industry_official?: string;
    sector_exitos?: string[];
    derived_from: 'acquisition_events.json';
    source_url: string;
    generated_at: string;
}
/** Typical check-size band from disclosed deal values: p10–p90, nice-rounded. */
export declare function checkSizeBand(values: number[]): {
    low_usd: number;
    high_usd: number;
} | undefined;
export declare function buildDna(): {
    dna: BuyerDna[];
    asOf: string;
};
/** Sector extract — real events whose industry matches the given tokens
 *  (small enough to bundle for the Similar Transactions surface). */
export declare function buildSectorExtract(tokens: string[]): unknown[];
