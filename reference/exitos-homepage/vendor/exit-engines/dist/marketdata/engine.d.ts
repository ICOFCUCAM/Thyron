import type { AcquisitionEvent } from '../buyers/history-types.js';
import type { MarketConditions, MarketVariable, MarketFeedInput } from './types.js';
/** M&A cycle from trailing-24m deal volume vs the prior 24m, anchored on the
 *  registry's own most-recent event so the signal reflects the data, not the
 *  wall clock. Real and source-referenced. */
export declare function marketCycle(history?: readonly AcquisitionEvent[]): MarketVariable;
export declare function assessMarketConditions(feed?: MarketFeedInput, history?: readonly AcquisitionEvent[]): MarketConditions;
