export type MilestoneId = 'launch' | 'nda' | 'management_presentations' | 'ioi' | 'loi' | 'confirmatory_diligence' | 'signing' | 'closing';
export interface Milestone {
    readonly id: MilestoneId;
    readonly label: string;
    /** Weeks from launch, inclusive. */
    readonly startWeek: number;
    readonly endWeek: number;
    readonly description: string;
}
export interface ProcessTimeline {
    readonly version: string;
    /** What the dates are: a default plan, or a transaction's own dates. */
    readonly basis: string;
    readonly milestones: readonly Milestone[];
}
export declare const DEFAULT_PROCESS_TIMELINE: ProcessTimeline;
export declare function milestone(t: ProcessTimeline, id: MilestoneId): Milestone;
/** "Week 4" or "Weeks 5–6". */
export declare const weeksLabel: (m: Pick<Milestone, "startWeek" | "endWeek">) => string;
/** "week 4" / "weeks 5–6", for use inside a sentence. */
export declare const weeksPhrase: (m: Pick<Milestone, "startWeek" | "endWeek">) => string;
/** The milestones as dated lines, in order: "Weeks 5–6 · Letter of intent — …". */
export declare const timelineLines: (t: ProcessTimeline, ids?: readonly MilestoneId[]) => string[];
/** Basic structural checks: ordered, non-negative, each milestone ends no earlier than it starts. */
export declare function validateTimeline(t: ProcessTimeline): string[];
