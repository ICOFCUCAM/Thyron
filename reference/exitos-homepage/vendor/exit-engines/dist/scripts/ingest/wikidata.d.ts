import { type IngestedAcquisition } from './types.js';
export declare function resolveQid(name: string): Promise<string | undefined>;
interface SparqlBinding {
    [k: string]: {
        value: string;
    } | undefined;
}
/** Pure mapper — SPARQL bindings (with ?buyer) → acquisition events.
 *  Unlabeled entities and non-ISO dates are skipped, never guessed. */
export declare function sparqlBindingsToEvents(bindings: SparqlBinding[], nameByQid: Map<string, string>): IngestedAcquisition[];
/** Batched ownership query — one SPARQL round-trip per chunk of buyers
 *  instead of one per buyer (the universe is hundreds of QIDs wide).
 *  A timed-out chunk is skipped with a warning, never fabricated. */
export declare function acquisitionsOfMany(buyers: ReadonlyArray<{
    name: string;
    qid: string;
}>, chunkSize?: number): Promise<IngestedAcquisition[]>;
export declare function acquisitionsOf(buyerName: string, qid: string): Promise<IngestedAcquisition[]>;
export {};
