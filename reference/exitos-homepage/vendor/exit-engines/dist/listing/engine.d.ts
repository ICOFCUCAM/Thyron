import type { CompanyProfile, EngineMeta } from '../types.js';
export type ListingVisibility = 'public_anonymized' | 'private_full' | 'unlisted';
export interface MarketplaceListing {
    readonly listingId: string;
    readonly title: string;
    readonly fullName?: string;
    readonly visibility: ListingVisibility;
    readonly sector: string;
    readonly businessModel: string;
    readonly jurisdiction: string;
    readonly foundedYear: number;
    readonly headline: {
        readonly arrUsd?: number;
        readonly ttmRevenueUsd?: number;
        readonly grossMarginPct: number;
        readonly arrGrowthYoyPct: number;
        readonly ebitdaMarginPct: number;
    };
    readonly askingPriceUsd: {
        readonly low: number;
        readonly mid: number;
        readonly high: number;
    };
    readonly readinessScore: number;
    readonly readinessBand: string;
    readonly highlights: readonly string[];
    readonly idealBuyerProfile: {
        readonly preferredTypes: readonly string[];
        readonly checkSizeUsd: {
            readonly low: number;
            readonly high: number;
        };
        readonly geography: readonly string[];
    };
    readonly meta: EngineMeta;
}
export interface BuyerMatch {
    readonly buyerName: string;
    readonly buyerType: string;
    readonly matchScore: number;
    readonly rationale: string;
    readonly suggestedOutreach: 'cold_intro' | 'banker_intro' | 'warm_referral' | 'direct';
}
export interface ListingMatches {
    readonly listingId: string;
    readonly matches: readonly BuyerMatch[];
    readonly summary: string;
}
export interface CreateListingOptions {
    readonly visibility?: ListingVisibility;
    readonly highlightLimit?: number;
}
export declare function createListing(company: CompanyProfile, options?: CreateListingOptions): MarketplaceListing;
export declare function matchBuyersToListing(listing: MarketplaceListing, company: CompanyProfile, options?: {
    readonly limit?: number;
    readonly minScore?: number;
}): ListingMatches;
