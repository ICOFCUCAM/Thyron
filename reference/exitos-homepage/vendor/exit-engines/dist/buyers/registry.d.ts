import type { BusinessModel, SectorTag } from '../types.js';
export type BuyerType = 'strategic' | 'pe' | 'vc' | 'family_office' | 'sponsor';
export interface BuyerEntry {
    readonly name: string;
    readonly buyerType: BuyerType;
    readonly sectorsActive: readonly SectorTag[];
    readonly modelsActive: readonly BusinessModel[];
    readonly checkSizeLowUsd: number;
    readonly checkSizeHighUsd: number;
    readonly geographyPreferred: readonly string[];
    readonly recentActivityScore: number;
    readonly appetite: 'active' | 'warm' | 'dormant';
    readonly thesis: string;
}
export declare const BUYER_REGISTRY: readonly BuyerEntry[];
