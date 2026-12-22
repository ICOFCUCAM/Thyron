import { type CompanyProfile } from '../types.js';
import type { ReadinessReport } from './engine.js';
export type ImprovementEffort = 'days' | 'weeks' | 'months' | 'quarters';
export interface ImprovementPlan {
    readonly dimension: string;
    readonly weakness: string;
    readonly severity: 'low' | 'medium' | 'high';
    readonly recommendation: string;
    readonly effort: ImprovementEffort;
    readonly valuationUpliftPct: number;
    readonly valuationUpliftUsd: number;
}
export interface ReadinessAnalysis {
    readonly currentScore: number;
    readonly currentBand: ReadinessReport['band'];
    readonly currentStrategicMid: number;
    readonly projectedScore: number;
    readonly projectedBand: ReadinessReport['band'];
    readonly projectedStrategicMid: number;
    readonly weaknesses: readonly ImprovementPlan[];
    readonly headline: string;
}
export declare function runReadinessAnalysis(company: CompanyProfile, readiness: ReadinessReport): ReadinessAnalysis;
