import { HttpException } from '@nestjs/common';

export interface FieldError { field: string; message: string; code?: string }

/**
 * An RFC 9457 problem with a stable THYRON code. Thrown anywhere; the
 * ProblemFilter turns it into application/problem+json.
 */
export class ApiProblem extends HttpException {
  constructor(
    status: number,
    readonly code: string,
    readonly title: string,
    readonly detail?: string,
    readonly errors?: FieldError[],
    /** Extra response headers, for example WWW-Authenticate. */
    readonly headers: Record<string, string> = {},
  ) {
    super({ code, title }, status);
  }
}

const AUTH_REALM = 'Bearer realm="thyron"';

export const Problems = {
  tokenMissing: () => new ApiProblem(401, 'auth.token_missing', 'Authentication required', 'Send an OIDC access token as a Bearer token.', undefined, { 'WWW-Authenticate': AUTH_REALM }),
  tokenInvalid: () => new ApiProblem(401, 'auth.token_invalid', 'The access token is not valid', undefined, undefined, { 'WWW-Authenticate': `${AUTH_REALM}, error="invalid_token"` }),
  tokenExpired: () => new ApiProblem(401, 'auth.token_expired', 'The access token has expired', undefined, undefined, { 'WWW-Authenticate': `${AUTH_REALM}, error="invalid_token", error_description="expired"` }),
  // RFC 9470 step-up: the token is valid but was not issued after multi-factor sign-in,
  // or (with maxAge) the sign-in is older than the deployment allows: sign in again.
  mfaRequired: (maxAge?: number) => new ApiProblem(401, 'auth.mfa_required', 'Multi-factor sign-in required', undefined, undefined, { 'WWW-Authenticate': maxAge === undefined
    ? `${AUTH_REALM}, error="insufficient_user_authentication", error_description="multi-factor authentication required"`
    : `${AUTH_REALM}, error="insufficient_user_authentication", error_description="a more recent sign-in is required", max_age=${maxAge}` }),
  // M22: a session revoked in the security centre (by the person or who oversees them) is refused at once.
  sessionRevoked: () => new ApiProblem(401, 'auth.session_revoked', 'This sign-in session was revoked', 'Sign in again.', undefined,
    { 'WWW-Authenticate': `${AUTH_REALM}, error="invalid_token", error_description="session revoked"` }),
  notProvisioned: () => new ApiProblem(403, 'identity.not_provisioned', 'No active membership', 'The signed-in identity has no active membership on this platform.'),
  tenantRequired: () => new ApiProblem(400, 'identity.tenant_required', 'Tenant not named', 'The identity belongs to several tenants; the token must carry the tenant claim.'),
  tenantNotPermitted: () => new ApiProblem(403, 'identity.tenant_not_permitted', 'Tenant not permitted'),
  workspaceRequired: () => new ApiProblem(400, 'identity.workspace_required', 'Workspace required', 'Send X-Workspace-Id: the caller holds roles in several workspaces.'),
  workspaceNotPermitted: () => new ApiProblem(403, 'identity.workspace_not_permitted', 'Workspace not permitted'),
  staffNotProvisioned: () => new ApiProblem(403, 'staff.not_provisioned', 'Not an active THYRON staff account'),
  notFound: () => new ApiProblem(404, 'request.not_found', 'Not found'),
  conflict: (detail?: string) => new ApiProblem(409, 'request.conflict', 'The request conflicts with the current state', detail),
  roleRequired: () => new ApiProblem(403, 'auth.role_required', 'Your role does not allow this operation'),
  validation: (errors: FieldError[]) => new ApiProblem(400, 'request.invalid', 'The request is not valid', undefined, errors),
};
