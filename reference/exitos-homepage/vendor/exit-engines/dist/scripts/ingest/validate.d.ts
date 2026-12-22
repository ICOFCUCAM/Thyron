export interface ValidationResult {
    readonly present: boolean;
    readonly counts: Record<string, number>;
    readonly errors: string[];
}
export declare function validateRegistries(dataDir?: string): ValidationResult;
