import {ConsoleLogger, type LoggerService} from '@nestjs/common';
import pino, {type Logger, type LoggerOptions} from 'pino';
import {tryCurrentContext} from './context.js';

/** Keys redacted from any logged object (headers and bodies at the usual depths). Never log these anyway. */
export const REDACT_PATHS = [
  'cookie',
  'authorization',
  'set-cookie',
  'password',
  'headers.cookie',
  'headers.authorization',
  'headers["set-cookie"]',
  'req.headers.cookie',
  'req.headers.authorization',
  'res.headers["set-cookie"]',
  '*.cookie',
  '*.authorization',
  '*.password',
  '*.cookieHeader',
  'cookieHeader',
];

export type LoggerConfig = {service: string; level?: string; destination?: pino.DestinationStream};

/** pino logger: JSON, `service` + `correlationId` + `requestId` (from the request context) on every line. */
export function createLogger({service, level = 'info', destination}: LoggerConfig): Logger {
  const options: LoggerOptions = {
    level,
    base: {service},
    redact: {paths: REDACT_PATHS, censor: '[Redacted]'},
    mixin() {
      const ctx = tryCurrentContext();
      return ctx ? {correlationId: ctx.correlationId, requestId: ctx.requestId} : {};
    },
    timestamp: pino.stdTimeFunctions.isoTime,
  };
  return destination ? pino(options, destination) : pino(options);
}

/** Nest `LoggerService` on top of pino (production: JSON lines). */
export class PinoLoggerService implements LoggerService {
  constructor(private readonly logger: Logger) {}

  private emit(level: 'info' | 'error' | 'warn' | 'debug' | 'trace', message: unknown, params: unknown[]) {
    const context = typeof params[params.length - 1] === 'string' ? (params[params.length - 1] as string) : undefined;
    const extra = level === 'error' && params.length > 1 && typeof params[0] === 'string' ? {stack: params[0]} : {};
    const msg = typeof message === 'string' ? message : JSON.stringify(message);
    this.logger[level]({...(context ? {context} : {}), ...extra}, msg);
  }
  log(message: unknown, ...params: unknown[]) {
    this.emit('info', message, params);
  }
  error(message: unknown, ...params: unknown[]) {
    this.emit('error', message, params);
  }
  warn(message: unknown, ...params: unknown[]) {
    this.emit('warn', message, params);
  }
  debug(message: unknown, ...params: unknown[]) {
    this.emit('debug', message, params);
  }
  verbose(message: unknown, ...params: unknown[]) {
    this.emit('trace', message, params);
  }
}

/** Dev logger: Nest's plain console logger plus `[corr=<first 8 of correlationId>]` when a context exists. */
export class DevLoggerService extends ConsoleLogger {
  protected override formatMessage(
    logLevel: Parameters<ConsoleLogger['formatMessage']>[0],
    message: unknown,
    pidMessage: string,
    formattedLogLevel: string,
    contextMessage: string,
    timestampDiff: string,
  ): string {
    const ctx = tryCurrentContext();
    const tag = ctx ? `[corr=${ctx.correlationId.slice(0, 8)}] ` : '';
    return super.formatMessage(logLevel, `${tag}${typeof message === 'string' ? message : JSON.stringify(message)}`, pidMessage, formattedLogLevel, contextMessage, timestampDiff);
  }
}

/**
 * The Nest logger for `app.useLogger(...)` and the pino logger for services' own use.
 * production -> pino JSON; otherwise Nest's console logger with the correlation id tag.
 */
export function createServiceLogging(config: LoggerConfig & {nodeEnv?: string}): {pino: Logger; nest: LoggerService} {
  const logger = createLogger(config);
  const production = (config.nodeEnv ?? process.env.NODE_ENV) === 'production';
  return {pino: logger, nest: production ? new PinoLoggerService(logger) : new DevLoggerService(config.service)};
}
