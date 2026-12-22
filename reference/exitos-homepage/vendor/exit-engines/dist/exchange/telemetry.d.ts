import type { NdaInstance } from '../nda/types.js';
import type { Offer } from '../negotiation/types.js';
export type MandateEventKind = 'matched' | 'nda_requested' | 'nda_signed' | 'loi_issued' | 'diligence_started' | 'closed' | 'walked_away';
export interface MandateEvent {
    readonly buyerId: string;
    readonly buyerName: string;
    readonly listingId: string;
    readonly kind: MandateEventKind;
    readonly at: string;
}
/** Derive a typed event stream from the platform's process artifacts. */
export declare function mandateEventsFrom(input: {
    listingId: string;
    matchedBuyers?: ReadonlyArray<{
        id?: string;
        name: string;
    }>;
    ndas?: readonly NdaInstance[];
    offers?: readonly Offer[];
}): MandateEvent[];
export interface BuyerResponseStats {
    readonly buyerId: string;
    readonly buyerName: string;
    readonly matched: boolean;
    readonly ndaSigned: boolean;
    readonly loiIssued: boolean;
    readonly closed: boolean;
    readonly walkedAway: boolean;
    readonly timeToNdaDays: number | null;
    readonly timeToLoiDays: number | null;
    readonly timeToCloseDays: number | null;
}
/** Per-buyer response record across the event stream. */
export declare function aggregateBuyerResponse(events: readonly MandateEvent[]): BuyerResponseStats[];
export interface ProcessFunnel {
    readonly matched: number;
    readonly ndaSigned: number;
    readonly loiIssued: number;
    readonly closed: number;
    readonly walkedAway: number;
    readonly ndaConversionPct: number | null;
    readonly loiConversionPct: number | null;
    readonly medianTimeToNdaDays: number | null;
    readonly medianTimeToLoiDays: number | null;
    readonly medianTimeToCloseDays: number | null;
}
/** Population funnel across all buyers in the stream. */
export declare function processFunnel(stats: readonly BuyerResponseStats[]): ProcessFunnel;
