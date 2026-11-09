import {randomUUID} from 'node:crypto';
import {
  applyDecorators,
  Catch,
  Controller,
  Get,
  Inject,
  Injectable,
  Logger,
  Module,
  Res,
  UseFilters,
  UseInterceptors,
  type ArgumentsHost,
  type CallHandler,
  type DynamicModule,
  type ExecutionContext,
  type FactoryProvider,
  type ModuleMetadata,
  type NestInterceptor,
} from '@nestjs/common';
import type {Metadata} from '@grpc/grpc-js';
import {health} from '@rd/proto';
import type {NextFunction, Request, Response} from 'express';
import {Observable, defer, distinctUntilChanged, interval, map, startWith, switchMap, throwError} from 'rxjs';
import {HEADER, newContext, runWithContext, updateContext} from '../context.js';
import type {KitLogger, RawTx, TxRunner} from '../db.js';
import {AppError, isUnexpectedError, toGrpcError} from '../errors.js';
import {contextFromMetadata} from '../grpc.js';
import {OUTBOX_LAG_WARN_SECONDS, outboxLag} from '../outbox.js';

// ---- gRPC request context + error mapping

/** Runs the handler inside the request context built from the incoming gRPC metadata (ids generated when missing). */
@Injectable()
export class GrpcContextInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'rpc') return next.handle();
    const metadata = context.switchToRpc().getContext<Metadata>();
    const ctx = contextFromMetadata(metadata);
    return new Observable((subscriber) => runWithContext(ctx, () => next.handle().subscribe(subscriber)));
  }
}

const filterLogger = new Logger('GrpcExceptionFilter');

/** Turns any thrown error into a gRPC error with trailers `x-error-code` / `x-http-status` (see `toGrpcError`). */
@Catch()
export class GrpcExceptionFilter {
  catch(exception: unknown, _host: ArgumentsHost): Observable<never> {
    if (isUnexpectedError(exception)) {
      filterLogger.error(exception instanceof Error ? (exception.stack ?? exception.message) : String(exception));
    }
    return throwError(() => toGrpcError(exception));
  }
}

/** HTTP face of `AppError` for services with an HTTP controller (webhooks, mock checkout): `{error, message}` + status. */
@Catch(AppError)
export class HttpAppErrorFilter {
  catch(exception: AppError, host: ArgumentsHost): void {
    host.switchToHttp().getResponse<Response>().status(exception.httpStatus).json(exception.toBody());
  }
}

/**
 * Class decorator for gRPC handler controllers: `@Controller()` + context interceptor + error filter.
 * ```ts
 * @GrpcController()
 * @CatalogServiceControllerMethods()
 * export class CatalogGrpcController implements CatalogServiceController { … }
 * ```
 */
export function GrpcController(): ClassDecorator {
  return applyDecorators(Controller(), UseInterceptors(GrpcContextInterceptor), UseFilters(GrpcExceptionFilter));
}

// ---- HTTP request context

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Express middleware: request context for HTTP (gateway, auth, payment). Accepts a valid incoming `x-request-id`
 * (else generates one), always creates a new correlation id unless a valid `x-correlation-id` is sent (internal
 * callers), and echoes `x-request-id` in the response. The gateway adds the actor with `updateContext({actor})`.
 */
export function httpContextMiddleware(req: Request, res: Response, next: NextFunction): void {
  const requestId = [req.headers[HEADER.requestId]].flat()[0];
  const correlationId = [req.headers[HEADER.correlationId]].flat()[0];
  const ctx = newContext({
    requestId: requestId && UUID.test(requestId) ? requestId : randomUUID(),
    correlationId: correlationId && UUID.test(correlationId) ? correlationId : randomUUID(),
  });
  res.setHeader('x-request-id', ctx.requestId);
  runWithContext(ctx, next);
}

export {updateContext};

// ---- logger for the outbox relay and the consumer

/** `KitLogger` on top of Nest's `Logger`, so relay/consumer lines (retries, dead letters, lag, stats) reach the app log. */
export function nestKitLogger(context: string): KitLogger {
  const logger = new Logger(context);
  const line = (obj: unknown, msg?: string) => `${msg ?? ''} ${typeof obj === 'string' ? obj : JSON.stringify(obj)}`.trim();
  return {
    debug: (obj, msg) => logger.debug(line(obj, msg)),
    info: (obj, msg) => logger.log(line(obj, msg)),
    warn: (obj, msg) => logger.warn(line(obj, msg)),
    error: (obj, msg) => logger.error(line(obj, msg)),
  };
}

// ---- health

export type HealthCheckFn = {name: string; check: () => Promise<unknown> | unknown};

export const HEALTH_OPTIONS = Symbol('HEALTH_OPTIONS');
export type HealthDetail = {name: string; get: () => Promise<unknown> | unknown};
/** `details` are reported in the JSON body of `GET /health` but never affect the status code. */
export type HealthOptions = {service: string; checks: HealthCheckFn[]; details?: HealthDetail[]};

/** Outbox lag for `HealthOptions.details`: `{pending, oldestAgeSeconds}`; `status` flips to `lagging` above 30 s. */
export const outboxDetail = (db: Pick<RawTx, '$queryRawUnsafe'> | any, schema: string): HealthDetail => ({
  name: 'outbox',
  get: async () => {
    const lag = await outboxLag(db, schema);
    return {...lag, status: lag.oldestAgeSeconds > OUTBOX_LAG_WARN_SECONDS ? 'lagging' : 'ok'};
  },
});

/** `SELECT 1` through the service's Prisma client. */
export const dbCheck = (db: Pick<RawTx, '$queryRawUnsafe'> | TxRunner | any): HealthCheckFn => ({
  name: 'db',
  check: () => db.$queryRawUnsafe('SELECT 1'),
});

/** Broker connection state of `connectAmqp()`. */
export const brokerCheck = (amqp: {isConnected(): boolean}): HealthCheckFn => ({
  name: 'broker',
  check: () => {
    if (!amqp.isConnected()) throw new Error('broker not connected');
  },
});

async function runChecks(options: HealthOptions): Promise<{ok: boolean; checks: Record<string, string>}> {
  const checks: Record<string, string> = {};
  let ok = true;
  await Promise.all(
    options.checks.map(async ({name, check}) => {
      try {
        await Promise.race([
          Promise.resolve(check()),
          new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 1500).unref()),
        ]);
        checks[name] = 'up';
      } catch (err) {
        ok = false;
        checks[name] = `down: ${(err as Error).message}`;
      }
    }),
  );
  return {ok, checks};
}

@Controller('health')
export class HttpHealthController {
  constructor(@Inject(HEALTH_OPTIONS) private readonly options: HealthOptions) {}

  /** Cheap: `SELECT 1` + broker connection state. 200 `{status:'ok'}` / 503 `{status:'error'}`. */
  @Get()
  async health(@Res({passthrough: true}) res: Response) {
    const {ok, checks} = await runChecks(this.options);
    if (!ok) res.status(503);
    const details: Record<string, unknown> = {};
    await Promise.all(
      (this.options.details ?? []).map(async ({name, get}) => {
        try {
          details[name] = await Promise.race([
            Promise.resolve(get()),
            new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 1500).unref()),
          ]);
        } catch (err) {
          details[name] = {error: (err as Error).message};
        }
      }),
    );
    return {status: ok ? 'ok' : 'error', service: this.options.service, checks, ...(this.options.details?.length ? {details} : {})};
  }
}

@GrpcController()
@health.HealthControllerMethods()
export class GrpcHealthController implements health.HealthController {
  constructor(@Inject(HEALTH_OPTIONS) private readonly options: HealthOptions) {}

  private async status(): Promise<health.HealthCheckResponse> {
    const {ok} = await runChecks(this.options);
    return {status: ok ? health.HealthCheckResponse_ServingStatus.SERVING : health.HealthCheckResponse_ServingStatus.NOT_SERVING};
  }

  check(_request: health.HealthCheckRequest) {
    return this.status();
  }

  watch(_request: health.HealthCheckRequest) {
    return interval(5000).pipe(
      startWith(0),
      switchMap(() => defer(() => this.status())),
      map((r) => r),
      distinctUntilChanged((a, b) => a.status === b.status),
    );
  }
}

/**
 * HTTP `GET /health` + gRPC `grpc.health.v1.Health` for a service.
 * ```ts
 * HealthModule.forRootAsync({
 *   imports: [PrismaModule, AmqpModule],
 *   inject: [PrismaService, AMQP],
 *   useFactory: (prisma, amqp) => ({service: 'catalog', checks: [dbCheck(prisma), brokerCheck(amqp)]}),
 * })
 * ```
 */
@Module({})
export class HealthModule {
  static forRootAsync(opts: {
    imports?: ModuleMetadata['imports'];
    inject?: FactoryProvider['inject'];
    useFactory: (...args: any[]) => HealthOptions | Promise<HealthOptions>;
  }): DynamicModule {
    return {
      module: HealthModule,
      imports: opts.imports ?? [],
      controllers: [HttpHealthController, GrpcHealthController],
      providers: [{provide: HEALTH_OPTIONS, inject: opts.inject ?? [], useFactory: opts.useFactory}],
    };
  }
}
