import type { CompanyProfile } from '../types.js';
import type { BuyerType } from './registry.js';
import type { BuyerCandidate } from './engine.js';
export interface StrategyConstraints {
    readonly targetValueUsd: number;
    readonly minCashPct?: number;
    readonly maxEarnoutPct?: number;
    readonly maxTimelineDays?: number;
    readonly preferredBuyerType?: BuyerType | 'any';
    readonly minConfidence?: 'experimental' | 'low' | 'medium' | 'high';
    readonly targetBuyersToEngage?: number;
}
export interface StrategyOutput {
    readonly recommendedBuyers: readonly BuyerCandidate[];
    readonly expectedCloseProbability: number;
    readonly expectedTimeToCashDays: number;
    readonly expectedRealizedValueUsd: number;
    readonly expectedHeadlineUsd: number;
    readonly recommendedProcessStructure: ProcessStructure;
    readonly droppedByConstraint: {
        readonly tooLong: number;
        readonly wrongBuyerType: number;
        readonly belowTarget: number;
        readonly belowConfidence: number;
    };
    readonly summary: string;
}
export interface ProcessStructure {
    readonly buyersToEngage: number;
    readonly recommendedTimelineDays: number;
    readonly recommendedCashFloorPct: number;
    readonly recommendedEarnoutCeilingPct: number;
    readonly rationale: readonly string[];
}
export declare function runStrategySimulator(company: CompanyProfile, constraints: StrategyConstraints): StrategyOutput;
