import type { ValuationConstitution } from '../valuation/institutional.js';
import { type Figure } from './figure.js';
import { type TraceabilityReport } from './traceability.js';
export type DocumentKind = 'valuation_summary' | 'board_report' | 'cim' | 'executive_briefing' | 'buyer_brief' | 'acquisition_recommendation' | 'exit_readiness' | 'market_update' | 'mandate_report';
export interface TracedSection {
    readonly heading: string;
    readonly body?: string;
    readonly bullets?: readonly string[];
    readonly tableHeaders?: readonly string[];
    readonly rows?: ReadonlyArray<readonly string[]>;
    readonly sourceData?: boolean;
    readonly exempt?: boolean;
}
export interface TracedDocument {
    readonly kind: DocumentKind;
    readonly title: string;
    readonly subtitle: string;
    readonly frameworkVersion: string;
    readonly facts: readonly Figure[];
    readonly sections: readonly TracedSection[];
    readonly traceability: TraceabilityReport;
    readonly disclaimer: string;
}
export interface DocumentInputs {
    readonly constitution: ValuationConstitution;
}
export declare const REPORT_SECTIONS: readonly ["Executive Summary", "Valuation", "Buyer Universe", "Comparable Transactions", "Strategic Rationale", "Expected Outcome", "Confidence Analysis", "Data Provenance", "Disclaimers"];
export declare function renderDocument(kind: DocumentKind, inputs: DocumentInputs): TracedDocument;
/** Render every institutional report from one intelligence object. */
export declare function renderDocumentSuite(inputs: DocumentInputs): Record<DocumentKind, TracedDocument>;
