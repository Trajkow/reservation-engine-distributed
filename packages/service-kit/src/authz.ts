import {currentContext, type ActorRole, type RequestActor} from './context.js';
import {AppError} from './errors.js';

/**
 * The caller from gRPC metadata (set by the gateway). No actor -> `UNAUTHENTICATED`; wrong role -> `ROLE_REQUIRED`.
 * Call with no roles to only require that a caller exists.
 */
export function requireActor(...roles: ActorRole[]): RequestActor {
  const actor = currentContext().actor;
  if (!actor) throw new AppError('UNAUTHENTICATED', 'Authentication required');
  if (roles.length && !roles.includes(actor.role)) {
    throw new AppError('ROLE_REQUIRED', `Requires role: ${roles.join(' or ')}`);
  }
  return actor;
}

/** Provider-management RPCs: the caller must be the PROVIDER whose id is `providerId`, else `FORBIDDEN`. */
export function assertActsAsProvider(providerId: string): RequestActor {
  const actor = requireActor('PROVIDER');
  if (actor.id !== providerId) throw new AppError('FORBIDDEN', 'Not allowed to act for this provider');
  return actor;
}

/** Consumer RPCs: the caller must be the CONSUMER whose id is `consumerId`, else `FORBIDDEN`. */
export function assertActsAsConsumer(consumerId: string): RequestActor {
  const actor = requireActor('CONSUMER');
  if (actor.id !== consumerId) throw new AppError('FORBIDDEN', 'Not allowed to act for this consumer');
  return actor;
}
