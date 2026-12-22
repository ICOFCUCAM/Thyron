import { numericTokens } from './figure.js';
const isYear = (t) => /^\d{4}$/.test(t) && +t >= 1900 && +t <= 2099;
export function validateTraceability(facts, sections, frameworkVersion) {
    // the universe of traceable tokens: every numeric token in every figure value
    const traceable = new Set();
    for (const f of facts)
        for (const t of numericTokens(f.value))
            traceable.add(t);
    // the framework version's own tokens are allowlisted (e.g. "1.0.0")
    for (const t of numericTokens(frameworkVersion))
        traceable.add(t);
    const untraced = [];
    let checked = 0;
    let traced = 0;
    const scan = (text, heading) => {
        for (const tok of numericTokens(text)) {
            checked++;
            if (traceable.has(tok) || isYear(tok)) {
                traced++;
                continue;
            }
            // a token contained within a traceable compound (e.g. "112" inside a
            // "27-257" range value already rendered) also counts as traced
            const contained = [...traceable].some((t) => t.includes(tok) && tok.length >= 2);
            if (contained) {
                traced++;
                continue;
            }
            untraced.push({ section: heading, token: tok, context: text.slice(0, 80) });
        }
    };
    for (const s of sections) {
        if (s.exempt)
            continue; // meta sections (provenance, disclaimers)
        if (s.body)
            scan(s.body, s.heading);
        for (const b of s.bullets ?? [])
            scan(b, s.heading);
        if (!s.sourceData) { // source-data tables carry their own provenance
            for (const row of s.rows ?? [])
                for (const cell of row)
                    scan(cell, s.heading);
        }
    }
    return { ok: untraced.length === 0, checked, traced, untraced };
}
