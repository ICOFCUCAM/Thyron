export type NdaShape = 'bilateral' | 'one_way_disclosure' | 'one_way_receipt' | 'mutual_with_cure';
export type NdaState = 'draft' | 'pending_signature' | 'active' | 'expired' | 'revoked' | 'breached';
export type NoticeScope = 'local' | 'national' | 'continental' | 'worldwide';
export interface NdaTerms {
    readonly survivalMonths: number;
    readonly returnOrDestroyDays: number;
    readonly scope: NoticeScope;
    readonly jurisdiction: string;
    readonly governingLaw: string;
    readonly carveOuts: readonly string[];
    readonly liquidatedDamagesUsd?: number;
    readonly injunctiveRelief: boolean;
}
export interface NdaTemplate {
    readonly id: string;
    readonly name: string;
    readonly shape: NdaShape;
    readonly defaultTerms: NdaTerms;
    readonly clauseCount: number;
    readonly version: string;
}
export interface NdaParty {
    readonly id: string;
    readonly name: string;
    readonly representativeName?: string;
    readonly representativeEmail?: string;
    readonly signedAt?: string;
}
export interface NdaSignatureEvent {
    readonly party: 'disclosing' | 'receiving';
    readonly at: string;
    readonly representative: string;
    readonly ip?: string;
}
export interface NdaInstance {
    readonly id: string;
    readonly templateId: string;
    readonly listingId?: string;
    readonly disclosing: NdaParty;
    readonly receiving: NdaParty;
    readonly terms: NdaTerms;
    readonly state: NdaState;
    readonly issuedAt: string;
    readonly executedAt?: string;
    readonly expiresAt?: string;
    readonly revokedAt?: string;
    readonly breachedAt?: string;
    readonly signatureEvents: readonly NdaSignatureEvent[];
    readonly notes?: string;
}
export interface BreachNotice {
    readonly ndaId: string;
    readonly issuedAt: string;
    readonly disclosingParty: string;
    readonly receivingParty: string;
    readonly allegations: readonly string[];
    readonly evidenceReferences: readonly string[];
    readonly remedyRequested: 'cease_and_desist' | 'damages' | 'injunctive_relief' | 'all_remedies';
    readonly responseDeadlineDays: number;
    readonly governingLaw: string;
    readonly body: string;
}
export interface AccessCheck {
    readonly buyerId: string;
    readonly listingId: string;
    readonly hasActiveNda: boolean;
    readonly ndaId?: string;
    readonly visibility: 'public_anonymized' | 'private_full';
    readonly reason: string;
}
