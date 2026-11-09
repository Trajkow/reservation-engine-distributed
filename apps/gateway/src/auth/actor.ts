import {createParamDecorator, type ExecutionContext, SetMetadata, UnauthorizedException} from '@nestjs/common';

export type Role = 'PROVIDER' | 'CONSUMER' | 'ADMIN';

/** The resolved caller (monolith `Actor`) plus the account fields the session already carries. */
export type Actor = {
  userId: string;
  role: Role | null;
  providerId?: string;
  consumerId?: string;
};

export const PUBLIC_KEY = 'public';
export const REQUIRE_ROLE_KEY = 'require-role';

/** Anonymous route (monolith `@AllowAnonymous`). */
export const Public = () => SetMetadata(PUBLIC_KEY, true);

/** Restrict a handler/controller to accounts holding one of the given roles. */
export const RequireRole = (...roles: Role[]) => SetMetadata(REQUIRE_ROLE_KEY, roles);

/** Returns `req.actor`, set by the session guard for every authenticated request. */
export const CurrentActor = createParamDecorator((_data: unknown, ctx: ExecutionContext): Actor => {
  const req = ctx.switchToHttp().getRequest();
  if (!req.actor) throw new UnauthorizedException();
  return req.actor;
});
