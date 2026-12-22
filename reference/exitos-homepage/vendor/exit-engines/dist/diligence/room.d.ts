import type { DiligenceArtifact, DiligenceDocumentKind, DiligenceDocumentSpec } from './engine.js';
export type ReviewState = 'submitted' | 'accepted' | 'rejected';
export interface RoomFile {
    readonly id: string;
    readonly artifactId: string | null;
    readonly companyId: string | null;
    readonly reviewState: ReviewState;
    readonly filename: string;
    readonly uploadedAt: string;
}
export type ArtifactStatus = 'accepted' | 'in_review' | 'rejected' | 'missing';
export interface ArtifactProgress {
    readonly artifact: DiligenceArtifact;
    readonly status: ArtifactStatus;
    /** Files tagged with this artifact, newest first. */
    readonly files: readonly RoomFile[];
}
export interface PackageProgress {
    readonly kind: DiligenceDocumentKind;
    readonly title: string;
    readonly required: number;
    readonly accepted: number;
    readonly pct: number;
    readonly artifacts: readonly ArtifactProgress[];
}
export interface RoomProgress {
    readonly required: number;
    readonly accepted: number;
    /** Accepted required artifacts over all required artifacts (not an average of packages). */
    readonly pct: number;
    readonly packages: readonly PackageProgress[];
    /** Files for this company not tagged with any known artifact: they count for nothing. */
    readonly untagged: readonly RoomFile[];
}
export declare function roomProgress(packages: readonly DiligenceDocumentSpec[], files: readonly RoomFile[], companyId: string | null): RoomProgress;
/** Readable name for an artifact's suggested filename: drops the folder, fills {n} with the period. */
export declare function suggestedName(a: DiligenceArtifact, period: string): string;
