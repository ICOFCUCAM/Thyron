import type { BusinessModel, SectorTag } from '../types.js';
export interface MultiplesBand {
    readonly low: number;
    readonly mid: number;
    readonly high: number;
}
export interface SectorMultiples {
    readonly arr?: MultiplesBand;
    readonly revenue?: MultiplesBand;
    readonly ebitda?: MultiplesBand;
    readonly gmv?: MultiplesBand;
    readonly rule40Premium?: number;
    readonly netRetentionPremium?: number;
}
export declare const MULTIPLES: Record<SectorTag, SectorMultiples>;
export declare const COUNTRY_ADJUSTMENT: Record<string, number>;
export declare function countryAdjustment(jurisdiction: string): number;
export declare function defaultSectorForModel(model: BusinessModel): SectorTag;
