import type { MemorandumGenerator, MemorandumKind, MemorandumInputs, MemorandumDocument } from './types.js';
export interface ClaudeMemorandumOptions {
    readonly apiKey: string;
    readonly model?: string;
    readonly baseUrl?: string;
    readonly fetchImpl?: typeof fetch;
}
export declare class ClaudeMemorandumGenerator implements MemorandumGenerator {
    readonly implementation = "claude-memorandum-generator";
    readonly version = "0.1.0";
    private readonly apiKey;
    private readonly model;
    private readonly baseUrl;
    private readonly fetchImpl;
    private readonly fallback;
    constructor(opts: ClaudeMemorandumOptions);
    generate(kind: MemorandumKind, inputs: MemorandumInputs): Promise<MemorandumDocument>;
}
