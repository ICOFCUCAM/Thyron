import type { SectorTag } from '../types.js';
import { type BuyerEntry } from './registry.js';
export interface GraphEdge {
    readonly a: string;
    readonly b: string;
    readonly sharedSectors: readonly SectorTag[];
    readonly weight: number;
}
export interface AdjacentBuyer {
    readonly buyer: BuyerEntry;
    readonly via: string;
    readonly sharedSectors: readonly SectorTag[];
    readonly weight: number;
    readonly reason: string;
}
/** The co-acquisition graph over every buyer with history on record. */
export declare function buildAcquisitionGraph(): readonly GraphEdge[];
/** Hidden buyers for a sector: registry mandates with no direct sector
 *  coverage, reached through the co-acquisition graph. */
export declare function discoverAdjacentBuyers(sector: SectorTag, limit?: number): readonly AdjacentBuyer[];
