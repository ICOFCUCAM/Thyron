import { type IngestedBuyer } from './types.js';
export declare const SP500_PAGE = "List_of_S%26P_500_companies";
export declare const LARGEST_US_PAGE = "List_of_largest_companies_in_the_United_States_by_revenue";
export declare const PE_LIST_PAGE = "List_of_private_equity_firms";
export declare const FAMILY_OFFICE_CATEGORY = "Category:Family_offices";
export declare const PE_CATEGORY = "Category:Private_equity_firms";
export declare const SWF_CATEGORY = "Category:Sovereign_wealth_funds";
/** Pure parser — S&P 500 constituents table → corporate buyers with GICS taxonomy. */
export declare function parseSp500Table(html: string): IngestedBuyer[];
/** Pure parser — largest US companies by revenue (the Fortune ranking's public mirror). */
export declare function parseLargestUsTable(html: string): IngestedBuyer[];
export interface CategoryMember {
    ns: number;
    title: string;
}
/** Pure mapper — category-member article titles → buyers of the given type.
 *  Concept pages, lists and disambiguations never become buyers. */
export declare function buyersFromCategoryMembers(members: CategoryMember[], buyer_type: IngestedBuyer['buyer_type'], category: string): IngestedBuyer[];
/** Pure mapper — kept for the family-office entry point. */
export declare function familyOfficesFromMembers(members: CategoryMember[]): IngestedBuyer[];
/** Pure parser — the ranked private-equity firms list (PEI ranking mirror). */
export declare function parsePeListTable(html: string): IngestedBuyer[];
export interface UniverseResult {
    readonly buyers: IngestedBuyer[];
    readonly counts: {
        sp500: number;
        largest_us: number;
        private_equity: number;
        sovereign_funds: number;
        family_offices: number;
    };
}
/** Fetch all universe rosters; duplicate names collapse to the richer record. */
export declare function ingestUniverse(): Promise<UniverseResult>;
