import type { CompanyStory } from '../story/story.js';
import type { CompanyProfile } from '../types.js';
import type { ValuationReport } from '../valuation/engine.js';
import type { ValuationConstitution } from '../valuation/institutional.js';
import type { BuyerDiscoveryReport } from '../buyers/engine.js';
import type { ReadinessReport } from '../readiness/engine.js';
import type { DueDiligenceReport } from '../diligence/engine.js';
import type { ProcessTimeline } from '../process/timeline.js';
export type MemorandumKind = 'cim' | 'executive_summary' | 'investor_deck' | 'buyer_teaser' | 'dd_room_index';
export interface MemorandumInputs {
    readonly company: CompanyProfile;
    readonly valuation: ValuationReport;
    readonly constitution?: ValuationConstitution;
    readonly buyers?: BuyerDiscoveryReport;
    readonly readiness?: ReadinessReport;
    readonly diligence?: DueDiligenceReport;
    readonly anonymize?: boolean;
    readonly codeName?: string;
    readonly timeline?: ProcessTimeline;
    readonly assumed?: readonly string[];
    readonly story?: CompanyStory;
}
export interface MemorandumDocument {
    readonly kind: MemorandumKind;
    readonly title: string;
    readonly sections: readonly MemorandumSection[];
    readonly anonymized: boolean;
    readonly wordCount: number;
    readonly producedBy: string;
    /** Per section: whether the company's information supports it, partly, or not yet (a gap statement). */
    readonly coverage?: readonly SectionCoverage[];
}
export interface SectionCoverage {
    readonly section: string;
    readonly status: 'supported' | 'partial' | 'gap';
    readonly missing: readonly string[];
}
export interface MemorandumSection {
    readonly heading: string;
    readonly body: string;
    readonly bullets?: readonly string[];
    readonly tables?: readonly MemorandumTable[];
}
export interface MemorandumTable {
    readonly headers: readonly string[];
    readonly rows: ReadonlyArray<readonly string[]>;
    readonly caption?: string;
}
export interface MemorandumGenerator {
    readonly implementation: string;
    readonly version: string;
    generate(kind: MemorandumKind, inputs: MemorandumInputs): Promise<MemorandumDocument>;
}
