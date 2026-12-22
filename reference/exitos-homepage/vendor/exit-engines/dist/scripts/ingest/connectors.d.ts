import { type IngestedAcquisition } from './types.js';
export interface ConnectorResult {
    readonly connector: string;
    readonly status: 'loaded' | 'no_file' | 'rejected';
    readonly records: readonly IngestedAcquisition[];
    readonly note: string;
}
interface ConnectorSpec {
    readonly name: string;
    readonly dropPath: string;
    readonly requiredColumns: readonly string[];
    readonly sourceUrlColumn: string;
}
export declare const CONNECTORS: readonly ConnectorSpec[];
/** Load one connector's drop file, if present and well-formed. */
export declare function loadConnector(spec: ConnectorSpec, baseDir?: string): ConnectorResult;
export declare function loadAllConnectors(baseDir?: string): ConnectorResult[];
export {};
