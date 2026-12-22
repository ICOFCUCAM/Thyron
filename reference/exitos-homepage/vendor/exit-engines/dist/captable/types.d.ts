export type ShareClassKind = 'common' | 'preferred' | 'options' | 'warrants' | 'sars' | 'rsa';
export interface ShareClass {
    readonly id: string;
    readonly name: string;
    readonly kind: ShareClassKind;
    readonly seriesLabel?: string;
    readonly authorized: number;
    readonly outstanding: number;
    readonly originalIssuePriceUsd?: number;
    readonly liquidationPreferenceMultiple?: number;
    readonly participating?: boolean;
    readonly capMultiple?: number;
    readonly conversionRatio?: number;
    readonly votingRights?: 'standard' | 'super' | 'none';
}
export type StakeholderRole = 'founder' | 'executive' | 'board_director' | 'board_observer' | 'lead_investor' | 'investor' | 'advisor' | 'employee' | 'other';
export interface Holding {
    readonly shareClassId: string;
    readonly shares: number;
    readonly exercisePriceUsd?: number;
    readonly grantDate?: string;
    readonly vesting?: VestingSchedule;
}
export interface VestingSchedule {
    readonly totalMonths: number;
    readonly cliffMonths: number;
    readonly startDate: string;
    readonly acceleration?: {
        readonly single?: boolean;
        readonly double?: boolean;
        readonly percentOnCoC?: number;
    };
}
export interface Stakeholder {
    readonly id: string;
    readonly name: string;
    readonly role: StakeholderRole;
    readonly email?: string;
    readonly holdings: readonly Holding[];
    readonly signatoryRequired: boolean;
    readonly seatOnBoard?: boolean;
    readonly priorRoundsParticipated?: readonly string[];
    readonly notes?: string;
}
export interface CapTable {
    readonly companyId: string;
    readonly asOfDate: string;
    readonly shareClasses: readonly ShareClass[];
    readonly stakeholders: readonly Stakeholder[];
    readonly esopAuthorizedTotal?: number;
    readonly esopUnissuedRemaining?: number;
    readonly preferenceStackUsd?: number;
    readonly priorRoundsValuationUsd?: number;
    readonly fullyDilutedShares: number;
}
