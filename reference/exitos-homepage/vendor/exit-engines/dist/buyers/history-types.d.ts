import type { SectorTag } from '../types.js';
export type ConfidenceTier = 'verified' | 'unverified' | 'estimated' | 'synthetic';
export interface AcquisitionEvent {
    readonly buyerName: string;
    readonly targetName: string;
    readonly announcedDate: string;
    readonly closedDate?: string;
    readonly headlinePriceUsd?: number;
    readonly priorReferencePriceUsd?: number;
    readonly sector?: SectorTag;
    readonly targetGeography?: string;
    readonly status: 'closed' | 'announced' | 'terminated' | 'pending' | 'lost_bid';
    readonly winningBuyerName?: string;
    readonly sourceRefs: readonly AcquisitionSource[];
    readonly confidence: ConfidenceTier;
    readonly priceConfidence?: ConfidenceTier;
}
export interface AcquisitionSource {
    readonly kind: 'edgar_8k' | 'edgar_10k' | 'wikidata' | 'press_release' | 'manual';
    readonly ref: string;
    readonly retrievedAt?: string;
    readonly verified?: boolean;
}
export interface BuyerHistoryRollup {
    readonly buyerName: string;
    readonly aggregateTier: ConfidenceTier;
    readonly totalDeals: number;
    readonly dealsLast12Months: number;
    readonly dealsLast3Years: number;
    readonly avgDisclosedCheckUsd?: number;
    readonly medianDisclosedCheckUsd?: number;
    readonly largestDealUsd?: number;
    readonly lastAcquiredAt?: string;
    readonly lastTargetName?: string;
    readonly lastTargetConfidence?: ConfidenceTier;
    readonly sectorMix: Readonly<Partial<Record<SectorTag, number>>>;
    readonly geographyMix: Readonly<Record<string, number>>;
    readonly terminatedDeals: number;
    readonly coverageByTier: Readonly<Record<ConfidenceTier, number>>;
}
