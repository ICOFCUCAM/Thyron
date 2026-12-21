import { SetMetadata, createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';

export const IS_PUBLIC = 'thyron:public';
export const ROLES = 'thyron:roles';

/** No authentication (health probes only). */
export const Public = () => SetMetadata(IS_PUBLIC, true);
/** Roles that may call the handler; matches the contract's x-thyron-roles. */
export const Roles = (...roles: string[]) => SetMetadata(ROLES, roles);

export const CurrentPrincipal = createParamDecorator((_d: unknown, ctx: ExecutionContext) => ctx.switchToHttp().getRequest<Request>().principal!);
