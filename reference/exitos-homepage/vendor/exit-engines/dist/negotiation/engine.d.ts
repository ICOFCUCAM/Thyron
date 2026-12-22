import type { CompanyProfile, EngineMeta } from '../types.js';
import type { ValuationReport } from '../valuation/engine.js';
import type { Offer, OfferEvaluation, OfferComparison, NegotiationState, ReservationLines } from './types.js';
export interface EvaluateOptions {
    readonly weights?: Partial<{
        price: number;
        consideration: number;
        downsideRisk: number;
        founderImpact: number;
    }>;
}
export declare function evaluateOffer(offer: Offer, company: CompanyProfile, valuation: ValuationReport, reserve: ReservationLines, opts?: EvaluateOptions): OfferEvaluation;
export declare function compareOffers(offers: readonly Offer[], company: CompanyProfile, valuation: ValuationReport, reserve: ReservationLines): OfferComparison;
export interface DeriveStateInput {
    readonly stage: NegotiationState['stage'];
    readonly activeOffers: number;
    readonly leadingBuyer?: string;
    readonly daysSinceLastMove?: number;
    readonly hasExclusivity?: boolean;
}
export declare function deriveNegotiationState(input: DeriveStateInput): NegotiationState;
export declare function negotiationEngineMeta(): EngineMeta;
