export type IngestSource = 'wikipedia' | 'wikidata' | 'sec_edgar' | 'wikipedia_swf' | 'wikipedia_universe';
export type Confidence = 'verified' | 'reported' | 'estimated';
export type VerificationStatus = 'verified' | 'corroborated' | 'unverified';
export interface RecordMeta {
    readonly source: IngestSource;
    readonly source_url: string;
    readonly confidence: Confidence;
    readonly verification_status: VerificationStatus;
    readonly last_updated: string;
    readonly date_collected: string;
    readonly last_refreshed: string;
}
export interface IngestedBuyer extends RecordMeta {
    readonly buyer_id: string;
    readonly name: string;
    readonly buyer_type: 'corporate' | 'private_equity' | 'sovereign_fund' | 'family_office';
    readonly qid?: string;
    readonly cik?: string;
    readonly country?: string;
    readonly aum_usd?: number;
    readonly list_page?: string;
    readonly industry_official?: string;
    readonly sector_exitos?: readonly string[];
}
export interface IngestedAcquisition extends RecordMeta {
    readonly acquisition_id: string;
    readonly buyer_id: string;
    readonly buyer_name: string;
    readonly target_name: string;
    readonly announced_date?: string;
    readonly value_usd?: number;
    readonly industry?: string;
    readonly country?: string;
    readonly status?: 'closed' | 'announced';
    readonly derived_from?: string;
}
export interface GraphEdgeRecord extends RecordMeta {
    readonly a: string;
    readonly b: string;
    readonly shared_industries: readonly string[];
    readonly weight: number;
}
export interface IngestOutput {
    readonly generated_at: string;
    readonly counts: Record<string, number>;
    readonly hosts_used: readonly string[];
}
/** Factory enforcing provenance — throws rather than emit an unsourced record. */
export declare function meta(source: IngestSource, source_url: string, confidence: Confidence, verification_status: VerificationStatus): RecordMeta;
export declare const slug: (s: string) => string;
export declare function acquisitionId(buyer: string, target: string, date?: string): string;
