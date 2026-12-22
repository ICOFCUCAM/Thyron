import type { Region } from './regions.js';
export interface IndexEvent {
    readonly bid: string;
    readonly b: string;
    readonly t: string;
    readonly d?: string;
    readonly v?: number;
    readonly i?: string;
    readonly c?: string;
    readonly r: Region;
    readonly s: string;
}
export interface AcquisitionIndex {
    readonly as_of: string;
    readonly count: number;
    readonly events: readonly IndexEvent[];
}
export interface SectorHeat {
    readonly token: string;
    readonly deals: number;
    readonly disclosedUsd: number;
}
export interface GeoDensity {
    readonly region: Region;
    readonly deals: number;
    readonly disclosedUsd: number;
}
export interface Corridor {
    readonly from: Region;
    readonly to: Region;
    readonly deals: number;
}
export interface ActiveAcquirer {
    readonly buyer_id: string;
    readonly name: string;
    readonly deals: number;
    readonly recentDeals: number;
    readonly lastDate?: string;
}
export interface MarketIntelligence {
    readonly as_of: string;
    readonly totalEvents: number;
    readonly disclosedEvents: number;
    readonly totalDisclosedUsd: number;
    readonly sectorHeat: readonly SectorHeat[];
    readonly geoDensity: readonly GeoDensity[];
    readonly corridors: readonly Corridor[];
    readonly topAcquirers: readonly ActiveAcquirer[];
    readonly source: string;
}
