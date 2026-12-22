import type { CompanyProfile, EngineMeta } from '../types.js';
import type { ValuationReport, ValuationReportType } from '../valuation/engine.js';
import type { BuyerDiscoveryReport } from '../buyers/engine.js';
import type { ReadinessReport } from '../readiness/engine.js';
import type { DueDiligenceReport } from '../diligence/engine.js';
import type { MemorandumDocument, MemorandumGenerator } from '../memorandum/types.js';
export type RunStage = 'valuation' | 'readiness' | 'buyers' | 'diligence' | 'memoranda' | 'done';
export interface MarketplaceRunOptions {
    readonly memorandumGenerator?: MemorandumGenerator;
    readonly valuationReports?: readonly ValuationReportType[];
    readonly buyerLimit?: number;
    readonly impliedPriceUsd?: number;
    readonly anonymizeTeaser?: boolean;
}
export interface MarketplaceRun {
    readonly meta: EngineMeta;
    readonly company: CompanyProfile;
    readonly valuation: {
        readonly standard: ValuationReport;
        readonly strategic: ValuationReport;
        readonly assetReplacement?: ValuationReport;
    };
    readonly readiness: ReadinessReport;
    readonly buyers: BuyerDiscoveryReport;
    readonly diligence: DueDiligenceReport;
    readonly memoranda: {
        readonly cim: MemorandumDocument;
        readonly executiveSummary: MemorandumDocument;
        readonly investorDeck: MemorandumDocument;
        readonly buyerTeaser: MemorandumDocument;
        readonly ddRoomIndex: MemorandumDocument;
    };
    readonly headlineProposition: string;
}
export declare function runMarketplace(company: CompanyProfile, options?: MarketplaceRunOptions): Promise<MarketplaceRun>;
