import type { CompanyProfile, EngineMeta } from '../types.js';
export type ValuationReportType = 'standard' | 'strategic' | 'asset_replacement';
export interface ValuationBand {
    readonly low: number;
    readonly mid: number;
    readonly high: number;
    readonly currency: 'USD';
}
export interface MethodologyEntry {
    readonly name: string;
    readonly basis: string;
    readonly multiple?: number;
    readonly band: ValuationBand;
    readonly weight: number;
}
export interface ValuationReport {
    readonly meta: EngineMeta;
    readonly reportType: ValuationReportType;
    readonly headline: ValuationBand;
    readonly methodologies: readonly MethodologyEntry[];
    readonly countryAdjustment: number;
    readonly premiums: readonly {
        readonly name: string;
        readonly pct: number;
        readonly reason: string;
    }[];
    readonly notes: readonly string[];
}
export interface RunOptions {
    readonly reportType?: ValuationReportType;
    /** Evidence-based strategic premium injected by the institutional layer.
     *  When set, it overrides the heuristic synergy formula — the premium is
     *  then driven by observed precedent transactions, not a flat assumption. */
    readonly strategicPremiumPct?: number;
}
export declare function runValuation(company: CompanyProfile, opts?: RunOptions): ValuationReport;
export declare function tenMillionReport(company: CompanyProfile): ValuationReport;
export declare function twentyFiveMillionReport(company: CompanyProfile): ValuationReport;
export declare function strategicBuyerReport(company: CompanyProfile): ValuationReport;
export declare function assetReplacementReport(company: CompanyProfile): ValuationReport;
