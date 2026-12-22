import type { EngineMeta } from '../types.js';
import type { NdaTemplate, NdaInstance, NdaState, NdaTerms, NdaParty, BreachNotice, AccessCheck, NdaShape } from './types.js';
export declare const STANDARD_TEMPLATES: readonly NdaTemplate[];
export declare function templateById(id: string): NdaTemplate | undefined;
export interface IssueNdaInput {
    readonly templateId: string;
    readonly listingId?: string;
    readonly disclosing: NdaParty;
    readonly receiving: NdaParty;
    readonly termsOverride?: Partial<NdaTerms>;
    readonly notes?: string;
}
export declare function issueNda(input: IssueNdaInput): NdaInstance;
export declare function recordSignature(nda: NdaInstance, party: 'disclosing' | 'receiving', representative: string, ip?: string): NdaInstance;
export declare function evaluateNdaStatus(nda: NdaInstance, asOfIso?: string): NdaState;
export declare function revokeNda(nda: NdaInstance, reason: string): NdaInstance;
export declare function markBreached(nda: NdaInstance, reason: string): NdaInstance;
export interface BreachNoticeInput {
    readonly nda: NdaInstance;
    readonly allegations: readonly string[];
    readonly evidenceReferences?: readonly string[];
    readonly remedyRequested?: BreachNotice['remedyRequested'];
    readonly responseDeadlineDays?: number;
}
export declare function generateBreachNotice(input: BreachNoticeInput): BreachNotice;
export declare function ndaCoverageFor(buyerId: string, listingId: string, ndas: readonly NdaInstance[], asOfIso?: string): AccessCheck;
export interface NdaRoster {
    readonly meta: EngineMeta;
    readonly total: number;
    readonly active: number;
    readonly pending: number;
    readonly expired: number;
    readonly breached: number;
    readonly revoked: number;
    readonly byShape: Readonly<Record<NdaShape, number>>;
    readonly upcomingExpirations: readonly {
        ndaId: string;
        receiving: string;
        expiresAt: string;
        daysLeft: number;
    }[];
}
export declare function rosterFor(ndas: readonly NdaInstance[], asOfIso?: string): NdaRoster;
