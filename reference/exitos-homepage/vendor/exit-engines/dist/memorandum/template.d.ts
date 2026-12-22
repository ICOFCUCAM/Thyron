import type { MemorandumGenerator, MemorandumKind, MemorandumInputs, MemorandumDocument, MemorandumSection } from './types.js';
import { type ProcessTimeline } from '../process/timeline.js';
declare function money(n: number, anonymize?: boolean): string;
/** Words actually in the document: section bodies and bullets, counted, not estimated. */
export declare function countWords(sections: readonly MemorandumSection[]): number;
declare function anonName(orig: string, anonymize: boolean, codeName?: string): string;
/** Customer concentration, stated in every named memorandum's financial section: a material risk is disclosed, never left for diligence to find. */
declare function concentrationSentence(r: {
    readonly customerConcentrationTop10Pct?: number;
}): string;
declare function investmentHighlights(i: MemorandumInputs): string[];
/** The standard notice on a confidential memorandum: what it is and is not. */
declare function importantNotice(name: string): MemorandumSection;
declare function risksSection(i: MemorandumInputs, heading: string): MemorandumSection;
export declare class TemplateMemorandumGenerator implements MemorandumGenerator {
    readonly implementation = "template-memorandum-generator";
    readonly version = "0.2.0";
    generate(kind: MemorandumKind, inputs: MemorandumInputs): Promise<MemorandumDocument>;
}
/** Shared with cim.ts (internal). */
export declare const cimHelpers: {
    money: typeof money;
    anonName: typeof anonName;
    investmentHighlights: typeof investmentHighlights;
    concentrationSentence: typeof concentrationSentence;
    risksSection: typeof risksSection;
    importantNotice: typeof importantNotice;
    timelineOf: (i: MemorandumInputs) => ProcessTimeline;
    countWords: typeof countWords;
    IMPL: string;
    VERSION: string;
};
export {};
