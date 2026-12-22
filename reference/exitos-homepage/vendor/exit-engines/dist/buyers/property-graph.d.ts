import type { SectorTag } from '../types.js';
export type RelKind = 'acquired' | 'attempted' | 'competes_with' | 'owns';
export interface GraphEntityProps {
    buyer_type: string | null;
    headquarters: string | null;
    countries: readonly string[];
    sectors: readonly SectorTag[];
    sub_sectors: readonly string[];
    acquisition_count: number;
    check_size_low_usd: number | null;
    check_size_high_usd: number | null;
    acquisition_frequency_per_year: number | null;
    appetite_score: number | null;
    historical_premium_pct: number | null;
    historical_close_days: number | null;
    historical_close_rate: number | null;
    public_market_cap_usd: null;
    cash_position_usd: null;
    pe_fund_size_usd: null;
    fund_vintage: null;
    acquisition_team: null;
    corp_dev_contacts: null;
    portfolio_companies: readonly string[];
    expansion_targets: readonly string[];
    strategic_priorities: readonly string[];
}
export interface GraphEntity {
    readonly id: string;
    readonly kind: 'buyer' | 'company';
    readonly name: string;
    readonly props: GraphEntityProps | null;
}
export interface GraphRelation {
    readonly from: string;
    readonly to: string;
    readonly kind: RelKind;
    readonly props: {
        readonly date?: string;
        readonly price_usd?: number;
        readonly status?: string;
        readonly basis?: string;
        readonly sectors?: readonly SectorTag[];
    };
    readonly provenance: {
        readonly source: string;
        readonly ref: string;
    };
}
export interface BuyerGraph {
    readonly entities: readonly GraphEntity[];
    readonly relations: readonly GraphRelation[];
    neighbors(id: string, kind?: RelKind): GraphRelation[];
    portfolioOf(buyerName: string): string[];
    competitorsOf(buyerName: string): Array<{
        name: string;
        basis: string;
    }>;
    attemptsOf(buyerName: string): GraphRelation[];
}
export declare function buildBuyerGraph(): BuyerGraph;
