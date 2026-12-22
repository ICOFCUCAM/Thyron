import type { EngineMeta } from '../types.js';
import type { CapTable, Stakeholder, VestingSchedule } from './types.js';
export declare function vestedShares(totalShares: number, v: VestingSchedule | undefined, asOfIso: string, changeOfControl?: boolean): number;
export interface CapTableAnalysis {
    readonly meta: EngineMeta;
    readonly companyId: string;
    readonly fullyDilutedShares: number;
    readonly reconciledShares: number;
    readonly reconciliationDeltaPct: number;
    readonly ownershipByStakeholder: ReadonlyArray<{
        readonly stakeholderId: string;
        readonly name: string;
        readonly role: Stakeholder['role'];
        readonly fullyDilutedShares: number;
        readonly fullyDilutedPct: number;
    }>;
    readonly ownershipByRole: Readonly<Record<Stakeholder['role'], number>>;
    readonly esopUtilizationPct?: number;
    readonly preferenceCoverageMultiple?: number;
    readonly warnings: readonly string[];
}
export declare function runCapTableAnalysis(cap: CapTable): CapTableAnalysis;
export interface SignatoryRoster {
    readonly required: readonly Stakeholder[];
    readonly recommended: readonly Stakeholder[];
    readonly coverageOfShares: number;
    readonly meetsThreshold: boolean;
}
export declare function signatoryRoster(cap: CapTable, requiredThreshold?: number): SignatoryRoster;
export interface WaterfallInputs {
    readonly headlinePriceUsd: number;
    readonly cashPct: number;
    readonly stockPct: number;
    readonly earnoutPct: number;
    readonly stockIlliquidityDiscountPct?: number;
    readonly earnoutProbabilityHaircutPct?: number;
    readonly changeOfControl?: boolean;
}
export interface StakeholderDistribution {
    readonly stakeholderId: string;
    readonly name: string;
    readonly role: Stakeholder['role'];
    readonly preferenceUsd: number;
    readonly commonProceedsUsd: number;
    readonly grossProceedsUsd: number;
    readonly cashUsd: number;
    readonly stockValueUsd: number;
    readonly earnoutValueUsd: number;
    readonly netPresentValueUsd: number;
}
export interface Waterfall {
    readonly meta: EngineMeta;
    readonly inputs: WaterfallInputs;
    readonly distributions: readonly StakeholderDistribution[];
    readonly preferenceTotalUsd: number;
    readonly commonPoolUsd: number;
    readonly netToFoundersUsd: number;
    readonly netToFoundersCashUsd: number;
    readonly notes: readonly string[];
}
export declare function computeWaterfall(cap: CapTable, inputs: WaterfallInputs): Waterfall;
export interface DragAlongCheck {
    readonly threshold: number;
    readonly committedShares: number;
    readonly committedPct: number;
    readonly meets: boolean;
    readonly holdouts: readonly Stakeholder[];
}
export declare function dragAlongCheck(cap: CapTable, threshold?: number): DragAlongCheck;
export declare function foundersNetFromOffer(cap: CapTable, offer: {
    headlinePriceUsd: number;
    cashPct: number;
    stockPct: number;
    earnoutPct: number;
}): {
    readonly npvUsd: number;
    readonly cashUsd: number;
};
