export type Region = 'North America' | 'Europe' | 'Asia' | 'Middle East' | 'Oceania' | 'Latin America' | 'Africa' | 'Other';
export declare function regionOf(country: string | null | undefined): Region;
export declare const ALL_REGIONS: readonly Region[];
