import { type CompanyProfile, type EngineMeta } from '../types.js';
export type DiligenceDocumentKind = 'financial' | 'market' | 'user_growth' | 'technical_architecture' | 'security' | 'legal' | 'commercial';
export interface DiligenceDocumentSpec {
    readonly kind: DiligenceDocumentKind;
    readonly title: string;
    readonly sections: readonly DiligenceSection[];
    readonly artifacts: readonly DiligenceArtifact[];
    readonly classification: 'unclassified' | 'sensitive' | 'confidential';
}
export interface DiligenceSection {
    readonly heading: string;
    readonly questions: readonly string[];
    readonly evidence: readonly string[];
}
export interface DiligenceArtifact {
    /** Stable id an uploaded file is tagged with; completeness counts files by this id, never by filename. */
    readonly id: string;
    /** Suggested name in the room ({n} = the period); never used for matching. */
    readonly filename: string;
    readonly description: string;
    readonly required: boolean;
}
export interface DueDiligenceReport {
    readonly meta: EngineMeta;
    readonly company: string;
    readonly documents: readonly DiligenceDocumentSpec[];
    readonly criticalQuestions: readonly string[];
    readonly redFlags: readonly string[];
}
export declare function runDueDiligence(company: CompanyProfile): DueDiligenceReport;
