"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const src_1 = require("../src");
const base = {
    tenantId: 'a0000000-0000-0000-0000-000000000000', actorType: 'user',
    actorId: '11111111-0000-0000-0000-000000000001', action: 'identity.context.denied',
    objectType: 'workspace', outcome: 'denied',
};
function fakeClient() {
    const calls = [];
    return { calls, query: async (text, values) => { calls.push({ text, values }); return { rows: [] }; } };
}
describe('recordAudit', () => {
    it('inserts with placeholders the database trigger replaces', async () => {
        const c = fakeClient();
        await (0, src_1.recordAudit)(c, { ...base, details: { header: 'x-workspace-id' } });
        expect(c.calls).toHaveLength(1);
        expect(c.calls[0].text).toBe(src_1.INSERT_AUDIT_SQL);
        expect(c.calls[0].values).toEqual([
            base.tenantId, null, 'user', base.actorId, 'identity.context.denied', 'workspace', null,
            'denied', null, null, null, '{"header":"x-workspace-id"}',
        ]);
    });
    it.each([
        [{ action: 'Denied' }],
        [{ action: 'nodot' }],
        [{ objectType: 'Work Space' }],
        [{ tenantId: 'not-a-uuid' }],
        [{ details: { big: 'x'.repeat(17 * 1024) } }],
    ])('rejects %j', async (patch) => {
        await expect((0, src_1.recordAudit)(fakeClient(), { ...base, ...patch })).rejects.toBeInstanceOf(src_1.AuditValidationError);
    });
});
//# sourceMappingURL=audit.test.js.map