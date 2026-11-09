import {randomUUID} from 'node:crypto';
import * as grpc from '@grpc/grpc-js';
import * as protoLoader from '@grpc/proto-loader';
import {GRPC_SERVICE, LOADER_OPTIONS, PROTO_PACKAGE, protoPath, type ProtoName} from '@rd/proto';
import type {Observable} from 'rxjs';
import {
  currentContext,
  HEADER,
  isActorRole,
  newContext,
  type RequestContext,
} from './context.js';
import {fromGrpcError, toGrpcError} from './errors.js';

/** Deadline of every internal call (README: calls between services). */
export const DEFAULT_DEADLINE_MS = 2000;

// ---- metadata <-> context

/** Read the x-* metadata of an incoming call into a context; missing ids are generated. */
export function contextFromMetadata(md: grpc.Metadata | undefined): RequestContext {
  const get = (key: string) => {
    const v = md?.get(key)?.[0];
    return typeof v === 'string' && v ? v : undefined;
  };
  const actorId = get(HEADER.actorId);
  const actorRole = get(HEADER.actorRole);
  return newContext({
    correlationId: get(HEADER.correlationId),
    requestId: get(HEADER.requestId),
    tenantId: get(HEADER.tenantId),
    actor: actorId && isActorRole(actorRole) ? {id: actorId, role: actorRole} : undefined,
  });
}

/** Metadata to send on an outgoing call: the current context (or `ctx`) as x-* entries. */
export function metadataFromContext(ctx: Partial<RequestContext> = {}): grpc.Metadata {
  const merged = {...currentContext(), ...ctx};
  const md = new grpc.Metadata();
  md.set(HEADER.correlationId, merged.correlationId);
  md.set(HEADER.requestId, merged.requestId);
  if (merged.actor) {
    md.set(HEADER.actorId, merged.actor.id);
    md.set(HEADER.actorRole, merged.actor.role);
  }
  if (merged.tenantId) md.set(HEADER.tenantId, merged.tenantId);
  return md;
}

export type CallContext = Partial<RequestContext> & {timeoutMs?: number};

/** `{metadata, options}` for a grpc-js call: forwards the context and sets a deadline (default 2 s). */
export function callOpts(ctx: CallContext = {}): {metadata: grpc.Metadata; options: grpc.CallOptions} {
  const {timeoutMs = DEFAULT_DEADLINE_MS, ...rest} = ctx;
  return {metadata: metadataFromContext(rest), options: {deadline: Date.now() + timeoutMs}};
}

// ---- loading

type Ctor = grpc.ServiceClientConstructor;

function loadService(name: ProtoName, serviceName: string): Ctor {
  const def = protoLoader.loadSync(protoPath(name), {...LOADER_OPTIONS, includeDirs: [...LOADER_OPTIONS.includeDirs]});
  const root = grpc.loadPackageDefinition(def);
  const pkg = PROTO_PACKAGE[name].split('.').reduce<any>((o, k) => o?.[k], root);
  const ctor = pkg?.[serviceName];
  if (!ctor?.service) throw new Error(`Service ${serviceName} not found in ${name}.proto`);
  return ctor as Ctor;
}

// ---- promise client

/** Turns a ts-proto `XxxClient` (Observable methods) into promise methods taking an optional per-call context. */
export type PromiseClient<C> = {
  [K in keyof C]: C[K] extends (request: infer Q, ...rest: any[]) => Observable<infer R>
    ? (request: Q, ctx?: CallContext) => Promise<R>
    : never;
};

export type GrpcClient<C> = PromiseClient<C> & {close(): void};

/**
 * Typed gRPC client with the repo conventions built in: forwards the current request context as metadata, 2 s deadline,
 * errors thrown as `AppError` (UNAVAILABLE -> 503 UPSTREAM_UNAVAILABLE, DEADLINE_EXCEEDED -> 504 UPSTREAM_TIMEOUT).
 *
 * ```ts
 * const catalog = createGrpcClient<catalog.CatalogServiceClient>('catalog', env.CATALOG_GRPC_URL);
 * const ctx = await catalog.getBookingContext({providerId, serviceIds});
 * ```
 */
export function createGrpcClient<C>(
  name: Exclude<ProtoName, 'common'>,
  url: string,
  options: {serviceName?: string; /** Default `round_robin`; `pick_first` pins one address. */ loadBalancing?: 'round_robin' | 'pick_first'} = {},
): GrpcClient<C> {
  const serviceName = options.serviceName ?? GRPC_SERVICE[name as keyof typeof GRPC_SERVICE];
  const Ctor = loadService(name, serviceName);
  const client = new Ctor(url, grpc.credentials.createInsecure(), {
    // A DNS name that resolves to several replicas (Compose `deploy.replicas`) gets calls spread over all of them.
    'grpc.service_config': JSON.stringify({loadBalancingConfig: [{[options.loadBalancing ?? 'round_robin']: {}}]}),
  });
  const methods = new Map<string, string>();
  for (const [protoName, attrs] of Object.entries(Ctor.service)) {
    methods.set(attrs.originalName ?? protoName, protoName);
  }
  return new Proxy({} as GrpcClient<C>, {
    get(_t, prop) {
      if (prop === 'close') return () => client.close();
      if (typeof prop !== 'string' || !methods.has(prop)) return undefined;
      return (request: unknown, ctx: CallContext = {}) =>
        new Promise((resolve, reject) => {
          const {metadata, options: callOptions} = callOpts(ctx);
          (client as any)[methods.get(prop)!](request, metadata, callOptions, (err: unknown, res: unknown) =>
            err ? reject(fromGrpcError(err)) : resolve(res),
          );
        });
    },
  });
}

// ---- fake server for tests of other services

export type FakeHandler = (request: any, metadata: grpc.Metadata) => unknown | Promise<unknown>;

export type FakeCall = {method: string; request: any; metadata: grpc.Metadata; context: RequestContext};

export type FakeGrpcServer = {
  /** `127.0.0.1:<port>`, pass it as the service's `*_GRPC_URL`. */
  url: string;
  /** Every call received, in order. */
  calls: FakeCall[];
  callsTo(method: string): FakeCall[];
  stop(): Promise<void>;
};

/**
 * In-process gRPC server implementing one service for tests. `impl` maps method names (camelCase `getBookingContext`
 * or Pascal `GetBookingContext`) to `(request, metadata) => response`. Throw `AppError` to answer with an error exactly
 * like a real service. Unimplemented methods answer UNIMPLEMENTED. The standard Health service is registered too
 * (always SERVING) unless `health: false`.
 *
 * ```ts
 * const catalog = await startFakeGrpcServer('catalog', 'CatalogService', {
 *   getBookingContext: () => ({provider: {...}, services: [], schedule: [], exceptions: [], fee: {id: 'f', amount: '0.00'}}),
 * });
 * // env CATALOG_GRPC_URL = catalog.url ... await catalog.stop();
 * ```
 */
export async function startFakeGrpcServer(
  protoName: Exclude<ProtoName, 'common' | 'health'>,
  serviceName: string,
  impl: Record<string, FakeHandler>,
  opts: {health?: boolean; host?: string; port?: number} = {},
): Promise<FakeGrpcServer> {
  const Ctor = loadService(protoName, serviceName);
  const server = new grpc.Server();
  const calls: FakeCall[] = [];
  const lookup = (name: string, original: string | undefined) =>
    impl[original ?? name] ?? impl[name] ?? impl[name.charAt(0).toLowerCase() + name.slice(1)];

  const handlers: grpc.UntypedServiceImplementation = {};
  for (const [name, attrs] of Object.entries(Ctor.service)) {
    handlers[name] = async (call: any, callback: any) => {
      const fn = lookup(name, attrs.originalName);
      const metadata: grpc.Metadata = call.metadata;
      if (!fn) {
        callback({code: grpc.status.UNIMPLEMENTED, details: `fake: ${serviceName}.${name} not implemented`});
        return;
      }
      calls.push({method: attrs.originalName ?? name, request: call.request, metadata, context: contextFromMetadata(metadata)});
      try {
        callback(null, await fn(call.request, metadata));
      } catch (err) {
        callback(toGrpcError(err));
      }
    };
  }
  server.addService(Ctor.service, handlers);

  if (opts.health !== false) {
    const Health = loadService('health', 'Health');
    server.addService(Health.service, {
      Check: (_call: any, callback: any) => callback(null, {status: 'SERVING'}),
      Watch: (call: any) => call.write({status: 'SERVING'}),
    });
  }

  const port = await new Promise<number>((resolve, reject) => {
    server.bindAsync(`${opts.host ?? '127.0.0.1'}:${opts.port ?? 0}`, grpc.ServerCredentials.createInsecure(), (err, p) =>
      err ? reject(err) : resolve(p),
    );
  });
  return {
    url: `${opts.host ?? '127.0.0.1'}:${port}`,
    calls,
    callsTo: (method) => calls.filter((c) => c.method === method || c.method.toLowerCase() === method.toLowerCase()),
    stop: () =>
      new Promise<void>((resolve) => {
        server.tryShutdown(() => resolve());
        setTimeout(() => {
          server.forceShutdown();
          resolve();
        }, 500).unref();
      }),
  };
}

/** A fresh uuid, handy for tests and callers that need an id for metadata. */
export const newId = () => randomUUID();
