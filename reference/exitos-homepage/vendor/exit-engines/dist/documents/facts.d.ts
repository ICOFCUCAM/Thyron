import type { ValuationConstitution } from '../valuation/institutional.js';
import { type Figure } from './figure.js';
export declare function valuationFacts(c: ValuationConstitution): Figure[];
/** Fast lookup by key. */
export declare function factMap(facts: readonly Figure[]): Map<string, Figure>;
