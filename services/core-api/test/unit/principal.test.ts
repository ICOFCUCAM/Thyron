import { selectContext, type PrincipalRow } from '../../src/auth/principal';
import { ApiProblem } from '../../src/http/problem';
import { bearerToken, claimedIssuer } from '../../src/auth/token-verifier';
import { problemFromDatabase } from '../../src/http/pg-errors';

const TA = 'a0000000-0000-0000-0000-000000000000';
const TB = 'b0000000-0000-0000-0000-000000000000';
const W1 = 'a0000000-0000-0000-0000-00000000a001';
const W2 = 'a0000000-0000-0000-0000-00000000a002';

function row(p: Partial<PrincipalRow>): PrincipalRow {
  return { user_id: 'u1', display_name: 'User', mfa_enrolled: true, membership_id: `m-${Math.random()}`, tenant_id: TA, tenant_type: 'government',
    workspace_id: W1, role_code: 'content_creator', role_scope: 'workspace', permissions: ['content.create', 'content.read'], ...p };
}
function codeOf(f: () => unknown) {
  try { f(); return 'ok'; } catch (e) { return (e as ApiProblem).code; }
}

describe('selectContext', () => {
  it('refuses an identity with no memberships', () => expect(codeOf(() => selectContext('s', [], null, undefined))).toBe('identity.not_provisioned'));

  it('defaults to the only tenant and only workspace', () => {
    const p = selectContext('s', [row({})], null, undefined);
    expect(p).toMatchObject({ tenantId: TA, workspaceId: W1, scope: 'workspace', roles: ['content_creator'] });
  });

  it('needs the tenant claim when the identity has several tenants', () => {
    const rows = [row({}), row({ tenant_id: TB, workspace_id: 'b0000000-0000-0000-0000-00000000b001' })];
    expect(codeOf(() => selectContext('s', rows, null, undefined))).toBe('identity.tenant_required');
    expect(selectContext('s', rows, TB, undefined).tenantId).toBe(TB);
  });

  it('refuses a tenant claim for a tenant the identity is not in', () => {
    expect(codeOf(() => selectContext('s', [row({})], TB, undefined))).toBe('identity.tenant_not_permitted');
  });

  it('needs X-Workspace-Id when workspace roles span several workspaces', () => {
    const rows = [row({}), row({ workspace_id: W2, role_code: 'analyst', permissions: ['analytics.read'] })];
    expect(codeOf(() => selectContext('s', rows, null, undefined))).toBe('identity.workspace_required');
    const p = selectContext('s', rows, null, W2);
    expect(p).toMatchObject({ workspaceId: W2, roles: ['analyst'], permissions: ['analytics.read'] });
  });

  it('refuses a workspace the caller holds no role in', () => {
    expect(codeOf(() => selectContext('s', [row({})], null, W2))).toBe('identity.workspace_not_permitted');
  });

  it('validates the workspace header', () => {
    expect(codeOf(() => selectContext('s', [row({})], null, 'nope'))).toBe('request.invalid');
  });

  it('gives tenant-level roles tenant scope, and checks a named workspace exists', () => {
    const owner = row({ workspace_id: null, role_code: 'tenant_owner', role_scope: 'tenant', permissions: ['tenant.*'] });
    expect(selectContext('s', [owner], null, undefined)).toMatchObject({ scope: 'tenant', workspaceId: null, workspaceNeedsCheck: false });
    expect(selectContext('s', [owner], null, W2)).toMatchObject({ scope: 'tenant', workspaceId: W2, workspaceNeedsCheck: true });
  });

  it('unions roles and permissions of the memberships that apply', () => {
    const rows = [row({}), row({ role_code: 'analyst', permissions: ['analytics.read', 'content.read'] }), row({ workspace_id: W2, role_code: 'case_investigator', permissions: ['case.read'] })];
    const p = selectContext('s', rows, null, W1);
    expect(p.roles).toEqual(['analyst', 'content_creator']);
    expect(p.permissions).toEqual(['analytics.read', 'content.create', 'content.read']);
  });
});

describe('bearerToken', () => {
  it.each([
    [undefined, null], ['', null], ['Basic abc', null], ['Bearer', null], ['Bearer a b', null],
    ['Bearer abc.def.ghi', 'abc.def.ghi'], ['bearer   abc', 'abc'],
  ])('%s', (h, expected) => expect(bearerToken(h as string | undefined)).toBe(expected));
});

describe('claimedIssuer', () => {
  const tok = (p: object) => `x.${Buffer.from(JSON.stringify(p)).toString('base64url')}.y`;
  it('reads the issuer without trusting the token', () => expect(claimedIssuer(tok({ iss: 'https://a/' }))).toBe('https://a/'));
  it('returns null for garbage', () => {
    expect(claimedIssuer('garbage')).toBeNull();
    expect(claimedIssuer(tok({ iss: 5 }))).toBeNull();
  });
});

describe('problemFromDatabase', () => {
  it('passes on our own trigger messages and hides other database text', () => {
    const p = problemFromDatabase({ code: '23514', routine: 'exec_stmt_raise', message: 'rule text' })!;
    expect([p.getStatus(), p.code, p.detail]).toEqual([409, 'rule.violated', 'rule text']);
    expect(problemFromDatabase({ code: '42501', routine: 'aclcheck_error', message: 'permission denied for table x' })?.detail).toBeUndefined();
    expect(problemFromDatabase({ code: '23505', constraint: 'countries_iso_code_key' })?.getStatus()).toBe(409);
    expect(problemFromDatabase(new Error('boom'))).toBeNull();
  });
});
