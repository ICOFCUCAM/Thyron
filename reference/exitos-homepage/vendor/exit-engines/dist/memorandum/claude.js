import { TemplateMemorandumGenerator } from './template.js';
const IMPL = 'claude-memorandum-generator';
const VERSION = '0.1.0';
const KIND_DIRECTIVES = {
    cim: 'Produce a confidential information memorandum at the editorial register of a top-tier investment bank. Authoritative, dense, decision-ready. No marketing language.',
    executive_summary: 'Produce a one-page executive summary. Banker register. Lead with the proposition; surface the headline financials, growth and valuation; close with the process.',
    investor_deck: 'Produce slide titles and speaking points for a 10-slide investor deck. One body paragraph plus 3–6 bullets per slide. No transitions; this is the operator deck.',
    buyer_teaser: 'Produce an anonymized 1–2 page buyer teaser. No identifying details. "Project Cipher" as the project name. Tease only the highest-signal facts.',
    dd_room_index: 'Produce a structured index of the virtual data-room contents organized by diligence package.',
};
/** An object without the fields listed as assumed under `prefix` ('market.addressableMarketUsd' → addressableMarketUsd). */
function withoutAssumed(o, prefix, assumed) {
    const drop = new Set((assumed ?? []).filter((a) => a.startsWith(`${prefix}.`)).map((a) => a.slice(prefix.length + 1)));
    return Object.fromEntries(Object.entries(o).filter(([k]) => !drop.has(k)));
}
function compactInputs(i) {
    const c = i.company;
    return JSON.stringify({
        name: c.name,
        jurisdiction: c.jurisdiction,
        businessModel: c.businessModel,
        sector: c.sector,
        foundedYear: c.foundedYear,
        // only what the company supplied: assumed (neutral) values are withheld, and listed so the model states the gap
        revenue: c.revenue,
        growth: c.growth,
        users: c.users,
        market: withoutAssumed(c.market, 'market', i.assumed ?? c.assumed),
        product: withoutAssumed(c.product, 'product', i.assumed ?? c.assumed),
        team: withoutAssumed(c.team, 'team', i.assumed ?? c.assumed),
        notSupplied: i.assumed ?? c.assumed ?? [],
        story: i.story ?? null,
        // Valuation MUST be taken from the constitution when present — the LLM
        // is given the framework's mandatory outputs and is instructed (below)
        // not to invent or alter any valuation figure.
        valuationFramework: i.constitution
            ? {
                version: i.constitution.frameworkVersion,
                mandatoryOutputs: i.constitution.mandatoryOutputs,
                headline: i.constitution.headline,
                methodologies: i.constitution.methodologies,
                premium: { applied: i.constitution.premium.appliedPct, basis: i.constitution.premium.basis, observed: i.constitution.premium.observedPremiums.length },
                confidence: { score: i.constitution.confidence.score, tier: i.constitution.confidence.tier },
                comparablesUsed: i.constitution.comparablesUsed,
            }
            : null,
        valuationHeadline: i.constitution ? i.constitution.headline : i.valuation.headline,
        valuationMethodologies: i.valuation.methodologies,
        premiums: i.valuation.premiums,
        readiness: i.readiness ? { score: i.readiness.overallScore, band: i.readiness.band, strengths: i.readiness.strengths, recommendations: i.readiness.recommendations } : null,
        buyers: i.buyers ? i.buyers.candidates.slice(0, 8).map((c) => ({ name: c.buyer.name, type: c.buyer.buyerType, probability: c.probability })) : null,
    });
}
function parseSections(raw) {
    if (!raw)
        return [];
    let cleaned = raw.trim();
    const fence = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fence?.[1])
        cleaned = fence[1].trim();
    try {
        const parsed = JSON.parse(cleaned);
        const list = Array.isArray(parsed)
            ? parsed
            : (parsed && typeof parsed === 'object' && Array.isArray(parsed.sections))
                ? parsed.sections
                : [];
        const out = [];
        for (const item of list) {
            if (!item || typeof item !== 'object')
                continue;
            const v = item;
            const heading = typeof v.heading === 'string' ? v.heading : '';
            const body = typeof v.body === 'string' ? v.body : '';
            const bullets = Array.isArray(v.bullets) ? v.bullets.filter((b) => typeof b === 'string') : undefined;
            if (heading && body) {
                out.push({ heading, body, ...(bullets ? { bullets } : {}) });
            }
        }
        return out;
    }
    catch {
        return [];
    }
}
export class ClaudeMemorandumGenerator {
    implementation = IMPL;
    version = VERSION;
    apiKey;
    model;
    baseUrl;
    fetchImpl;
    fallback = new TemplateMemorandumGenerator();
    constructor(opts) {
        if (!opts.apiKey)
            throw new Error('ClaudeMemorandumGenerator: apiKey required');
        this.apiKey = opts.apiKey;
        if (!opts.model)
            throw new Error('ClaudeMemorandumGenerator: model required');
        this.model = opts.model;
        this.baseUrl = opts.baseUrl ?? 'https://api.anthropic.com';
        this.fetchImpl = opts.fetchImpl ?? fetch;
    }
    async generate(kind, inputs) {
        const valuationRule = inputs.constitution
            ? `\n\nVALUATION GOVERNANCE: All valuation figures (enterprise value range, midpoint, confidence, methodology weights, comparable count, strategic premium, buyer universe, time to close) MUST be taken verbatim from valuationFramework.mandatoryOutputs. Do NOT invent, round differently, or alter any valuation number. The figures are governed by ExitOS Valuation Framework v${inputs.constitution.frameworkVersion}.`
            : '';
        const system = `You are a managing director at a top-tier investment bank, producing institutional acquisition documents. Output strict JSON only.\n\nFormat: { "sections": [{ "heading": "1. ...", "body": "...", "bullets": ["..."] }, ...] }\n\nNo prose outside the JSON. Adhere to the section structure of the document kind. Banker register; declarative; verified facts only.\n\n${KIND_DIRECTIVES[kind]}${valuationRule}`;
        const user = `Document kind: ${kind}\nAnonymize: ${inputs.anonymize ? 'yes (use Project Cipher and redact identifying details)' : 'no'}\n\nInputs:\n${compactInputs(inputs)}`;
        try {
            const res = await this.fetchImpl(`${this.baseUrl}/v1/messages`, {
                method: 'POST',
                headers: {
                    'x-api-key': this.apiKey,
                    'anthropic-version': '2023-06-01',
                    'content-type': 'application/json',
                },
                body: JSON.stringify({
                    model: this.model,
                    max_tokens: kind === 'cim' ? 4096 : 2048,
                    system,
                    messages: [{ role: 'user', content: user }],
                }),
            });
            if (!res.ok)
                throw new Error(`claude: ${res.status}`);
            const body = (await res.json());
            const text = body.content?.find((c) => c.type === 'text')?.text ?? '';
            const llmSections = parseSections(text);
            if (llmSections.length === 0) {
                return this.fallback.generate(kind, inputs);
            }
            const sections = llmSections.map((s) => ({
                heading: s.heading,
                body: s.body,
                ...(s.bullets ? { bullets: s.bullets } : {}),
            }));
            const wordCount = sections.reduce((s, sec) => s + sec.body.split(/\s+/).length + (sec.bullets?.length ?? 0) * 8, 0);
            return {
                kind,
                title: `${inputs.anonymize ? 'Project Cipher' : inputs.company.name} — ${kind.replace(/_/g, ' ')}`,
                sections,
                anonymized: !!inputs.anonymize,
                wordCount,
                producedBy: `${IMPL}@${VERSION}/${this.model}`,
            };
        }
        catch {
            // Network or model error — fall back to deterministic.
            return this.fallback.generate(kind, inputs);
        }
    }
}
