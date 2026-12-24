import { SetMetadata, applyDecorators, createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';

export const IS_PUBLIC = 'thyron:public';
export const ROLES = 'thyron:roles';
export const STAFF_ROLES = 'thyron:staff_roles';
export const ALLOW_STAFF = 'thyron:allow_staff';
export const SIGNED_IN = 'thyron:signed_in';
export const API_KEY_SCOPES = 'thyron:api_key_scopes';
export const CREDENTIAL = 'thyron:credential';
export const STATUS_PAGE = 'thyron:status_page';

/** No authentication (health probes only). */
export const Public = () => SetMetadata(IS_PUBLIC, true);
/** Customer roles that may call the handler; matches the contract's x-thyron-roles. */
export const Roles = (...roles: string[]) => SetMetadata(ROLES, roles);
/** THYRON staff only, with one of these staff roles. Customer tokens are refused. */
export const Staff = (...roles: string[]) => SetMetadata(STAFF_ROLES, roles);
/** A verified customer sign-in, before any membership exists (accepting an invitation). */
export const SignedIn = () => SetMetadata(SIGNED_IN, true);
/** A customer read that staff may also call (the public catalogue). */
export const AllowStaff = () => SetMetadata(ALLOW_STAFF, true);
/**
 * The public API (v1 preview, M21): a workspace API key holding one of these
 * scopes, instead of a person's token. AuthGuard resolves the key and the
 * licence's rate limit then applies as to any request of the tenant.
 */
export const ApiKey = (...scopes: string[]) => SetMetadata(API_KEY_SCOPES, scopes);
/**
 * Routes authenticated by a secret of their own, checked in the handler
 * against its stored hash (M21): a calendar feed's or a share link's
 * address, a SCIM bearer token, a partner engineer's portal sign-in. No
 * THYRON customer token; the contract declares them `credential`.
 */
export type CredentialKind = 'calendar_feed' | 'share_link' | 'scim_token' | 'partner_portal' | 'certificate_code';
export const Credential = (kind: CredentialKind) => applyDecorators(SetMetadata(IS_PUBLIC, true), SetMetadata(CREDENTIAL, kind));

/**
 * The customer-facing status page's public routes (M22): no sign-in at all;
 * each answers 404 unless the deployment enabled the status page. They hold
 * no tenant data. The contract declares them `public_status`.
 */
export const StatusPage = () => applyDecorators(SetMetadata(IS_PUBLIC, true), SetMetadata(STATUS_PAGE, true));

export const CurrentPrincipal = createParamDecorator((_d: unknown, ctx: ExecutionContext) => ctx.switchToHttp().getRequest<Request>().principal!);
export const CurrentIdentity = createParamDecorator((_d: unknown, ctx: ExecutionContext) => ctx.switchToHttp().getRequest<Request>().identity!);
export const CurrentStaff = createParamDecorator((_d: unknown, ctx: ExecutionContext) => ctx.switchToHttp().getRequest<Request>().staff!);
