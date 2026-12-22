export interface Figure {
    readonly key: string;
    readonly label: string;
    readonly value: string;
    readonly source: string;
    readonly confidence: string;
    readonly last_updated: string;
    readonly methodology: string;
}
/** The non-negotiable rule: every number displayed in ExitOS must answer
 *  five questions. A Figure that cannot answer all five may not be shown. */
export interface FiveQuestions {
    readonly whereFrom: string;
    readonly whenUpdated: string;
    readonly howConfident: string;
    readonly whatMethodology: string;
    readonly traceable: boolean;
}
export declare function fiveQuestions(f: Figure): FiveQuestions;
/** True only if the figure answers all five questions. */
export declare function answersAllFive(f: Figure): boolean;
/** Construct a Figure — throws unless it answers all five questions, so a
 *  number that can't be traced to source data cannot enter a document. */
export declare function figure(f: Figure): Figure;
/** The numeric tokens a figure's value contains — used by the traceability
 *  validator to confirm a document's numbers all trace to a figure. */
export declare function numericTokens(s: string): string[];
