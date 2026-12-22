import { type CompanyProfile, type EngineMeta } from '../types.js';
export type ReadinessBand = 'not_ready' | 'seed_acquisition' | 'growth_acquisition' | 'strategic_acquisition';
export interface ReadinessDimension {
    readonly name: string;
    readonly score: number;
    readonly weight: number;
    readonly evidence: readonly string[];
    /** False when none of the dimension's inputs were supplied: it is not scored, and not counted in the overall score. */
    readonly assessed?: boolean;
}
export interface ReadinessReport {
    readonly meta: EngineMeta;
    readonly overallScore: number;
    readonly band: ReadinessBand;
    readonly dimensions: readonly ReadinessDimension[];
    readonly strengths: readonly string[];
    readonly gaps: readonly string[];
    readonly recommendations: readonly string[];
}
export declare function runReadiness(company: CompanyProfile): ReadinessReport;
