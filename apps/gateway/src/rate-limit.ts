import {type ExecutionContext, Injectable} from '@nestjs/common';
import {Throttle, ThrottlerGuard, type ThrottlerModuleOptions} from '@nestjs/throttler';
import {AppError} from '@rd/service-kit';
import type {NextFunction, Request, Response} from 'express';
import type {Config} from './config.js';

/**
 * Rate limiting for app routes (@nestjs/throttler, in-memory store, single instance). Better Auth's own limiter stays in
 * the auth service. Limits per minute come from the config (RATE_LIMIT_*); counters are per route and tracker
 * (signed-in account, else client IP).
 */
const WINDOW_MS = 60_000;
export const RATE_LIMITED_MESSAGE = 'Too many attempts, try again in a minute';

type Limits = Pick<
  Config,
  | 'RATE_LIMIT_ENABLED'
  | 'RATE_LIMIT_DEFAULT_PER_MIN'
  | 'RATE_LIMIT_BOOKING_PER_MIN'
  | 'RATE_LIMIT_SENSITIVE_PER_MIN'
  | 'RATE_LIMIT_SLOTS_PER_MIN'
>;

// Decorators are evaluated at import time, before the config exists: they read the limits lazily from here.
let limits: Limits = {
  RATE_LIMIT_ENABLED: true,
  RATE_LIMIT_DEFAULT_PER_MIN: 120,
  RATE_LIMIT_BOOKING_PER_MIN: 10,
  RATE_LIMIT_SENSITIVE_PER_MIN: 5,
  RATE_LIMIT_SLOTS_PER_MIN: 60,
};
export function configureRateLimits(config: Limits) {
  limits = config;
}

export const throttlerOptions: ThrottlerModuleOptions = {
  throttlers: [{name: 'default', ttl: WINDOW_MS, limit: () => limits.RATE_LIMIT_DEFAULT_PER_MIN}],
  skipIf: () => !limits.RATE_LIMIT_ENABLED,
};

const ipTracker = (req: Record<string, any>): string => `ip:${req.ip ?? 'unknown'}`;
const perMinute = (pick: (l: Limits) => number) => ({limit: () => pick(limits), ttl: WINDOW_MS});

/** Per-route overrides of the default limit. */
export const RateLimit = {
  /** Create / cancel / reschedule reservation: 10 per minute. */
  booking: () => Throttle({default: perMinute((l) => l.RATE_LIMIT_BOOKING_PER_MIN)}),
  /** Rating and onboarding: 5 per minute. */
  sensitive: () => Throttle({default: perMinute((l) => l.RATE_LIMIT_SENSITIVE_PER_MIN)}),
  /** Public slot search: 60 per minute per client IP (signed-in or not). */
  slots: () => Throttle({default: {...perMinute((l) => l.RATE_LIMIT_SLOTS_PER_MIN), getTracker: ipTracker}}),
};

/** Runs after the session guard, so `req.actor` is already resolved. */
@Injectable()
export class AppThrottlerGuard extends ThrottlerGuard {
  protected async getTracker(req: Record<string, any>): Promise<string> {
    const userId: string | undefined = req.actor?.userId;
    return userId ? `user:${userId}` : `ip:${await super.getTracker(req)}`;
  }
  protected async shouldSkip(context: ExecutionContext): Promise<boolean> {
    return context.getType() !== 'http';
  }
  protected async throwThrottlingException(): Promise<void> {
    // Retry-After was already set by the base guard.
    throw new AppError('RATE_LIMITED', RATE_LIMITED_MESSAGE);
  }
}

/**
 * Better Auth answers a rate-limited request with `{ message }` and `X-Retry-After`. Rewrites that to the standard
 * `{ error: 'RATE_LIMITED', message }` body plus `Retry-After`. Mounted on `/api/auth` before the proxy.
 */
export function authRateLimitBody(_req: Request, res: Response, next: NextFunction) {
  const writeHead = res.writeHead;
  const write = res.write;
  const end = res.end;
  let decided: boolean | undefined;
  // The status and headers may be set with `statusCode`/`setHeader` (the proxy does) before any writeHead call, so decide lazily.
  const rewrites = () => {
    if (decided === undefined) {
      const retryAfter = res.getHeader('x-retry-after');
      decided = res.statusCode === 429 && retryAfter !== undefined;
      if (decided) {
        res.setHeader('Retry-After', retryAfter!);
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.removeHeader('Content-Length');
      }
    }
    return decided;
  };
  res.writeHead = function (this: Response, ...args: any[]) {
    if (typeof args[0] === 'number') res.statusCode = args[0];
    rewrites();
    return (writeHead as any).apply(this, args);
  } as typeof res.writeHead;
  res.write = function (this: Response, ...args: any[]) {
    return rewrites() ? true : (write as any).apply(this, args);
  } as typeof res.write;
  res.end = function (this: Response, ...args: any[]) {
    if (!rewrites()) return (end as any).apply(this, args);
    return (end as any).call(this, JSON.stringify({error: 'RATE_LIMITED', message: RATE_LIMITED_MESSAGE}));
  } as typeof res.end;
  next();
}

/** Express `trust proxy` from `TRUST_PROXY`: unset/false = off, `true`, a hop count, or an address/CIDR list. */
export function trustProxySetting(raw?: string): boolean | number | string {
  const v = raw?.trim();
  if (!v || v === 'false' || v === '0') return false;
  if (v === 'true') return true;
  return /^\d+$/.test(v) ? Number(v) : v;
}
