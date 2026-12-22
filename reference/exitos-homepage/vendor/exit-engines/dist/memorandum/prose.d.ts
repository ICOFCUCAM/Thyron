import type { CompanyProfile } from '../types.js';
/** "vertical software", "logistics and freight". */
export declare const sectorPhrase: (s: string) => string;
/** With its article: "a software-as-a-service business", "an AI platform business". */
export declare const modelPhrase: (m: string, sector?: string) => string;
/** "three products", "12 products". */
export declare const count: (n: number, one: string, many?: string) => string;
/** "once", "twice", "3 times". */
export declare const times: (n: number) => string;
/** A deck or cover line: "Software-as-a-service · Vertical software". */
export declare const categoryLine: (c: CompanyProfile) => string;
export declare const positionPhrase: (c: CompanyProfile) => string;
export declare const level: (x: string) => string;
export declare const archPhrase: (a: string) => string;
export declare const benchPhrase: (b: string) => string;
/** The Rule of 40 (growth + EBITDA margin), stated with its inputs. */
export declare const rule40: (c: CompanyProfile) => {
    score: number;
    text: string;
};
/** Profitability stated as it is, never assumed. */
export declare const profitabilityPhrase: (c: CompanyProfile) => string;
/** "the United Kingdom" for "GB"; the code itself when unknown. */
export declare const countryName: (iso: string) => string;
/** What each assumable profile field is, for a sentence listing what is still missing. */
export declare const ASSUMED_LABEL: Record<string, string>;
