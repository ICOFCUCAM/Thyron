export declare const EXITOS_TAXONOMY: {
    readonly Technology: readonly ["Software", "AI", "Cybersecurity", "Developer Tools", "Cloud Infrastructure"];
    readonly 'Financial Services': readonly ["Fintech", "Insurtech", "Payments"];
    readonly Healthcare: readonly ["Healthcare", "Biotech", "Health IT"];
    readonly Logistics: readonly ["Logistics", "Supply Chain", "Transportation"];
    readonly Industrial: readonly ["Manufacturing", "Industrial Tech"];
    readonly Energy: readonly ["Energy", "Climate"];
    readonly Government: readonly ["Defense", "GovTech"];
    readonly Media: readonly ["Media", "Gaming"];
    readonly Consumer: readonly ["Consumer", "Marketplace", "Ecommerce"];
};
export type ExitOsSector = (typeof EXITOS_TAXONOMY)[keyof typeof EXITOS_TAXONOMY][number];
export declare const EXITOS_SECTORS: readonly ExitOsSector[];
/** Map an official industry label to the ExitOS taxonomy (possibly several sectors, possibly none). */
export declare function mapToExitOs(official: string | undefined): ExitOsSector[];
