export interface RadarDelta {
    readonly buyer_id: string;
    readonly name: string;
    readonly kind: 'appetite_change' | 'new_acquisition' | 'cadence_shift' | 'new_buyer';
    readonly before: string;
    readonly after: string;
    readonly detail: string;
    readonly detected_at: string;
}
export declare function detectDeltas(): RadarDelta[];
