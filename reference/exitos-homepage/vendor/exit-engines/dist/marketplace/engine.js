import { runValuation } from '../valuation/engine.js';
import { runValuationConstitution } from '../valuation/institutional.js';
import { runBuyerDiscovery } from '../buyers/engine.js';
import { runReadiness } from '../readiness/engine.js';
import { runDueDiligence } from '../diligence/engine.js';
import { TemplateMemorandumGenerator } from '../memorandum/template.js';
const ENGINE = 'marketplace';
const VERSION = '0.1.0';
function buildHeadlineProposition(company, readiness, buyers, valuation) {
    const arr = company.revenue.annualRecurringRevenueUsd;
    const valLow = (valuation.headline.low / 1_000_000).toFixed(1);
    const valHigh = (valuation.headline.high / 1_000_000).toFixed(1);
    const top = buyers.candidates[0];
    return [
        `${company.name} — ${company.sector.replace(/_/g, ' ')} · ${(arr / 1_000_000).toFixed(1)}M ARR.`,
        `Headline range $${valLow}M – $${valHigh}M.`,
        `Readiness ${readiness.overallScore.toFixed(0)}/100 (${readiness.band.replace(/_/g, ' ')}).`,
        `${buyers.candidates.length} qualifying buyer${buyers.candidates.length === 1 ? '' : 's'}${top ? `; top candidate ${top.buyer.name} @ ${(top.probability * 100).toFixed(0)}%` : ''}.`,
    ].join(' ');
}
export async function runMarketplace(company, options = {}) {
    const generator = options.memorandumGenerator ?? new TemplateMemorandumGenerator();
    const reportTypes = options.valuationReports ?? ['standard', 'strategic', 'asset_replacement'];
    // Stage 1 — valuation
    const standard = runValuation(company, { reportType: 'standard' });
    const strategic = runValuation(company, { reportType: 'strategic' });
    const assetReplacement = reportTypes.includes('asset_replacement')
        ? runValuation(company, { reportType: 'asset_replacement' })
        : undefined;
    // Stage 2 — readiness
    const readiness = runReadiness(company);
    // Stage 3 — buyer discovery (use strategic valuation as the implied price)
    const buyers = runBuyerDiscovery(company, {
        ...(options.impliedPriceUsd != null
            ? { impliedPriceUsd: options.impliedPriceUsd }
            : { impliedPriceUsd: strategic.headline.mid }),
        ...(options.buyerLimit != null ? { limit: options.buyerLimit } : {}),
    });
    // Stage 4 — diligence
    const diligence = runDueDiligence(company);
    // Stage 5 — memoranda. Every document inherits the Valuation Constitution
    // so no memo defines its own valuation logic.
    const constitution = runValuationConstitution(company);
    const memInputs = { company, valuation: strategic, constitution, buyers, readiness, diligence };
    const [cim, executiveSummary, investorDeck, buyerTeaser, ddRoomIndex] = await Promise.all([
        generator.generate('cim', memInputs),
        generator.generate('executive_summary', memInputs),
        generator.generate('investor_deck', memInputs),
        generator.generate('buyer_teaser', { ...memInputs, anonymize: options.anonymizeTeaser ?? true }),
        generator.generate('dd_room_index', memInputs),
    ]);
    return {
        meta: { engine: ENGINE, version: VERSION, runAt: new Date().toISOString() },
        company,
        valuation: { standard, strategic, ...(assetReplacement ? { assetReplacement } : {}) },
        readiness,
        buyers,
        diligence,
        memoranda: { cim, executiveSummary, investorDeck, buyerTeaser, ddRoomIndex },
        headlineProposition: buildHeadlineProposition(company, readiness, buyers, strategic),
    };
}
