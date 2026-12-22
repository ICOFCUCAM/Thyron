// Canonical company profile that every ExitOS engine consumes. The
// shape is wide enough to support valuation, readiness, buyer
// discovery, memorandum and diligence outputs from a single input.
/** Whether a profile field holds the company's own value (not a neutral stand-in). */
export const isKnown = (c, path) => !(c.assumed ?? []).includes(path);
export function isCompanyProfile(v) {
    if (!v || typeof v !== 'object')
        return false;
    const c = v;
    return typeof c.name === 'string'
        && typeof c.jurisdiction === 'string'
        && typeof c.businessModel === 'string'
        && typeof c.sector === 'string'
        && typeof c.foundedYear === 'number'
        && !!c.revenue
        && !!c.growth
        && !!c.users
        && !!c.market
        && !!c.product
        && !!c.team
        && !!c.cap;
}
