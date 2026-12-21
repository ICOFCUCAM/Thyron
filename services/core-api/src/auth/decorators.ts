import { SetMetadata, createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';

export const IS_PUBLIC = 'thyron:public';
export const ROLES = 'thyron:roles';
export const STAFF_ROLES = 'thyron:staff_roles';
export const ALLOW_STAFF = 'thyron:allow_staff';
export const SIGNED_IN = 'thyron:signed_in';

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

export const CurrentPrincipal = createParamDecorator((_d: unknown, ctx: ExecutionContext) => ctx.switchToHttp().getRequest<Request>().principal!);
export const CurrentIdentity = createParamDecorator((_d: unknown, ctx: ExecutionContext) => ctx.switchToHttp().getRequest<Request>().identity!);
export const CurrentStaff = createParamDecorator((_d: unknown, ctx: ExecutionContext) => ctx.switchToHttp().getRequest<Request>().staff!);
