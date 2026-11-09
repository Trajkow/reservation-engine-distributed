import {type CanActivate, type ExecutionContext, ForbiddenException, Injectable} from '@nestjs/common';
import {Reflector} from '@nestjs/core';
import {updateContext} from '@rd/service-kit';
import {PUBLIC_KEY, REQUIRE_ROLE_KEY, type Role} from './actor.js';
import {SessionService} from './session.service.js';

/**
 * Global guard (replaces the monolith's AuthGuard + RoleGuard). Anonymous routes (`@Public`) pass; every other route
 * needs a valid session (401), and `@RequireRole` is enforced (403 ROLE_REQUIRED). The resolved actor goes to
 * `req.actor` and into the request context, so every gRPC call carries `x-actor-*` / `x-tenant-id`.
 */
@Injectable()
export class SessionGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly sessions: SessionService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    if (ctx.getType() !== 'http') return true;
    const targets = [ctx.getHandler(), ctx.getClass()];
    if (this.reflector.getAllAndOverride<boolean | undefined>(PUBLIC_KEY, targets)) return true;
    const roles = this.reflector.getAllAndOverride<Role[] | undefined>(REQUIRE_ROLE_KEY, targets);
    const req = ctx.switchToHttp().getRequest();
    const actor = await this.sessions.resolve(req.headers.cookie);
    req.actor = actor;
    // Not-onboarded accounts have no role, hence no metadata actor (the user id travels in the request body).
    updateContext({
      actor: actor.role ? {id: actor.userId, role: actor.role} : undefined,
      tenantId: actor.role === 'PROVIDER' ? actor.providerId : undefined,
    });
    if (roles?.length && !(actor.role && roles.includes(actor.role))) {
      throw new ForbiddenException({error: 'ROLE_REQUIRED', message: `Requires role: ${roles.join(' or ')}`});
    }
    return true;
  }
}
