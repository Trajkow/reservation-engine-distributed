import {type ArgumentsHost, Catch, type ExceptionFilter, HttpException, Logger} from '@nestjs/common';
import {AppError, currentContext, fromGrpcError, mapDbError} from '@rd/service-kit';
import type {Response} from 'express';

export type ErrorBody = {error: string; message: string; [k: string]: unknown};
export type Mapped = {status: number; body: ErrorBody; unexpected?: boolean};

/** Errors thrown by Express' body parser (http-errors): `type` says what went wrong, `status` is a 4xx. */
function mapBodyParserError(exception: unknown): Mapped | null {
  if (!exception || typeof exception !== 'object') return null;
  const {type, status} = exception as {type?: unknown; status?: unknown};
  if (typeof type !== 'string' || typeof status !== 'number' || status < 400 || status > 499) return null;
  if (type === 'entity.too.large') {
    return {status: 413, body: {error: 'PAYLOAD_TOO_LARGE', message: 'The request body is too large'}};
  }
  if (type === 'entity.parse.failed') {
    return {status: 400, body: {error: 'INVALID_JSON', message: 'The request body is not valid JSON'}};
  }
  if (type.startsWith('encoding.') || type.startsWith('charset.')) {
    return {status: 415, body: {error: 'UNSUPPORTED_MEDIA_TYPE', message: 'Unsupported content encoding'}};
  }
  return {status, body: {error: `HTTP_${status}`, message: 'Bad request'}};
}

/** A raw `@grpc/grpc-js` ServiceError (numeric `code`, `details`, `metadata`), e.g. from a client used without the kit. */
function isGrpcError(e: unknown): boolean {
  return !!e && typeof e === 'object' && typeof (e as {code?: unknown}).code === 'number' && 'metadata' in (e as object);
}

/**
 * Any thrown value -> the monolith's `{error, message}` body and status.
 * Order: AppError (services, gRPC mapped by the kit), raw gRPC errors, Nest HttpException (guards, pipes, 404s),
 * body-parser errors, DB errors (defensive: the gateway has no DB), otherwise 500 INTERNAL.
 */
export function mapError(exception: unknown): Mapped {
  if (exception instanceof AppError) {
    return {status: exception.httpStatus, body: exception.toBody(), unexpected: exception.httpStatus === 500};
  }
  if (isGrpcError(exception)) {
    const app = fromGrpcError(exception);
    return {status: app.httpStatus, body: app.toBody(), unexpected: app.httpStatus === 500};
  }
  if (exception instanceof HttpException) {
    const status = exception.getStatus();
    const res = exception.getResponse();
    if (status === 413) {
      return {status, body: {error: 'PAYLOAD_TOO_LARGE', message: 'The request body is too large'}};
    }
    if (status === 429) {
      return {status, body: {error: 'RATE_LIMITED', message: 'Too many attempts, try again in a minute'}};
    }
    if (res && typeof res === 'object' && typeof (res as any).error === 'string' && !('statusCode' in res)) {
      return {status, body: {message: exception.message, ...(res as object)} as ErrorBody};
    }
    return {status, body: {error: `HTTP_${status}`, message: exception.message}};
  }
  const bodyParserError = mapBodyParserError(exception);
  if (bodyParserError) return bodyParserError;
  const db = mapDbError(exception);
  if (db) return {status: db.httpStatus, body: db.toBody()};
  return {status: 500, body: {error: 'INTERNAL', message: 'Internal server error'}, unexpected: true};
}

@Catch()
export class GatewayExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(GatewayExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse<Response>();
    const {status, body, unexpected} = mapError(exception);
    if (status === 500) {
      if (unexpected) {
        this.logger.error(exception instanceof Error ? (exception.stack ?? exception.message) : String(exception));
      }
      body.requestId = currentContext().requestId;
    }
    if (res.headersSent) return;
    res.status(status).json(body);
  }
}
