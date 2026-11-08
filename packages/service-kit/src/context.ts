import {AsyncLocalStorage} from 'node:async_hooks';
import {randomUUID} from 'node:crypto';

export type ActorRole = 'PROVIDER' | 'CONSUMER' | 'ADMIN';

export type RequestActor = {
  id: string;
  role: ActorRole;
};

/** What every request / message handler knows about its origin. Travels as gRPC metadata between services. */
export type RequestContext = {
  correlationId: string;
  requestId: string;
  actor?: RequestActor;
  /** providerId when known (gRPC `x-tenant-id`). */
  tenantId?: string;
};

export const HEADER = {
  correlationId: 'x-correlation-id',
  requestId: 'x-request-id',
  actorId: 'x-actor-id',
  actorRole: 'x-actor-role',
  tenantId: 'x-tenant-id',
} as const;

const storage = new AsyncLocalStorage<RequestContext>();

export function newContext(partial: Partial<RequestContext> = {}): RequestContext {
  const ctx: RequestContext = {
    correlationId: partial.correlationId ?? randomUUID(),
    requestId: partial.requestId ?? randomUUID(),
  };
  if (partial.actor) ctx.actor = partial.actor;
  if (partial.tenantId) ctx.tenantId = partial.tenantId;
  return ctx;
}

/** The context of the current request/message, or `undefined` outside one. */
export function tryCurrentContext(): RequestContext | undefined {
  return storage.getStore();
}

/** The context of the current request/message; outside one returns a fresh context (so callers never crash). */
export function currentContext(): RequestContext {
  return storage.getStore() ?? newContext();
}

export function runWithContext<T>(ctx: RequestContext, fn: () => T): T {
  return storage.run(ctx, fn);
}

/** Merge fields into the current context (e.g. once the actor is known). No-op outside a context. */
export function updateContext(patch: Partial<RequestContext>): void {
  const store = storage.getStore();
  if (store) Object.assign(store, patch);
}

export function isActorRole(value: unknown): value is ActorRole {
  return value === 'PROVIDER' || value === 'CONSUMER' || value === 'ADMIN';
}
