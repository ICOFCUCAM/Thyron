export type TermCategory = 'price' | 'consideration' | 'earnout' | 'escrow' | 'indemnity' | 'retention' | 'non_compete' | 'tax_structure' | 'closing_conditions' | 'exclusivity' | 'reps_warranties';
export interface Term {
    readonly category: TermCategory;
    readonly label: string;
    readonly value: string;
    readonly numeric?: number;
}
export interface Offer {
    readonly offerId: string;
    readonly buyerName: string;
    readonly buyerType: 'strategic' | 'pe' | 'vc' | 'family_office' | 'sponsor';
    readonly receivedAt: string;
    readonly headlinePriceUsd: number;
    readonly cashPct: number;
    readonly stockPct: number;
    readonly earnoutPct: number;
    readonly terms: readonly Term[];
    readonly stage: 'received' | 'countered' | 'accepted' | 'declined' | 'expired';
    readonly expiresAt?: string;
}
export interface ReservationLines {
    readonly minHeadlinePriceUsd: number;
    readonly minCashPct: number;
    readonly maxEarnoutPct: number;
    readonly maxEscrowPct?: number;
    readonly maxEscrowMonths?: number;
    readonly maxRetentionMonths?: number;
    readonly maxNonCompeteScope?: 'local' | 'national' | 'continental' | 'worldwide';
    readonly maxIndemnityCapPct?: number;
    readonly preferredTaxStructure?: 'stock_sale' | 'asset_sale' | 'merger';
}
export interface OfferConflict {
    readonly term: string;
    readonly severity: 'soft' | 'hard';
    readonly reason: string;
    readonly counterProposal?: string;
}
export interface OfferEvaluation {
    readonly offer: Offer;
    readonly score: number;
    readonly dimensions: {
        readonly price: {
            score: number;
            weight: number;
            comment: string;
        };
        readonly consideration: {
            score: number;
            weight: number;
            comment: string;
        };
        readonly downsideRisk: {
            score: number;
            weight: number;
            comment: string;
        };
        readonly founderImpact: {
            score: number;
            weight: number;
            comment: string;
        };
    };
    readonly conflicts: readonly OfferConflict[];
    readonly recommendation: 'accept' | 'counter' | 'decline' | 'engage';
    readonly counterMoves: readonly string[];
    readonly impliedNetToFoundersUsd: number;
}
export interface OfferComparison {
    readonly offers: readonly OfferEvaluation[];
    readonly leader?: string;
    readonly delta: ReadonlyArray<{
        readonly term: string;
        readonly notes: string;
    }>;
    readonly summary: string;
}
export interface NegotiationState {
    readonly activeOffers: number;
    readonly leadingBuyer?: string;
    readonly stage: 'sourcing' | 'engaged' | 'diligence' | 'loi' | 'signed' | 'closed' | 'dead';
    readonly daysSinceLastMove?: number;
    readonly nextMove: string;
    readonly leverage: 'low' | 'medium' | 'high';
    readonly recommendations: readonly string[];
}
