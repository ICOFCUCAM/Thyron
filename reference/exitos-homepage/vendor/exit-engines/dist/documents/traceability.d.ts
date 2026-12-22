import { type Figure } from './figure.js';
export interface TracedSectionLike {
    readonly heading: string;
    readonly body?: string;
    readonly bullets?: readonly string[];
    readonly rows?: ReadonlyArray<readonly string[]>;
    readonly sourceData?: boolean;
    readonly exempt?: boolean;
}
export interface Untraced {
    readonly section: string;
    readonly token: string;
    readonly context: string;
}
export interface TraceabilityReport {
    readonly ok: boolean;
    readonly checked: number;
    readonly traced: number;
    readonly untraced: readonly Untraced[];
}
export declare function validateTraceability(facts: readonly Figure[], sections: readonly TracedSectionLike[], frameworkVersion: string): TraceabilityReport;
