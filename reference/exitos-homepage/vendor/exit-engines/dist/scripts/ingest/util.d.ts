export declare const USER_AGENT = "ExitOS-Research/1.0 (acquisition registry; contact: research@sovereigndo.com)";
export declare const REQUIRED_HOSTS: readonly ["en.wikipedia.org", "www.wikidata.org", "query.wikidata.org", "www.sec.gov", "data.sec.gov", "efts.sec.gov"];
export declare function politeFetch(url: string, init?: RequestInit, retries?: number): Promise<Response>;
/** Preflight — verifies egress to every required host before ingesting.
 *  Fails with the exact allowlist the operator must configure. */
export declare function preflight(): Promise<void>;
/** "US$26.2 billion" | "$1,200 million" | "€4.85 billion" → USD number (EUR/GBP left unconverted → undefined). */
export declare function parseMoneyUsd(raw: string | undefined, assumeUsd?: boolean): number | undefined;
/** "September 24, 1993" | "24 September 1993" | "1993-09-24" → ISO date. */
export declare function parseDateIso(raw: string | undefined): string | undefined;
export declare const cleanCell: (s: string) => string;
