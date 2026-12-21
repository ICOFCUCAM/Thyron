import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { Problems } from '../http/problem';
import { IS_PUBLIC, ROLES } from './decorators';

/** Runs after AuthGuard. A customer calling a handler with @Roles needs one of them in the applicable memberships. */
@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(ctx: ExecutionContext): boolean {
    const targets = [ctx.getHandler(), ctx.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets)) return true;
    const needed = this.reflector.getAllAndOverride<string[] | undefined>(ROLES, targets);
    if (!needed || needed.length === 0) return true;
    const req = ctx.switchToHttp().getRequest<Request>();
    if (req.staff) return true;   // staff roles were checked by AuthGuard (@Staff or @AllowStaff)
    const p = req.principal;
    if (!p || !p.roles.some((r) => needed.includes(r))) throw Problems.roleRequired();
    return true;
  }
}
