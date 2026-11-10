import {
  Catch,
  HttpException,
  Logger,
  type ArgumentsHost,
  type CanActivate,
  type ExceptionFilter,
  type ExecutionContext,
  Injectable,
  Inject,
} from '@nestjs/common';
import {timingSafeEqual} from 'node:crypto';
import type {Request, Response} from 'express';
import {CONFIG, type Config} from './config.js';

/** Error with the contract's JSON shape `{error: CODE, ...extra}`. */
export class ApiError extends HttpException {
  constructor(
    status: number,
    readonly code: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super({error: code, ...extra}, status);
  }
}

@Catch()
export class ApiErrorFilter implements ExceptionFilter {
  private readonly log = new Logger('http');

  catch(exception: unknown, host: ArgumentsHost) {
    const http = host.switchToHttp();
    const res = http.getResponse<Response>();
    const req = http.getRequest<Request>();
    let status = 500;
    let body: Record<string, unknown> = {error: 'INTERNAL'};
    if (exception instanceof ApiError) {
      status = exception.getStatus();
      body = {error: exception.code, ...exception.extra};
    } else if (exception instanceof HttpException) {
      status = exception.getStatus();
      body = status === 404 ? {error: 'NOT_FOUND'} : {error: status === 400 ? 'VALIDATION_FAILED' : 'ERROR'};
    } else {
      this.log.error(`${req.method} ${req.url}: ${String(exception)}`);
    }
    // Browser-facing pages get a plain page instead of JSON.
    if (req.accepts(['json', 'html']) === 'html' && !req.path.startsWith('/v1') && !req.path.startsWith('/demo')) {
      res.status(status).type('html').send(`<!doctype html><meta charset="utf-8"><title>MockPay</title><body style="font-family:system-ui;max-width:26rem;margin:3rem auto"><h1>${status}</h1><p>${String(body.error)}</p>`);
      return;
    }
    res.status(status).json(body);
  }
}

/** `Authorization: Bearer ${MOCKPAY_API_KEY}` on the provider API. */
@Injectable()
export class ApiKeyGuard implements CanActivate {
  constructor(@Inject(CONFIG) private readonly config: Config) {}

  canActivate(context: ExecutionContext): boolean {
    const header = context.switchToHttp().getRequest<Request>().headers.authorization ?? '';
    const given = Buffer.from(header.startsWith('Bearer ') ? header.slice(7) : '');
    const expected = Buffer.from(this.config.MOCKPAY_API_KEY);
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
      throw new ApiError(401, 'UNAUTHENTICATED');
    }
    return true;
  }
}
