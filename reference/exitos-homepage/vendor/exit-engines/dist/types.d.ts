export type BusinessModel = 'saas' | 'marketplace' | 'logistics' | 'mobility' | 'ai_platform' | 'fintech' | 'commerce' | 'media' | 'services' | 'other';
export type SectorTag = 'enterprise_saas' | 'vertical_saas' | 'b2b_marketplace' | 'consumer_marketplace' | 'fintech_payments' | 'logistics_freight' | 'mobility' | 'ai_infra' | 'developer_tools' | 'media_content' | 'other';
export type Currency = 'USD' | 'EUR' | 'GBP' | 'CAD' | 'AUD' | 'BRL' | 'MXN' | 'JPY' | 'CNY' | 'INR' | 'AED';
export interface Money {
    readonly amount: number;
    readonly currency: Currency;
}
export interface RevenueProfile {
    readonly annualRecurringRevenueUsd: number;
    readonly trailingTwelveMonthsRevenueUsd: number;
    readonly grossMarginPct: number;
    readonly ebitdaMarginPct: number;
    readonly contributionMarginPct?: number;
    readonly grossRetentionPct?: number;
    readonly netRetentionPct?: number;
    readonly grossMerchandiseValueUsd?: number;
    readonly takeRatePct?: number;
    readonly customerConcentrationTop10Pct?: number;
}
export interface GrowthMetrics {
    readonly arrGrowthYoyPct: number;
    readonly arrGrowthMomPct?: number;
    readonly customerGrowthYoyPct?: number;
    readonly logoGrowthYoyPct?: number;
    readonly netNewArrUsd?: number;
    readonly rule40?: number;
}
export interface UserMetrics {
    readonly totalCustomers: number;
    readonly activeMonthly?: number;
    readonly activeDaily?: number;
    readonly paidCustomers?: number;
    readonly averageRevenuePerCustomerUsd?: number;
    readonly churnAnnualizedPct?: number;
}
export interface MarketProfile {
    readonly addressableMarketUsd: number;
    readonly serviceableMarketUsd?: number;
    readonly competitiveDensity: 'low' | 'medium' | 'high';
    readonly marketGrowthPct: number;
    readonly regulatoryRisk: 'low' | 'medium' | 'high';
}
export interface ProductProfile {
    readonly defensibility: 'low' | 'medium' | 'high';
    readonly differentiation: 'commodity' | 'parity' | 'leader' | 'monopolist';
    readonly intellectualProperty?: {
        readonly patentsGranted?: number;
        readonly patentsPending?: number;
    };
    readonly technicalArchitecture: 'monolith' | 'modular_monolith' | 'microservices' | 'unknown';
    readonly aiNative?: boolean;
    readonly hasNetworkEffects?: boolean;
    readonly hasDataMoat?: boolean;
}
export interface TeamProfile {
    readonly headcount: number;
    readonly foundersStillActive: boolean;
    readonly leadershipBenchStrength: 'thin' | 'adequate' | 'strong';
    readonly engineeringHeadcount?: number;
    readonly tenureMedianYears?: number;
}
export interface CapTable {
    readonly fullyDilutedShares: number;
    readonly foundersOwnershipPct: number;
    readonly investorOwnershipPct: number;
    readonly esopOwnershipPct: number;
    readonly preferenceStackUsd?: number;
    readonly priorRoundsValuationUsd?: number;
}
export interface DriverProfile {
    readonly name: string;
    readonly weight: number;
    readonly trend: 'declining' | 'stable' | 'improving';
}
export interface CompanyProfile {
    readonly id?: string;
    readonly name: string;
    readonly jurisdiction: string;
    readonly businessModel: BusinessModel;
    readonly sector: SectorTag;
    readonly foundedYear: number;
    readonly revenue: RevenueProfile;
    readonly growth: GrowthMetrics;
    readonly users: UserMetrics;
    readonly market: MarketProfile;
    readonly product: ProductProfile;
    readonly team: TeamProfile;
    readonly cap: CapTable;
    readonly drivers?: readonly DriverProfile[];
    readonly narrative?: string;
    /** Profile paths the company has not supplied (e.g. 'team.headcount', 'cap'): set to neutral values so the
     *  engines can run, never to be stated or scored as the company's own. Absent = everything supplied. */
    readonly assumed?: readonly string[];
}
/** Whether a profile field holds the company's own value (not a neutral stand-in). */
export declare const isKnown: (c: Pick<CompanyProfile, "assumed">, path: string) => boolean;
export interface Citation {
    readonly source: string;
    readonly fact: string;
}
export interface EngineMeta {
    readonly engine: string;
    readonly version: string;
    readonly runAt: string;
    readonly inputs?: Readonly<Record<string, unknown>>;
}
export declare function isCompanyProfile(v: unknown): v is CompanyProfile;
