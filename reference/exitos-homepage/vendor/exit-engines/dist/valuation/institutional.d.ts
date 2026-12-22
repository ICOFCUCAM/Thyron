import type { CompanyProfile, EngineMeta } from '../types.js';
import { type ValuationBand } from './engine.js';
import { type ConfidenceLabel } from '../buyers/expected-outcome.js';
import { type SimilarExit } from '../buyers/similar.js';
import type { MarketFeedInput } from '../marketdata/types.js';
export interface VariableRecord {
    readonly name: string;
    readonly present: boolean;
    readonly value: string;
    readonly source: string;
    readonly source_url: string | null;
    readonly confidence: string;
    readonly verification_status: string;
    readonly last_updated: string;
    readonly methodology: string;
}
export interface PremiumEvidence {
    readonly observedPremiums: readonly number[];
    readonly rangeLowPct: number;
    readonly rangeHighPct: number;
    readonly appliedPct: number;
    readonly inSectorSample: number;
    readonly marketSample: number;
    readonly basis: 'in_sector' | 'market_prior' | 'neutral_prior';
    readonly confidence: ConfidenceLabel;
    readonly note: string;
}
export interface ConfidenceScore {
    readonly score: number;
    readonly tier: string;
    readonly drivers: {
        readonly dataCompleteness: number;
        readonly comparableDepth: number;
        readonly sectorMaturity: number;
        readonly financialQuality: number;
        readonly dataFreshness: number;
    };
    readonly note: string;
}
export interface MethodologyView {
    readonly name: string;
    readonly basis: string;
    readonly multiple?: number;
    readonly band: ValuationBand;
    readonly weightPct: number;
    readonly evidence: string;
}
export interface LikelyBuyer {
    readonly name: string;
    readonly probabilityPct: number;
    readonly expectedDaysToCash: number;
}
export interface ComparableAnalysis {
    readonly count: number;
    readonly dateRangeStart?: string;
    readonly dateRangeEnd?: string;
    readonly medianPremiumPct?: number;
    readonly avgPremiumPct?: number;
    readonly medianPriceUsd?: number;
    readonly avgPriceUsd?: number;
    readonly note: string;
}
export interface ProvenanceSummary {
    readonly totalFigures: number;
    readonly bySource: Readonly<Record<string, number>>;
    readonly mostRecentDataDate?: string;
    readonly requiredFields: readonly string[];
    readonly note: string;
}
export interface MandatoryOutputs {
    readonly enterprise_value_range: string;
    readonly midpoint_valuation: string;
    readonly confidence_score: string;
    readonly valuation_methodologies: string;
    readonly methodology_weighting: string;
    readonly comparable_transaction_count: string;
    readonly strategic_premium_basis: string;
    readonly buyer_universe_size: string;
    readonly expected_time_to_close: string;
    readonly data_provenance_summary: string;
}
export interface ValuationConstitution {
    readonly meta: EngineMeta;
    readonly frameworkVersion: string;
    readonly companyName: string;
    readonly headline: ValuationBand;
    readonly financialBaseline: ValuationBand;
    readonly methodologies: readonly MethodologyView[];
    readonly premium: PremiumEvidence;
    readonly comparableTransactions: readonly SimilarExit[];
    readonly comparablesUsed: number;
    readonly comparablesAnalysis: ComparableAnalysis;
    readonly confidence: ConfidenceScore;
    readonly buyerUniverse: {
        readonly qualified: number;
        readonly scored: number;
        readonly registry: number;
        readonly strategic: number;
        readonly financial: number;
        readonly sovereign: number;
        readonly family_office: number;
    };
    readonly mostLikelyBuyers: readonly LikelyBuyer[];
    readonly timeToClose: {
        readonly lowDays: number;
        readonly highDays: number;
    };
    readonly strategicRationale: readonly string[];
    readonly variables: {
        readonly company: readonly VariableRecord[];
        readonly market: readonly VariableRecord[];
        readonly buyer: readonly VariableRecord[];
        readonly execution: readonly VariableRecord[];
    };
    readonly mandatoryOutputs: MandatoryOutputs;
    readonly provenanceSummary: ProvenanceSummary;
    readonly disclaimer: string;
    readonly notes: readonly string[];
}
/** Backward-compatible alias — the institutional report IS the constitution. */
export type InstitutionalValuationReport = ValuationConstitution;
export interface ConstitutionOptions {
    /** Injected external market feeds (public comparables, rate environment,
     *  retrade). Supplied as data by the egress-enabled ingestion job; never
     *  fetched in-engine. Absent feeds render honestly absent. */
    readonly marketFeed?: MarketFeedInput;
}
export declare function runValuationConstitution(company: CompanyProfile, opts?: ConstitutionOptions): ValuationConstitution;
/** Backward-compatible alias. The institutional report IS the constitution. */
export declare const runInstitutionalValuation: typeof runValuationConstitution;
