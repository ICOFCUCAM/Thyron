const statusOf = (files) => files.some((f) => f.reviewState === 'accepted') ? 'accepted'
    : files.some((f) => f.reviewState === 'submitted') ? 'in_review'
        : files.length ? 'rejected' : 'missing';
const pctOf = (a, r) => (r === 0 ? 100 : Math.round((a / r) * 100));
export function roomProgress(packages, files, companyId) {
    const mine = files.filter((f) => companyId == null || f.companyId === companyId);
    const known = new Set(packages.flatMap((p) => p.artifacts.map((a) => a.id)));
    const byArtifact = new Map();
    for (const f of mine)
        if (f.artifactId && known.has(f.artifactId))
            (byArtifact.get(f.artifactId) ?? byArtifact.set(f.artifactId, []).get(f.artifactId)).push(f);
    for (const list of byArtifact.values())
        list.sort((a, b) => b.uploadedAt.localeCompare(a.uploadedAt));
    const pkgs = packages.map((p) => {
        const artifacts = p.artifacts.map((a) => { const fl = byArtifact.get(a.id) ?? []; return { artifact: a, status: statusOf(fl), files: fl }; });
        const req = artifacts.filter((x) => x.artifact.required);
        const acc = req.filter((x) => x.status === 'accepted').length;
        return { kind: p.kind, title: p.title, required: req.length, accepted: acc, pct: pctOf(acc, req.length), artifacts };
    });
    const required = pkgs.reduce((s, p) => s + p.required, 0);
    const accepted = pkgs.reduce((s, p) => s + p.accepted, 0);
    return { required, accepted, pct: pctOf(accepted, required), packages: pkgs, untagged: mine.filter((f) => !f.artifactId || !known.has(f.artifactId)) };
}
/** Readable name for an artifact's suggested filename: drops the folder, fills {n} with the period. */
export function suggestedName(a, period) {
    return (a.filename.split('/').pop() ?? a.filename).replace(/\{n(-\d+)?\}/g, (_m, off) => {
        const y = Number(period);
        return Number.isFinite(y) && off ? String(y + Number(off)) : period;
    });
}
