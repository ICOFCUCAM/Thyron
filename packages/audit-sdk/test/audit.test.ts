import { AuditValidationError, INSERT_AUDIT_SQL, recordAudit, type AuditEvent } from '../src';

const base: AuditEvent = {
  tenantId: 'a0000000-0000-0000-0000-000000000000', actorType: 'user',
  actorId: '11111111-0000-0000-0000-000000000001', action: 'identity.context.denied',
  objectType: 'workspace', outcome: 'denied',
};

function fakeClient() {
  const calls: Array<{ text: string; values?: unknown[] }> = [];
  return { calls, query: async (text: string, values?: unknown[]) => { calls.push({ text, values }); return { rows: [] }; } };
}

describe('recordAudit', () => {
  it('inserts with placeholders the database trigger replaces', async () => {
    const c = fakeClient();
    await recordAudit(c, { ...base, details: { header: 'x-workspace-id' } });
    expect(c.calls).toHaveLength(1);
    expect(c.calls[0]!.text).toBe(INSERT_AUDIT_SQL);
    expect(c.calls[0]!.values).toEqual([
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
    await expect(recordAudit(fakeClient(), { ...base, ...patch } as AuditEvent)).rejects.toBeInstanceOf(AuditValidationError);
  });
});
