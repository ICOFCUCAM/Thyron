/** Where a figure or claim comes from. */
export type Provenance = 'founder' | 'source' | 'verified' | 'estimated' | 'missing';
export declare const PROVENANCE_LABEL: Record<Provenance, string>;
/** Provenance of one material figure. */
export interface FactMeta {
    readonly provenance: Provenance;
    readonly sourceId?: string;
    readonly period?: string;
    readonly asOf?: string;
    readonly method?: string;
    /** Set only from an independent verification record (exitos_verifications), never by the owner. */
    readonly verification?: VerificationSummary;
}
export interface SourceDocument {
    readonly id: string;
    readonly title: string;
    readonly kind: 'statutory_accounts' | 'management_accounts' | 'board_pack' | 'contract' | 'market_report' | 'cap_table' | 'other';
    readonly date: string;
    readonly period?: string;
    readonly dataRoomId?: string;
    readonly publisher?: string;
}
export interface Milestone {
    readonly year: number;
    readonly event: string;
}
export interface OwnershipChange {
    readonly date: string;
    readonly description: string;
}
export interface Product {
    readonly name: string;
    readonly description: string;
    readonly useCases?: string;
    readonly pricingModel?: string;
    readonly revenueSharePct?: number;
    readonly revenueShareMeta?: FactMeta;
    readonly differentiators?: string;
    readonly roadmap?: string;
}
export interface RevenueStream {
    readonly name: string;
    readonly sharePct: number;
    readonly recurring: boolean;
    readonly meta?: FactMeta;
}
export interface CustomerSegment {
    readonly name: string;
    readonly sharePct?: number;
    readonly description?: string;
    readonly meta?: FactMeta;
}
export interface CustomerProfile {
    readonly label: string;
    readonly segment?: string;
    readonly description: string;
    readonly since?: number;
}
export interface CaseStudy {
    readonly title: string;
    readonly summary: string;
    readonly outcome?: string;
    readonly approvedForUse: boolean;
}
export interface MarketEstimate {
    readonly label: string;
    readonly valueUsd: number;
    readonly geography: string;
    readonly period: string;
    readonly methodology: string;
    readonly growthPct?: number;
    readonly meta: FactMeta;
}
export interface Competitor {
    readonly name: string;
    readonly description?: string;
    readonly differentiation?: string;
}
export interface Leader {
    readonly name: string;
    readonly role: string;
    readonly bio: string;
    readonly responsibilities?: string;
    readonly since?: number;
    readonly founder?: boolean;
}
export interface HeadcountLine {
    readonly function: string;
    readonly count: number;
}
export interface Shareholder {
    readonly name: string;
    readonly kind: 'founder' | 'investor' | 'employee' | 'other';
    readonly shareClass: string;
    readonly shares?: number;
    readonly pct: number;
}
export interface Instrument {
    readonly instrument: string;
    readonly amountUsd?: number;
    readonly terms: string;
}
export interface AnnualFinancials {
    readonly period: string;
    readonly periodEnd?: string;
    readonly revenueUsd?: number;
    readonly arrUsd?: number;
    readonly grossMarginPct?: number;
    readonly ebitdaUsd?: number;
    readonly meta: FactMeta;
}
export interface Forecast {
    readonly period: string;
    readonly revenueUsd?: number;
    readonly ebitdaUsd?: number;
    readonly basis: string;
}
export interface CompanyStory {
    readonly version: 1;
    readonly updatedAt: string;
    readonly history?: {
        readonly origin?: string;
        readonly milestones: readonly Milestone[];
        readonly ownershipChanges: readonly OwnershipChange[];
    };
    readonly products?: readonly Product[];
    readonly businessModel?: {
        readonly revenueStreams: readonly RevenueStream[];
        readonly pricingNotes?: string;
    };
    readonly customers?: {
        readonly segments: readonly CustomerSegment[];
        readonly profiles: readonly CustomerProfile[];
        readonly contractTerms?: string;
        readonly grossRetentionPct?: number;
        readonly grossRetentionMeta?: FactMeta;
        readonly logoChurnPct?: number;
        readonly logoChurnMeta?: FactMeta;
        readonly caseStudies: readonly CaseStudy[];
    };
    readonly salesMarketing?: {
        readonly channels?: string;
        readonly team?: string;
        readonly salesCycle?: string;
        readonly partners?: string;
    };
    readonly market?: {
        readonly targetMarkets?: string;
        readonly geographies: readonly string[];
        readonly estimates: readonly MarketEstimate[];
        readonly competitors: readonly Competitor[];
    };
    readonly operations?: {
        readonly technology?: string;
        readonly intellectualProperty?: string;
        readonly operations?: string;
    };
    readonly team?: {
        readonly leaders: readonly Leader[];
        readonly headcount: readonly HeadcountLine[];
        readonly headcountAsOf?: string;
        readonly structure?: string;
    };
    readonly capitalization?: {
        readonly holders: readonly Shareholder[];
        readonly shareClasses?: string;
        readonly optionPoolPct?: number;
        readonly instruments: readonly Instrument[];
        readonly fullyDilutedShares?: number;
        readonly asOf?: string;
        readonly meta?: FactMeta;
    };
    readonly financials?: {
        readonly annual: readonly AnnualFinancials[];
        readonly forecasts: readonly Forecast[];
        readonly definitions?: string;
    };
    readonly growth?: {
        readonly opportunities: ReadonlyArray<{
            readonly title: string;
            readonly description: string;
        }>;
    };
    readonly risks?: ReadonlyArray<{
        readonly title: string;
        readonly description: string;
        readonly mitigation?: string;
    }>;
    readonly sources: readonly SourceDocument[];
    /** Provenance of the headline intake figures (revenue, ARR, margins …), keyed by intake field. */
    readonly headline?: Readonly<Record<string, FactMeta>>;
    /** The headline intake figures as saved with the story, so a reviewer verifies the value the documents use. */
    readonly figures?: Readonly<Record<string, number | string | boolean>>;
}
export declare const EMPTY_STORY: CompanyStory;
/** The provenance a figure may actually claim, and why a claim was not accepted. */
export declare function effectiveProvenance(m: FactMeta | undefined, story: Pick<CompanyStory, 'sources'>): {
    provenance: Provenance;
    issue?: string;
};
/** A market-size figure a document may state: sourced or estimated with a method, and with geography, period and methodology. */
export declare function usableMarketEstimate(e: MarketEstimate, story: Pick<CompanyStory, 'sources'>): {
    ok: boolean;
    issue?: string;
};
/** A forecast a document may state: a period, at least one figure and its basis. */
export declare const usableForecast: (f: Forecast) => boolean;
export type SectionId = 'history' | 'products' | 'businessModel' | 'customers' | 'salesMarketing' | 'market' | 'operations' | 'team' | 'capitalization' | 'financials' | 'growth' | 'risks' | 'sources';
export declare const SECTION_TITLE: Record<SectionId, string>;
export type Completion = 'empty' | 'partial' | 'complete';
export interface SectionStatus {
    readonly id: SectionId;
    readonly status: Completion;
    readonly missing: readonly string[];
}
/** Each section's completion and what it still lacks — for the intake and for the CIM's gap statements. */
export declare function storyStatus(story: CompanyStory): SectionStatus[];
/** Share of sections complete (partial counts half), 0..1. */
export declare const storyCompleteness: (story: CompanyStory) => number;
/** Every provenance problem in a story, for the intake to show before anything is generated. */
export declare function provenanceIssues(story: CompanyStory): string[];
/** The story with incomplete rows removed: what a document may be written from. The intake keeps
 *  everything the founder has typed; generators only ever see complete entries. */
export declare function cleanStory(st: CompanyStory): CompanyStory;
export type Competence = 'financial' | 'legal' | 'commercial';
/** A claim a reviewer can verify: a headline figure, an annual period, a market estimate, gross retention or the cap table. */
export type ClaimKey = `figure:${string}` | `annual:${string}` | `market:${string}` | 'retention:gross' | 'cap';
export interface Verification {
    readonly id: string;
    readonly claim: ClaimKey;
    /** The claim's value when it was verified (meta stripped). */
    readonly value: unknown;
    readonly reviewer: string;
    readonly role: string;
    readonly competence: Competence;
    /** What the reviewer examined; an item citing an attached document carries the document as it was then. */
    readonly evidence: ReadonlyArray<{
        readonly description: string;
        readonly sourceId?: string;
        readonly source?: SourceDocument;
    }>;
    readonly scope: string;
    readonly limitations?: string;
    readonly verifiedAt: string;
    readonly expiresAt?: string;
    readonly revalidateWhen?: string;
    readonly revokedAt?: string;
    /** Set by the database when the story's value for the claim changed after verification. */
    readonly staleAt?: string;
}
export interface VerificationSummary {
    readonly id: string;
    readonly reviewer: string;
    readonly role: string;
    readonly at: string;
    readonly scope: string;
    readonly evidence: readonly string[];
    readonly expiresAt?: string;
    readonly limitations?: string;
}
/** Which competence may verify a claim. */
export declare const claimCompetence: (claim: ClaimKey) => readonly Competence[];
/** The claim's current value in a story (the same resolution the database uses). */
export declare function claimValue(st: CompanyStory, claim: ClaimKey): unknown;
export type VerificationState = 'valid' | 'stale' | 'expired' | 'revoked';
/** Whether a verification still counts for the story as it is now. */
export declare function verificationState(v: Verification, st: CompanyStory, now?: Date): VerificationState;
/** Remove any "verified" the story itself claims: only verification records confer it. */
export declare function withoutSelfVerification(st: CompanyStory): CompanyStory;
/** The story with each validly verified claim marked "verified" (with its record), and why others do not count. */
export declare function applyVerifications(raw: CompanyStory, records: readonly Verification[], now?: Date): {
    story: CompanyStory;
    notCounted: Array<{
        verification: Verification;
        state: VerificationState;
    }>;
};
