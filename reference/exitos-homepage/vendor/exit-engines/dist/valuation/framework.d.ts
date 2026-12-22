export declare const VALUATION_FRAMEWORK_VERSION = "1.0.0";
export declare const METHODOLOGY_WEIGHTS: {
    readonly 'ARR multiple': 0.5;
    readonly 'Revenue multiple (TTM)': 0.3;
    readonly 'EBITDA multiple': 0.2;
    readonly 'GMV multiple': 0.25;
    readonly 'Replacement cost': 0.6;
    readonly 'Opportunity cost (foregone revenue)': 0.4;
};
export interface ValuationFrameworkConfig {
    readonly version: string;
    readonly methodology: {
        readonly weightingRule: string;
        readonly normalizeToPct: number;
        readonly weights: Readonly<Record<string, number>>;
    };
    readonly premium: {
        readonly source: 'observed_precedent_transactions';
        readonly applied: 'mean_of_observed';
        readonly requirePositive: boolean;
        readonly excludeStatuses: readonly string[];
        readonly inSectorMinSample: number;
        readonly marketFallback: boolean;
        readonly neutralPriorPct: number;
    };
    readonly confidence: {
        readonly driverWeights: {
            readonly dataCompleteness: number;
            readonly comparableDepth: number;
            readonly sectorMaturity: number;
            readonly financialQuality: number;
            readonly dataFreshness: number;
        };
        readonly comparableFullCount: number;
        readonly sectorMatureBuyers: number;
        readonly freshnessFullDays: number;
        readonly freshnessZeroDays: number;
        readonly tierThresholds: {
            readonly high: number;
            readonly moderate: number;
        };
        readonly labels: {
            readonly high: string;
            readonly moderate: string;
            readonly low: string;
        };
    };
    readonly comparables: {
        readonly sameSectorOnly: boolean;
        readonly excludeStatuses: readonly string[];
        readonly maxCount: number;
        readonly minForConclusion: number;
    };
    readonly buyerUniverse: {
        readonly qualifiedProbabilityBar: number;
        readonly scoredPoolLimit: number;
        readonly mostLikelyCount: number;
    };
    readonly strategicHeuristic: {
        readonly basePct: number;
        readonly networkEffectsUpliftPct: number;
        readonly dataMoatUpliftPct: number;
    };
    readonly concentrationDiscount: {
        readonly thresholdPct: number;
        readonly discountPct: number;
    };
    readonly assetReplacement: {
        readonly fullyLoadedEngCostUsd: number;
        readonly patentValueUsd: number;
        readonly arrOpportunityMultiple: number;
        readonly engRatioOfHeadcount: number;
        readonly minYearsToBuild: number;
        readonly yearsToBuildFactor: number;
        readonly replacementLowBand: number;
        readonly replacementHighBand: number;
        readonly opportunityLowBand: number;
        readonly opportunityHighBand: number;
    };
    readonly dcf: {
        readonly years: number;
        readonly terminalGrowthPct: number;
        readonly defaultDiscountPct: number;
    };
    readonly executionNeutrals: {
        readonly premiumPct: number;
        readonly closeRatePct: number;
        readonly daysToCash: number;
        readonly retradePct: number;
    };
    readonly buyerTypePremiumPriors: Readonly<Record<string, number>>;
    readonly provenance: {
        readonly requiredFields: readonly string[];
    };
    readonly requiredVariables: {
        readonly company: readonly string[];
        readonly market: readonly string[];
        readonly buyer: readonly string[];
        readonly execution: readonly string[];
    };
    readonly mandatoryOutputs: readonly string[];
    readonly disclaimer: string;
}
export declare const VALUATION_FRAMEWORK: ValuationFrameworkConfig;
