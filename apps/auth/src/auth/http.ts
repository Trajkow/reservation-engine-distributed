import type {INestApplication} from '@nestjs/common';
import type {NestExpressApplication} from '@nestjs/platform-express';
import {toNodeHandler} from 'better-auth/node';
import type {NextFunction, Request, Response} from 'express';
import type {Config} from '../config.js';
import {CONFIG} from '../messaging.js';
import {BETTER_AUTH, type BetterAuth} from './better-auth.js';

const AUTH_BODY_LIMIT_BYTES = 100 * 1024;
const RATE_LIMITED_MESSAGE = 'Too many attempts, try again in a minute';

const tooLarge = (res: Response) =>
  res.status(413).json({error: 'PAYLOAD_TOO_LARGE', message: 'The request body is too large'});

/**
 * Better Auth reads the request body without a size limit, so cap it here. Checks `Content-Length` up front and counts
 * streamed bytes for chunked uploads. (Same as the monolith.)
 */
export function authBodyLimit(req: Request, res: Response, next: NextFunction) {
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > AUTH_BODY_LIMIT_BYTES) {
    tooLarge(res);
    return;
  }
  if (req.headers['transfer-encoding']) {
    let received = 0;
    req.on('data', (chunk: Buffer) => {
      received += chunk.length;
      if (received > AUTH_BODY_LIMIT_BYTES && !res.headersSent) {
        tooLarge(res);
        req.destroy();
      }
    });
  }
  next();
}

/**
 * Better Auth answers a rate-limited request with `{ message }` and `X-Retry-After`. Rewrites that to the standard
 * `{ error: 'RATE_LIMITED', message }` body plus `Retry-After`. Mounted before Better Auth. (Same as the monolith.)
 */
export function authRateLimitBody(_req: Request, res: Response, next: NextFunction) {
  const writeHead = res.writeHead;
  const write = res.write;
  const end = res.end;
  let rewrite = false;

  res.writeHead = function (this: Response, status: number, ...rest: any[]) {
    const retryAfter = res.getHeader('x-retry-after');
    if (status === 429 && retryAfter !== undefined) {
      rewrite = true;
      res.setHeader('Retry-After', retryAfter);
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.removeHeader('Content-Length');
    }
    return (writeHead as any).call(this, status, ...rest);
  } as typeof res.writeHead;
  res.write = function (this: Response, ...args: any[]) {
    return rewrite ? true : (write as any).apply(this, args);
  } as typeof res.write;
  res.end = function (this: Response, ...args: any[]) {
    if (!rewrite) return (end as any).apply(this, args);
    return (end as any).call(this, JSON.stringify({error: 'RATE_LIMITED', message: RATE_LIMITED_MESSAGE}));
  } as typeof res.end;
  next();
}

/** Express `trust proxy` from `TRUST_PROXY`: unset/false = off, `true`, a hop count, or an address/CIDR list. */
export function trustProxySetting(raw: string | undefined): boolean | number | string {
  const v = raw?.trim();
  if (!v || v === 'false' || v === '0') return false;
  if (v === 'true') return true;
  return /^\d+$/.test(v) ? Number(v) : v;
}

/**
 * Mounts Better Auth at `/api/auth/*` (no global prefix; the gateway proxies this path 1:1). Shared by `main.ts` and the
 * e2e harness. The app must be created with `bodyParser: false` and this must run before `listen()`/`init()`.
 */
export function mountBetterAuth(app: INestApplication) {
  const config = app.get<Config>(CONFIG);
  const auth = app.get<BetterAuth>(BETTER_AUTH);
  const express = app as NestExpressApplication;
  express.set('trust proxy', trustProxySetting(config.TRUST_PROXY));
  express.disable('x-powered-by');
  const server = app.getHttpAdapter().getInstance();
  server.all('/api/auth/*splat', authBodyLimit, authRateLimitBody, toNodeHandler(auth));
}
